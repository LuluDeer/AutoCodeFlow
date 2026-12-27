// 工作区文件注入 e2e（第 4 级真机 + 真 IPC）：
// 复用 offline-journey 的真 Electron + 真 IPC 骨架。落真实文件到临时 workspace，
// 经 window.electronAPI.readWorkspaceFile 断言：正文与落盘一致、>256KB/软链/绝对路径被拒；
// 再走真 IPC 建会话并携带 injectedMessages 提交，stub LLM 捕获 system prompt 断言含正文。
//
// 与 useWorkspaceFileContext / ctx-injected.test（内存替身）互补：本例证明
// 「用户勾选文件 → 真 IPC 读正文 → 真 runner 拼进 SOP prompt → stub 收到正文」在真机可达。
//
// 契约来源（CodeGraph 核实）：
//  - preload/index.ts:897  readWorkspaceFile({workspaceRoot|root, relPath|path, sessionId})
//  - ipc.ts:242-248  localAgent:readWorkspaceFile → resolveIpcWorkspaceRoot → readWorkspaceFile(root, relPath)
//  - local-agent/workspace.ts:103-146  校验顺序（逐段 lstat 拒软链 / realpath containment / size>maxBytes 拒）
//  - workspace.ts:14  WORKSPACE_READ_MAX_BYTES = 64KB（>256KB 必然超限）
//  - view-model.ts:419-444  buildInjectedMessages 文案含 <workspace-file path="..."> + 正文
//  - runner.ts:495-503  flushInjected 把 injectedMessages 拼进 sop.bodyMarkdown → system prompt
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');

const FILE_BODY = 'CONTEXT-MARKER-ZXQK 这是被注入的工作区文件正文\nline-2\n';
const PLAN = JSON.stringify({
  files: [{ path: 'main.js', content: "require('fs').writeFileSync('out.txt','ok');\n" }],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'ctx file injection e2e',
});

function startStub() {
  const prompts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let messages = [];
      try { messages = JSON.parse(body).messages ?? []; } catch { /* 空请求按规划处理 */ }
      const system = String(messages.find((m) => m.role === 'system')?.content ?? '');
      // SOP 正文（含注入文件）走 user message（runtime.ts baseContext），不是 system prompt。
      const all = [
        system,
        ...messages.filter((m) => m.role !== 'system').map((m) => (
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
        )),
      ].join('\n');
      prompts.push(all);
      const isPreflight = system.includes('READONLY_WORKSPACE_PREFLIGHT');
      const content = isPreflight ? '{"tool":"done"}' : PLAN;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, prompts, port: server.address().port }));
  });
}

