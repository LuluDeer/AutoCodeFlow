// 取消一致性真机验收（第 4 级：真 Electron + 真 UI + 真 IPC + 本地 stub LLM）。
// 目标：覆盖「单测全绿但真机坏」的取消竞态——stub 故意延迟规划响应，让真 UI
// 点「取消」后仍有在途规划；观察窗口内 UI/落盘都必须保持 cancelled，
// 不能被迟到的 succeeded 结论覆盖。
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { ensureWorkbench } = require('./ia-navigation');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');

const MAIN_JS = "require('fs').writeFileSync('out.txt','fine');\n";
const VERIFY_JS = "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);\n";
const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: MAIN_JS },
    { path: 'verify.js', content: VERIFY_JS },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'cancel-consistency e2e',
});

const PLAN_DELAY_MS = 3_000;
const OBSERVE_MS = 6_000;
const GOAL = '创建 main.js 并校验输出（取消一致性）';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let messages = [];
      try { messages = JSON.parse(body).messages ?? []; } catch { /* 空请求按规划处理 */ }
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const isPreflight = String(system).includes('READONLY_WORKSPACE_PREFLIGHT');
      calls.push(isPreflight ? 'preflight' : 'plan');
      // 只延迟规划响应：预检即时结束，确保进入 running/waiting_approval 后才有取消窗口。
      if (!isPreflight) await sleep(PLAN_DELAY_MS);
      const content = isPreflight ? '{"tool":"done"}' : PLAN;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }));
  });
}

async function getSession(win, id) {
  const envelope = await win.evaluate((sessionId) => window.electronAPI.getSession(sessionId), id);
  return envelope.ok ? envelope.data : null;
}

async function waitForActiveSession(win, id, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await getSession(win, id);
    if (snap && ['running', 'waiting_approval'].includes(snap.status)) return snap;
    await sleep(250);
  }
  throw new Error(`会话未在 ${timeoutMs}ms 内进入活跃态`);
}

