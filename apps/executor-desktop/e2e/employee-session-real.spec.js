// w14-desktop（第 13 批）：真 Electron 员工会话往返 e2e。
//
// 这是第 4 级「浏览器/真机」验收：用 Playwright `_electron.launch` 启动真实
// Electron 主进程 + 真实 renderer，走「中台操作台 → 与员工对话」入口，点提交
// 后观察 真 renderer → preload → IPC → 主进程 acf-console/employee-session.ts →
// 本地假 admin-api HTTP 的完整往返。
//
// 覆盖断言：
//   1) 已绑定 online：ConfigStore.personalNode 有全量 nodeId → HTTP JSON body
//      恰好 {prompt,title,nodeId}（nodeId 无截断、来自主进程绑定，不来自渲染层）；
//      renderer→IPC 入参恰好 {employeeId,prompt,title}（无 nodeId/token/设备字段）。
//   2) 未绑定（onLogout 清掉节点归属后 state=unauthenticated/nodeId=null）：
//      HTTP JSON body 恰好 {prompt,title}，**没有 nodeId 键**。
//   3) 403 / 429：renderer 错误条显示「员工会话发起失败，请重试。」，且
//      employee-session.ts 只被调用一次 → 只发一次 POST，不重试、不去 nodeId 重发。
//   4) 反假绿：把「body 无 nodeId」断言原样套到已绑定 online 的真实 body 上
//      必须转红（抛错）。否则该断言恒真、无牙。
//
// 运行（专用配置，不进默认 playwright.config.js 的离线冒烟集）：
//   cd apps/executor-desktop && npm run build
//   npx playwright test --config=e2e/playwright.employee-session.config.js
// 证据（evidence.json + 截图）默认写 /tmp/acf-desktop-r13，可用
// ACF_W14_EVIDENCE_DIR 覆盖。
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const { switchToTab } = require('./ia-navigation');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

// 只由 playwright.employee-session.config.js 加载时运行；默认离线冒烟配置
// (playwright.config.js) 也会 glob 到 *.spec.js，这里用 skip 避免误收（它需要
// 本地 HTTP stub 与 macOS/Windows safeStorage，不在零依赖冒烟范围内）。
const DEDICATED = process.env.ACF_W14_EMPLOYEE_SESSION_E2E === '1';
test.skip(!DEDICATED, 'w14 员工会话真 Electron 用例只走 playwright.employee-session.config.js');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const EVIDENCE_DIR = process.env.ACF_W14_EVIDENCE_DIR || '/tmp/acf-desktop-r13';

const FULL_NODE_ID = '11111111-2222-4333-8444-555555555555';
const EMPLOYEE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const PROMPT = '请帮我复盘季度报表';
const TITLE = '季度复盘';
const UNBOUND_PROMPT = '未绑定配置的提示词';
const UNBOUND_TITLE = '未绑定标题';

fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

const evidence = {
  task: 'w14-desktop',
  tree: 'tree-4fb24217b2da2749',
  kind: 'real-electron-e2e',
  generatedAt: new Date().toISOString(),
  command: 'cd apps/executor-desktop && npx playwright test --config=e2e/playwright.employee-session.config.js',
  realProcess: {
    isRealElectronProcess: null,
    declaration: 'Playwright _electron.launch 启动真实 Electron 主进程 + 真实 file:// renderer（非 jsdom / 非内存替身）',
    electronVersion: null,
    chromeVersion: null,
    nodeVersion: null,
    mainPid: null,
    rendererUrl: null,
    rendererUserAgent: null,
    isPackaged: null,
  },
  assertions: [],
  captured: {},
  screenshots: [],
  negativeControls: [],
  gaps: [
    'HTTP 层是本地 127.0.0.1 假 admin-api（非真 Nest/PG）；证明的是桌面侧 真 renderer→preload→IPC→main→HTTP 全链路。',
    '只在 macOS arm64 本机（Electron 45.3.2）实测；未在 Linux/CI headless 复跑。',
  ],
};

