/**
 * R4-S1 / GAP-01 真机验收（第 4 级：真 Electron + 真构建 + 真 IPC 事件）。
 *
 * 用户路径：工作台有 1 条 waiting_approval 会话 → 切到「状态」tab →
 * 会话在用户离开期间进入待审批（夹具经主进程广播 localAgent:event）→
 * 断言「工作台」tab 出现数字角标 + 可访问名含「N 项待处理」→
 * 点击该 tab 切回工作台且角标清零。
 *
 * 运行：cd apps/executor-desktop && npm run build:renderer &&
 *   npx playwright test --config=e2e/playwright.config.js e2e/r4-cross-tab.spec.js --workers=1
 */
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const RESULT_DIR = path.join(__dirname, '..', 'test-results');

const NOW = new Date().toISOString();
const SESSION = {
  id: 'r4-crosstab-approval-1',
  title: '等待审批的本地会话',
  goal: 'r4 cross tab signal',
  workspaceRoot: 'ws',
  workspaceHash: 'r4hash',
  status: 'waiting_approval',
  createdAt: NOW,
  updatedAt: NOW,
  model: 'qa-model',
  steps: [{ seq: 1, kind: 'user', summary: '请审批', timestamp: NOW }],
  approvals: [{
    key: 'apr-r4-1',
    title: '执行本地脚本',
    detail: '将写入 report.md',
    tool: 'local.trialRun',
    status: 'pending',
    createdAt: NOW,
  }],
};
/** REG-01：列表首项是执行中会话，确保初始选中不是待审批项，点击角标必须真的换会话。 */
const RUNNING = {
  ...SESSION,
  id: 'r4-crosstab-running-1',
  title: '执行中的本地会话',
  goal: 'r4 cross tab running',
  status: 'running',
  approvals: [],
};
const PROVIDER = {
  id: 'qa-provider', label: 'QA Provider', model: 'qa-model',
  baseUrlMasked: 'http://stub.local/v1', apiKeyMasked: true, apiKeyPlaintext: false, enabled: true,
};

