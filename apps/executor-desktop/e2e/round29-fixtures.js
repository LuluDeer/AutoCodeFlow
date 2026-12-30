'use strict';

/**
 * R29 真 Electron e2e 共享夹具。
 *
 * 只在本进程内临时写 stub 入口 + 隔离 userData，不触碰开发者真实配置。
 * stub 在 main 进程装载前 patch ipcMain.handle，按通道返回固定 fixture，
 * 并把写操作（sendMessage / decideApproval / 思考档位 / 权限 / 归档 / 搜索）
 * 记录到 globalThis.__r29，测试通过 app.evaluate 读取真实过桥载荷。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { expect, _electron: electron } = require('@playwright/test');

const ELECTRON_BIN = require('electron');
const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');

const NOW = '2026-12-21T00:00:00.000Z';
const DEFAULT_WORKSPACE = '/tmp/qa-r29-ws';

const PROVIDER = {
  id: 'qa-provider',
  label: 'QA Provider',
  model: 'qa-model',
  baseUrlMasked: 'http://stub.local/v1',
  apiKeyMasked: true,
  apiKeyPlaintext: false,
  enabled: true,
};

const PROBE_CANDIDATES = [
  { id: 'stub-chat', baseUrl: 'http://stub.local/v1', model: 'stub-model', source: 'lm-studio' },
];

function makeSession(overrides = {}) {
  return {
    id: 'qa-ia-session',
    title: 'R29 e2e 会话',
    goal: '验证 R29 桌面路径',
    workspaceRoot: DEFAULT_WORKSPACE,
    status: 'succeeded',
    createdAt: NOW,
    updatedAt: NOW,
    model: 'qa-model',
    steps: [
      { seq: 1, kind: 'user', summary: '验证 R29 桌面路径', timestamp: NOW },
      { seq: 2, kind: 'assistant', summary: '已整理出三项风险', timestamp: NOW, stepId: 'qa-step-2' },
    ],
    approvals: [],
    ...overrides,
  };
}

function writeStub(spec = {}) {
  const payload = {
    sessions: spec.sessions || [makeSession()],
    providers: spec.providers || [PROVIDER],
    config: spec.config || {
      agentPermissionProfile: 'standard',
      agentCodeExecution: 'sandbox',
      uiLanguage: 'zh',
    },
    probeCandidates: spec.probeCandidates || PROBE_CANDIDATES,
    recentWorkspaces: spec.recentWorkspaces || [DEFAULT_WORKSPACE],
    workspaceFiles: spec.workspaceFiles || ['README.md', 'src/main.ts'],
    searchHits: spec.searchHits || [],
    searchError: spec.searchError || null,
    sendStatus: spec.sendStatus || 'running',
  };
  const file = path.join(
    os.tmpdir(),
    `acf-r29-stub-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`,
  );
  const lines = [
    "const electron = require('electron');",
    'const orig = electron.ipcMain.handle.bind(electron.ipcMain);',
    `const SPEC = ${JSON.stringify(payload)};`,
    'const SESSIONS = new Map(SPEC.sessions.map((s) => [s.id, JSON.parse(JSON.stringify(s))]));',
    'let CONFIG = JSON.parse(JSON.stringify(SPEC.config));',
    'const REC = globalThis.__r29 = { sendCalls: [], decideCalls: [], thoughtCalls: [], permissionCalls: [], scopedPlanCalls: [], archiveCalls: [], searchCalls: [], cancelCalls: [] };',
    'const clone = (value) => JSON.parse(JSON.stringify(value));',
    'const all = () => Array.from(SESSIONS.values()).map(clone);',
    'const ok = (data) => ({ ok: true, data });',
    'const get = (id) => SESSIONS.get(String(id));',
    'function save(next) { if (next && next.id) SESSIONS.set(next.id, next); return next ? clone(next) : null; }',
    'function patch(id, fields) { const cur = get(id); if (!cur) return null; return save({ ...cur, ...fields }); }',
    'electron.ipcMain.handle = (channel, listener) => {',
    "  if (channel === 'localAgent:listSessions' || channel === 'localAgent:listSessionsWithDeleted') {",
    '    return orig(channel, async () => ok(all()));',
    '  }',
    "  if (channel === 'localAgent:getSession') {",
    '    return orig(channel, async (_e, id) => ok(get(id) || null));',
    '  }',
    "  if (channel === 'localAgent:getProviders') {",
    '    return orig(channel, async () => ok(clone(SPEC.providers)));',
    '  }',
    "  if (channel === 'localAgent:probeLocalProviders') {",
    '    return orig(channel, async () => ok({ candidates: clone(SPEC.probeCandidates), failures: [] }));',
    '  }',
    "  if (channel === 'localAgent:readRecentWorkspaces') {",
    '    return orig(channel, async () => ok(clone(SPEC.recentWorkspaces)));',
    '  }',
    "  if (channel === 'localAgent:getConnectionStatus') {",
    "    return orig(channel, async () => ok({ state: 'connected', reason: 'ok', message: 'stub connected', checkedAt: '', baseUrlMasked: 'http://stub.local', version: '2.1.0' }));",
    '  }',
    "  if (channel === 'localAgent:listWorkspaceFiles') {",
    '    return orig(channel, async () => ok(clone(SPEC.workspaceFiles)));',
    '  }',
    "  if (channel === 'localAgent:listWorkspaceDir') {",
    '    return orig(channel, async (_e, input) => {',
    "      const relDir = input && typeof input.relDir === 'string' ? input.relDir : '';",
    "      const prefix = relDir === '' ? '' : relDir + '/';",
    '      const seen = new Set();',
    '      const entries = [];',
    '      for (const file of SPEC.workspaceFiles) {',
    "        if (typeof file !== 'string' || !file.startsWith(prefix)) continue;",
    '        const rest = file.slice(prefix.length);',
    '        if (!rest) continue;',
    "        const slash = rest.indexOf('/');",
    "        const name = slash < 0 ? rest : rest.slice(0, slash);",
    '        const path = prefix + name;',
    '        if (seen.has(path)) continue;',
    '        seen.add(path);',
    "        entries.push(slash < 0 ? { name, path, type: 'file', size: 12 } : { name, path, type: 'dir' });",
    '      }',
    '      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));',
    '      return ok({ entries, truncated: false, total: entries.length });',
    '    });',
    '  }',
    "  if (channel === 'localAgent:readWorkspaceFile') {",
    '    return orig(channel, async (_e, input) => {',
    "      const filePath = String(input && input.path ? input.path : '');",
    "      return ok({ path: filePath, content: 'stub content', size: 12 });",
    '    });',
    '  }',
    "  if (channel === 'localAgent:createSession') {",
    '    return orig(channel, async () => ok(clone(SPEC.sessions[0])));',
    '  }',
    "  if (channel === 'localAgent:sendMessage') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.sendCalls.push(clone(input || {}));',
    '      const cur = get(input && input.id);',
    "      if (!cur) return { ok: false, error: 'stub: session missing' };",
    '      const text = typeof (input && input.message) === "string" ? input.message : "";',
    '      const steps = Array.isArray(cur.steps) ? cur.steps.slice() : [];',
    '      if (text) {',
    '        const seq = steps.reduce((max, step) => Math.max(max, Number(step && step.seq) || 0), 0) + 1;',
    '        steps.push({ seq, stepId: `stub-user-${seq}`, kind: "user", summary: text.slice(0, 300), detail: text, timestamp: new Date().toISOString() });',
    '      }',
    '      const next = { ...cur, steps, status: SPEC.sendStatus, updatedAt: new Date().toISOString() };',
    '      SESSIONS.set(next.id, next);',
    '      return ok(clone(next));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:decideApproval') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.decideCalls.push(clone(input || {}));',
    '      const cur = get(input && input.id);',
    "      if (!cur) return { ok: false, error: 'stub: session missing' };",
    '      const approvals = (cur.approvals || []).map((item) => item.key === (input && input.key)',
    "        ? { ...item, status: input.decision === 'grant' ? 'granted' : 'denied', ...(input.scope ? { scope: input.scope } : {}), ...(typeof input.reason === 'string' ? { reason: input.reason } : {}) }",
    '        : item);',
    '      return ok(patch(cur.id, { approvals }));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:setSessionThoughtLevel') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.thoughtCalls.push(clone(input || {}));',
    '      const cur = get(input && input.id);',
    "      if (!cur) return { ok: false, error: 'stub: session missing' };",
    "      const level = input && typeof input.thoughtLevel === 'string' ? input.thoughtLevel : '';",
    '      const next = { ...cur };',
    "      if (level) next.thoughtLevel = level; else delete next.thoughtLevel;",
    '      return ok(save(next));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:approveScopedPlan') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.scopedPlanCalls.push(clone(input || {}));',
    '      const cur = get(input && input.sessionId);',
    "      if (!cur) return { ok: false, error: 'stub: session missing' };",
    "      const targetMode = input && input.targetMode === 'full_access' ? 'full_access' : 'guarded';",
    '      const session = patch(cur.id, { permissionMode: targetMode });',
    '      // preload.projectLocalPlanGrant 要求完整 LocalPlanApprovalGrant 契约（version/digest/scope/时间），',
    '      // 与 main/local-agent/service.ts 的真实回执同形，否则投影为 null 触发「返回格式错误」。',
    '      const approvedIds = Array.isArray(input && input.approvedStepIds) ? input.approvedStepIds : [];',
    '      const steps = Array.isArray(input && input.steps) ? input.steps : [];',
    '      return ok({',
    '        grant: {',
    '          version: 1,',
    '          planDigest: input && input.planDigest,',
    '          approvedStepIds: approvedIds,',
    '          skippedStepIds: steps.filter((s) => !approvedIds.includes(s.id)).map((s) => s.id),',
    '          targetMode,',
    '          allowedScope: input && input.allowedScope,',
    '          sessionId: cur.id,',
    '          approvedAt: new Date().toISOString(),',
    '        },',
    '        session,',
    '      });',
    '    });',
    '  }',
    "  if (channel === 'localAgent:setPermissionMode') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.permissionCalls.push(clone(input || {}));',
    '      return ok(patch(input && input.id, { permissionMode: input && input.permissionMode }));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:setSessionArchived') {",
    '    return orig(channel, async (_e, input) => {',
    '      REC.archiveCalls.push(clone(input || {}));',
    '      return ok(patch(input && input.id, { archived: Boolean(input && input.archived === true) }));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:searchSessions') {",
    '    return orig(channel, async (_e, query) => {',
    "      REC.searchCalls.push(typeof query === 'string' ? query : String(query));",
    '      if (SPEC.searchError) return { ok: false, error: SPEC.searchError };',
    '      return ok(clone(SPEC.searchHits));',
    '    });',
    '  }',
    "  if (channel === 'localAgent:cancel') {",
    '    return orig(channel, async (_e, id) => {',
    '      REC.cancelCalls.push(String(id));',
    '      return ok(get(id) || null);',
    '    });',
    '  }',
    "  if (channel === 'localAgent:markSessionRead') {",
    '    return orig(channel, async (_e, input) => ok(get(input && input.id) || null));',
    '  }',
    "  if (channel === 'config:get') {",
    '    return orig(channel, async () => ({ ...CONFIG }));',
    '  }',
    "  if (channel === 'config:save') {",
    '    return orig(channel, async (_e, next) => { CONFIG = { ...CONFIG, ...(next || {}) }; return { ok: true, data: { ...CONFIG } }; });',
    '  }',
    '  return orig(channel, listener);',
    '};',
    `require(${JSON.stringify(APP_ENTRY)});`,
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

async function waitForMainPage(app, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (await page.locator('.app').count()) return page;
      } catch {
        /* 窗口正在导航 */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('未找到主窗口 .app');
}