const shared = { onlineBody: null, unboundBody: null, onlineIpcInput: null };

function note(id, detail) {
  evidence.assertions.push({ id, detail });
}

function shotPath(name) {
  return path.join(EVIDENCE_DIR, name);
}

// ── 本地假 admin-api：记录每条请求的 method / url / body（e2e 的核心观测面） ──
function startAdminApiStub() {
  const calls = [];
  let employeeStatus = 200;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
      const url = req.url || '';
      const pathname = url.split('?')[0];
      calls.push({ method: req.method, url, pathname, body: parsed, authorization: req.headers.authorization || null });

      const send = (status, payload) => {
        const text = JSON.stringify(payload);
        res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
        res.end(text);
      };

      if (pathname === '/api/auth/login') {
        return send(200, {
          accessToken: 'w14-stub-access-token',
          refreshToken: 'w14-stub-refresh-token',
          expiresAt: Date.now() + 3_600_000,
          user: { id: 42, username: 'w14-admin', role: 'admin' },
        });
      }
      if (pathname === '/api/nodes/register') {
        return send(200, { id: FULL_NODE_ID, deviceFingerprint: 'desk-stub', status: 'online', lastHeartbeatAt: new Date().toISOString() });
      }
      if (/^\/api\/nodes\/[^/]+\/heartbeat$/.test(pathname)) {
        return send(200, { id: FULL_NODE_ID, status: 'online', lastHeartbeatAt: new Date().toISOString() });
      }
      if (/^\/api\/nodes\/[^/]+\/offline$/.test(pathname)) {
        return send(200, { ok: true });
      }
      if (/^\/api\/employee-desk\/[^/]+\/sessions$/.test(pathname)) {
        if (employeeStatus !== 200) {
          return send(employeeStatus, { code: employeeStatus * 100, message: `stub-${employeeStatus}` });
        }
        return send(200, {
          sessionId: 'sess-w14-1',
          threadId: 'thread-w14-1',
          status: 'pending',
          kind: 'employee_chat',
          employee: { id: EMPLOYEE_ID, name: '员工', version: 1 },
        });
      }
      if (pathname.startsWith('/api/')) return send(200, { code: 0, data: [] });
      return send(404, { message: 'stub not found' });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        calls,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        setEmployeeStatus(status) { employeeStatus = status; },
        employeePosts() {
          return calls.filter((c) => c.method === 'POST' && /^\/api\/employee-desk\/[^/]+\/sessions$/.test(c.pathname));
        },
        async close() {
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function launchApp(userData) {
  const env = { ...process.env };
  // 本会话的 runner 环境带 ELECTRON_RUN_AS_NODE=1（Electron 会走 Node 模式，
  // 主进程窗口永远起不来）——这里显式删除，保证是真正的 Electron GUI 进程。
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--lang=zh-CN', APP_ENTRY],
    env: {
      ...env,
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8',
      ELECTRON_USER_DATA_DIR: userData,
    },
  });
}

async function captureProcessFacts(app, win) {
  const main = await app.evaluate(({ app }) => ({
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    mainPid: process.pid,
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
  }));
  const renderer = await win.evaluate(() => ({
    rendererUrl: location.href,
    rendererUserAgent: navigator.userAgent,
  }));
  evidence.realProcess = { ...evidence.realProcess, ...main, ...renderer, isRealElectronProcess: true };
  evidence.runner = { nodeVersion: process.version, electronVersion: process.versions.electron ?? null };
  expect(main.electronVersion).toBeTruthy();
  expect(renderer.rendererUserAgent).toContain('Electron/');
  expect(renderer.rendererUrl.startsWith('file://')).toBe(true);
  expect(typeof main.mainPid).toBe('number');
  note('real-process', `electron=${main.electronVersion} chrome=${main.chromeVersion} pid=${main.mainPid} url=${renderer.rendererUrl}`);
}

