// 冷恢复真机验收（第 4 级：真 Electron + 真 UI + 真 IPC + 本地 stub LLM）。
// 流程：真机跑通到 succeeded → 关应用 → 只改 session.json 的 status 回 running
// （模拟崩溃残留）→ 用同一 userData 重启 → 断言不进 failed、原 steps 保留，
// 有 provider 时自动续跑（新 steps）或明确停在 queued 可续跑态。
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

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
  notes: 'cold-resume e2e',
});
const GOAL = '创建 main.js 并校验输出（冷恢复）';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Electron 托盘应用 close() 只关窗不退进程；同一 userData 重启前必须等真正退出，
// 否则单实例锁会让第二个实例直接 app.quit()，表现为 firstWindow 永等不到。
async function quitAppFully(app, userData) {
  await app.evaluate(({ app }) => { app.quit(); });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const singletonFiles = fs.existsSync(userData)
      ? fs.readdirSync(userData).filter((name) => name.startsWith('Singleton'))
      : [];
    if (singletonFiles.length === 0) break;
    await sleep(300);
  }
  await app.close();
}

function startStub() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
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

async function getSession(win, id) {
  const envelope = await win.evaluate((sessionId) => window.electronAPI.getSession(sessionId), id);
  return envelope.ok ? envelope.data : null;
}

async function grantPendingApproval(win, id, snap) {
  const pending = (snap?.approvals ?? []).find((a) => a.status === 'pending');
  if (!pending) return false;
  const result = await win.evaluate(({ sessionId, key }) => window.electronAPI.decideApproval({
    id: sessionId, key, decision: 'grant', scope: 'once',
  }), { sessionId: id, key: pending.key });
  expect(result.ok, '审批放行应成功').toBe(true);
  return true;
}

async function waitForSucceeded(win, id, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getSession(win, id);
    if (last) {
      if (last.status === 'waiting_approval') await grantPendingApproval(win, id, last);
      if (last.status === 'succeeded') return last;
      if (last.status === 'failed' || last.status === 'cancelled') {
        throw new Error(`会话提前进入 ${last.status}: ${last.error ?? ''}`);
      }
    }
    await sleep(400);
  }
  throw new Error(`会话未在 ${timeoutMs}ms 内 succeeded，最后=${last?.status}`);
}

async function waitForRecovery(win, id, originalStepCount, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  const statuses = [];
  let last = null;
  let recovered = null;
  while (Date.now() < deadline) {
    last = await getSession(win, id);
    if (last) {
      statuses.push(last.status);
      if (last.status === 'waiting_approval') await grantPendingApproval(win, id, last);
      const hasNewSteps = Array.isArray(last.steps) && last.steps.length > originalStepCount;
      // queued 是显式可续跑态；否则必须观察到新 steps 落地（自动续跑的直接副作用）。
      if (last.status === 'queued' || hasNewSteps) recovered = last;
      if (last.status === 'succeeded') return { final: last, recovered, statuses };
      if (last.status === 'failed' || last.status === 'cancelled') break;
    }
    await sleep(400);
  }
  return { final: last, recovered, statuses };
}

