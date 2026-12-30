/**
 * R22 审批 scope / 拒绝理由透传自检（纯 Node，不依赖浏览器/Electron）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/approval-scope.selftest.mjs
 *
 * 覆盖：
 *  ① api.decideApproval：scope/reason 经 view-model.decisionOptions 归一后过桥；
 *     缺省/非法/空值不产生多余键（旧三键载荷逐字节不变）；
 *  ② dev-mock decideApproval：scope 落 approval.scope（缺省 once）、deny reason 回写、
 *     session/workspace 写按精确指纹覆盖的 approvalRules、旧 tool 名规则被拒、无 tool/once 不写规则；
 *  ③ 真实 dev-mock 桥 + api 层端到端（内存替身，不启动 Electron）；
 *  ④ 接线源码锚点。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

function compileTs(file) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

/** 相对 TS 模块加载器：真实加载 api.ts / view-model.ts / dev-mock 模块，不注入假被测函数。 */
function createFsTsLoader() {
  const cache = new Map();
  function resolveFile(fromFile, spec) {
    const base = resolve(dirname(fromFile), spec);
    if (existsSync(`${base}.ts`)) return `${base}.ts`;
    if (existsSync(base) && statSync(base).isFile()) return base;
    if (existsSync(resolve(base, 'index.ts'))) return resolve(base, 'index.ts');
    throw new Error(`approval-scope selftest: 无法解析 ${spec}（来自 ${fromFile}）`);
  }
  function load(file) {
    const absolute = resolve(file);
    const cached = cache.get(absolute);
    if (cached) return cached.exports;
    const mod = { exports: {} };
    cache.set(absolute, mod);
    const js = compileTs(absolute);
    new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
      if (!spec.startsWith('.')) {
        throw new Error(`approval-scope selftest: 外部依赖 ${spec}（来自 ${absolute}）`);
      }
      return load(resolveFile(absolute, spec));
    });
    return mod.exports;
  }
  return { load };
}