async function openWorkbench(app, size = { width: 1440, height: 900 }) {
  const first = await app.firstWindow();
  await first.waitForLoadState('domcontentloaded');
  const skip = first.locator('[data-testid="wizard-skip-local"]');
  if (await skip.count()) await skip.click();
  const win = await waitForMainPage(app);
  await app.evaluate(({ BrowserWindow }, nextSize) => {
    BrowserWindow.getAllWindows()[0]?.setSize(nextSize.width, nextSize.height);
  }, size);
  const panel = win.locator('#workbench-panel');
  if (!(await panel.isVisible().catch(() => false))) {
    await win.locator('[data-testid="mode-switch-workbench"]').click();
  }
  await expect(panel).toBeVisible({ timeout: 15000 });
  return { win, panel };
}

async function closeElectronApp(app) {
  let timer = null;
  try {
    const closed = await Promise.race([
      app.close().then(() => true).catch(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 10000); }),
    ]);
    if (closed === false) {
      try { app.process()?.kill('SIGKILL'); } catch { /* 已退出 */ }
    }
  } catch {
    /* 关闭失败不覆盖用例结论 */
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function launchRound29(spec = {}, options = {}) {
  const size = options.size || { width: 1440, height: 900 };
  const stubPath = writeStub(spec);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-r29-'));
  const env = {
    ...process.env,
    LANG: 'zh_CN.UTF-8',
    LC_ALL: 'zh_CN.UTF-8',
    ELECTRON_USER_DATA_DIR: userData,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', stubPath],
    env,
  });
  try {
    const opened = await openWorkbench(app, size);
    return {
      ...opened,
      app,
      userData,
      stubPath,
      async close() {
        await closeElectronApp(app);
        try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
        try { fs.rmSync(stubPath, { force: true }); } catch { /* ignore */ }
      },
    };
  } catch (error) {
    await closeElectronApp(app);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(stubPath, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

async function readRec(app) {
  return app.evaluate(() => globalThis.__r29);
}

async function waitForCalls(app, key, count, timeout = 8000) {
  await expect.poll(async () => {
    const rec = await readRec(app);
    return rec && Array.isArray(rec[key]) ? rec[key].length : 0;
  }, { timeout }).toBe(count);
  const rec = await readRec(app);
  return rec[key];
}

async function pushLocalAgentEvent(app, payload) {
  await app.evaluate(({ BrowserWindow }, event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents) win.webContents.send('localAgent:event', event);
    }
  }, payload);
}

module.exports = {
  APP_ENTRY,
  ELECTRON_BIN,
  NOW,
  DEFAULT_WORKSPACE,
  PROVIDER,
  makeSession,
  writeStub,
  launchRound29,
  readRec,
  waitForCalls,
  pushLocalAgentEvent,
};