test.describe('冷恢复一致性', () => {
  test.setTimeout(180_000);

  test('running 残留重启后不 failed、保留 steps 并自动续跑', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cold-resume-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cold-resume-ws-'));
    const stub = await startStub();
    let app;
    try {
      // ① 首启：向导 + standard/sandbox + stub provider + 真 IPC 建会话 + 真跑完。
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
      const wizard = await app.firstWindow();
      await wizard.waitForLoadState('domcontentloaded');
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      const statusReady = app.waitForEvent('window', { timeout: 30_000 });
      await wizard.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfg);
      let win = await statusReady;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });

      const perm = await win.evaluate((c) => window.electronAPI.saveConfig({
        ...c, agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox',
      }));
      expect(perm.ok).toBe(true);
      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'cold-stub',
        config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);

      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();
      const created = await win.evaluate(({ goal, workspaceRoot }) => window.electronAPI.createSession({
        goal, workspaceRoot, model: 'cold-stub',
      }), { goal: GOAL, workspaceRoot: workspace });
      expect(created.ok).toBe(true);
      const sessionId = created.data.id;
      expect(sessionId).toBeTruthy();
      const succeeded = await waitForSucceeded(win, sessionId);
      expect(Array.isArray(succeeded.steps)).toBe(true);
      expect(succeeded.steps.length).toBeGreaterThan(0);
      const originalSteps = JSON.parse(JSON.stringify(succeeded.steps));

      // ② 关应用，只改 session.json 的 status，模拟崩溃残留的 running。
      await quitAppFully(app, userData);
      app = null;
      const sessionPath = path.join(userData, 'local-agent', 'sessions', `${sessionId}.json`);
      const crashed = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
      crashed.status = 'running';
      fs.writeFileSync(sessionPath, `${JSON.stringify(crashed, null, 2)}\n`, 'utf8');

      // ③ 同一 userData 重启；provider 配置随 ConfigStore 持久化，仍在。
      // configured=true + autoStartExecutor=false 时启动只驻托盘、不开窗，
      // 所以用 ACF_FORCE_WIZARD=1 走向导保存链把状态窗带起来（同一 userData）。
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
      const wizardAgain = await app.firstWindow();
      await wizardAgain.waitForLoadState('domcontentloaded');
      await expect(wizardAgain.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfgAgain = await wizardAgain.evaluate(() => window.electronAPI.getConfig());
      const statusReadyAgain = app.waitForEvent('window', { timeout: 30_000 });
      await wizardAgain.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfgAgain);
      win = await statusReadyAgain;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 30_000 });
      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();
      const providers = await win.evaluate(() => window.electronAPI.getProviders());
      expect(providers.data.some((p) => p.id === 'cold-stub')).toBe(true);
      await expect(win.locator('.wb-session-row.is-active')).toHaveCount(1, { timeout: 15_000 });

      // ④ 恢复结果：不 failed；原 steps 保留；有 provider 时新 steps 或显式 queued。
      const { final, recovered, statuses } = await waitForRecovery(win, sessionId, originalSteps.length);
      expect(final, `重启后未读到会话；状态序列=${statuses.join(' → ')}`).toBeTruthy();
      expect(final.status, `冷恢复不得 failed；状态序列=${statuses.join(' → ')}`).not.toBe('failed');
      expect(final.status, `冷恢复不得 cancelled；状态序列=${statuses.join(' → ')}`).not.toBe('cancelled');
      expect(recovered, `未见续跑副作用或 queued 可续跑态；状态序列=${statuses.join(' → ')}`).toBeTruthy();
      expect(recovered.status === 'queued' || recovered.steps.length > originalSteps.length,
        `状态=${recovered.status}，steps=${recovered.steps.length}/${originalSteps.length}`).toBe(true);

      const preserved = originalSteps.filter((s) => s.kind !== 'assistant');
      expect(preserved.length, '原会话应有可保留的非结论步骤').toBeGreaterThan(0);
      for (const original of preserved) {
        expect(
          final.steps.some((s) => s.kind === original.kind && s.summary === original.summary),
          `原步骤丢失：${original.kind}/${original.summary}`,
        ).toBe(true);
      }

      // UI 状态 chip 来源：shared.tsx StatusChip -> .localwb-status.is-*。
      await expect(win.locator('.localwb-status.is-fail')).toHaveCount(0, { timeout: 5_000 });
      await expect(win.locator('[data-testid="failure-card"]')).toHaveCount(0);

      const disk = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
      expect(disk.status).not.toBe('failed');
      expect(Array.isArray(disk.steps)).toBe(true);
      expect(disk.steps.length).toBeGreaterThanOrEqual(preserved.length);
      expect(stub.calls.length, '续跑应再次调用 stub').toBeGreaterThanOrEqual(2);
      await win.screenshot({ path: path.join(__dirname, '..', 'test-results', 'cold-resume.png') });
    } finally {
      if (app) await app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  // WB-01 反假绿：修复前 preload 的 LOCAL_AGENT_STATUSES 缺 queued，
  // oneOf('queued', 白名单, 'idle') ⇒ idle；本用例同时覆盖详情 getSession
  // 与摘要列表 listSessions 两条经 preload 的读路径，以及排队元数据透传。
  test('磁盘 queued 会话经 preload 投影仍为 queued（详情 + 列表 + 排队元数据）', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-bridge-queued-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-bridge-queued-ws-'));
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
      const wizard = await app.firstWindow();
      await wizard.waitForLoadState('domcontentloaded');
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      const statusReady = app.waitForEvent('window', { timeout: 30_000 });
      await wizard.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfg);
      let win = await statusReady;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });
      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();
      const created = await win.evaluate((workspaceRoot) => window.electronAPI.createSession({
        goal: '桥接 queued 投影回归', workspaceRoot, model: 'bridge-queued',
      }), workspace);
      expect(created.ok, '建会话应成功').toBe(true);
      const sessionId = created.data.id;

      // 退出后直接改盘为 queued + 排队元数据。启动收敛只处理 running /
      // waiting_approval，且无 provider 时不会把已 queued 的会话入队，状态稳定。
      await quitAppFully(app, userData);
      app = null;
      const sessionPath = path.join(userData, 'local-agent', 'sessions', `${sessionId}.json`);
      const fixture = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
      fixture.status = 'queued';
      fixture.resumeState = 'queued';
      fixture.resumeQueuePosition = 2;
      fixture.resumeQueueTotal = 3;
      fs.writeFileSync(sessionPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
      const diskBefore = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
      expect(diskBefore.status, '夹具必须先真实落盘为 queued').toBe('queued');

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
      const wizardAgain = await app.firstWindow();
      await wizardAgain.waitForLoadState('domcontentloaded');
      await expect(wizardAgain.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
      const cfgAgain = await wizardAgain.evaluate(() => window.electronAPI.getConfig());
      const statusReadyAgain = app.waitForEvent('window', { timeout: 30_000 });
      await wizardAgain.evaluate((c) => {
        void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
      }, cfgAgain);
      win = await statusReadyAgain;
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 30_000 });
      await win.locator('#workbench-tab').click();
      await expect(win.locator('#workbench-panel')).toBeVisible();

      // 详情路径：getSession → projectLocalSession → projectLocalSessionSummary。
      const detailEnvelope = await win.evaluate((id) => window.electronAPI.getSession(id), sessionId);
      expect(detailEnvelope.ok, 'getSession 应成功').toBe(true);
      const detail = detailEnvelope.data;
      expect(detail, 'getSession 应返回会话').toBeTruthy();
      expect(detail.status, '反假绿：修复前白名单缺 queued ⇒ oneOf 回退成 idle').toBe('queued');
      expect(detail.status).not.toBe('idle');
      expect(detail.resumeState).toBe('queued');
      expect(detail.resumeQueuePosition).toBe(2);
      expect(detail.resumeQueueTotal).toBe(3);

      // 列表路径：listSessions → projectLocalSessionSummary（摘要投影）。
      const listEnvelope = await win.evaluate(() => window.electronAPI.listSessions());
      expect(listEnvelope.ok, 'listSessions 应成功').toBe(true);
      const row = (listEnvelope.data ?? []).find((s) => s.id === sessionId);
      expect(row, 'listSessions 应包含该会话').toBeTruthy();
      expect(row.status, '反假绿：摘要列表在修复前同样被投影成 idle').toBe('queued');
      expect(row.status).not.toBe('idle');
      expect(row.resumeState).toBe('queued');
      expect(row.resumeQueuePosition).toBe(2);
      expect(row.resumeQueueTotal).toBe(3);

      const diskAfter = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
      expect(diskAfter.status, '磁盘状态不应被启动收敛改写').toBe('queued');
      await win.screenshot({ path: path.join(__dirname, '..', 'test-results', 'r2-bridge-queued.png') });
    } finally {
      if (app) await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
