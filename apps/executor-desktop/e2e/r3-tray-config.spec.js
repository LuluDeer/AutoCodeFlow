// FR-09 回归（真机托盘）：通过配置页保存 adminApiUrl（configured 仍为 false）
// 的用户，点托盘「打开配置」必须直接开配置页，而不是重复弹 5 步向导。
//
// 三场景：
//   a. 全新 userData（地址空 / configured=false）→ 托盘「打开配置」仍进向导；
//   b. 新 userData 经配置页同款 saveConfig 保存 adminApiUrl（configured 仍 false）
//      → 托盘「打开配置」进配置页（.cfg-nav 可见、向导窗不存在）；
//   c. ACF_FORCE_WIZARD=1 → 仍进向导（forceWizard 优先）。
//
// 探针沿用 n10-desktop.spec.js 已勘察方案：app.evaluate 在主进程给
// Tray.prototype.setContextMenu 挂钩，保留**真实 Menu 对象**在 globalThis，
// 由既有 setAutoLaunch IPC 触发 rebuildMenu 后读回并触发菜单项 click()。
// 不打任何测试后门；无托盘宿主的无头 Linux 降级 skip。
//
// 运行（需先 npm run build:main && npm run build:renderer，且进 /tmp/acf-ui-r1/build.lock）：
//   npx playwright test e2e/r3-tray-*.spec.js --config=e2e/playwright.config.js
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const RESULTS_DIR = path.join(__dirname, '..', 'test-results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function launchApp(extraEnv = {}) {
  return electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--lang=zh-CN', APP_ENTRY],
    env: {
      ...process.env,
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8',
      // 默认关闭：场景 c 显式覆盖为 '1'。避免继承 shell 里的旧开关污染 a/b。
      ACF_FORCE_WIZARD: '0',
      ...extraEnv,
    },
  });
}

async function installTrayProbe(app) {
  return app.evaluate(({ Tray }) => {
    const g = globalThis;
    g.__r3Tray = { menus: 0, menu: null };
    const orig = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) {
      g.__r3Tray.menus += 1;
      // 保留原生 Menu：跨 evaluate 仍可读 .items[].click()（Playwright 只序列化返回值）。
      g.__r3Tray.menu = menu;
      return orig.call(this, menu);
    };
    return 'installed';
  });
}

