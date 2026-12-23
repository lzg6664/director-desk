import { build } from 'esbuild';
import fs from 'node:fs/promises';
import './build-builtin-skill.mjs';
await fs.mkdir('skills/director-desk/scripts', { recursive: true });

// 离线工具只依赖 Node.js，使用者无需携带源码目录或另装依赖。
const options = {
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    charset: 'utf8', minify: true, sourcemap: false,
};
await build({
    ...options,
    entryPoints: ['scripts/offline-project-entry.ts'],
    outfile: 'skills/director-desk/scripts/project-tool.mjs',
});

// 解析器自带一份修改过的 fzstd，两份许可均随脚本保留。
const licenses = await Promise.all(['LICENSE', 'dist/vendor/fzstd/LICENSE'].map(
    file => fs.readFile('node_modules/@arcue/blend/' + file, 'utf8'),
));
await build({
    ...options,
    entryPoints: ['desktop/blend-native/cli.mjs'],
    outfile: 'skills/director-desk/scripts/blend-tool.mjs',
    banner: { js: ['/*!', ...licenses.map(text => text.trim().replaceAll('\r\n', '\n')), '*/'].join('\n') },
});
console.log('已生成 .director 和 .blend 离线工具。');
