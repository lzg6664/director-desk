// Explicit public skill payload; never discover files by scanning a user's skills directory.
const referenceFiles = [
    'references/online-workflow.md',
    'references/operations.md',
    'references/director-craft.md',
    'references/prompt-writing.md',
    'references/camera.md',
    'references/media.md',
    'references/physics.md',
    'references/editing.md',
    'references/files.md',
    'references/extensions.md',
    'references/project-format.md',
];
// 桌面端和可分享技能使用同一份离线脚本清单。
const publicFiles = [
    'SKILL.md', 'LICENSE', 'version.json', ...referenceFiles,
    'scripts/project-tool.mjs', 'scripts/blend-tool.mjs', 'assets/minimal.director',
];

module.exports = { referenceFiles, publicFiles };
