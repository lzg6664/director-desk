import { randomBytes } from 'node:crypto';
import { actionCurves, blockHeader, localId, ownedBlocks } from './reader.mjs';

// Blender 5.x 目前仅接受 64 位小端大块头。字段偏移均从该文件的 SDNA 读取。
const addressOffset = 8;
const keepUnused = 1 << 9;
const transient = new Set(['AssetMetaData.local_type_info', 'IDPropertyData.children_map']);
const supported = new Set([
    'bAction', 'ActionLayer', 'ActionSlot', 'ActionStrip', 'ActionStripKeyframeData',
    'ActionChannelBag', 'bActionGroup', 'FCurve', 'BezTriple', 'TimeMarker',
    'AssetMetaData', 'AssetTag', 'IDProperty', 'PreviewImage',
]);

/** 为副本的每个块分配新的地址，避免修改副本时影响原动作。 */
function newAddresses(file, blocks) {
    const addresses = new Map();
    let next = randomBytes(8).readBigUInt64LE() & 0x7ffffffff0000000n;
    for (const block of blocks) {
        if (!block.address || addresses.has(block.address)) throw Error('动作块地址缺失或重复');
        do { next += 16n; } while (file.block(next));
        addresses.set(block.address, next);
    }
    return addresses;
}

/** 只重写已知指针，尤其不能把图片或曲线中的数字误当成地址。 */
function remapPointer(ctx, item, field, index) {
    const old = item.pointer(field.name, index);
    if (!old) return;
    const key = item.typeName + '.' + field.name;
    const offset = item.offset + field.offset + index * ctx.width - ctx.start;
    if (transient.has(key)) {
        ctx.copy.writeBigUInt64LE(0n, offset);
        return;
    }

    const address = ctx.addresses.get(old);
    if (!address) throw Error('动作含外部引用，无法独立复制：' + key);
    ctx.copy.writeBigUInt64LE(address, offset);
    if (field.pointerDepth === 2) remapArray(ctx, item, field, old);
    if (field.pointerDepth > 2) throw Error('动作包含不支持的多级引用');
}

/** 将曲线、分组、动作槽等指针数组逐一指向新块。 */
function remapArray(ctx, item, field, old) {
    const block = item.resolve(old);
    const count = item.number(field.name + '_num');
    if (!block || block.struct || block.size !== count * ctx.width) throw Error('动作数组长度异常');
    for (let i = 0; i < count; i++) {
        const pos = block.offset + i * ctx.width;
        const ref = item.file.pointerAt(pos);
        const target = item.resolve(ref);
        if (!ctx.addresses.has(ref) || target?.struct?.type !== field.type) {
            throw Error('动作数组引用无效：' + field.name);
        }
        ctx.copy.writeBigUInt64LE(ctx.addresses.get(ref), pos - ctx.start);
    }
}

/** 递归处理内嵌结构。只允许简单属性，拒绝未识别的指针容器。 */
function remapStruct(ctx, item, depth = 0) {
    if (depth > 8) throw Error('动作内部结构异常');
    if (item.typeName === 'IDProperty' && ![0, 1, 2, 6, 8, 10].includes(item.number('type'))) {
        throw Error('暂不支持复制包含复杂自定义属性的动作');
    }
    for (const field of item.type.fields) {
        if (!field.pointerDepth && !item.file.sdna.struct(field.type)) continue;
        for (let i = 0; i < field.count; i++) {
            if (field.pointerDepth) remapPointer(ctx, item, field, i);
            else remapStruct(ctx, item.struct(field.name, i), depth + 1);
        }
    }
}

/** 复制动作自有的数据区。未知结构保持在原件内，不猜测其布局。 */
function cloneBlocks(action, blocks) {
    const file = action.file;
    const start = action.offset - blockHeader;
    const last = blocks.at(-1);
    const end = last.offset + last.size;
    const copy = Buffer.from(file.bytes.subarray(start, end));
    const addresses = newAddresses(file, blocks);
    const ctx = { copy, addresses, start, width: file.pointerSize };
    for (const block of blocks) {
        const pos = block.offset - blockHeader - start;
        copy.writeBigUInt64LE(addresses.get(block.address), pos + addressOffset);
        if (!block.struct) continue;
        if (!supported.has(block.struct.type) || block.size !== block.count * block.struct.size) {
            throw Error('暂不支持复制此动作结构：' + block.struct.type);
        }
        if (block.struct.type === 'BezTriple') continue;
        for (const item of file.elements(block)) remapStruct(ctx, item);
    }
    return { copy, start, end };
}

/** 创建可单独选择的动作资产，不更改人物正在播放的动作。 */
export function duplicateAction(file, source, name) {
    const action = localId(file, 'AC', source);
    const id = action.struct('id');
    const field = id.field('name');
    if (typeof name !== 'string' || !name.trim() || name.includes('\0')
        || Buffer.byteLength(name) + 3 > field.size) throw Error('新动作名称无效或过长');
    if (file.blocksWithCode('AC').some(b => file.first(b)?.struct('id')?.string('name') === 'AC' + name)) {
        throw Error('新动作名称已被占用');
    }
    if (!actionCurves(action).length) throw Error('原动作没有可复制的曲线');
    const { copy, start, end } = cloneBlocks(action, ownedBlocks(action));
    const base = id.offset - start;
    const at = base + field.offset;
    copy.fill(0, at, at + field.size);
    copy.write('AC' + name, at);
    copy.writeUInt16LE(id.number('flag') | keepUnused, base + id.field('flag').offset);
    copy.writeInt32LE(1, base + id.field('us').offset);
    copy.writeInt32LE(0, base + id.field('session_uid').offset);
    const hash = id.field('deep_hash');
    if (hash) copy.fill(0, base + hash.offset, base + hash.offset + hash.size);
    return { copy, start: end };
}