// 主进程内可观测点（两条）：
//   a) ipcMain._invokeHandlers 的 acfConsole:startEmployeeSession handler 收到的
//      第一个参数 = preload ipcRenderer.invoke 的真实 IPC 入参（renderer→preload→IPC）；
//   b) employee-session.ts 的 module export startEmployeeSession 被调用次数 =
//      贯通到「主进程 employee-session.ts」的直接证据。
async function installMainSpies(app) {
  await app.evaluate(({ ipcMain, app }) => {
    const pathm = process.mainModule.require('path');
    const mod = process.mainModule.require(pathm.join(app.getAppPath(), 'acf-console', 'employee-session.js'));
    const state = { ipcInputs: [], employeeSessionCalls: 0 };
    globalThis.__acfW14Spy = state;
    const map = ipcMain._invokeHandlers;
    if (!map || typeof map.get !== 'function') throw new Error('ipcMain._invokeHandlers unavailable');
    const originalHandler = map.get('acfConsole:startEmployeeSession');
    if (typeof originalHandler !== 'function') throw new Error('acfConsole:startEmployeeSession handler missing');
    map.set('acfConsole:startEmployeeSession', (event, ...args) => {
      state.ipcInputs.push(JSON.parse(JSON.stringify(args)));
      return originalHandler(event, ...args);
    });
    const originalStart = mod.startEmployeeSession;
    mod.startEmployeeSession = function (...args) {
      state.employeeSessionCalls += 1;
      return originalStart.apply(this, args);
    };
  });
}

async function readMainSpy(app) {
  return app.evaluate(() => globalThis.__acfW14Spy);
}

// 打开中台操作台 → UI 登录（真表单）→ 等「与员工对话」入口 + personal node online。
async function openConsoleAndLogin(win, baseUrl) {
  const saved = await win.evaluate(async (url) => {
    const cfg = await window.electronAPI.getConfig();
    return window.electronAPI.saveConfig({ ...cfg, adminApiUrl: url });
  }, baseUrl);
  expect(saved && saved.ok, 'saveConfig(adminApiUrl) 应成功').toBe(true);

  await switchToTab(win, 'console');
  const loginForm = win.locator('.acfc-login');
  await expect(loginForm).toBeVisible({ timeout: 15000 });
  await loginForm.locator('input[autocomplete="username"]').fill('w14-admin');
  await loginForm.locator('input[type="password"]').fill('w14-password');
  await loginForm.locator('button[type="submit"]').click();

  await expect(win.locator('[data-testid="employee-session-panel"]')).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => {
    const st = await win.evaluate(() => window.electronAPI.personalNode.getStatus());
    return st && st.ok && st.data ? st.data.state : null;
  }, { timeout: 15000 }).toBe('online');
}

function fillEmployeeSessionForm(win, { employeeId, prompt, title }) {
  return (async () => {
    await win.locator('[data-testid="employee-session-employee-id"]').fill(employeeId);
    await win.locator('[data-testid="employee-session-prompt"]').fill(prompt);
    await win.locator('[data-testid="employee-session-title"]').fill(title);
  })();
}

// 反假绿用的「body 无 nodeId」判据（带牙：有 nodeId 键就报 violation）。
function noNodeIdViolations(body) {
  if (!body || typeof body !== 'object') return ['body-not-object'];
  const out = [];
  if (Object.prototype.hasOwnProperty.call(body, 'nodeId')) out.push('has nodeId property');
  for (const key of Object.keys(body)) {
    if (key !== 'nodeId' && /nodeid|token|device|fingerprint/i.test(key)) out.push(key);
  }
  return out;
}

function assertNoNodeIdBody(body) {
  const violations = noNodeIdViolations(body);
  if (violations.length) throw new Error(`body 不得含 nodeId/token/设备字段: ${violations.join(', ')}`);
}