const loader = createFsTsLoader();
const api = loader.load(resolve(here, 'api.ts'));
const viewModel = loader.load(resolve(here, 'view-model.ts'));
const localAgentChannels = loader.load(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'));
const devMockApi = loader.load(resolve(here, '..', 'dev-mock-api.ts'));

// 直接加载 main 侧真实 approval-facts.ts（唯一外部依赖 node:crypto 由 Node 提供）
const nodeRequire = createRequire(import.meta.url);
const mainFactsFile = resolve(here, '..', '..', 'main', 'local-agent', 'approval-facts.ts');
const mainFactsModule = { exports: {} };
new Function('exports', 'module', 'require', compileTs(mainFactsFile))(
  mainFactsModule.exports,
  mainFactsModule,
  (spec) => (spec === 'node:crypto' ? nodeRequire('node:crypto') : nodeRequire(spec)),
);
const mainFacts = mainFactsModule.exports;
const mockFp = localAgentChannels;
const FP_NPM_TEST = mockFp.deriveMockApprovalRuleFingerprint('run_command', 'npm test');
const FP_BUILD_RENDERER = mockFp.deriveMockApprovalRuleFingerprint(
  'run_command',
  '命令：npm run typecheck:renderer && npm run build:renderer\n工作目录：/Users/zou/project/AutoCodeFlow/apps/executor-desktop',
);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ── ① api.decideApproval：payload 归一（真实 api.ts + 真实 view-model.ts）────────
{
  const stubSession = {
    id: 'sess-api',
    title: '审批 payload 自检',
    goal: '审批 payload 自检',
    workspaceRoot: 'demo',
    status: 'succeeded',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'local/demo',
    steps: [],
    approvals: [],
  };
  const payloads = [];
  const hadElectronAPI = hasOwn(globalThis, 'electronAPI');
  const savedElectronAPI = globalThis.electronAPI;
  globalThis.electronAPI = {
    decideApproval: async (payload) => {
      payloads.push(payload);
      return { ok: true, data: stubSession };
    },
  };
  try {
    // a) scope:'session' + 带空白 reason → trim 后过桥
    const result = await api.decideApproval({
      id: 'sess-1',
      key: 'appr-1',
      decision: 'grant',
      scope: 'session',
      reason: '  理由  ',
    });
    assert.equal(payloads.length, 1, 'a) 调用桥一次');
    assert.deepEqual(payloads[0], {
      id: 'sess-1',
      key: 'appr-1',
      decision: 'grant',
      scope: 'session',
      reason: '理由',
    }, 'a) scope/reason 原样过桥且 reason trim');
    assert.deepEqual(Object.keys(payloads[0]), ['id', 'key', 'decision', 'scope', 'reason'], 'a) 字段顺序稳定');
    assert.deepEqual(result, stubSession, 'a) 桥返回 data 原样透传');

    // b) 缺省：payload 只有 id/key/decision，绝不出现 undefined 键
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'deny' });
    assert.deepEqual(payloads.at(-1), { id: 'sess-1', key: 'appr-1', decision: 'deny' }, 'b) 缺省旧三键载荷');
    assert.deepEqual(Object.keys(payloads.at(-1)), ['id', 'key', 'decision'], 'b) 无多余键');
    assert.equal('scope' in payloads.at(-1), false, 'b) 不出现 scope 键');
    assert.equal('reason' in payloads.at(-1), false, 'b) 不出现 reason 键');

    // c) 非法 scope（all 等）被丢弃；空 reason 被丢弃
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'grant', scope: 'all', reason: '   ' });
    assert.deepEqual(payloads.at(-1), { id: 'sess-1', key: 'appr-1', decision: 'grant' }, 'c) 非法 scope + 空 reason 被丢弃');
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'grant', scope: 'once', reason: '\n\t ' });
    assert.deepEqual(payloads.at(-1), { id: 'sess-1', key: 'appr-1', decision: 'grant' }, 'c) once 与旧行为一致：不下发 scope');
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'deny', scope: 'workspace', reason: ' 理由 ' });
    assert.deepEqual(payloads.at(-1), {
      id: 'sess-1',
      key: 'appr-1',
      decision: 'deny',
      scope: 'workspace',
      reason: '理由',
    }, 'c) workspace scope + deny reason 正常过桥');
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'deny', reason: 42 });
    assert.deepEqual(payloads.at(-1), { id: 'sess-1', key: 'appr-1', decision: 'deny' }, 'c) 非字符串 reason 被丢弃');
    await api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'deny', reason: 'x'.repeat(600) });
    assert.equal(payloads.at(-1).reason.length, 500, 'c) reason 限长 500（decisionOptions 归一）');
    assert.deepEqual(viewModel.decisionOptions('all', '  '), {}, 'c) decisionOptions 非法/空值归一为空对象');
    assert.deepEqual(viewModel.decisionOptions('workspace', '  允许写入  '), {
      scope: 'workspace',
      reason: '允许写入',
    }, 'c) decisionOptions 归一 workspace + trim');

    // 非法 decision 仍就地拒绝且不调用桥
    const before = payloads.length;
    await assert.rejects(
      () => api.decideApproval({ id: 'sess-1', key: 'appr-1', decision: 'maybe' }),
      /审批决策只能是 grant 或 deny/,
    );
    assert.equal(payloads.length, before, '非法 decision 不触发桥调用');
  } finally {
    if (hadElectronAPI) globalThis.electronAPI = savedElectronAPI;
    else delete globalThis.electronAPI;
  }
}

// ── ② dev-mock decideApproval：scope/reason/approvalRules ────────────────────
function mockApproval(overrides = {}) {
  return {
    key: 'appr-1',
    title: '运行命令',
    detail: 'npm test',
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'pending',
    scope: 'once',
    tool: 'run_command',
    ...overrides,
  };
}

function mockSession(approvals, extra = {}) {
  return {
    id: 'sess-mock',
    title: '审批 scope 自检',
    goal: '审批 scope 自检',
    workspaceRoot: 'AutoCodeFlow',
    status: 'waiting_approval',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'local/demo',
    steps: [],
    approvals,
    ...extra,
  };
}

function createMockHarness(session) {
  const listeners = {
    agent: new Set(),
    status: new Set(),
    log: new Set(),
    history: new Set(),
    config: new Set(),
  };
  const events = [];
  const state = { sessions: { [session.id]: session }, configState: {} };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const mockChannels = localAgentChannels.createLocalAgentChannels({
    state,
    listeners,
    emitAgent: (event) => events.push(event),
    emitStatus: () => {},
    now: Date.now(),
    iso: (offsetMs) => new Date(offsetMs).toISOString(),
    clone,
    toSummary: (s) => ({
      id: s.id,
      title: s.title,
      goal: s.goal,
      workspaceRoot: s.workspaceRoot,
      status: s.status,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      model: s.model,
    }),
  });
  return { state, events, mockChannels };
}

