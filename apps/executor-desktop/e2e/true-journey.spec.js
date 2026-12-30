/**
 * 新 IA 真 UI 主路径：首屏 → quick card 填词 → 一句话创建 → 对话流/审批 →
 * 执行过程展开 → Inspector 抽屉 → 追加消息。全部动作走真实 DOM 点击/输入，
 * 副作用通过主进程 IPC stub 写 marker 文件断言，不靠 page.evaluate 直调业务桥。
 */
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const SHOT_DIR = path.join(__dirname, '..', 'test-results', 'new-ia');
const NOW = '2026-11-30T00:00:00.000Z';
const PROMPT = '创建 main.js 并校验输出';

function writeStub(markers) {
  const file = path.join(os.tmpdir(), `acf-new-ia-journey-${process.pid}-${Date.now()}.js`);
  const session = {
    id: 'journey-session', title: PROMPT, goal: PROMPT, workspaceRoot: markers.workspace,
    status: 'waiting_approval', createdAt: NOW, updatedAt: NOW, model: 'qa-model',
    steps: [
      { seq: 1, kind: 'user', summary: PROMPT, timestamp: NOW },
      { seq: 2, kind: 'assistant', summary: '方案已生成，等待执行确认', timestamp: NOW },
      { seq: 3, kind: 'tool', summary: '本地预检', timestamp: NOW, toolPart: { tool: 'local.preflight', status: 'ok' } },
    ],
    approvals: [{ key: 'apr-journey-1', title: '允许写入 main.js', detail: '将创建并校验 main.js', tool: 'local.trialRun', status: 'pending', createdAt: NOW, optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'] }],
  };
  const provider = {
    id: 'qa-provider', label: 'QA Provider', model: 'qa-model',
    baseUrlMasked: 'http://stub.local/v1', apiKeyMasked: true, apiKeyPlaintext: false, enabled: true,
  };
  fs.writeFileSync(file, [
    "const electron = require('electron');",
    'const fs = require("fs");',
    `const M = ${JSON.stringify(markers)};`,
    `const SESSION = ${JSON.stringify(session)};`,
    `const PROVIDER = ${JSON.stringify(provider)};`,
    'const mark = (name, value) => fs.writeFileSync(M[name], JSON.stringify(value));',
    'const orig = electron.ipcMain.handle.bind(electron.ipcMain);',
    'electron.ipcMain.handle = (channel, listener) => {',
    '  if (channel === "localAgent:listSessions" || channel === "localAgent:listSessionsWithDeleted") return orig(channel, async () => ({ ok: true, data: [] }));',
    '  if (channel === "localAgent:getSession") return orig(channel, async () => ({ ok: true, data: SESSION }));',
    '  if (channel === "localAgent:getProviders") return orig(channel, async () => ({ ok: true, data: [PROVIDER] }));',
    '  if (channel === "config:get") return orig(channel, async () => ({ ok: true, data: { agentPermissionProfile: "standard", agentCodeExecution: "sandbox" } }));',
    '  if (channel === "localAgent:readRecentWorkspaces") return orig(channel, async () => ({ ok: true, data: [M.workspace] }));',
    '  if (channel === "localAgent:createSession") return orig(channel, async (_e, input) => { mark("create", input); return { ok: true, data: SESSION }; });',
    '  if (channel === "localAgent:sendMessage") return orig(channel, async (_e, input) => { mark("send", input); return { ok: true, data: SESSION }; });',
    '  if (channel === "localAgent:decideApproval") return orig(channel, async (_e, input) => { mark("decide", input); return { ok: true, data: { ...SESSION, status: "succeeded", approvals: [] } }; });',
    '  if (channel === "localAgent:listWorkspaceFiles") return orig(channel, async () => ({ ok: true, data: [] }));',
    '  if (channel === "localAgent:listWorkspaceDir") return orig(channel, async () => ({ ok: true, data: { entries: [], truncated: false, total: 0 } }));',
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

test.describe('新 IA 真 UI 主路径', () => {
  test.setTimeout(240_000);

  test('一句话启动 → 对话流 → 唯一审批 → 执行过程 → Inspector → 追加消息', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-new-ia-journey-'));
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const markers = {
      workspace,
      create: path.join(root, 'create.json'),
      send: path.join(root, 'send.json'),
      decide: path.join(root, 'decide.json'),
    };
    const stub = writeStub(markers);
    let app;
    try {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', stub],
        env: { ...process.env, LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8', ELECTRON_USER_DATA_DIR: path.join(root, 'userData') },
      });
      const first = await app.firstWindow();
      await first.waitForLoadState('domcontentloaded');
      const skip = first.locator('[data-testid="wizard-skip-local"]');
      if (await skip.count()) await skip.click();
      const win = await waitForMainPage(app);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
      const panel = win.locator('#workbench-panel');
      // 当前 IA 工作台模式下不再渲染全局 ShellSidebar，故没有 #workbench-tab；
      // 默认启动即工作台时直接复用已挂载的 #workbench-panel，否则用模式切换进入。
      if (!(await panel.isVisible().catch(() => false))) {
        await win.locator('[data-testid="mode-switch-workbench"]').click();
      }
      await expect(panel).toBeVisible({ timeout: 15_000 });

      await expect(panel.locator('[data-testid="wb-start-input"]')).toBeVisible({ timeout: 15_000 });
      // 当前 IA landing：4 条建议词（wb-draft-suggestion-*），不再有旧 quick-start 卡。
      await expect(panel.locator('[data-testid^="wb-draft-suggestion-"]')).toHaveCount(4);
      await win.screenshot({ path: path.join(SHOT_DIR, 'journey-landing-1440x900.png') });

      await panel.locator('[data-testid="wb-draft-suggestion-plan"]').click();
      await expect(panel.locator('[data-testid="wb-start-input"]')).not.toHaveValue('');
      await panel.locator('[data-testid="wb-start-input"]').fill(PROMPT);
      await panel.locator('[data-testid="wb-start-submit"]').click();

      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="wb-conversation"]')).toContainText(PROMPT);
      const created = JSON.parse(fs.readFileSync(markers.create, 'utf8'));
      expect(created.goal).toBe(PROMPT);
      expect(created.workspaceRoot).toBe(workspace);
      await win.screenshot({ path: path.join(SHOT_DIR, 'journey-conversation-1440x900.png') });

      const approval = panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending');
      await expect(approval).toHaveCount(1);
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-grant-btn')).toHaveCount(1);
      await approval.locator('.wb-approval-grant-btn').click();
      const decided = JSON.parse(fs.readFileSync(markers.decide, 'utf8'));
      expect(decided.key).toBe('apr-journey-1');
      expect(decided.decision || decided.approve).toBeTruthy();

      const details = panel.locator('[data-testid="wb-execution-details"]');
      await expect(details).not.toHaveAttribute('open', '');
      await details.locator('summary.wb-execution-toggle').click();
      await expect(details).toHaveAttribute('open', '');

      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      // 1440×900 + ≥1280 宽时 current IA 的 Inspector 是网格第三栏（docked），不是 modal dialog。
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      await expect(inspector).toBeVisible();
      await expect(panel.getByTestId('wb-grid')).toHaveClass(/is-inspector-docked/);
      await expect(inspector).not.toHaveAttribute('role', 'dialog');
      await win.screenshot({ path: path.join(SHOT_DIR, 'journey-inspector-1440x900.png') });
      await win.keyboard.press('Escape');

      const composer = panel.locator('.wb-composer textarea');
      await composer.fill('请再总结一次');
      // 当前 composer 的发送键是带 data-testid 的 Button（不再有 btn-primary 类）。
      await panel.locator('[data-testid="wb-send"]').click();
      const sent = JSON.parse(fs.readFileSync(markers.send, 'utf8'));
      expect(sent.message).toBe('请再总结一次');

      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(820, 900));
      await win.waitForTimeout(300);
      await win.screenshot({ path: path.join(SHOT_DIR, 'journey-conversation-820x900.png') });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(375, 812));
      await win.waitForTimeout(300);
      await win.screenshot({ path: path.join(SHOT_DIR, 'journey-conversation-375x812.png') });
    } finally {
      if (app) await app.close();
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(stub, { force: true });
    }
  });
});
