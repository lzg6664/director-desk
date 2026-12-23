import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { inspectAction, inventory, parseBlend, readSource } from './reader.mjs';
import { saveBlendCopy } from './work-copy.mjs';

// 源码和独立技能共享入口，帮助文字跟随实际脚本名称。
const commandName = 'node ' + basename(process.argv[1]);
const usage = [
    commandName + ' inspect <原件.blend> [动作名称]',
    commandName + ' copy <原件.blend> <新副本.blend> [编辑清单.json]',
].join('\n');

/** 根据命令读取目录、查看动作或创建工作副本。 */
async function run(args) {
    const [command, source, target, plan] = args;
    if (command === '--help') return usage;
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
    const result = await run(process.argv.slice(2));
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
