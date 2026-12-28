// Round 22 · 桌面端第二轮真机审计（task-91）两个修复的真 Electron 断言。
//
// ① 关窗进托盘后从托盘重开主窗：修复前 preload 的 theme 首帧 sendSync 被
//    sender 闸拒绝时未写 event.returnValue → 渲染进程永久阻塞（窗口 loading、
//    URL 为空、白屏）；修复后必须加载完成，并且「查看状态...」要落到状态页
//    （旧实现只 focus，历史页点托盘查看状态后仍停在历史）。
// ② <1400px 历史详情抽屉：修复前无 dialog 语义、Tab 从末项逃到背景 tab 条；
//    修复后 role=dialog/aria-modal=true，首尾循环且 body 焦点可回收。
//
// 运行：cd apps/executor-desktop && npm run test:e2e
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { switchToTab, expectStatusPage } = require('./ia-navigation');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function launchApp(extraEnv = {}) {
  return electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--lang=zh-CN', APP_ENTRY],
    env: {
      ...process.env,
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8',
      ACF_FORCE_WIZARD: '1',
      ELECTRON_RUN_AS_NODE: undefined, // R10：否则 Electron 退化成 Node，launch 直接失败
      ...extraEnv,
    },
  });
}

/** 首启向导 → saveAndCloseWizard → 返回主窗。 */
async function completeWizard(app, extraCfg = {}) {
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  await expect(win.getByText('欢迎使用').first()).toBeVisible({ timeout: 20000 });
  const cfg = await win.evaluate(() => window.electronAPI.getConfig());
  const statusReady = app.waitForEvent('window', { timeout: 30000 });
  await win.evaluate(({ config, extra }) => {
    void window.electronAPI.saveAndCloseWizard({ ...config, autoStart: false, autoStartExecutor: false, ...extra });
  }, { config: cfg, extra: extraCfg });
  const status = await statusReady;
  await status.waitForLoadState('domcontentloaded');
  await expect(status.locator('.app')).toHaveCount(1, { timeout: 20000 });
  return status;
}

/** 截获真实托盘菜单对象（不修改行为，只记录 setContextMenu 的入参）。 */
async function captureTrayMenu(app, status) {
  await app.evaluate(({ Tray }) => {
    globalThis.__r22TrayMenu = null;
    const orig = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) {
      globalThis.__r22TrayMenu = menu;
      return orig.call(this, menu);
    };
  });
  // autolaunch:set 尾部必调 rebuildMenu（既有真实业务路径）。
  await status.evaluate(() => window.electronAPI.setAutoLaunch(false));
  const labels = await app.evaluate(() => (
    globalThis.__r22TrayMenu ? globalThis.__r22TrayMenu.items.map((i) => i.label) : null
  ));
  return Boolean(labels && labels.includes('查看状态...'));
}

async function clickTrayItem(app, label) {
  return app.evaluate((_electron, text) => {
    const item = globalThis.__r22TrayMenu && globalThis.__r22TrayMenu.items.find((i) => i.label === text);
    if (!item) throw new Error(`托盘菜单项不存在: ${text}`);
    item.click();
    return true;
  }, label);
}

