import { readFile } from 'node:fs/promises';
import { inspectAction, inventory, parseBlend, readSource } from './reader.mjs';
import { saveBlendCopy } from './work-copy.mjs';

// 第一阶段验证入口，和桌面端共用同一套文件操作。
const usage = [
    'npm run blend -- inspect <原件.blend> [动作名称]',
    'npm run blend -- copy <原件.blend> <新副本.blend> [编辑清单.json]',
].join('\n');

/** 根据命令读取目录、查看动作或创建工作副本。 */
async function run(args) {
    const [command, source, target, plan] = args;
    if (command === 'inspect' && source && args.length <= 3) {
        const file = await parseBlend(await readSource(source));
        return target ? inspectAction(file, target) : inventory(file);
    }
    if (command === 'copy' && target && args.length <= 4) {
        const edits = plan ? JSON.parse((await readFile(plan, 'utf8')).replace(/^\uFEFF/, '')) : [];
        return saveBlendCopy(source, target, edits);
    }
    throw Error(usage);
}

try {
    console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
