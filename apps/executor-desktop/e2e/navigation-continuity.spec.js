// Real Electron navigation: isolated first-run profile, actual renderer and preload.
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const entry = resolve(__dirname, '../dist/main/index.js');
const electronBin = require('electron');
const visibleMode = (page, mode) => page.locator(`[data-testid="mode-switch-${mode}"]:visible`);
const settings = (page) => page.locator('#executor-sidebar #config-tab');
const back = (page) => page.getByTestId('settings-back-to-workbench');

async function resizeMain(app, width) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((item) => !item.webContents.getURL().endsWith('#wizard'));
    win?.setSize(size, 800);
  }, width);
}

test('main modes, executor tabs and settings preserve focus and return context', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(realpathSync(tmpdir()), 'acf-navigation-'));
  let app;
  try {
    app = await electron.launch({
      executablePath: electronBin,
      args: ['--no-sandbox', '--lang=zh-CN', entry],
      env: {
        ...process.env, ELECTRON_USER_DATA_DIR: profile, ACF_FORCE_WIZARD: '0',
        LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8',
      },
    });
    let page = await app.firstWindow();
    await expect(page).toHaveURL(/#(?:wizard|workbench)$/, { timeout: 20_000 });
    if (page.url().endsWith('#wizard')) {
      const config = await page.evaluate(() => window.electronAPI.getConfig());
      const mainWindow = app.waitForEvent('window', { timeout: 30_000 });
      await page.evaluate((cfg) => {
        void window.electronAPI.saveAndCloseWizard({
          ...cfg, autoStart: false, autoStartExecutor: false,
        });
      }, config);
      page = await mainWindow;
    }
    await expect(page).toHaveURL(/#workbench$/, { timeout: 20_000 });
    await resizeMain(app, 1280);

    await expect(page.locator('#workbench-panel')).toHaveAccessibleName(/^(工作台|Workbench)$/);
    await visibleMode(page, 'employee').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#employee-panel')).toHaveAccessibleName(/^(数字员工|Employees)$/);
    await expect(visibleMode(page, 'employee')).toBeFocused();
    await expect(visibleMode(page, 'employee')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(visibleMode(page, 'executor')).toBeFocused();
    await expect(page.locator('#status-tab')).toHaveAttribute('aria-selected', 'true');

    const metrics = page.locator('#executor-sidebar').getByTestId('executor-metrics');
    await expect(metrics).toHaveRole('group');
    await expect(metrics).not.toHaveAttribute('tabindex');
    await page.locator('#logs-tab').click();
    await expect(metrics).toHaveRole('button');
    await metrics.click();
    await expect(page.locator('#status-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(metrics).toHaveRole('group');

    await page.locator('#status-tab').focus();
    await page.keyboard.press('End');
    await expect(page.locator('#console-tab')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(settings(page)).toBeFocused();
    await expect(settings(page)).toHaveRole('button');
    await page.keyboard.press('Enter');
    await expect(page.locator('#config-panel')).toBeFocused();
    await expect(back(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(back(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#console-tab')).toBeFocused();

    await page.locator('#history-tab').click();
    await settings(page).click();
    await expect(back(page)).toHaveAccessibleName(/^(返回上一页|Back to previous page)$/);
    await back(page).click();
    await expect(page.locator('#history-panel')).toBeVisible();
    await expect(page.locator('#history-tab')).toHaveAttribute('aria-selected', 'true');

    await visibleMode(page, 'employee').click();
    await resizeMain(app, 900);
    const cycleToExecutor = visibleMode(page, 'executor');
    await expect(page.locator('[data-testid="mode-switch"][data-compact="true"]')).toBeVisible();
    await cycleToExecutor.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#status-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(visibleMode(page, 'workbench')).toBeFocused();

    // A full renderer reload on #config has no remembered in-window source.
    await settings(page).click();
    await expect(page).toHaveURL(/#config$/);
    await page.reload();
    await expect(back(page)).toHaveAccessibleName(/^(返回工作台|Back to workbench)$/);
    await back(page).click();
    await expect(page.locator('#workbench-panel')).toBeVisible();
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  }
});
