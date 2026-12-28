// 回退 scope 真机验收（第 4 级）：stub LLM 的预检 edit 产生 toolPart.change，
// 真 UI 走 ⋯ → 回退到此处 → 选「仅文件」→ 确认，断言文件回到 before + 反馈上屏。
//
// 协议依据（非猜测）：
// - src/main/agent/runtime.ts：LLM 输出严格 JSON，extractJsonObject 取首个对象；
// - src/main/local-agent/tool-preflight.ts：预检工具 JSON
//   {"tool":"edit","args":{"path":"相对路径","oldString":"唯一片段","newString":"新片段"}}，
//   成功 edit 写盘并记 change={path,before,after}；
// - src/main/local-agent/runner.ts:264：每条 step 带 stepId=randomUUID()，
//   因此 StepActionMenu 的 rewindable 判据成立。
// 与 true-journey.spec.js 同款 stub，但把回退作为唯一验收目标。
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');

const EDIT_PATH = 'rewind-target.txt';
const BEFORE = 'REWIND_BEFORE_42\n';
const AFTER = 'REWIND_AFTER_42\n';
const MAIN_JS = "require('fs').writeFileSync('out.txt','fine');\n";
const VERIFY_JS = "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);\n";
const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: MAIN_JS },
    { path: 'verify.js', content: VERIFY_JS },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'rewind scope e2e',
});

function startStub() {
  const calls = [];
  let preflightTurn = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let messages = [];
      try { messages = JSON.parse(body).messages ?? []; } catch { /* 空请求按规划处理 */ }
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const isPreflight = String(system).includes('READONLY_WORKSPACE_PREFLIGHT');
      let content = PLAN;
      if (isPreflight) {
        calls.push('preflight');
        // 首个预检回合做一次精确 edit，给 step 菜单造 checkpoint；第二个回合 done。
        content = preflightTurn++ === 0
          ? JSON.stringify({
            tool: 'edit',
            args: {
              path: EDIT_PATH,
              oldString: BEFORE.replace(/\n$/, ''),
              newString: AFTER.replace(/\n$/, ''),
            },
          })
          : '{"tool":"done"}';
      } else {
        calls.push('plan');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }));
  });
}