// d1) session scope grant：approval.scope=session，approvalRules 记录 run_command（返回值 + 状态 + 事件）
{
  const harness = createMockHarness(mockSession([mockApproval()]));
  const res = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-1',
    decision: 'grant',
    scope: 'session',
  });
  assert.equal(res.ok, true, 'd1) session grant 成功');
  assert.equal(res.data.approvals[0].status, 'granted', 'd1) approval 状态 granted');
  assert.equal(res.data.approvals[0].scope, 'session', 'd1) approval.scope=session');
  assert.deepEqual(res.data.approvalRules, [{ tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'grant', scope: 'session' }], 'd1) 返回 clone 含 approvalRules');
  assert.deepEqual(
    harness.state.sessions['sess-mock'].approvalRules,
    [{ tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'grant', scope: 'session' }],
    'd1) session 状态写入 approvalRules',
  );
  assert.notEqual(res.data, harness.state.sessions['sess-mock'], 'd1) 返回的是 clone');
  assert.notEqual(res.data.approvalRules, harness.state.sessions['sess-mock'].approvalRules, 'd1) approvalRules 也是 clone');
  const lastEvent = harness.events.at(-1);
  assert.equal(lastEvent.type, 'done', 'd1) 仍发 done 事件');
  assert.deepEqual(lastEvent.session.approvalRules, [{ tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'grant', scope: 'session' }], 'd1) 事件 session 含 approvalRules');
}

// d2) deny + reason + workspace scope：approval.reason 回写、approval.scope=workspace、规则 decision=deny
{
  const harness = createMockHarness(mockSession([mockApproval()]));
  const res = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-1',
    decision: 'deny',
    scope: 'workspace',
    reason: '  理由  ',
  });
  assert.equal(res.data.approvals[0].status, 'denied', 'd2) approval 状态 denied');
  assert.equal(res.data.approvals[0].reason, '理由', 'd2) deny reason 回写 approval.reason');
  assert.equal(res.data.approvals[0].scope, 'workspace', 'd2) approval.scope=workspace');
  assert.deepEqual(res.data.approvalRules, [{ tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'deny', scope: 'workspace' }], 'd2) workspace scope 也记录 approvalRules');
}

// d3) 无 scope：approval.scope=once，不产生 approvalRules；非法 scope 也归一 once
{
  const harness = createMockHarness(mockSession([mockApproval()]));
  const res = await harness.mockChannels.decideApproval({ id: 'sess-mock', key: 'appr-1', decision: 'grant' });
  assert.equal(res.data.approvals[0].scope, 'once', 'd3) 缺省 scope=once');
  assert.equal('approvalRules' in res.data, false, 'd3) 无 scope 不产生 approvalRules 键');
  assert.equal(res.data.approvalRules, undefined, 'd3) 无 scope approvalRules 为 undefined');
  const again = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-1',
    decision: 'grant',
    scope: 'all',
  });
  assert.equal(again.data.approvals[0].scope, 'once', 'd3) 非法 scope 归一 once');
  assert.equal('approvalRules' in again.data, false, 'd3) 非法 scope 不产生 approvalRules');
}

// d4) deny 但 reason 为空：不写 approval.reason；scope session 仍记 deny 规则
{
  const harness = createMockHarness(mockSession([mockApproval()]));
  const res = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-1',
    decision: 'deny',
    scope: 'session',
    reason: '   ',
  });
  assert.equal('reason' in res.data.approvals[0], false, 'd4) 空 reason 不写 approval.reason');
  assert.deepEqual(res.data.approvalRules, [{ tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'deny', scope: 'session' }], 'd4) deny + session 仍记规则');
}

// d5) 同 tool 覆盖：第二次选择覆盖第一条规则，不追加重复项
{
  const harness = createMockHarness(mockSession([
    mockApproval({ key: 'appr-1' }),
    mockApproval({ key: 'appr-2' }),
  ]));
  await harness.mockChannels.decideApproval({ id: 'sess-mock', key: 'appr-1', decision: 'grant', scope: 'session' });
  assert.deepEqual(harness.state.sessions['sess-mock'].approvalRules, [
    { tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'grant', scope: 'session' },
  ], 'd5) 第一条规则写入');
  const res = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-2',
    decision: 'deny',
    scope: 'workspace',
    reason: '理由',
  });
  assert.deepEqual(res.data.approvalRules, [
    { tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'deny', scope: 'workspace' },
  ], 'd5) 同 tool 覆盖为最新选择（不重复）');
}