async function captureLiveMenu(app, win) {
  // 既有业务路径触发 rebuildMenu：DEV 模式下 setAutoLaunch 写入被拒但菜单照常重建。
  await win.evaluate(() => window.electronAPI.setAutoLaunch(false));
  for (let i = 0; i < 60; i += 1) {
    if (await app.evaluate(() => !!(globalThis.__r3Tray && globalThis.__r3Tray.menu))) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function clickTrayOpenConfig(app) {
  return app.evaluate(() => {
    const probe = globalThis.__r3Tray;
    const items = probe && probe.menu ? probe.menu.items || [] : [];
    let item = items.find((it) => it.label === '打开配置...');
    if (!item) item = items.find((it) => typeof it.label === 'string' && /配置|config|settings/i.test(it.label));
    if (!item || typeof item.click !== 'function') return { ok: false, labels: items.map((it) => it.label) };
    item.click();
    return { ok: true, label: item.label };
  });
}

async function windowSnapshot(app) {
  const out = [];
  for (const w of app.windows()) {
    let url = '';
    try { url = await w.url(); } catch { /* 窗口可能在关闭 */ }
    out.push({ url, wizard: /#wizard\b/i.test(url) });
  }
  return out;
}

function dump(name, data) {
  fs.writeFileSync(path.join(RESULTS_DIR, `r3-tray-${name}.json`), JSON.stringify(data, null, 2), 'utf-8');
}

async function screenshotWizard(app, name) {
  for (const w of app.windows()) {
    let url = '';
    try { url = await w.url(); } catch { /* ignore */ }
    if (/#wizard\b/i.test(url)) {
      await w.screenshot({ path: path.join(RESULTS_DIR, `r3-tray-${name}.png`) });
      return true;
    }
  }
  return false;
}

async function waitForWizardWindow(app, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await windowSnapshot(app);
    if (snap.some((w) => w.wizard)) return snap;
    await new Promise((r) => setTimeout(r, 100));
  }
  return windowSnapshot(app);
}

async function waitForConfigVisible(app, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const wins = app.windows();
    for (const w of wins) {
      try {
        if (await w.locator('.cfg-nav').isVisible()) {
          return { windows: await windowSnapshot(app), visible: true };
        }
      } catch { /* 页面导航中 */ }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { windows: await windowSnapshot(app), visible: false };
}

test.describe('FR-09 真机托盘「打开配置」', () => {
  test.setTimeout(120_000);

  test('a. 全新 userData（地址空 / configured=false）→ 托盘「打开配置」仍进向导', async () => {
    const userData = tmpDir('acf-r3-tray-a-');
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');

      await installTrayProbe(app);
      if (!(await captureLiveMenu(app, win))) {
        test.skip(true, '托盘子系统在当前无头环境不可观测（Tray 未创建），硬断言在有托盘环境执行');
        return;
      }
      const before = await win.evaluate(() => window.electronAPI.getConfig());
      expect(before.configured, '前提：全新 userData configured=false').toBe(false);
      expect(before.adminApiUrl, '前提：全新 userData adminApiUrl 为空').toBe('');

      const clicked = await clickTrayOpenConfig(app);
      expect(clicked.ok, `未捕获托盘「打开配置」菜单项：${JSON.stringify(clicked)}`).toBe(true);
      const snap = await waitForWizardWindow(app);
      dump('a-fresh', { before: { configured: before.configured, adminApiUrl: before.adminApiUrl }, clicked, snap });
      await screenshotWizard(app, 'a-fresh');

      expect(snap.some((w) => w.wizard), `应进向导，实际窗口：${JSON.stringify(snap)}`).toBe(true);
    } finally {
      try { if (app && app.process()) await app.close(); } catch { /* 已 close */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('b. 配置页保存了 adminApiUrl（configured 仍 false）→ 托盘「打开配置」直接开配置页', async () => {
    const userData = tmpDir('acf-r3-tray-b-');
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');

      // 配置页同款落盘路径（ConfigPage 的 saveConfig bridge）：只写 adminApiUrl，
      // 不碰 configured——向导完成置位点保持主进程独占（安全不变量）。
      const cfg = await win.evaluate(() => window.electronAPI.getConfig());
      const saved = await win.evaluate(
        (config) => window.electronAPI.saveConfig({ ...config, adminApiUrl: 'http://127.0.0.1:18080' }),
        cfg,
      );
      expect(saved.ok, `保存 adminApiUrl 失败：${JSON.stringify(saved)}`).toBe(true);
      const after = await win.evaluate(() => window.electronAPI.getConfig());
      expect(after.adminApiUrl, '前提：配置页已保存 adminApiUrl').toBe('http://127.0.0.1:18080');
      expect(after.configured, '前提：configured 仍为 false（安全不变量未被渲染层写）').toBe(false);

      await installTrayProbe(app);
      if (!(await captureLiveMenu(app, win))) {
        test.skip(true, '托盘子系统在当前无头环境不可观测（Tray 未创建），硬断言在有托盘环境执行');
        return;
      }
      const clicked = await clickTrayOpenConfig(app);
      expect(clicked.ok, `未捕获托盘「打开配置」菜单项：${JSON.stringify(clicked)}`).toBe(true);

      const outcome = await waitForConfigVisible(app);
      dump('b-configured', {
        after: { configured: after.configured, adminApiUrl: after.adminApiUrl },
        clicked,
        outcome,
      });
      await win.screenshot({ path: path.join(RESULTS_DIR, 'r3-tray-b-config-page.png') }).catch(() => undefined);

      // 修复前必红：旧判据只看 configured（false）→ openWizard() → 出现 #wizard 窗。
      expect(
        outcome.windows.some((w) => w.wizard),
        'FR-09 回归：配置页已连接（adminApiUrl 非空、configured=false）时不得再弹向导窗',
      ).toBe(false);
      expect(
        outcome.visible,
        `FR-09 回归：托盘「打开配置」应直接开配置页（.cfg-nav 可见），实际窗口：${JSON.stringify(outcome.windows)}`,
      ).toBe(true);
    } finally {
      try { if (app && app.process()) await app.close(); } catch { /* 已 close */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('c. ACF_FORCE_WIZARD=1 → 托盘「打开配置」仍进向导', async () => {
    const userData = tmpDir('acf-r3-tray-c-');
    const app = await launchApp({
      ELECTRON_USER_DATA_DIR: userData,
      ACF_FORCE_WIZARD: '1',
    });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.wizard').first()).toBeVisible({ timeout: 15000 });

      await installTrayProbe(app);
      if (!(await captureLiveMenu(app, win))) {
        test.skip(true, '托盘子系统在当前无头环境不可观测（Tray 未创建），硬断言在有托盘环境执行');
        return;
      }
      const clicked = await clickTrayOpenConfig(app);
      expect(clicked.ok, `未捕获托盘「打开配置」菜单项：${JSON.stringify(clicked)}`).toBe(true);
      const snap = await waitForWizardWindow(app);
      dump('c-force-wizard', { clicked, snap });
      await screenshotWizard(app, 'c-force-wizard');

      expect(snap.some((w) => w.wizard), `forceWizard 必须仍进向导，实际窗口：${JSON.stringify(snap)}`).toBe(true);
    } finally {
      try { if (app && app.process()) await app.close(); } catch { /* 已 close */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
