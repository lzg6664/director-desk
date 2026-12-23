import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';

/** 在 Mac 构建机上启动 DMG 内的应用，确认场景和时间轴能完成初始化。 */
async function verifyMacApp(executablePath) {
    assert.equal(process.platform, 'darwin');
    assert.equal(process.arch, 'arm64');
    assert.ok(executablePath, '缺少待检查的应用路径');
    const app = await electron.launch({ executablePath, timeout: 60_000 });
    try {
        const page = await app.firstWindow({ timeout: 60_000 });
        await page.locator('#timeline-content .track-lane').first().waitFor({ timeout: 60_000 });
        await page.locator('#stage-canvas').waitFor({ state: 'visible' });
        assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
        assert.equal(await page.evaluate(() => Boolean(window.directorDesktop)), true);
        console.log('已从 DMG 启动桌面版并确认舞台、时间轴和桌面接口可用。');
    } finally {
        await app.close();
    }
}

await verifyMacApp(process.argv[2]);