// d6) approval.tool 为空：即使 scope=session 也不写 approvalRules
{
  const harness = createMockHarness(mockSession([mockApproval({ tool: '' })]));
  const res = await harness.mockChannels.decideApproval({
    id: 'sess-mock',
    key: 'appr-1',
    decision: 'grant',
    scope: 'session',
  });
  assert.equal(res.data.approvals[0].scope, 'session', 'd6) scope 仍写 session');
  assert.equal('approvalRules' in res.data, false, 'd6) 空 tool 不写 approvalRules');
  const missingSession = await harness.mockChannels.decideApproval({ id: 'no-such', key: 'appr-1', decision: 'grant' });
  assert.deepEqual(missingSession, { ok: false, error: 'Session not found' }, 'd6) 缺 session 语义不变');
}

// d7) 同 tool 不同参：各自精确指纹，互不覆盖；旧按 tool 名规则被拒
{
  const harness = createMockHarness(mockSession([
    mockApproval({ key: 'appr-1', detail: 'npm test' }),
    mockApproval({ key: 'appr-2', detail: 'npm run build' }),
  ], { approvalRules: [{ tool: 'run_command', decision: 'deny', scope: 'session' }] }));
  await harness.mockChannels.decideApproval({ id: 'sess-mock', key: 'appr-1', decision: 'grant', scope: 'session' });
  const r2 = await harness.mockChannels.decideApproval({ id: 'sess-mock', key: 'appr-2', decision: 'grant', scope: 'session' });
  const fp2 = mockFp.deriveMockApprovalRuleFingerprint('run_command', 'npm run build');
  assert.notEqual(FP_NPM_TEST, fp2, 'd7) 同 tool 不同参指纹不同');
  assert.deepEqual(r2.data.approvalRules, [
    { tool: 'run_command', fingerprint: FP_NPM_TEST, decision: 'grant', scope: 'session' },
    { tool: 'run_command', fingerprint: fp2, decision: 'grant', scope: 'session' },
  ], 'd7) 两条规则按精确指纹共存且旧 tool 名规则被拒');
  assert.equal(mockFp.normalizeMockApprovalRule({ tool: 'run_command', decision: 'grant', scope: 'session' }), null, 'd7) 无指纹旧规则归一化直接为 null');
}

// ③-a) dev-mock 与 main 指纹算法逐例一致（含 CRLF / 空白归一）
{
  const cases = [
    ['run_command', 'npm test'],
    ['run_command', 'npm run build'],
    ['  run_command  ', '  echo hi\r\nbye  '],
    ['local.trialRun', ''],
  ];
  for (const [tool, detail] of cases) {
    assert.equal(
      mockFp.deriveMockApprovalRuleFingerprint(tool, detail),
      mainFacts.deriveApprovalRuleFingerprint(tool, detail),
      '③-a) dev-mock 与 main 指纹一致：' + tool,
    );
  }
  const expected = createHash('sha256').update('run_command\nnpm test').digest('hex').slice(0, 16);
  assert.equal(FP_NPM_TEST, expected, '③-a) 指纹为 sha256(tool+换行+归一化detail)[:16]');
}