test.describe.configure({ mode: 'serial' });
test.describe('w14-desktop 真 Electron 员工会话往返', () => {
  test('已绑定 online：真 UI 提交 → preload IPC → employee-session.ts → HTTP body 含全量 nodeId', async () => {
    const stub = await startAdminApiStub();
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-w14-online-'));
    let app;
    try {
      app = await launchApp(userData);
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15000 });
      await captureProcessFacts(app, win);
      await installMainSpies(app);

      await openConsoleAndLogin(win, stub.baseUrl);
      const pn = await win.evaluate(() => window.electronAPI.personalNode.getStatus());
      expect(pn.ok).toBe(true);
      expect(pn.data.state).toBe('online');
      expect(pn.data.nodeId).toBe(FULL_NODE_ID.slice(0, 8)); // 跨 bridge 只露前 8 位
      const disk = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
      expect(disk.personalNode.nodeId).toBe(FULL_NODE_ID); // ConfigStore 是主进程读的全量源

      await fillEmployeeSessionForm(win, { employeeId: EMPLOYEE_ID, prompt: PROMPT, title: TITLE });
      await win.locator('[data-testid="employee-session-submit"]').click();
      await expect(win.locator('[data-testid="employee-session-success"]')).toBeVisible({ timeout: 15000 });
      await expect(win.locator('[data-testid="employee-session-id"]')).toHaveText('sess-w14-1');

      const posts = stub.employeePosts();
      expect(posts).toHaveLength(1);
      const hit = posts[0];
      expect(hit.method).toBe('POST');
      expect(hit.pathname).toBe(`/api/employee-desk/${EMPLOYEE_ID}/sessions`);
      expect(hit.body).toEqual({ prompt: PROMPT, title: TITLE, nodeId: FULL_NODE_ID });
      expect(Object.keys(hit.body).sort()).toEqual(['nodeId', 'prompt', 'title']);
      expect('employeeId' in hit.body).toBe(false); // employeeId 只在 URL path
      for (const forbidden of ['token', 'accessToken', 'deviceFingerprint', 'fingerprint']) {
        expect(Object.prototype.hasOwnProperty.call(hit.body, forbidden)).toBe(false);
      }

      const spy = await readMainSpy(app);
      expect(spy.employeeSessionCalls).toBe(1);
      expect(spy.ipcInputs).toHaveLength(1);
      const ipcInput = spy.ipcInputs[0][0];
      expect(ipcInput).toEqual({ employeeId: EMPLOYEE_ID, prompt: PROMPT, title: TITLE });
      expect(Object.keys(ipcInput).sort()).toEqual(['employeeId', 'prompt', 'title']);
      expect('nodeId' in ipcInput).toBe(false);
      expect(JSON.stringify(ipcInput)).not.toContain('nodeId');
      shared.onlineBody = hit.body;
      shared.onlineIpcInput = ipcInput;

      note('online.http-body-exact', JSON.stringify(hit.body));
      note('online.ipc-input-exact', JSON.stringify(ipcInput));
      note('online.employee-session-calls', String(spy.employeeSessionCalls));
      evidence.captured.online = {
        employeeId: EMPLOYEE_ID,
        httpBody: hit.body,
        ipcInput,
        personalNodeState: pn.data.state,
        personalNodeViewNodeId: pn.data.nodeId,
        configStorePersonalNodeId: disk.personalNode.nodeId,
        employeeSessionCalls: spy.employeeSessionCalls,
      };

      await win.locator('[data-testid="employee-session-success"]').scrollIntoViewIfNeeded();
      const shot = shotPath('w14-employee-session-online-success.png');
      await win.screenshot({ path: shot, fullPage: true });
      evidence.screenshots.push(shot);
    } finally {
      if (app) await app.close();
      await stub.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('未绑定：onLogout 清掉 nodeId 后 HTTP body 恰好 {prompt,title}，无 nodeId 键', async () => {
    const stub = await startAdminApiStub();
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-w14-unbound-'));
    let app;
    try {
      app = await launchApp(userData);
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.locator('.app')).toHaveCount(1, { timeout: 15000 });
      await installMainSpies(app);
      await openConsoleAndLogin(win, stub.baseUrl); // 先到 online，再由 lifecycle 官方 onLogout 清绑定

      const afterLogout = await app.evaluate(async ({ app }) => {
        const pathm = process.mainModule.require('path');
        const main = process.mainModule.require(pathm.join(app.getAppPath(), 'index.js'));
        await main.personalNodeManager.onLogout();
        return main.personalNodeManager.getStatus();
      });
      expect(afterLogout.state).toBe('unauthenticated');
      expect(afterLogout.nodeId).toBe(null);
      const pn = await win.evaluate(() => window.electronAPI.personalNode.getStatus());
      expect(pn.data.state).toBe('unauthenticated');
      expect(pn.data.nodeId).toBe(null);
      const disk = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
      expect(Object.prototype.hasOwnProperty.call(disk.personalNode, 'nodeId')).toBe(false);

      await fillEmployeeSessionForm(win, { employeeId: EMPLOYEE_ID, prompt: UNBOUND_PROMPT, title: UNBOUND_TITLE });
      await win.locator('[data-testid="employee-session-submit"]').click();
      await expect(win.locator('[data-testid="employee-session-success"]')).toBeVisible({ timeout: 15000 });
      await expect(win.locator('[data-testid="employee-session-id"]')).toHaveText('sess-w14-1');

      const posts = stub.employeePosts();
      expect(posts).toHaveLength(1);
      const hit = posts[0];
      expect(hit.method).toBe('POST');
      expect(hit.pathname).toBe(`/api/employee-desk/${EMPLOYEE_ID}/sessions`);
      expect(hit.body).toEqual({ prompt: UNBOUND_PROMPT, title: UNBOUND_TITLE });
      expect(Object.keys(hit.body).sort()).toEqual(['prompt', 'title']);
      expect(Object.prototype.hasOwnProperty.call(hit.body, 'nodeId')).toBe(false);
      expect(noNodeIdViolations(hit.body)).toEqual([]);

      const spy = await readMainSpy(app);
      expect(spy.employeeSessionCalls).toBe(1);
      expect(spy.ipcInputs).toHaveLength(1);
      expect(spy.ipcInputs[0][0]).toEqual({ employeeId: EMPLOYEE_ID, prompt: UNBOUND_PROMPT, title: UNBOUND_TITLE });
      shared.unboundBody = hit.body;

      note('unbound.http-body-no-nodeid', JSON.stringify(hit.body));
      evidence.captured.unbound = {
        personalNodeState: afterLogout.state,
        personalNodeViewNodeId: pn.data.nodeId,
        configStoreHasNodeId: Object.prototype.hasOwnProperty.call(disk.personalNode, 'nodeId'),
        httpBody: hit.body,
      };

      await win.locator('[data-testid="employee-session-success"]').scrollIntoViewIfNeeded();
      const shot = shotPath('w14-employee-session-unbound-success.png');
      await win.screenshot({ path: shot, fullPage: true });
      evidence.screenshots.push(shot);
    } finally {
      if (app) await app.close();
      await stub.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  for (const statusCode of [403, 429]) {
    test(`${statusCode}：renderer 错误条显示且只调用一次（不重试、不去 nodeId 重发）`, async () => {
      const stub = await startAdminApiStub();
      const userData = fs.mkdtempSync(path.join(os.tmpdir(), `acf-w14-${statusCode}-`));
      let app;
      try {
        app = await launchApp(userData);
        const win = await app.firstWindow();
        await win.waitForLoadState('domcontentloaded');
        await expect(win.locator('.app')).toHaveCount(1, { timeout: 15000 });
        await installMainSpies(app);
        await openConsoleAndLogin(win, stub.baseUrl);
        stub.setEmployeeStatus(statusCode);

        await fillEmployeeSessionForm(win, { employeeId: EMPLOYEE_ID, prompt: `被拒绝-${statusCode}`, title: `${statusCode} 标题` });
        await win.locator('[data-testid="employee-session-submit"]').click();
        const alert = win.locator('[data-testid="employee-session-panel"] [role="alert"]');
        await expect(alert).toBeVisible({ timeout: 15000 });
        await expect(alert).toHaveText('员工会话发起失败，请重试。');
        await expect(alert.locator('button')).toHaveCount(0); // 终态：不挂重试按钮
        await win.waitForTimeout(1200);

        const posts = stub.employeePosts();
        expect(posts).toHaveLength(1); // 只调用一次；等待 1.2s 后仍为 1（无自动重试）
        expect(posts[0].body.nodeId).toBe(FULL_NODE_ID); // 失败后也绝不去掉 nodeId 重发
        const spy = await readMainSpy(app);
        expect(spy.employeeSessionCalls).toBe(1);
        expect(spy.ipcInputs).toHaveLength(1);
        await expect(win.locator('[data-testid="employee-session-success"]')).toHaveCount(0);

        note(`${statusCode}.error-bar`, await alert.textContent());
        note(`${statusCode}.single-call`, `employeePosts=${posts.length} employeeSessionCalls=${spy.employeeSessionCalls}`);
        evidence.captured[`status${statusCode}`] = {
          statusCode,
          employeePosts: posts.length,
          employeeSessionCalls: spy.employeeSessionCalls,
          errorBarText: await alert.textContent(),
          retryButtons: await alert.locator('button').count(),
          body: posts[0].body,
        };

        await alert.scrollIntoViewIfNeeded();
        const shot = shotPath(`w14-employee-session-${statusCode}-error.png`);
        await win.screenshot({ path: shot, fullPage: true });
        evidence.screenshots.push(shot);
      } finally {
        if (app) await app.close();
        await stub.close();
        fs.rmSync(userData, { recursive: true, force: true });
      }
    });
  }

  test('反假绿：body 无 nodeId 断言对含 nodeId 的真实 body 必须转红', async () => {
    // 正常顺序跑全量文件时，前两个用例已把真实 body 存进 shared；单跑本用例时
    // 用同形状常量兜底（仍是已被前序用例证实过的同一 shape）。
    const boundBody = shared.onlineBody || { prompt: PROMPT, title: TITLE, nodeId: FULL_NODE_ID };
    const unboundBody = shared.unboundBody || { prompt: UNBOUND_PROMPT, title: UNBOUND_TITLE };

    // 正控：未绑定 body 过断言（不抛）。
    expect(() => assertNoNodeIdBody(unboundBody)).not.toThrow();
    // 负控/转红：把同一断言原样套到含 nodeId 的真实 online body → 必须抛。
    expect(noNodeIdViolations(boundBody).length).toBeGreaterThan(0);
    let thrown = '';
    try {
      assertNoNodeIdBody(boundBody);
    } catch (err) {
      thrown = err instanceof Error ? err.message : String(err);
    }
    expect(thrown).toContain('nodeId');

    // 「恒真变异体」杀死演示：把同一断言改成永远放行（恒真），它对含 nodeId 的
    // boundBody 也不抛 —— 这才是被本用例锁死的假绿形态。真实判据必须抛、变异体
    // 必须不抛，两者同时成立才说明这条断言有牙。
    const alwaysTrueMutant = () => [];
    expect(alwaysTrueMutant(boundBody)).toEqual([]); // 变异体放过 boundBody（假绿形态）
    expect(() => assertNoNodeIdBody(boundBody)).toThrow(/nodeId/); // 真实判据不平移成恒真

    evidence.negativeControls.push({
      id: 'no-nodeid-assertion-on-bound-body',
      expectation: 'must turn red (throw) on bound body; must not throw on unbound body',
      boundBodyKeys: Object.keys(boundBody),
      realAssertionThrew: thrown,
      alwaysTrueMutantWouldPass: true,
      mutantKilled: thrown.includes('nodeId'),
      unboundBodyPasses: noNodeIdViolations(unboundBody).length === 0,
    });
    note('anti-false-green.bound-body-red', thrown);
    note('anti-false-green.mutant-killed', 'always-true mutant passes boundBody; real assertion throws');

    // 截图不适用：这是纯断言负控，没有新 UI 状态（前序截图已覆盖）。
  });
});

test.afterAll(() => {
  evidence.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'evidence.json'), JSON.stringify(evidence, null, 2));
});
