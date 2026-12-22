'use strict';

/**
 * R30 真 Electron e2e 共享夹具。
 *
 * 与 round29-fixtures 同款「主进程 IPC 边界 stub」思路，但由 round30-stub.js 驱动，
 * 支持 R30 关键路径需要的可控失败：目录懒加载失败预算、截断元信息、隐藏项、
 * git status 失败预算、export-text 返回队列、config:save 失败预算。
 *
 * 只写本进程临时目录（隔离 userData + spec JSON），不触碰开发者真实配置。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { expect, _electron: electron } = require('@playwright/test');

const { NOW, DEFAULT_WORKSPACE, PROVIDER, makeSession } = require('./round29-fixtures');

const ELECTRON_BIN = require('electron');
const STUB_ENTRY = path.join(__dirname, 'round30-stub.js');

/** R30 会话默认带一个稳定 workspaceRoot（stub 的目录/文件都不碰真盘）。 */
function makeRound30Session(overrides = {}) {
  return makeSession({
    title: 'R30 e2e 会话',
    goal: '验证 R30 桌面路径',
    ...overrides,
  });
}

function writeSpec(spec) {
  const file = path.join(
    os.tmpdir(),
    `acf-r30-spec-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
  fs.writeFileSync(file, JSON.stringify(spec), 'utf8');
  return file;
}

async function waitForMainPage(app, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (await page.locator('.app').count()) return page;
      } catch {
        /* 窗口正在导航 */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('未找到主窗口 .app');
}

async function openWorkbench(app, size = { width: 1440, height: 900 }) {
  const first = await app.firstWindow();
  await first.waitForLoadState('domcontentloaded');
  const skip = first.locator('[data-testid="wizard-skip-local"]');
  if (await skip.count()) await skip.click();
  const win = await waitForMainPage(app);
  await app.evaluate(({ BrowserWindow }, nextSize) => {
    BrowserWindow.getAllWindows()[0]?.setSize(nextSize.width, nextSize.height);
  }, size);
  const panel = win.locator('#workbench-panel');
  if (!(await panel.isVisible().catch(() => false))) {
    await win.locator('[data-testid="mode-switch-workbench"]').click();
  }
  await expect(panel).toBeVisible({ timeout: 15000 });
  return { win, panel };
}

async function closeElectronApp(app) {
  let timer = null;
  try {
    const closed = await Promise.race([
      app.close().then(() => true).catch(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 10000); }),
    ]);
    if (closed === false) {
      try { app.process()?.kill('SIGKILL'); } catch { /* 已退出 */ }
    }
  } catch {
    /* 关闭失败不覆盖用例结论 */
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function launchRound30(spec = {}, options = {}) {
  const size = options.size || { width: 1440, height: 900 };
  const specPath = writeSpec(spec);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r30-'));
  const env = {
    ...process.env,
    LANG: 'zh_CN.UTF-8',
    LC_ALL: 'zh_CN.UTF-8',
    ELECTRON_USER_DATA_DIR: userData,
    ACF_R30_SPEC: specPath,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', STUB_ENTRY],
    env,
  });
  const cleanup = async () => {
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(specPath, { force: true }); } catch { /* ignore */ }
  };
  try {
    const opened = await openWorkbench(app, size);
    return {
      ...opened,
      app,
      userData,
      specPath,
      async close() {
        await closeElectronApp(app);
        await cleanup();
      },
    };
  } catch (error) {
    await closeElectronApp(app);
    await cleanup();
    throw error;
  }
}

async function readRec(app) {
  return app.evaluate(() => globalThis.__r30);
}

async function waitForRecLen(app, key, count, timeout = 8000) {
  await expect.poll(async () => {
    const rec = await readRec(app);
    return rec && Array.isArray(rec[key]) ? rec[key].length : -1;
  }, { timeout }).toBe(count);
  return (await readRec(app))[key];
}

/** 打开 Inspector 的「文件」tab（工作台必须已有选中会话）。 */
async function openInspectorFiles(ctx) {
  const { panel } = ctx;
  await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
  await panel.locator('[data-testid="wb-inspector-toggle"]').click();
  const inspector = panel.locator('[data-testid="wb-inspector"]');
  await expect(inspector).toBeVisible({ timeout: 10000 });
  await inspector.locator('[data-testid="wb-inspector-tab-files"]').click();
  await expect(panel.locator('[data-testid="inspector-files-view-tree"]')).toBeVisible({ timeout: 10000 });
  return inspector;
}

/** 打开设置 tab（#config-tab → #config-panel）并等待首屏配置加载完成。 */
async function openSettingsTab(ctx) {
  const { win } = ctx;
  await win.locator('#config-tab').click();
  await expect(win.locator('#config-tab')).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });
  const panel = win.locator('#config-panel');
  await expect(panel).toBeVisible({ timeout: 10000 });
  await expect(panel.locator('[data-testid="settings-back-to-workbench"]')).toBeVisible({ timeout: 10000 });
  return panel;
}

module.exports = {
  ELECTRON_BIN,
  STUB_ENTRY,
  NOW,
  DEFAULT_WORKSPACE,
  PROVIDER,
  makeSession,
  makeRound30Session,
  launchRound30,
  readRec,
  waitForRecLen,
  openInspectorFiles,
  openSettingsTab,
};