test.describe('取消后落盘一致性', () => {
  test.setTimeout(180_000);

  test('真 UI 取消 + 迟到规划响应不得覆盖 cancelled', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cancel-consistency-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cancel-consistency-ws-'));
    const stub = await startStub();
    let app;
    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--lang=zh-CN', APP_ENTRY],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8',
          LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
          ACF_FORCE_WIZARD: '1',
        },
      });

      // 首启向导 → standard/sandbox → stub provider，沿用 offline-journey 真用户流。
      const wizard = await app.firstWindow();
      await wizard.waitForLoadState('domcontentloaded');
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      const statusReady = app.waitForEvent('window', { timeout: 30_000 });
      await wizard.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfg);
      const win = await statusReady;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });
      // Windows runner 的 DPI/默认窗口常比 macOS 窄：窄窗下 Inspector 会走 drawer 模式
      // 并把主面板置为 inert（LocalWorkbench 的 railPanel.inert），后续点 wb-send 会
      // 一直报 "element is inert"。钉到宽窗让 Inspector 走 docked 三栏，断言真实按钮。
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setSize(1440, 900);
      });

      const perm = await win.evaluate((c) => window.electronAPI.saveConfig({
        ...c, agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox',
      }));
      expect(perm.ok).toBe(true);

      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'cancel-stub',
        config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);

      await ensureWorkbench(win);
      const panel = win.locator('#workbench-panel');
      await expect(panel.locator('textarea').first()).toBeVisible({ timeout: 5_000 });
      await panel.locator('textarea').first().fill(GOAL);

      const created = await win.evaluate(({ goal, workspaceRoot }) => window.electronAPI.createSession({
        goal, workspaceRoot, model: 'cancel-stub',
      }), { goal: GOAL, workspaceRoot: workspace });
      expect(created.ok).toBe(true);
      const sessionId = created.data.id;
      expect(sessionId).toBeTruthy();

      await expect(win.locator('.wb-session-row.is-active')).toHaveCount(1, { timeout: 15_000 });
      const active = await waitForActiveSession(win, sessionId);
      await panel.locator('[data-testid="wb-execution-details"] > summary').click();
      // R29–R33 会话状态 chip 从对话区头部迁到 Inspector 状态卡：
      // 打开 Inspector，保证 UI cancelled 断言仍锚定真实 StatusChip（.is-muted）。
      const inspectorToggle = panel.locator('[data-testid="wb-inspector-toggle"]');
      if (!(await panel.locator('[data-testid="wb-inspector"]').isVisible().catch(() => false))) {
        await inspectorToggle.click();
      }
      await expect(panel.locator('[data-testid="wb-inspector"]')).toBeVisible({ timeout: 15_000 });

      // 必须等规划请求真正到达 stub 后再取消，才能制造「在途 LLM 响应」竞态；
      // 只等 running 会在 runner arm epoch 前取消，stub 零调用，覆盖不到目标分支。
      const planDeadline = Date.now() + 30_000;
      while (Date.now() < planDeadline && !stub.calls.includes('plan')) await sleep(100);
      expect(stub.calls, '规划请求应已到达 stub').toContain('plan');

      // 选择器来源：ConversationPane.tsx 的 wb-send 停止钮（原位替换发送钮）；
      // canCancel = running/waiting_approval && !busy。
      const cancelButton = panel.locator('[data-testid="wb-send"]');
      await expect(cancelButton).toContainText('停止');
      await expect(cancelButton).toBeEnabled({ timeout: 15_000 });
      await cancelButton.click();
      console.log(`  取消时会话状态=${active.status}，stub 规划响应延迟 ${PLAN_DELAY_MS}ms`);

      // 等取消被真 IPC 接收，再持续观察一个完整迟到响应窗口。
      const cancelDeadline = Date.now() + 20_000;
      let afterCancel = null;
      while (Date.now() < cancelDeadline) {
        afterCancel = await getSession(win, sessionId);
        if (afterCancel?.status === 'cancelled') break;
        await sleep(200);
      }
      expect(afterCancel?.status, 'UI/IPC 应报告 cancelled').toBe('cancelled');

      const observed = [];
      const observeDeadline = Date.now() + OBSERVE_MS;
      while (Date.now() < observeDeadline) {
        const snap = await getSession(win, sessionId);
        observed.push(snap?.status);
        expect(snap?.status, `观察窗内状态漂移：${observed.join(' → ')}`).toBe('cancelled');

        // 状态 chip 来源：InspectorStaticContent.tsx StatusChip（shared.tsx 用
        // statusTone，cancelled -> is-muted）；限定在工作台面板内避免其它镜像。
        await expect(
          win.locator('#workbench-panel .localwb-status.is-muted'),
        ).toHaveCount(1, { timeout: 3_000 });

        // 结论来源：shared-step-row.tsx StepRow -> .localwb-step.is-conclusion
        // （R29–R33 起摘要直接在结论行内，不再有 .localwb-step-summary 子节点）。
        // 正确的取消结论摘要必须是「未能完成：…」，绝不能变成「已完成：…」。
        const conclusionSummaries = await win.locator(
          '.localwb-step.is-conclusion',
        ).allTextContents();
        expect(
          conclusionSummaries.some((text) => String(text).trim().startsWith('已完成')),
          `时间线出现 succeeded 结论：${JSON.stringify(conclusionSummaries)}`,
        ).toBe(false);
        await sleep(300);
      }

      const diskPath = path.join(userData, 'local-agent', 'sessions', `${sessionId}.json`);
      const disk = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
      expect(disk.status, '落盘 status 必须是 cancelled').toBe('cancelled');
      const last = disk.steps[disk.steps.length - 1];
      expect(last, '落盘 steps 不应为空').toBeTruthy();
      expect(last.summary, '末步不能是 succeeded 结论').not.toMatch(/^已完成/);
      if (last.kind === 'assistant') {
        expect(last.summary, '取消结论摘要应为未能完成').toMatch(/^未能完成/);
      }
      expect(stub.calls.length, 'stub 应至少收到预检与规划两次调用').toBeGreaterThanOrEqual(2);
      await win.screenshot({ path: path.join(__dirname, '..', 'test-results', 'cancel-consistency.png') });
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