// ── ③ 真实 dev-mock-api 桥 + api.decideApproval 端到端（内存替身）──────────────
{
  const hadWindow = hasOwn(globalThis, 'window');
  const savedWindow = globalThis.window;
  const hadElectronAPI = hasOwn(globalThis, 'electronAPI');
  const savedElectronAPI = globalThis.electronAPI;

  const installFreshMock = () => {
    const fakeWindow = {};
    globalThis.window = fakeWindow;
    devMockApi.installDevMockElectronApi();
    assert.ok(fakeWindow.electronAPI, '③ dev-mock 安装 electronAPI');
    globalThis.electronAPI = fakeWindow.electronAPI;
    return fakeWindow.electronAPI;
  };

  try {
    // grant + session scope
    let bridge = installFreshMock();
    const granted = await api.decideApproval({
      id: 'sess-ui-redesign',
      key: 'appr-build-renderer',
      decision: 'grant',
      scope: 'session',
      reason: '  理由  ',
    });
    assert.equal(granted.approvals[0].status, 'granted', '③ grant 经真实 mock 落状态');
    assert.equal(granted.approvals[0].scope, 'session', '③ grant 的 scope 经真实 mock 落状态');
    assert.deepEqual(granted.approvalRules, [
      { tool: 'run_command', fingerprint: FP_BUILD_RENDERER, decision: 'grant', scope: 'session' },
    ], '③ grant 的 approvalRules 经真实 mock 落状态');
    const fetched = await bridge.getSession('sess-ui-redesign');
    assert.equal(fetched.ok, true);
    assert.deepEqual(fetched.data.approvalRules, [
      { tool: 'run_command', fingerprint: FP_BUILD_RENDERER, decision: 'grant', scope: 'session' },
    ], '③ getSession 读回 approvalRules');

    // deny + reason + workspace scope（重新安装一份干净 mock）
    bridge = installFreshMock();
    const denied = await api.decideApproval({
      id: 'sess-ui-redesign',
      key: 'appr-build-renderer',
      decision: 'deny',
      scope: 'workspace',
      reason: '  理由  ',
    });
    assert.equal(denied.approvals[0].status, 'denied', '③ deny 经真实 mock 落状态');
    assert.equal(denied.approvals[0].reason, '理由', '③ deny 理由经 api trim 后落到 approval.reason');
    assert.equal(denied.approvals[0].scope, 'workspace', '③ deny 的 workspace scope 落状态');
    assert.deepEqual(denied.approvalRules, [
      { tool: 'run_command', fingerprint: FP_BUILD_RENDERER, decision: 'deny', scope: 'workspace' },
    ], '③ deny 的 workspace 规则落状态');

    // 缺省（无 scope/reason）经真实 mock：scope=once，无 approvalRules
    bridge = installFreshMock();
    const legacy = await api.decideApproval({
      id: 'sess-ui-redesign',
      key: 'appr-build-renderer',
      decision: 'grant',
    });
    assert.equal(legacy.approvals[0].scope, 'once', '③ 缺省 scope 落 once');
    assert.equal('approvalRules' in legacy, false, '③ 缺省不产生 approvalRules');
    assert.ok(bridge, '③ mock 桥存在');
  } finally {
    if (hadWindow) globalThis.window = savedWindow;
    else delete globalThis.window;
    if (hadElectronAPI) globalThis.electronAPI = savedElectronAPI;
    else delete globalThis.electronAPI;
  }
}

// ── ④ 接线源码锚点 ──────────────────────────────────────────────────────────
{
  const apiSrc = readFileSync(resolve(here, 'api.ts'), 'utf8');
  const vmSrc = readFileSync(resolve(here, 'view-model.ts'), 'utf8');
  const channelsSrc = readFileSync(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'), 'utf8');
  const controllerSrc = readFileSync(
    resolve(here, 'components', 'useLocalWorkbenchController.ts'),
    'utf8',
  );
  const preloadSrc = readFileSync(resolve(here, '..', '..', 'preload', 'index.ts'), 'utf8');

  assert.ok(
    apiSrc.includes('decisionOptions(input?.scope, input?.reason)'),
    '④ api.decideApproval 用 view-model.decisionOptions 归一 scope/reason',
  );
  assert.match(
    apiSrc,
    /const payload = \{[\s\S]*?\.\.\.decisionOptions\(input\?\.scope, input\?\.reason\),[\s\S]*?\};/,
    '④ decisionOptions 结果展开进 decideApproval payload',
  );
  assert.ok(vmSrc.includes('export function decisionOptions('), '④ view-model 导出 decisionOptions');
  assert.ok(
    channelsSrc.includes('applyMockApprovalDecision(s, input)'),
    '④ dev-mock decideApproval 使用 scope/reason 归一 helper',
  );
  assert.ok(channelsSrc.includes('session.approvalRules = rules'), '④ dev-mock 写 session.approvalRules');
  assert.ok(channelsSrc.includes('computeSha256Hex'), '④ dev-mock 指纹复用纯 JS SHA-256');
  assert.ok(channelsSrc.includes('deriveMockApprovalRuleFingerprint('), '④ dev-mock 审批决策按精确指纹落规则');
  assert.ok(
    controllerSrc.includes('decisionOptions(extras?.scope, extras?.reason)'),
    '④ controller 归一 UI scope/reason',
  );
  assert.ok(
    controllerSrc.includes('api.decideApproval({ id, key, decision, ...options })'),
    '④ controller 将归一后的 scope/reason 传给 api.decideApproval',
  );
  const preloadAt = preloadSrc.indexOf("ipcRenderer.invoke('localAgent:decideApproval'");
  assert.ok(preloadAt >= 0, '④ preload 过桥 localAgent:decideApproval');
  const preloadBlock = preloadSrc.slice(preloadAt, preloadAt + 800);
  assert.ok(preloadBlock.includes('scope') && preloadBlock.includes('reason'), '④ preload 透传 scope/reason');
}

console.log('approval-scope.selftest.mjs: all assertions passed');