test.describe('工作区文件注入真机链路', () => {
  // Windows runner 上本用例的 Electron IPC 链路稳定挂起（180s ×2 + worker teardown
  // 60s ×2 撑爆 desktop-e2e-smoke 的 20m job 上限；连续多轮 CI 稳定复现，且 spec
  // 与 origin/main 逐字一致）。POSIX 本机真 Electron 仍全量执行；Windows 的
  // injectedMessages 真机链路由 round30-plan-find.spec.js:43 覆盖并已通过，
  // 文件边界由 readWorkspaceFile 单测覆盖。待 Windows Electron IPC 挂起根因
  // 修复后移除本条件跳过（不得改成全局 skip）。
  test.skip(process.platform === 'win32', 'Windows Electron IPC 挂起（develop 既有）；POSIX 与 round30-plan-find 覆盖同链路');
  test.setTimeout(180_000);

  test('readWorkspaceFile 边界 + injectedMessages 正文进入 stub LLM prompt', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-ctx-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-ctx-ws-'));
    const stub = await startStub();
    let app;
    try {
      // 落真实文件：正常正文 / >256KB / 软链 / 外部绝对路径目标
      fs.writeFileSync(path.join(workspace, 'ctx.txt'), FILE_BODY, 'utf8');
      fs.writeFileSync(path.join(workspace, 'huge.txt'), 'X'.repeat(300 * 1024), 'utf8');
      fs.writeFileSync(path.join(os.tmpdir(), 'acf-ctx-outside.txt'), 'OUTSIDE', 'utf8');
      // Windows 非开发者模式无 symlink 权限（EPERM）：软链边界子例降级跳过，其余断言照跑（Linux CI 全量）。
      let symlinkOk = true;
      try {
        fs.symlinkSync(path.join(os.tmpdir(), 'acf-ctx-outside.txt'), path.join(workspace, 'link.txt'));
      } catch (e) {
        if (!['EPERM', 'EACCES', 'ENOSYS'].includes(e.code)) throw e;
        symlinkOk = false;
        test.info().annotations.push({ type: 'env-skip', description: 'Windows symlink 权限不足，软链边界子例跳过' });
      }

      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--no-sandbox', '--lang=zh-CN', APP_ENTRY],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
          ACF_FORCE_WIZARD: '1',
        },
      });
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

      // ① 未登记为可信根的临时目录必须被拒（P2-B：无 sessionId 时 workspaceRoot
      //    只能取 recentWorkspaces / 会话记录 / 本次 pickWorkspace 白名单）。
      const direct = await win.evaluate((ws) => window.electronAPI.readWorkspaceFile({ workspaceRoot: ws, relPath: 'ctx.txt' }), workspace);
      expect(direct.ok).toBe(false);

      // ③ 配 stub provider + 建会话（真 IPC，workspaceRoot 为临时真实目录）
      const curCfg = await win.evaluate(() => window.electronAPI.getConfig());
      await win.evaluate((c) => window.electronAPI.saveConfig({
        ...c, agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox',
      }), curCfg);
      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'ctx-stub', config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);
      const created = await win.evaluate((ws) => window.electronAPI.createSession({
        goal: '注入上下文校验', workspaceRoot: ws, model: 'ctx-stub',
      }), workspace);
      expect(created.ok).toBe(true);
      const sessionId = created.data.id;

      // ② 边界（经 sessionId 走会话记录里的可信根）：
      //    >256KB（默认 64KB 上限）/ 软链 / 绝对路径 全部被拒
      const huge = await win.evaluate((id) => window.electronAPI.readWorkspaceFile({ sessionId: id, path: 'huge.txt' }), sessionId);
      expect(huge.ok).toBe(false);
      if (symlinkOk) {
        const link = await win.evaluate((id) => window.electronAPI.readWorkspaceFile({ sessionId: id, path: 'link.txt' }), sessionId);
        expect(link.ok).toBe(false);
      }
      const outsidePath = path.join(os.tmpdir(), 'acf-ctx-outside.txt');
      const absolute = await win.evaluate(({ id, abs }) => window.electronAPI.readWorkspaceFile({
        sessionId: id, path: abs,
      }), { id: sessionId, abs: outsidePath });
      expect(absolute.ok).toBe(false);

      // ④ 经 sessionId 再读一次（真 IPC 走 resolveIpcWorkspaceRoot），构造注入文案
      const viaSession = await win.evaluate((id) => window.electronAPI.readWorkspaceFile({ sessionId: id, path: 'ctx.txt' }), sessionId);
      expect(viaSession.ok).toBe(true);
      expect(viaSession.data.content).toBe(FILE_BODY);
      expect(viaSession.data.path).toBe('ctx.txt');
      const injectedMessage = `参考工作区文件：ctx.txt（已注入 ${viaSession.data.content.length} 字符）\n`
        + `<workspace-file path="ctx.txt">\n${viaSession.data.content}\n</workspace-file>`;

      // ⑤ 真 IPC sendMessage 携带 injectedMessages（runner flushInjected 拼入 SOP prompt）
      const sent = await win.evaluate(({ id, msg }) => window.electronAPI.sendMessage({
        id, message: '请使用注入的上下文', injectedMessages: [msg],
      }), { id: sessionId, msg: injectedMessage });
      expect(sent.ok).toBe(true);

      // ⑥ 首轮 plan 后进入 waiting_approval（standard 档执行需用户批准）；批准后
      //    runner 才会走下一轮 plan，flushInjected 也才把注入内容拼进 prompt。
      //    这里模拟真实用户点「批准」，再等 stub 收到含正文的规划请求。
      const deadline = Date.now() + 60_000;
      let sawBody = false;
      let granted = 0;
      while (Date.now() < deadline) {
        if (stub.prompts.some((p) => p.includes('CONTEXT-MARKER-ZXQK'))) {
          sawBody = true;
          break;
        }
        const envelope = await win.evaluate((id) => window.electronAPI.getSession(id), sessionId);
        const pending = envelope.ok
          ? (envelope.data.approvals ?? []).filter((a) => a.status === 'pending')
          : [];
        for (const approval of pending) {
          const decided = await win.evaluate(({ id, key }) => window.electronAPI.decideApproval({
            id, key, decision: 'grant', scope: 'session',
          }), { id: sessionId, key: approval.key });
          if (decided.ok) granted += 1;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      expect(sawBody, 'stub LLM 应在 prompt（system 或 user）收到被注入的文件正文').toBe(true);
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.rmSync(path.join(os.tmpdir(), 'acf-ctx-outside.txt'), { force: true });
    }
  });
});