/** 夹具入口：拦截 IPC 返回给定会话（默认 1 条待审批）；其余通道走真实实现。 */
function writeFixtureStub(sessions = [SESSION]) {
  const file = path.join(os.tmpdir(), `acf-r4-crosstab-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(file, [
    "const electron = require('electron');",
    'const orig = electron.ipcMain.handle.bind(electron.ipcMain);',
    `const SESSIONS = ${JSON.stringify(sessions)};`,
    `const PROVIDER = ${JSON.stringify(PROVIDER)};`,
    'electron.ipcMain.handle = (channel, listener) => {',
    '  if (channel === "localAgent:listSessions" || channel === "localAgent:listSessionsWithDeleted")',
    '    return orig(channel, async () => ({ ok: true, data: SESSIONS }));',
    '  if (channel === "localAgent:getSession") return orig(channel, async (_e, id) => ({ ok: true, data: SESSIONS.find((s) => s.id === id) || null }));',
    '  if (channel === "localAgent:getProviders") return orig(channel, async () => ({ ok: true, data: [PROVIDER] }));',
    // R375：CR10-04 后 locale 按「显式 uiLanguage > 系统语言」判定，夹具显式钉住中文，
    // 否则 headless Electron 的 navigator.language 是 en-US，中文 aria-label 断言会假红。
    '  if (channel === "config:get") return orig(channel, async () => ({ agentPermissionProfile: "standard", agentCodeExecution: "sandbox", uiLanguage: "zh" }));',
    '  if (channel === "localAgent:readRecentWorkspaces") return orig(channel, async () => ({ ok: true, data: ["ws"] }));',
    '  if (channel === "localAgent:listWorkspaceFiles") return orig(channel, async () => ({ ok: true, data: ["README.md"] }));',
    '  if (channel === "localAgent:listWorkspaceDir") return orig(channel, async () => ({ ok: true, data: { entries: [{ name: "README.md", path: "README.md", type: "file", size: 4 }], truncated: false, total: 1 } }));',
    '  if (channel === "localAgent:readWorkspaceFile") return orig(channel, async (_e, input) => ({ ok: true, data: { path: input.path, content: "stub", size: 4 } }));',
    '  if (channel === "localAgent:getConnectionStatus") return orig(channel, async () => ({ ok: true, data: { state: "connected", reason: "ok", message: "中台连接正常", checkedAt: "", baseUrlMasked: "http://stub.local", version: "2.1.0" } }));',
    '  return orig(channel, listener);',
    '};',
    `require(${JSON.stringify(APP_ENTRY)});`,
  ].join('\n'));
  return file;
}

async function waitForMainPage(app, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (await page.locator('.app').count()) return page;
      } catch { /* 窗口正在导航 */ }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('未找到主窗口 .app');
}

test.describe('GAP-01 本地会话跨 Tab 信号', () => {
  test.setTimeout(180_000);

  test('离开工作台时待审批会话亮角标，点击后清零', async () => {
    const stub = writeFixtureStub();
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r4-crosstab-ud-'));
    fs.mkdirSync(RESULT_DIR, { recursive: true });
    let app;
    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', stub],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
        },
      });
      const first = await app.firstWindow();
      await first.waitForLoadState('domcontentloaded');
      const skip = first.locator('[data-testid="wizard-skip-local"]');
      if (await skip.count()) await skip.click();
      const win = await waitForMainPage(app);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900);
      });

      // 工作台加载出夹具会话的审批卡（确认 listSessions 基线已消费）。
      await expect(
        win.locator('#workbench-panel [data-testid="timeline-approvals"] .wb-approval-card.is-pending').first(),
      ).toBeVisible({ timeout: 20000 });
      // CR10-06（R375）：首屏只显示，不等于用户已读——基线不再整批清零，
      // 角标应保留 1（用户主动打开会话/点角标后才清）。
      const initialBadge = win.getByTestId('workbench-tab-badge');
      await expect(initialBadge).toBeVisible();
      await expect(initialBadge).toContainText('1');

      // 用户切到「状态」tab（GAP-01 的静默路径）。
      await win.locator('#status-tab').click();
      await expect(win.locator('#status-panel')).toBeVisible();

      // 主进程经既有桥广播一条新的 approval 事件（等价于用户离开期间会话进入待审批）。
      await app.evaluate(({ BrowserWindow }, payload) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('localAgent:event', payload);
        }
      }, { sessionId: SESSION.id, type: 'approval', session: SESSION });

      // 断言：工作台 tab 出现数字角标（文本含 "1"）。
      const badge = win.getByTestId('workbench-tab-badge');
      await expect(badge).toBeVisible({ timeout: 10000 });
      await expect(badge).toContainText('1');
      // 可访问性：aria-label 含「N 项待处理」，不只靠视觉数字。
      await expect(win.locator('#workbench-tab')).toHaveAttribute(
        'aria-label', /1 项待处理/,
      );

      await win.screenshot({ path: path.join(RESULT_DIR, 'r4-crosstab-badge.png') });

      // 切回工作台后用户主动打开该会话（点击会话行）→ 标记已读、角标清零。
      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();
      await expect(win.locator('.wb-session-row.is-active')).toHaveAttribute('data-session-id', SESSION.id);
      await win.locator(`.wb-session-row[data-session-id="${SESSION.id}"] .wb-session-main`).click();
      await expect(
        win.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending'),
      ).toBeVisible({ timeout: 10000 });
      await expect(win.getByTestId('workbench-tab-badge')).toHaveCount(0);
      await expect(win.locator('#workbench-tab')).not.toHaveAttribute('aria-label', /待处理/);

      // 清零后新的失败事件应重新点亮（红底），验证「已读后新事件重新增加」
      // 与「failed 计入待处理」两条语义。
      const failedSession = { ...SESSION, id: 'r4-crosstab-failed-1', status: 'failed' };
      await app.evaluate(({ BrowserWindow }, payload) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('localAgent:event', payload);
        }
      }, { sessionId: failedSession.id, type: 'error', session: failedSession });
      const errorBadge = win.getByTestId('workbench-tab-badge');
      await expect(errorBadge).toBeVisible({ timeout: 10000 });
      await expect(errorBadge).toContainText('1');
      await expect(errorBadge).toHaveClass(/is-error/);
    } finally {
      if (app) await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(stub, { force: true });
    }
  });

  test('REG-01 角标点击直达：主区从执行中会话切到待审批会话', async () => {
    const stub = writeFixtureStub([RUNNING, SESSION]);
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r4-crosstab-ud-'));
    fs.mkdirSync(RESULT_DIR, { recursive: true });
    let app;
    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', stub],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
        },
      });
      const first = await app.firstWindow();
      await first.waitForLoadState('domcontentloaded');
      const skip = first.locator('[data-testid="wizard-skip-local"]');
      if (await skip.count()) await skip.click();
      const win = await waitForMainPage(app);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900);
      });

      // 首屏默认选中列表首项（执行中），不是待审批项。
      await expect(win.locator('[data-testid="wb-session-head"]')).toContainText('执行中的本地会话', { timeout: 20000 });
      await expect(win.locator('.wb-session-row.is-active')).toHaveAttribute('data-session-id', RUNNING.id);

      // 用户离开工作台，期间等待审批会话出现新信号。
      await win.locator('#status-tab').click();
      await expect(win.locator('#status-panel')).toBeVisible();
      await app.evaluate(({ BrowserWindow }, payload) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('localAgent:event', payload);
        }
      }, { sessionId: SESSION.id, type: 'approval', session: SESSION });
      await expect(win.getByTestId('workbench-tab-badge')).toContainText('1', { timeout: 10000 });

      // 点击角标：必须真的切换到 waiting_approval 会话并露出审批卡，而不是只清角标。
      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();
      await expect(win.locator('.wb-session-row.is-active')).toHaveAttribute('data-session-id', SESSION.id);
      await expect(
        win.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending'),
      ).toBeVisible({ timeout: 10000 });
      await expect(win.locator('[data-testid="wb-session-head"]')).toContainText('等待审批的本地会话');
      await expect(win.getByTestId('workbench-tab-badge')).toHaveCount(0);
      await win.screenshot({ path: path.join(RESULT_DIR, 'r4-crosstab-badge-routes-pending.png') });
    } finally {
      if (app) await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(stub, { force: true });
    }
  });
});
