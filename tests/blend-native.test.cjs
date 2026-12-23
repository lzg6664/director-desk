const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { publicFiles } = require('../scripts/builtin-skill-files.cjs');

// 两份小型样本由 tests/fixtures/make-native-blend.py 在隔离环境生成。
const samples = path.join(__dirname, 'fixtures');
const work = path.resolve('tmp/blend-native-tests');
const reader = import('../desktop/blend-native/reader.mjs');
const writer = import('../desktop/blend-native/work-copy.mjs');
const move = { op: 'move', object: '按钮', location: [0.02, 0, 0] };
const key = { op: 'key', action: '推进', path: 'location', index: 1, frame: 10, value: 2 };
const duplicate = { op: 'duplicate', action: '推进', name: '推进副本' };
const skillTool = 'scripts/blend-tool.mjs';
const launch = promisify(execFile);

/** 给每次测试单独分配输出目录，避免上次运行留下的文件干扰覆盖保护。 */
async function fixture(t, version) {
    const src = path.join(samples, 'sample-' + version + '.blend');
    await fs.mkdir(work, { recursive: true });
    const dir = await fs.mkdtemp(path.join(work, 'run-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return { src, dir, output: path.join(dir, '副本.blend') };
}

/** 检查无损复制、动画编辑、新增动作和撤销新增动作。 */
async function roundTrip(t, version) {
    const { src, dir, output } = await fixture(t, version);
    const { parseBlend, inventory, inspectAction } = await reader;
    const { saveBlendCopy } = await writer;
    const original = await fs.readFile(src);
    const exact = path.join(dir, '原样.blend');
    await saveBlendCopy(src, exact);
    assert.deepEqual(await fs.readFile(exact), original);

    const report = await saveBlendCopy(src, output, [move, key, duplicate]);
    const saved = await parseBlend(await fs.readFile(output));
    const catalog = inventory(saved);
    assert.equal(catalog.version, version);
    assert.equal(catalog.objects.find(o => o.name === move.object).location[0], Math.fround(0.02));
    assert.deepEqual(catalog.actions, [key.action, duplicate.name]);
    const clip = inspectAction(saved, duplicate.name);
    assert.deepEqual(clip.markers, [{ name: '抵达', frame: 10 }]);
    assert.deepEqual(clip.curves[0].keys, [[1, 0], [10, 2], [20, 0]]);

    // 单独改变新增动作，原来那条曲线不能跟着变。
    const changed = path.join(dir, '再次编辑.blend');
    await saveBlendCopy(output, changed, [{ ...key, action: duplicate.name, value: 3 }]);
    const edited = await parseBlend(await fs.readFile(changed));
    assert.equal(inspectAction(edited, key.action).curves[0].keys[1][1], 2);
    assert.equal(inspectAction(edited, duplicate.name).curves[0].keys[1][1], 3);

    const removed = path.join(dir, '撤销新增.blend');
    await assert.rejects(saveBlendCopy(changed, removed, [report.undo]), /工程已改变/);
    await saveBlendCopy(output, removed, [report.undo]);
    const restored = await parseBlend(await fs.readFile(removed));
    assert.deepEqual(inventory(restored).actions, [key.action]);
    assert.equal(inspectAction(restored, key.action).curves[0].keys[1][1], 2);
    assert.deepEqual(await fs.readFile(src), original);
}

/** 检查越权修改、重复写入、取消及截断文件都不会损害原件。 */
async function failureCases(t, version) {
    const { src, dir, output } = await fixture(t, version);
    const { saveBlendCopy } = await writer;
    const { parseBlend } = await reader;
    const original = await fs.readFile(src);
    const raw = (await parseBlend(original)).bytes;
    await assert.rejects(parseBlend(raw.subarray(0, -1)), /missing|cut short|不完整/);
    await assert.rejects(saveBlendCopy(src, src, [move]), { code: 'EEXIST' });
    await assert.rejects(saveBlendCopy(src, output, [{ ...move, object: '跟随点' }]), /约束/);
    await assert.rejects(saveBlendCopy(src, output, [{ ...move, object: '摄影机' }]), /动画/);
    await assert.rejects(saveBlendCopy(src, output, [{ ...key, frame: 8 }]), /关键帧/);
    await assert.rejects(saveBlendCopy(src, output, [{ ...key, value: Infinity }]), /数值/);
    await assert.rejects(saveBlendCopy(src, output, [{ ...duplicate, name: key.action }]), /占用/);
    await assert.rejects(saveBlendCopy(src, output, [duplicate, key]), /末尾/);
    const aborter = new AbortController();
    aborter.abort();
    await assert.rejects(saveBlendCopy(src, output, [move], { signal: aborter.signal }), { name: 'AbortError' });
    assert.deepEqual(await fs.readdir(dir), []);
    assert.deepEqual(await fs.readFile(src), original);
}

/** 按字节核对位置编辑，确保未处理的数据块和引用原样保留。 */
async function checkIsolation(t, version) {
    const { src, output } = await fixture(t, version);
    const { parseBlend, localId } = await reader;
    const { saveBlendCopy } = await writer;
    const file = await parseBlend(await fs.readFile(src));
    const object = localId(file, 'OB', move.object);
    const at = object.offset + object.field('loc').offset;
    await saveBlendCopy(src, output, [move]);
    const saved = await parseBlend(await fs.readFile(output));
    const expected = Buffer.from(file.bytes);
    expected.writeFloatLE(move.location[0], at);
    assert.deepEqual(saved.bytes, expected);
    await assert.rejects(saveBlendCopy(src, output, [key]), { code: 'EEXIST' });
    assert.deepEqual(await fs.readFile(output), expected);
}

/** 将离线工具单独带到临时目录，防止测试误用仓库中的解析依赖。 */
async function checkOfflineTool(t, version) {
    assert.ok(publicFiles.includes(skillTool));
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'director-blend-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const tool = path.join(dir, path.basename(skillTool));
    const input = path.join(samples, 'sample-' + version + '.blend');
    const copy = path.join(dir, '动作 副本.blend');
    const plan = path.join(dir, '编辑.json');
    await fs.copyFile(path.resolve('skills/director-desk', skillTool), tool);

    // 只使用脚本和测试工程，核实分发后的读写、复制及撤销行为。
    const run = async (...args) => {
        const { stdout } = await launch(process.execPath, [tool, ...args], { cwd: dir });
        return JSON.parse(stdout);
    };
    const catalog = await run('inspect', input);
    assert.equal(catalog.version, version);
    await fs.writeFile(plan, JSON.stringify([move, key, duplicate]));
    const report = await run('copy', input, copy, plan);
    const result = await run('inspect', copy, duplicate.name);
    assert.deepEqual(result.curves[0].keys[1], [key.frame, key.value]);
    assert.deepEqual(result.markers, [{ name: '抵达', frame: 10 }]);
    await assert.rejects(run('copy', input, copy));

    const restored = path.join(dir, '撤销.blend');
    await fs.writeFile(plan, JSON.stringify([report.undo]));
    await run('copy', copy, restored, plan);
    const after = await run('inspect', restored);
    assert.deepEqual(after.actions, catalog.actions);
    assert.equal(after.objects.find(o => o.name === move.object).location[0], Math.fround(0.02));
}

// 这些检查无需外部文件或 Blender。
test('拒绝错误文件头、不支持的版本、缺少结构定义的空工程', async () => {
    const { parseBlend } = await reader;
    for (const source of ['not-a-blend', 'BLENDER17-01v0501', 'BLENDER17-01v0502']) {
        await assert.rejects(parseBlend(Buffer.from(source)));
    }
});

test('无效的编辑指令不会进入文件读写流程', async () => {
    const { saveBlendCopy } = await writer;
    await assert.rejects(saveBlendCopy('', '', [{ ...move, arbitrary: true }]), /参数/);
    await assert.rejects(saveBlendCopy('', '', [{ op: 'unknown' }]), /参数/);
    await assert.rejects(saveBlendCopy('', '错误.txt', []), /输出/);
});

for (const version of ['5.2', '5.3']) {
    test(version + ' 独立技能无需项目目录即可读写动作和撤销复制', t => checkOfflineTool(t, version));
    test(version + ' 只修改目标位置，其他字节和已有副本保持原样', t => checkIsolation(t, version));
    test(version + ' 原生工程保存、动作复制、独立修改和撤销', t => roundTrip(t, version));
    test(version + ' 原件保护与异常退出', t => failureCases(t, version));
}
