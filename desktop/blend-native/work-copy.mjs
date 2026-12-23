import { createHash, randomUUID } from 'node:crypto';
import { link, open, readFile, unlink } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { duplicateAction } from './action.mjs';
import {
    actionCurves, blockHeader, canMove, curveKeys, inspectAction, localId,
    maxBytes, ownedBlocks, parseBlend, readSource,
} from './reader.mjs';

// 本阶段只开放能定位到具体原生字段的操作，不接受任意字节偏移。
const fields = {
    move: ['object', 'location'],
    key: ['action', 'path', 'index', 'frame', 'value'],
    duplicate: ['action', 'name'],
    removeCopy: ['name', 'before', 'after'],
};
const centerY = 4;
const keyYs = [1, centerY, 7];

/** 拒绝拼错或缺少的参数，避免用户以为已经保存实际未执行的操作。 */
function validateEdits(edits) {
    if (!Array.isArray(edits)) throw Error('编辑清单必须为数组');
    for (const item of edits) {
        const required = fields[item?.op];
        if (typeof item?.op !== 'string' || !Array.isArray(required) || Object.keys(item).length !== required.length + 1
            || required.some(key => !Object.hasOwn(item, key))) throw Error('不支持的操作或参数不完整');
    }
    const structural = edits.filter(e => e.op === 'duplicate' || e.op === 'removeCopy');
    if (structural.length > 1 || (structural.length && structural[0] !== edits.at(-1))) {
        throw Error('一次只允许在末尾执行一次动作增删');
    }
    if (structural[0]?.op === 'removeCopy' && edits.length !== 1) throw Error('撤销动作复制需单独执行');
}

/** 仅写入已有的单精度浮点字段，拒绝越界、非数值和溢出。 */
function setFloat(item, name, index, value) {
    const field = item.field(name);
    if (field?.type !== 'float' || field.pointerDepth || index >= field.count
        || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) throw Error('浮点字段或数值无效');
    item.file.bytes.writeFloatLE(value, item.offset + field.offset + index * Float32Array.BYTES_PER_ELEMENT);
}

/** 调整物体的局部位置，不改动画轨道、父对象或世界坐标缓存。 */
function moveObject(file, { object, location }) {
    const item = localId(file, 'OB', object);
    if (!canMove(item)) throw Error('受动画或约束控制的对象暂不支持直接移动');
    if (!Array.isArray(location) || location.length !== 3) throw Error('位置需要三个坐标');
    const previous = item.numbers('loc');
    location.forEach((value, index) => setFloat(item, 'loc', index, value));
    return { previous, current: item.numbers('loc') };
}

/** 按路径、分量和原始帧号唯一匹配关键帧，保护其他动作和采样曲线。 */
function findKey(file, { action, path, index, frame }) {
    const owner = localId(file, 'AC', action);
    const curves = actionCurves(owner).filter(c => c.text('rna_path') === path && c.number('array_index') === index);
    if (curves.length !== 1) throw Error('曲线不存在或有多个动作槽使用同一路径');
    const curve = curves[0];
    if (curve.pointer('driver') || curve.struct('modifiers')?.pointer('first') || curve.pointer('fpt')) {
        throw Error('只支持动作自身的普通贝塞尔关键帧');
    }
    const matches = curveKeys(curve).filter(k => k.number('vec', 3) === Math.fround(frame));
    if (!Number.isFinite(frame) || matches.length !== 1) throw Error('关键帧不存在或帧号不唯一');
    return matches[0];
}

/** 平移关键点及两个控制柄。保持帧号和两侧切线方向不变。 */
function adjustKey(file, edit) {
    const key = findKey(file, edit);
    const previous = key.number('vec', centerY);
    for (const i of keyYs) {
        const value = i === centerY ? edit.value : key.number('vec', i) + (edit.value - previous);
        setFloat(key, 'vec', i, value);
    }
    return { previous, current: key.number('vec', centerY) };
}

/** 计算未压缩工程的内容摘要，用于限定撤销范围。 */
function digest(data) {
    return createHash('sha256').update(data).digest('hex');
}

/** 仅允许撤销本工具刚生成的动作副本，其他数据有变化时拒绝移除。 */
function undoDuplicate(file, edit) {
    if (digest(file.bytes) !== edit.after) throw Error('工程已改变，不能撤销动作复制');
    const action = localId(file, 'AC', edit.name);
    const last = ownedBlocks(action).at(-1);
    const data = Buffer.concat([
        file.bytes.subarray(0, action.offset - blockHeader),
        file.bytes.subarray(last.offset + last.size),
    ]);
    if (digest(data) !== edit.before) throw Error('动作副本与撤销记录不匹配');
    return { data };
}

/** 在私有缓冲区逐项处理修改，动作复制保留源动作的所有关键帧与事件。 */
function applyEdits(file, edits) {
    const changes = [];
    for (const edit of edits) {
        if (edit.op === 'move') changes.push({ ...edit, ...moveObject(file, edit) });
        if (edit.op === 'key') changes.push({ ...edit, ...adjustKey(file, edit) });
        if (edit.op === 'removeCopy') return { ...undoDuplicate(file, edit), changes: [edit] };
        if (edit.op !== 'duplicate') continue;

        const { copy, start } = duplicateAction(file, edit.action, edit.name);
        if (file.bytes.length + copy.length > maxBytes) throw Error('新增动作后超过文件大小上限');
        const data = Buffer.concat([file.bytes.subarray(0, start), copy, file.bytes.subarray(start)]);
        const undo = { op: 'removeCopy', name: edit.name, before: digest(file.bytes), after: digest(data) };
        return { data, changes: [...changes, edit], undo };
    }
    return { data: file.bytes, changes };
}

/** 对照新旧动作的事件与全部曲线，避免文件能打开但手指数据丢失。 */
function verifyDuplicate(file, edit) {
    const original = inspectAction(file, edit.action);
    const copy = inspectAction(file, edit.name);
    if (!isDeepStrictEqual({ ...original, name: edit.name }, copy)) throw Error('复制后的动作数据不一致');
}

/** 重新读取磁盘临时文件。只有完整字节和结构核对通过才能发布。 */
async function verifyFile(path, result) {
    const saved = await parseBlend(await readFile(path));
    if (!saved.bytes.equals(result.data)) throw Error('写入内容与预期不一致');
    const last = result.changes.at(-1);
    if (last?.op === 'duplicate') verifyDuplicate(saved, last);
}

/** 新建工作副本，绝不覆盖已有路径。取消或校验失败时只清理本次临时文件。 */
export async function saveBlendCopy(source, destination, edits = [], { signal } = {}) {
    validateEdits(edits);
    if (extname(destination).toLowerCase() !== '.blend') throw Error('输出必须为 .blend 文件');
    signal?.throwIfAborted();
    const input = await readSource(source);
    const file = await parseBlend(input);
    const result = applyEdits(file, edits);
    const temporary = join(dirname(destination), '.' + randomUUID() + '.tmp');
    const handle = await open(temporary, 'wx');
    try {
        try {
            // 无修改时逐字节保留压缩文件。修改后使用原生未压缩格式。
            await handle.writeFile(edits.length ? result.data : input, { signal });
            await handle.sync();
        } finally {
            await handle.close();
        }
        await verifyFile(temporary, result);
        signal?.throwIfAborted();
        await link(temporary, destination);
    } finally {
        await unlink(temporary);
    }
    return {
        src: resolve(source), destination: resolve(destination), version: file.version,
        changes: result.changes, undo: result.undo,
    };
}
