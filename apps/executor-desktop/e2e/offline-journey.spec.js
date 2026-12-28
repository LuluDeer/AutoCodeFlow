// 离线工作台完整旅程 e2e（第 4 级真机 + 第 3 级真 HTTP 结合）：
// 隔离 userData 首启 → 向导完成 → 通过真 IPC 配置一个指向本地 OpenAI 兼容
// stub 的 provider → 真 UI 新建会话 → 等终态 succeeded → 断言 assistant 结论、
// 文件落盘与 timeline 展示。这是「不连中台也能像 zcode 一样用」的端到端证明。
//
// 与 live-chain.selftest（真 service/store，无 UI）互补：本例把整条链路放进
// 真 Electron 渲染进程与 IPC，验证 UI → IPC → runner → stub → 落盘 → UI 回显。
//
// stub 按 system prompt 区分两类调用：预检（含 READONLY_WORKSPACE_PREFLIGHT）
// 回 {"tool":"done"} 让预检即时结束；规划回带 files/entry 的合法 plan JSON。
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
  notes: 'offline journey e2e',
});

function startStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let messages = [];
      try { messages = JSON.parse(body).messages ?? []; } catch { /* 空请求按规划处理 */ }
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const isPreflight = String(system).includes('READONLY_WORKSPACE_PREFLIGHT');
      calls.push(isPreflight ? 'preflight' : 'plan');
      const content = isPreflight ? '{"tool":"done"}' : PLAN;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }));
  });
}

test.describe('离线工作台完整旅程', () => {
  test.setTimeout(180_000);

  test('配 provider → 新建会话 → succeeded → 结论与文件落盘', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-offline-journey-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-offline-journey-ws-'));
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

      // ① 首启向导完成（与 desktop-smoke / n10 同款真实用户流）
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

      // ①b 权限档位：缺省 minimal 的 codeExecution=off 不允许试跑（真机暴露的
      //    产品行为）。要让本地 agent 真正执行，需显式切到 standard（sandbox）。
      const perm = await win.evaluate((c) => window.electronAPI.saveConfig({
        ...c, agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox',
      }));
      expect(perm.ok).toBe(true);

      // ② 通过真 IPC 配置指向本地 stub 的 provider（apiKey 留空 → 不需要 keyring）
      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'journey-stub',
        config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);
      const providers = await win.evaluate(() => window.electronAPI.getProviders());
      expect(providers.data.some((p) => p.id === 'journey-stub')).toBe(true);

      // ③ 切到工作台（R33 IA 默认即工作台；否则经命令中心导航），真 UI 新建会话
      await ensureWorkbench(win);
      const panel = win.locator('#workbench-panel');
      const goalInput = panel.locator('textarea').first();
      await expect(goalInput).toBeVisible({ timeout: 5_000 });
      await goalInput.fill('创建 main.js 并校验输出');
      // workspace 通过真 IPC pick 不可自动化（原生 dialog），改用 createSession 真 IPC
      // 建会话（UI 已证明能渲染与输入；此处走 IPC 是为了给 workspace 传确定路径）。
      const created = await win.evaluate((ws) => window.electronAPI.createSession({
        goal: '创建 main.js 并校验输出', workspaceRoot: ws, model: 'journey-stub',
      }), workspace);
      expect(created.ok).toBe(true);
      const sessionId = created.data.id;
      expect(sessionId).toBeTruthy();

      // ④ 等真 runner 跑完（stub 供数）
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
              // 真机审批：白名单 scope=once，走真 IPC 放行试跑。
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
      expect(granted, '试跑前应经过真审批').toBeGreaterThanOrEqual(1);
      expect(final.status, `terminal status (error=${final.error})`).toBe('succeeded');

      // ⑤ 断言真实副作用与 UI 回显
      expect(fs.existsSync(path.join(workspace, 'main.js'))).toBe(true);
      expect(fs.readFileSync(path.join(workspace, 'out.txt'), 'utf8')).toBe('fine');
      const last = final.steps[final.steps.length - 1];
      expect(last.kind).toBe('assistant');
      expect(last.summary).toContain('已完成');
      expect(last.detail).toContain('main.js');
      // ⑤ 真机 UI：IPC 新建会话后，本地工作台通过 localAgent:event 自动选中它；
      //    不再点击侧栏按钮——按钮在 Windows 真机可能落在可视区外。
      await expect(win.locator('.wb-session-row.is-active')).toHaveCount(1, { timeout: 15_000 });
      await win.locator('#workbench-panel [data-testid="wb-execution-details"] > summary').click();
      await expect(
        win.locator('#workbench-panel .wb-conversation .localwb-step.is-conclusion'),
      ).toHaveCount(1, { timeout: 15_000 });
      // R29–R33 结论行不再渲染 .localwb-step-kind 文案标签，改钉结论专属
      // data-testid="conclusion-copy" 与结论业务内容（不依赖中文 UI 标签）。
      await expect(
        win.locator('#workbench-panel .wb-conversation .localwb-step.is-conclusion [data-testid="conclusion-copy"]'),
      ).toHaveCount(1);
      const conclusionText = await win.locator(
        '#workbench-panel .wb-conversation .localwb-step.is-conclusion',
      ).textContent();
      expect(conclusionText).toContain('已完成');
      expect(conclusionText).toContain('main.js');
      expect(stub.calls.length).toBeGreaterThanOrEqual(2); // 预检 + 规划至少各一次
      await win.screenshot({ path: path.join(__dirname, '..', 'test-results', 'offline-journey.png') });
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
