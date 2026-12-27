// Round 23 · task-95 A：新窗路径的通知深链。
//
// 真机复现：应用只剩托盘（主窗已关）→ 任务终态通知点击 → 新窗打开。
// R22 的实现只把页签字符串塞进入口 hash（App.readInitialTab），通知载荷里的
// historyExecutionId 带不进 hash；新窗停在历史页，但选中最近一条而不是目标执行。
//
// 这里不依赖系统通知中心：直接调用 Notification click 处理器在 index.ts 注入的
// 同一个回调（notifier.onOpenHistory），它也是 `n.on('click')` 分支的唯一执行体。
// 其余链路（openHistory → 新窗 → switch-tab → preload → CustomEvent → 选中）全真。
//
// 运行：cd apps/executor-desktop && env -u ELECTRON_RUN_AS_NODE npm run test:e2e
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { switchToTab } = require('./ia-navigation');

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

/** 写 3 条 meta：最新一条是 r23-deeplink-0，深链目标是**最旧**的 -2。 */
function seedHistory(workDir) {
  const metaDir = path.join(workDir, 'meta');
  fs.mkdirSync(metaDir, { recursive: true });
  const now = Date.now();
  for (let i = 0; i < 3; i += 1) {
    fs.writeFileSync(path.join(metaDir, `m${i}.json`), JSON.stringify({
      executionId: `r23-deeplink-${i}`,
      taskId: `t-${i}`,
      taskName: `R23 深链任务 ${i}`,
      startTime: now - i * 3_600_000,
      endTime: now - i * 3_600_000 + 120_000,
      status: i === 0 ? 'success' : 'failed',
      exitCode: i === 0 ? 0 : 1,
    }));
  }
}

/** 触发 index.ts 注入的通知点击回调（Notification click 的唯一执行体）。 */
async function clickHistoryNotification(app, payload) {
  return app.evaluate((_electron, { entry, link }) => {
    const main = process.mainModule ? process.mainModule.require(entry) : require(entry);
    if (!main.notifier || typeof main.notifier.onOpenHistory !== 'function') {
      throw new Error('notifier.onOpenHistory 未接线（index.ts 注入回调缺失）');
    }
    main.notifier.onOpenHistory(link);
    return true;
  }, { entry: APP_ENTRY, link: payload });
}

test.describe('Round 23 桌面端真机缺陷', () => {
  test('A 无主窗时点任务通知：新窗必须选中深链执行，而不是最近一条', async () => {
    const userData = tmpDir('acf-r23-deeplink-');
    fs.writeFileSync(path.join(userData, 'close-tip-shown.json'), JSON.stringify({ shown: true }));
    const workDir = tmpDir('acf-r23-work-');
    seedHistory(workDir);
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const status = await completeWizard(app, { workDir });
      // 先确认历史页真读到了 3 条，排除「数据没到所以没选中」的假绿。
      await switchToTab(status, 'history');
      await expect(status.locator('[data-testid="history-v2-row"]')).toHaveCount(3, { timeout: 15000 });

      // 关窗进托盘（app 常驻）→ 无主窗，通知点击必须新建窗口。
      await status.evaluate(() => window.electronAPI.closeWindow());
      await expect.poll(() => app.windows().length, { timeout: 10000 }).toBe(0);

      const reopenedP = app.waitForEvent('window', { timeout: 10000 });
      await clickHistoryNotification(app, {
        executionId: 'r23-deeplink-2',
        taskId: 't-2',
        taskName: 'R23 深链任务 2',
        status: 'failed',
      });
      const reopened = await reopenedP;
      await reopened.waitForLoadState('domcontentloaded', { timeout: 8000 });
      await expect(reopened.locator('[data-testid="history-v2-page"]')).toBeVisible({ timeout: 15000 });
      await expect(reopened.locator('[data-testid="history-v2-row"]')).toHaveCount(3, { timeout: 15000 });

      // R29–R33 HistoryPageV2：选中态表达为 history-v2-row[aria-pressed="true"]，
      // 详情面板展示所选 executionId。断言强度不变：深链目标 -2 必须被选中，
      // 而不是最近一条 -0（深链丢失时 auto-select 会选 -0）。
      const selected = reopened.locator('[data-testid="history-v2-row"][aria-pressed="true"]');
      await expect(selected).toHaveCount(1);
      await expect(selected).toContainText('R23 深链任务 2');
      const latest = reopened.locator('[data-testid="history-v2-row"]', { hasText: 'R23 深链任务 0' });
      await expect(latest).toHaveCount(1);
      await expect(latest).toHaveAttribute('aria-pressed', 'false');
      await expect(reopened.locator('[data-testid="history-v2-detail"]')).toContainText('r23-deeplink-2');
    } finally {
      try { await app.close(); } catch { /* already closed */ }
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