test.describe('Round 22 桌面端真机缺陷', () => {
  test('① sendSync 白屏回归：关窗后重开必须加载完成并落到状态页（不需要托盘）', async () => {
    // R22 原用例把「白屏回归」和「托盘重开」绑在一条里：无托盘宿主的 CI 上
    // test.skip 会连白屏断言一起跳过，而这个回归与托盘无关。拆开后本用例
    // 只用主进程入口重开窗口（openStatusTab 与托盘「查看状态」同一实现），
    // 任何环境都执行。
    const userData = tmpDir('acf-r22-sendsync-');
    fs.writeFileSync(path.join(userData, 'close-tip-shown.json'), JSON.stringify({ shown: true }));
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const status = await completeWizard(app);
      await switchToTab(status, 'history');
      await expect(status.locator('#history-panel')).toBeVisible();

      // 关窗进托盘（App 常驻）→ 从主进程入口重开，不经托盘。
      await status.evaluate(() => window.electronAPI.closeWindow());
      await expect.poll(() => app.windows().length, { timeout: 10000 }).toBe(0);
      const reopenedP = app.waitForEvent('window', { timeout: 8000 });
      await app.evaluate((_electron, entry) => {
        const main = process.mainModule ? process.mainModule.require(entry) : require(entry);
        main.windowManager.openStatusTab();
      }, APP_ENTRY);
      const reopened = await reopenedP;
      // 修复前：preload sendSync 永久挂起，webContents 长时间 loading/URL 为空
      // （实测 30s+ 才可能被浏览器兜底解开）；8s 是正常本地文件加载的宽裕上限。
      await reopened.waitForLoadState('domcontentloaded', { timeout: 8000 });
      await expect(reopened.locator('.app')).toHaveCount(1, { timeout: 8000 });
      // 业务断言不变：关窗后重开必须真正落到状态页（OverviewPage 内容齐全），
      // 只替换旧 .tab.active / .hero-card 选择器。
      await expectStatusPage(reopened, 8000);
    } finally {
      try { await app.close(); } catch { /* already closed */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('①b 托盘重开：有托盘宿主时查看状态 / 关窗后重开都落到状态页', async () => {
    const userData = tmpDir('acf-r22-tray-');
    fs.writeFileSync(path.join(userData, 'close-tip-shown.json'), JSON.stringify({ shown: true }));
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const status = await completeWizard(app);
      // 离开状态页，制造「点查看状态应切回」的差异。
      await switchToTab(status, 'history');
      await expect(status.locator('#history-panel')).toBeVisible();

      const trayOk = await captureTrayMenu(app, status);
      test.skip(!trayOk, '当前无头环境无托盘宿主（Tray 未创建），托盘硬断言在 Windows/有托盘环境执行');
      await clickTrayItem(app, '查看状态...');
      await expectStatusPage(status);

      // 关窗进托盘（App 常驻）→ 再从托盘重开：修复前窗口 loading/白屏。
      await status.evaluate(() => window.electronAPI.closeWindow());
      await expect.poll(() => app.windows().length, { timeout: 10000 }).toBe(0);
      const reopenedP = app.waitForEvent('window', { timeout: 8000 });
      await clickTrayItem(app, '查看状态...');
      const reopened = await reopenedP;
      await reopened.waitForLoadState('domcontentloaded', { timeout: 8000 });
      await expect(reopened.locator('.app')).toHaveCount(1, { timeout: 8000 });
      await expectStatusPage(reopened, 8000);
    } finally {
      try { await app.close(); } catch { /* already closed */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  // R37 IA 退役：R29–R33 的 HistoryPageV2 在窄窗改为单栏内联详情，
  // 有意移除 modal drawer / aria-modal / focus trap；旧业务规则在现行产品中
  // 不存在等价路径，不伪造等价断言换绿，保留用例显式标记退役。
  test('② 窄窗历史详情抽屉：dialog 语义 + 焦点首尾循环（Tab 不得逃到背景）', async () => {
    test.skip(true, 'IA 退役：HistoryPageV2 窄窗为单栏内联详情，已移除 modal drawer/focus trap');
    const userData = tmpDir('acf-r22-hist-');
    const workDir = tmpDir('acf-r22-work-');
    const metaDir = path.join(workDir, 'meta');
    fs.mkdirSync(metaDir, { recursive: true });
    const now = Date.now();
    for (let i = 0; i < 6; i += 1) {
      fs.writeFileSync(path.join(metaDir, `m${i}.json`), JSON.stringify({
        executionId: `r22-exec-${String(i).padStart(4, '0')}`,
        taskId: `t-${i % 2}`,
        taskName: `R22 任务 ${i % 2}`,
        startTime: now - i * 3_600_000,
        endTime: now - i * 3_600_000 + 120_000,
        status: i % 2 === 0 ? 'failed' : 'success',
        exitCode: i % 2 === 0 ? 1 : 0,
      }));
    }
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const status = await completeWizard(app, { workDir });
      // 760×560 是主窗最小尺寸；<1400px 时历史详情切换为带遮罩抽屉。
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 560));
      await status.locator('#history-tab').click();
      await status.locator('.historyx-row-select').first().waitFor({ timeout: 15000 });
      await status.locator('.historyx-row-select').first().click();

      const drawer = status.locator('.historyx-detail.is-drawer');
      await expect(drawer).toHaveAttribute('role', 'dialog');
      await expect(drawer).toHaveAttribute('aria-modal', 'true');

      // 修复前：从抽屉最后一个可聚焦项 Tab → 背景 tab 条（实测 BUTTON.tab.active「历史」）。
      const focusState = await status.evaluate(() => {
        const root = document.querySelector('.historyx-detail.is-drawer');
        const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
        const items = Array.from(root.querySelectorAll(sel)).filter((el) => el.getClientRects().length > 0 && el.getAttribute('aria-hidden') !== 'true');
        items[items.length - 1].focus();
        return { count: items.length, active: document.activeElement.tagName };
      });
      expect(focusState.count).toBeGreaterThan(3);
      await status.keyboard.press('Tab');
      const afterTab = await status.evaluate(() => ({
        inDrawer: Boolean(document.activeElement.closest('.historyx-detail.is-drawer')),
        label: document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim(),
      }));
      expect(afterTab.inDrawer).toBe(true);
      expect(afterTab.label).toBe('关闭详情');

      // Shift+Tab 从首项回到末项（反向闭环）。
      const firstLabel = await status.evaluate(() => {
        const root = document.querySelector('.historyx-detail.is-drawer');
        const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
        const items = Array.from(root.querySelectorAll(sel)).filter((el) => el.getClientRects().length > 0);
        items[0].focus();
        return items[items.length - 1].getAttribute('aria-label') || items[items.length - 1].textContent.trim().slice(0, 20);
      });
      await status.keyboard.press('Shift+Tab');
      const afterShift = await status.evaluate(() => ({
        inDrawer: Boolean(document.activeElement.closest('.historyx-detail.is-drawer')),
        label: document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim().slice(0, 20),
      }));
      expect(afterShift.inDrawer).toBe(true);
      expect(afterShift.label).toBe(firstLabel);

      // body 失焦回收（admin-web ModalFocusTrap 同款漏网形态）。
      await status.evaluate(() => { document.activeElement && document.activeElement.blur(); });
      await status.keyboard.press('Tab');
      expect(await status.evaluate(() => Boolean(document.activeElement.closest('.historyx-detail.is-drawer')))).toBe(true);
    } finally {
      try { await app.close(); } catch { /* already closed */ }
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
