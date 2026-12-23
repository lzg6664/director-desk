import { open } from 'node:fs/promises';
import { extname } from 'node:path';

// 0.1.0 的公开场景接口会舍弃原始块。把对底层模块的依赖限制在这个文件内。
const entry = import.meta.resolve('@arcue/blend');
const { readBlendFile } = await import(new URL('./blend/file.js', entry));
const { decompressBlend } = await import(new URL('./blend/decompress.js', entry));
const { idName, datablocks } = await import(new URL('./blend/ids.js', entry));

// 与现有桌面文件入口采用同样的单文件上限，解压前后分别检查。
export const maxBytes = 512 * 1024 * 1024;
const header = /^BLENDER17-01v050[23]$/;
const headerLength = 17;
export const blockHeader = 32;
const endBlock = Buffer.alloc(blockHeader);
endBlock.write('ENDB');

/** 读取单个普通工程文件。先取得句柄，避免检查与读取指向不同文件。 */
export async function readSource(path) {
    if (extname(path).toLowerCase() !== '.blend') throw Error('请选择 .blend 工程');
    const handle = await open(path, 'r');
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > maxBytes) throw Error('需要不超过 512 MiB 的普通文件');
        return await handle.readFile();
    } finally {
        await handle.close();
    }
}

/** 解析原生数据块和随文件保存的字段布局。禁止把截断的文件当作可写工程。 */
export async function parseBlend(source) {
    if (source.length > maxBytes) throw Error('工程超过大小限制');
    const decoded = await decompressBlend(source, maxBytes);
    const bytes = Buffer.from(decoded.buffer, decoded.byteOffset, decoded.byteLength);
    if (!header.test(bytes.toString('latin1', 0, headerLength))) {
        throw Error('仅支持 Blender 5.2 和 5.3 的 64 位小端原生工程');
    }

    const file = readBlendFile(bytes);
    const last = file.blockAt(file.blockCount - 1);
    const end = last.offset + last.size;
    if (!bytes.subarray(end).equals(endBlock) || file.blocksWithCode('DNA1').length !== 1
        || file.blocksWithCode('GLOB').length !== 1) {
        throw Error('工程结束块或结构定义不完整');
    }
    return file;
}

/** 按原生名称定位唯一对象。外部链接和库覆盖仅允许查看。 */
export function localId(file, code, name) {
    const matches = datablocks(file, code).filter(item => idName(item) === name);
    if (!name || matches.length !== 1) throw Error('找不到唯一的数据块：' + name);
    const item = matches[0];
    const id = item.struct('id');
    if (!id || id.pointer('lib') || id.pointer('override_library')) throw Error('链接或覆盖数据不可写');
    if (item.typeName !== ({ OB: 'Object', AC: 'bAction' })[code]) throw Error('数据块类型不匹配');
    return item;
}

/** 列出数据块拥有的子块。不同动作内的旧地址可能重复，必须按归属解析。 */
export function ownedBlocks(item) {
    const result = [item.block];
    for (let i = item.block.index + 1; i < item.file.blockCount; i++) {
        const block = item.file.blockAt(i);
        if (block.owner !== item.block.index) break;
        result.push(block);
    }
    return result;
}

/** 获取动作内部的曲线，保留路径和分量以区分同一关节的不同轴。 */
export function actionCurves(action) {
    return ownedBlocks(action).filter(block => block.struct?.type === 'FCurve')
        .map(block => action.file.first(block));
}

/** 拒绝跨动作引用和不完整的控制点数组，避免误读其他资产。 */
export function curveKeys(curve) {
    const keys = curve.target('bezt');
    if (!keys && !curve.pointer('bezt')) return [];
    if (keys?.owner !== curve.block.owner || keys.struct?.type !== 'BezTriple'
        || keys.count !== curve.number('totvert') || keys.count * keys.struct.size !== keys.size) {
        throw Error('关键帧数组与所属动作不匹配');
    }
    return curve.file.elements(keys);
}

/** 判断物体位置是否由动画或约束控制。这里读取的是局部坐标。 */
export function canMove(item) {
    const id = item.struct('id');
    return item.typeName === 'Object' && !!id && !id.pointer('lib') && !id.pointer('override_library')
        && !item.pointer('adt') && !item.struct('constraints')?.pointer('first');
}

/** 提供对象和动作目录。只列原始数据，不推算约束后的画面。 */
export function inventory(file) {
    return {
        version: '5.' + file.version % 100,
        blocks: file.blockCount,
        objects: datablocks(file, 'OB').map(item => ({
            name: idName(item), location: item.numbers('loc'), movable: canMove(item),
        })),
        actions: datablocks(file, 'AC').map(idName),
        cameras: datablocks(file, 'CA').map(idName),
        armatures: datablocks(file, 'AR').map(idName),
    };
}

/** 读取动作里的事件和关键帧，供手势定位与写回核对使用。 */
export function inspectAction(file, name) {
    const action = localId(file, 'AC', name);
    return {
        name,
        markers: action.list('markers').map(m => ({ name: m.string('name'), frame: m.number('frame') })),
        curves: actionCurves(action).map(c => ({
            path: c.text('rna_path'), index: c.number('array_index'),
            keys: curveKeys(c).map(k => [k.number('vec', 3), k.number('vec', 4)]),
        })),
    };
}