test.describe('回退 scope 真机验收', () => {
  test.setTimeout(180_000);

  test('edit diff → ⋯ → 回退到此处 → 仅文件 → 文件内容恢复 + 反馈上屏', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-rewind-scope-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-rewind-scope-ws-'));
    fs.writeFileSync(path.join(workspace, EDIT_PATH), BEFORE);
    const stub = await startStub();
    let app;

    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--lang=zh-CN', APP_ENTRY],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8',
          LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
          ACF_FORCE_WIZARD: '1',
        },
      });

      // ① 隔离 userData 首启向导：真 IPC 完成，拿到主窗口。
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

      // ② 权限档位 + 指向 stub 的 provider（真 IPC，与 offline-journey 同款）。
      const perm = await win.evaluate((c) => window.electronAPI.saveConfig({
        ...c, agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox',
      }));
      expect(perm.ok).toBe(true);
      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'rewind-stub',
        config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);

      // ③ 工作台建会话（workspace 走 IPC 传确定路径；回退动作全部走真 UI）。
      // 当前 IA 模式默认即工作台（无 #workbench-tab）；必要时用模式切换进入。
      const panel = win.locator('#workbench-panel');
      if (!(await panel.isVisible().catch(() => false))) {
        await win.locator('[data-testid="mode-switch-workbench"]').click();
      }
      await expect(panel.locator('[data-testid="wb-timeline"]')).toBeVisible({ timeout: 15_000 });
      const created = await win.evaluate((ws) => window.electronAPI.createSession({
        goal: '回退 scope 验收', workspaceRoot: ws, model: 'rewind-stub',
      }), workspace);
      expect(created.ok).toBe(true);
      const sessionId = created.data.id;

      // ④ 审批放行 → 等终态 succeeded。
      const deadline = Date.now() + 90_000;
      let final = null;
      let granted = 0;
      while (Date.now() < deadline) {
        const snap = await win.evaluate((id) => window.electronAPI.getSession(id), sessionId);
        if (snap.ok && snap.data) {
          final = snap.data;
          if (final.status === 'waiting_approval') {
            const pending = (final.approvals ?? []).find((a) => a.status === 'pending');
            if (pending) {
              const d = await win.evaluate(({ id, a }) => window.electronAPI.decideApproval({
                id, key: a.key, decision: 'grant', scope: 'once',
              }), { id: sessionId, a: pending });
              expect(d.ok).toBe(true);
              granted += 1;
            }
          }
          if (['succeeded', 'failed', 'cancelled'].includes(final.status)) break;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      expect(final, '会话应在超时前到达终态').toBeTruthy();
      expect(final.status, `terminal status (error=${final.error})`).toBe('succeeded');
      expect(granted, '试跑前应经过真审批').toBeGreaterThanOrEqual(1);

      // ⑤ fixture 断言：预检 edit 真的落了 change step，且文件已变成 after。
      expect(stub.calls.filter((c) => c === 'preflight').length).toBeGreaterThanOrEqual(1);
      const changeSteps = final.steps.filter((s) => s.toolPart?.change);
      expect(changeSteps.length).toBeGreaterThanOrEqual(1);
      expect(changeSteps[0].toolPart.change.path).toBe(EDIT_PATH);
      expect(changeSteps[0].toolPart.change.before).toBe(BEFORE.replace(/\n$/, ''));
      expect(changeSteps[0].toolPart.change.after).toBe(AFTER.replace(/\n$/, ''));
      expect(fs.readFileSync(path.join(workspace, EDIT_PATH), 'utf8')).toBe(AFTER);

      // ⑥ 真 UI：展开执行过程，有 change 的那一行才有可用的「回退到此处」按钮。
      await panel.locator('[data-testid="wb-execution-details"] > summary').click();
      const rewindRow = panel.locator(
        '.localwb-step:has([data-testid="step-action-rewind"]:not([aria-disabled="true"]))',
      ).first();
      await expect(rewindRow).toBeVisible({ timeout: 15_000 });
      await rewindRow.locator('[data-testid="step-action-menu"]').click();
      const rewindBtn = rewindRow.locator('[data-testid="step-action-rewind"]:not([aria-disabled="true"])');
      await expect(rewindBtn).toBeVisible({ timeout: 10_000 });
      await rewindBtn.click();

      // ⑦ scope 弹层：默认「对话+文件」，真点「仅文件」后确认。
      const workspaceScope = win.locator('[data-testid="rewind-scope-workspace"]');
      await expect(workspaceScope).toBeVisible({ timeout: 10_000 });
      await expect(win.locator('[data-testid="rewind-scope-both"]')).toHaveAttribute('aria-pressed', 'true');
      await workspaceScope.click();
      await expect(workspaceScope).toHaveAttribute('aria-pressed', 'true');
      await expect(win.locator('[data-testid="rewind-scope-both"]')).toHaveAttribute('aria-pressed', 'false');
      await win.locator('[data-testid="rewind-scope-confirm"]').click();

      // ⑧ 副作用 + 反馈上屏（断言真实文件，不只信 IPC 返回）。
      const feedback = panel.locator('[data-testid="rewind-feedback"]');
      await expect(feedback).toBeVisible({ timeout: 20_000 });
      await expect(feedback).toContainText(/已恢复 1 处改动/);
      await expect.poll(
        () => fs.readFileSync(path.join(workspace, EDIT_PATH), 'utf8'),
        { timeout: 15_000 },
      ).toBe(BEFORE);

      const shotDir = path.join(__dirname, '..', 'test-results');
      fs.mkdirSync(shotDir, { recursive: true });
      await win.screenshot({ path: path.join(shotDir, 'rewind-scope.png') });
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
