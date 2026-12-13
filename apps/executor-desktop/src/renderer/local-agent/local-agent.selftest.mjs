/**
 * L-UI renderer 纯函数自检（local-agent/**）。
 *
 * 不跑 tsc/vite/jest：用 typescript.transpileModule 把 view-model.ts 转成 CJS
 * 后在内存里求值，直接断言纯函数分支。覆盖 ≥5 例（当前 11 组）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const source = readFileSync(resolve(root, 'view-model.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  fileName: 'view-model.ts',
}).outputText;
const mod = { exports: {} };
const requireShim = (spec) => {
  if (spec === './types') return { RELAY_MODEL_ID: '__relay__' };
  // view-model 的纯预算模块（零依赖）；loadTsModule 是函数声明，此处可直接调用。
  if (spec === './context-budget') return loadTsModule(resolve(root, 'context-budget.ts'));
  throw new Error(`local-agent selftest 出现未注入依赖 ${spec}`);
};
new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
const vm = mod.exports;

/** 通用：把 TS 源转 CJS 后在内存里求值（依赖必须显式注入，缺一个就红）。 */
function loadTsModule(file, deps = {}, sourceOverride) {
  const sourceText = sourceOverride ?? readFileSync(file, 'utf8');
  const output = ts.transpileModule(sourceText, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
    fileName: file,
  }).outputText;
  const loaded = { exports: {} };
  new Function('exports', 'module', 'require', output)(loaded.exports, loaded, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`local-agent selftest 出现未注入依赖 ${spec}`);
  });
  return loaded.exports;
}

/** preload/index.ts 依赖 electron；这里注入最小 IPC 替身并追加测试导出，驱动真实投影分支。 */
function loadPreloadForTest() {
  const preloadFile = resolve(root, '..', '..', 'preload', 'index.ts');
  const electronMock = {
    contextBridge: { exposeInMainWorld: () => undefined },
    ipcRenderer: { sendSync: () => null, on: () => () => undefined, invoke: async () => ({}) },
  };
  return loadTsModule(preloadFile, {
    electron: electronMock,
    './bridge-args': loadTsModule(resolve(root, '..', '..', 'preload', 'bridge-args.ts')),
    './local-app-control-view': loadTsModule(resolve(root, '..', '..', 'preload', 'local-app-control-view.ts')),
    '../main/switch-tab-buffer': loadTsModule(resolve(root, '..', '..', 'main', 'switch-tab-buffer.ts')),
  }, `${readFileSync(preloadFile, 'utf8')}\nexport { safeLocalText, projectLocalStep, projectLocalApproval, projectLocalSessionExport };\n`);
}

const session = (id, updatedAt, status = 'idle') => ({
  id,
  title: id,
  goal: id,
  workspaceRoot: 'demo',
  status,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt,
  model: 'local/demo',
  steps: [],
  approvals: [],
});

// ① ok:true 信封透传 data
assert.deepEqual(
  vm.normalizeEnvelope({ ok: true, data: { deleted: true } }, 'fallback'),
  { ok: true, data: { deleted: true } },
);

// ② ok:false 用主进程 error，不吞错
assert.throws(
  () => vm.normalizeEnvelope({ ok: false, error: ' 目录不可写 ' }, 'fallback'),
  /目录不可写/,
);

// ③ 非对象信封 / 缺 data 键都显式失败
assert.throws(() => vm.readEnvelopeData(undefined, 'fallback'), /fallback/);
assert.throws(() => vm.readEnvelopeData({ ok: true }, 'fallback'), /fallback/);
assert.equal(vm.readEnvelopeData({ ok: true, data: null }, 'fallback'), null);

// ④ 列表按 updatedAt 倒序
const summaries = [
  session('old', '2026-01-01T00:00:00.000Z'),
  session('new', '2026-02-01T00:00:00.000Z'),
];
assert.deepEqual(
  vm.sortSessionsByUpdatedAt(summaries).map((s) => s.id),
  ['new', 'old'],
);

// ⑤ 事件会话合并：同 id 替换、不同 id 置顶且不重复
const full = { ...session('old', '2026-03-01T00:00:00.000Z'), steps: [], approvals: [] };
const merged = vm.mergeSessionIntoList([session('old', '2026-01-01T00:00:00.000Z'), session('new', '2026-02-01T00:00:00.000Z')], full);
assert.deepEqual(merged.map((s) => s.id), ['old', 'new']);
assert.equal(merged.find((s) => s.id === 'old').updatedAt, full.updatedAt);

// ⑥ pending 审批筛选（granted/denied 不进可操作区）
const withApprovals = {
  ...full,
  approvals: [
    { key: 'a1', title: 'A1', detail: '', createdAt: '2026-01-02T00:00:00.000Z', status: 'pending' },
    { key: 'a2', title: 'A2', detail: '', createdAt: '2026-01-01T00:00:00.000Z', status: 'granted' },
    { key: 'a3', title: 'A3', detail: '', createdAt: '2026-01-03T00:00:00.000Z', status: 'pending' },
  ],
};
assert.deepEqual(vm.pendingApprovals(withApprovals).map((a) => a.key), ['a1', 'a3']);
assert.deepEqual(vm.pendingApprovals(null), []);

// ⑦ 工作区 basename：POSIX / Windows / 尾斜杠 / 空值
assert.equal(vm.workspaceBasename('/data/project/acf-demo'), 'acf-demo');
assert.equal(vm.workspaceBasename('C:\\work\\demo\\'), 'demo');
assert.equal(vm.workspaceBasename('   '), '—');

// ⑧ 工具入参展示：桥省略 toolArgs 时绝不伪造内容
assert.equal(vm.formatStepArgs(undefined), '');
assert.equal(vm.formatStepArgs({ path: 'a', run: true }), '{\n  "path": "a",\n  "run": true\n}');

// ⑨ provider 白名单：disabled / 缺 id / 缺 model 一律不进模型下拉
const providers = [
  { id: 'p1', label: '本地 A', model: 'a', baseUrlMasked: 'http://a', apiKeyMasked: true, enabled: true },
  { id: 'p2', label: '本地 B', model: 'b', baseUrlMasked: 'http://b', apiKeyMasked: false, enabled: false },
  { id: '', label: '坏数据', model: 'x', baseUrlMasked: '', apiKeyMasked: false, enabled: true },
];
assert.deepEqual(vm.enabledProviders(providers).map((p) => p.id), ['p1']);
assert.equal(vm.providerLabel(providers[0]), '本地 A');

// ⑩ 事件形状严格三字段，非法载荷忽略
assert.deepEqual(
  vm.readLocalAgentEvent({ sessionId: 's1', type: 'step', session: full }),
  { sessionId: 's1', type: 'step', session: full },
);
assert.equal(vm.readLocalAgentEvent({ sessionId: 's1', type: 'step' }), null);
assert.equal(vm.readLocalAgentEvent({ sessionId: 's1', type: 'hack', session: full }), null);

// ⑪ 状态与步骤展示辅助
assert.equal(vm.isActiveStatus('running'), true);
assert.equal(vm.isActiveStatus('waiting_approval'), true);
assert.equal(vm.isTerminalStatus('cancelled'), true);
assert.equal(vm.statusTone('failed'), 'fail');
assert.equal(vm.stepKindLabelKey('tool'), 'localWb.step.tool');
assert.equal(vm.formatClock('2026-01-01T00:00:00.000Z').length, 5);
assert.equal(vm.titleFromGoal('  a   b  '), 'a b');

// ⑫ 文件树勾选 → injectedMessages（去重、保序；无正文时明确标注未注入，
//    避免用户误以为文件内容已交给 agent —— C-CORE 正文注入由 hook 预取后另行拼装）
const chosen = ['src/a.ts', 'docs/readme.md', 'src/a.ts', '  ', null];
assert.deepEqual(vm.buildInjectedMessages(chosen), [
  '参考工作区文件：src/a.ts（正文尚未载入，本次未注入）',
  '参考工作区文件：docs/readme.md（正文尚未载入，本次未注入）',
]);

// ⑬ 文件列表归一：C-CORE 回 string[]，绝对路径/.. /隐藏项/node_modules/超额全部收敛
const rawFiles = [
  'src/a.ts',
  'docs/readme.md',
  '/etc/passwd',
  '../escape.ts',
  '.git/config',
  'node_modules/x/index.js',
  'src/a.ts',
];
assert.deepEqual(vm.normalizeWorkspaceFiles(rawFiles), [
  { path: 'src/a.ts', type: 'file' },
  { path: 'docs/readme.md', type: 'file' },
]);
assert.deepEqual(vm.normalizeWorkspaceFiles({ files: ['ok.ts', 'C:\\secret'] }), [
  { path: 'ok.ts', type: 'file' },
]);
assert.equal(vm.normalizeWorkspaceFiles('not-array').length, 0);
assert.equal(vm.normalizeWorkspaceFiles(Array.from({ length: 250 }, (_, i) => `f${i}.ts`)).length, 200);

// ⑭ toolPart 渲染判据：字段齐全才走结构化分支，缺 status / 空 tool 回落旧 detail
assert.equal(vm.isToolPart({ tool: 'shell', status: 'running', input: '{}' }), true);
assert.equal(vm.isToolPart({ tool: 'shell', status: 'done' }), false);
assert.equal(vm.isToolPart({ tool: '', status: 'ok' }), false);
assert.equal(vm.isToolPart(undefined), false);
assert.equal(vm.sanitizeToolText('Bearer sk-abcdefghijklmnop token=ghp_abcdefghijklmnop', 2000).includes('sk-'), false);
assert.equal(vm.sanitizeToolText('x'.repeat(3000), 2000).length, 2000);

// ⑮ scope 三态映射：once/非法值归一为 undefined，保持旧 grant/deny 行为
assert.equal(vm.normalizeApprovalScope('once'), undefined);
assert.equal(vm.normalizeApprovalScope('session'), 'session');
assert.equal(vm.normalizeApprovalScope('workspace'), 'workspace');
assert.equal(vm.normalizeApprovalScope('always'), undefined);
assert.deepEqual(vm.decisionOptions('once', '   '), {});
assert.deepEqual(vm.decisionOptions('workspace', '  允许本次写入  '), {
  scope: 'workspace',
  reason: '允许本次写入',
});

// ⑯ reason 校验：trim / 500 字上限 / 空值归一
assert.equal(vm.normalizeReason(undefined), undefined);
assert.equal(vm.normalizeReason('  \n '), undefined);
assert.equal(vm.normalizeReason('  no  '), 'no');
assert.equal(vm.normalizeReason('x'.repeat(600)).length, 500);

// ⑰ 桥方法守卫：旧 preload 缺新方法时 false，不触发 TypeError
assert.equal(vm.bridgeHasMethod({}, 'listWorkspaceFiles'), false);
assert.equal(vm.bridgeHasMethod({ listWorkspaceFiles: null }, 'listWorkspaceFiles'), false);
assert.equal(vm.bridgeHasMethod({ listWorkspaceFiles: () => Promise.resolve([]) }, 'listWorkspaceFiles'), true);
assert.equal(vm.bridgeHasMethod(null, 'readWorkspaceFile'), false);
assert.equal(vm.bridgeHasMethod({ getConfig: () => Promise.resolve({}) }, 'getConfig'), true);

// ⑱ 旧字段兼容：无 toolPart / 无 scope / 无 reason 时判据与映射都走旧路径
const legacyStep = { seq: 1, kind: 'tool', summary: 'old', timestamp: '2026-01-01T00:00:00.000Z', toolName: 'ls' };
assert.equal(vm.isToolPart(legacyStep.toolPart), false);
assert.deepEqual(vm.decisionOptions(legacyStep.scope, legacyStep.reason), {});
assert.deepEqual(vm.buildInjectedMessages([]), []);
assert.equal(vm.isRelayModel('__relay__'), true);
assert.equal(vm.isRelayModel(undefined), false);
assert.equal(vm.isPlatformConfigured({ adminApiUrl: '  ' }), false);
assert.equal(vm.isPlatformConfigured({ platformConfigured: true }), true);
assert.equal(vm.isPlatformConfigured({ adminApiUrl: 'http://admin-api:3105' }), true);

// ⑲ 重启中断判据：只认 failed + 重启/中断（中英双语同口径）
assert.equal(vm.isInterruptedFailure({ status: 'failed', error: '执行器已重启，任务中断，请重新发起' }), true);
assert.equal(vm.isInterruptedFailure({ status: 'failed', error: 'Executor restarted; task interrupted' }), true);
assert.equal(vm.isInterruptedFailure({ status: 'failed', error: '模型调用失败' }), false);
assert.equal(vm.isInterruptedFailure({ status: 'succeeded', error: '执行器已重启' }), false);
assert.equal(vm.isInterruptedFailure(null), false);

// ⑳ 活跃态超时判据（>10min 无更新才提示，终态/坏时间不提示）
const staleAt = '2026-01-01T00:00:00.000Z';
const staleNow = Date.parse('2026-01-01T00:11:00.000Z');
assert.equal(vm.isPossiblyStalled({ status: 'running', updatedAt: staleAt }, staleNow), true);
assert.equal(vm.isPossiblyStalled({ status: 'waiting_approval', updatedAt: staleAt }, staleNow), true);
assert.equal(vm.isPossiblyStalled({ status: 'running', updatedAt: staleAt }, Date.parse('2026-01-01T00:09:00.000Z')), false);
assert.equal(vm.isPossiblyStalled({ status: 'failed', updatedAt: staleAt }, staleNow), false);
assert.equal(vm.isPossiblyStalled({ status: 'running', updatedAt: 'bad-time' }, staleNow), false);

// ㉑ 重新发起按钮可见性 + api 守卫（桥缺失 / 活跃态 / 空 id、goal 全部不发请求）
const terminal = {
  id: 's1', goal: '原始目标', status: 'failed', error: '执行器已重启', updatedAt: staleAt,
};
assert.equal(vm.canRelaunch(terminal), true);
assert.equal(vm.canRelaunch({ ...terminal, status: 'running' }), false);
assert.equal(vm.canRelaunch(null), false);
assert.deepEqual(vm.relaunchRequest(terminal), { id: 's1', message: '原始目标', injectedMessages: [] });
assert.equal(vm.relaunchRequest(terminal, false), null, '桥缺失时不得发 IPC');
assert.ok(vm.relaunchRequest({ ...terminal, status: 'cancelled' }), 'succeeded/failed/cancelled 都可重新发起');
assert.equal(vm.relaunchRequest({ ...terminal, goal: '   ' }), null);
assert.equal(vm.relaunchRequest({ ...terminal, id: '   ' }), null);

// ㉒ 提示条判据：重启中断优先于超时；正常终态不提示
assert.equal(vm.recoveryNotice({ ...terminal, updatedAt: '2000-01-01T00:00:00.000Z' }), 'interrupted');
assert.equal(vm.recoveryNotice({ id: 's2', status: 'running', updatedAt: staleAt }, staleNow), 'stalled');
assert.equal(vm.recoveryNotice({ id: 's3', status: 'succeeded', updatedAt: staleAt }, staleNow), null);
assert.equal(vm.recoveryNotice(null), null);

// ㉓ 状态/操作文案：texts.ts 自持 zh/en 成对，缺键回退键名
{
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  if (!prevNav) {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  }
  try {
    let locale = 'zh';
    const textJs = ts.transpileModule(readFileSync(resolve(root, 'texts.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      fileName: 'texts.ts',
    }).outputText;
    const textMod = { exports: {} };
    new Function('exports', 'module', 'require', textJs)(textMod.exports, textMod, (spec) => {
      if (spec === '../i18n') return { resolveRendererLocale: () => locale };
      throw new Error(`texts selftest 出现未注入依赖 ${spec}`);
    });
    const text = textMod.exports.lt;
    assert.equal(text('localWb2.relaunch.button'), '重新发起');
    assert.match(text('localWb2.recovery.interrupted'), /重启|中断/);
    assert.equal(text('localWb.step.assistant'), '结论');
    assert.equal(text('localWb2.conclusion.details'), '结论详情');
    assert.equal(text('localWb2.diff.view'), '查看变更');
    assert.equal(text('localWb2.diff.content'), '变更内容');
    assert.equal(text('localWb2.diff.truncated'), '仅显示前 40 行');
    assert.equal(text('localWb2.diff.before'), '原文');
    assert.equal(text('localWb2.diff.after'), '新文');
    // offHint 改为如实描述只读档的实际表现（模型产出文件会落盘、但不运行代码）；不再逐字匹配整句，
    // 只断言稳定关键短语 + 已移除的旧说法「任务会失败」不回归。
    assert.equal(typeof text('localWb2.exec.offHint'), 'string');
    assert.ok(text('localWb2.exec.offHint').length > 0);
    assert.match(text('localWb2.exec.offHint'), /只读/);
    assert.doesNotMatch(text('localWb2.exec.offHint'), /任务会失败/);
    assert.equal(text('localWb2.exec.enableStandard'), '启用沙箱执行（standard）');
    assert.equal(text('localWb2.exec.enableFailed'), '启用沙箱执行失败');
    locale = 'en';
    assert.equal(text('localWb2.relaunch.button'), 'Relaunch');
    assert.match(text('localWb2.recovery.interrupted'), /restart/i);
    assert.equal(text('localWb.step.assistant'), 'Result');
    assert.equal(text('localWb2.conclusion.details'), 'Result details');
    assert.equal(text('localWb2.diff.view'), 'View changes');
    assert.equal(text('localWb2.diff.content'), 'Changed content');
    assert.equal(text('localWb2.diff.truncated'), 'First 40 lines only');
    assert.equal(text('localWb2.diff.before'), 'Before');
    assert.equal(text('localWb2.diff.after'), 'After');
    assert.match(text('localWb2.exec.offHint'), /permission profile|read-only/i);
    assert.doesNotMatch(text('localWb2.exec.offHint'), /will fail/);
    assert.equal(text('localWb2.exec.enableStandard'), 'Enable sandbox execution (standard)');
    assert.equal(text('localWb2.exec.enableFailed'), 'Failed to enable sandbox execution');
    assert.equal(text('localWb2.no.such.key'), 'localWb2.no.such.key');
  } finally {
    if (!prevNav) delete globalThis.navigator;
  }
}

// ㉔ 终态结论判据：纯函数部分保留；StepRow 的结构外观由真机 e2e 断言，不再读源码字符串。
assert.equal(vm.stepKindLabelKey('assistant'), 'localWb.step.assistant');
assert.equal(vm.isConclusionStep({ seq: 1, kind: 'assistant', summary: '已完成', timestamp: '' }), true);
assert.equal(vm.isConclusionStep({ seq: 1, kind: 'plan', summary: '第 1 轮完成规划', timestamp: '' }), false);
assert.equal(vm.isConclusionStep(null), false);

// ㉕ edit diff 判据：path/before/after 三字段齐全才算有变更
const changeStep = (change) => ({
  seq: 1, kind: 'tool', summary: 'edit', timestamp: '',
  toolPart: { tool: 'local.preflight', status: 'ok', ...(change === undefined ? {} : { change }) },
});
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: 'A', after: 'B' })), true);
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: 'A' })), false);
assert.equal(vm.hasChange(changeStep({ path: '', before: 'A', after: 'B' })), true);
assert.equal(vm.hasChange(changeStep(undefined)), false);
assert.equal(vm.hasChange(null), false);

// ㉖ formatDiff 输出：原样保文、无 change 返回空壳
assert.deepEqual(
  vm.formatDiff({ path: 'src/a.ts', before: 'const A = 1;', after: 'const A = 2;' }),
  { path: 'src/a.ts', before: 'const A = 1;', after: 'const A = 2;', truncated: false, redacted: false },
);
assert.deepEqual(vm.formatDiff(null), { path: '', before: '', after: '', truncated: false, redacted: false });
// ㉖b 脱敏标记：含 [redacted]/[path] 时 redacted=true，提示用户展示非真实字节
assert.equal(
  vm.formatDiff({ path: 'a.ts', before: 'const k=[redacted]', after: 'const k=[path]' }).redacted,
  true,
);

// ㉗ 长文本按行截断：只留前 40 行并打标记；正好 40 行不误报
const manyLines = Array.from({ length: 50 }, (_, i) => `line-${i}`).join('\n');
const clipped = vm.formatDiff({ path: 'long.txt', before: manyLines, after: 'short' });
assert.equal(clipped.before.split('\n').length, 40);
assert.equal(clipped.before.startsWith('line-0'), true);
assert.equal(clipped.before.includes('line-40'), false);
assert.equal(clipped.after, 'short');
assert.equal(clipped.truncated, true);
assert.equal(
  vm.formatDiff({ path: 'x', before: Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n'), after: '' }).truncated,
  false,
);

// ㉘ StepRow 结构化 diff 的格式化判据保留；DOM 展开/双色呈现由真机 e2e 断言，不再读源码字符串。

// ㉙ Round21 执行权限判据：缺省/非法/minimal → off；standard/显式 sandbox → 可执行
assert.equal(vm.codeExecutionOff({}), true, '缺省档位保守 off');
assert.equal(vm.codeExecutionOff(null), true, 'config 为 null 保守 off');
assert.equal(vm.codeExecutionOff('garbage'), true, '非对象 config 保守 off');
assert.equal(vm.codeExecutionOff({ agentPermissionProfile: 'minimal' }), true, 'minimal 的 codeExecution=off');
assert.equal(vm.codeExecutionOff({ agentPermissionProfile: 'developer' }), true, '未实现档位保守 off');
assert.equal(vm.codeExecutionOff({ agentPermissionProfile: '  非法  ' }), true, '非法档位保守 off');
assert.equal(vm.codeExecutionOff({ agentPermissionProfile: 'standard' }), false, 'standard = sandbox 可执行');
assert.equal(vm.codeExecutionOff({ agentCodeExecution: 'off', agentPermissionProfile: 'standard' }), true, '显式 off 覆盖 standard');
assert.equal(vm.codeExecutionOff({ agentCodeExecution: 'sandbox', agentPermissionProfile: 'minimal' }), false, '显式 sandbox 覆盖 minimal');
assert.equal(vm.codeExecutionOff({ agentCodeExecution: 'host' }), false, 'host 被主进程钳回 sandbox，视为可执行');
assert.equal(vm.codeExecutionOff({ agentCodeExecution: 'bogus', agentPermissionProfile: 'standard' }), false, '非法 exec 回退档位');
assert.equal(vm.isStandardExecutable({ agentPermissionProfile: 'standard' }), true);
assert.equal(vm.isStandardExecutable({ agentPermissionProfile: 'minimal' }), false);
assert.equal(vm.isStandardExecutable({ agentPermissionProfile: 'standard', agentCodeExecution: 'off' }), false);

// ㉜ IPC 新建会话自动选中判据保留纯函数真执行；controller 接线由真机 e2e 断言。
assert.equal(vm.isUnseenSessionId('fresh', new Set(['old'])), true, '未见过的会话事件应自动选中');
assert.equal(vm.isUnseenSessionId('old', new Set(['old'])), false, '已见过的会话事件保持原选中语义');
assert.equal(vm.isUnseenSessionId('', new Set()), false, '空 id 不触发自动选中');
assert.equal(vm.isUnseenSessionId(undefined, new Set()), false, '缺 id 不触发自动选中');

// ㉝ FV-05 运行期阶段派生：状态优先，每种 step kind 与边界都有确定阶段
const stageSession = (status, steps = [], updatedAt = '2026-01-01T00:00:00.000Z') => ({
  id: 'stage', title: 'stage', goal: 'stage', workspaceRoot: 'demo',
  status, createdAt: updatedAt, updatedAt, model: 'm', steps, approvals: [],
});
const stageStep = (kind, extra = {}) => ({
  seq: 1, kind, summary: kind, timestamp: '2026-01-01T00:00:05.000Z', ...extra,
});
const stageOf = (sessionValue) => vm.deriveRunStage(sessionValue);
assert.equal(stageOf(null), null);
assert.equal(stageOf(stageSession('idle')), null, 'idle 不是运行期');
assert.equal(stageOf(stageSession('succeeded')), null, '终态不显示 working 行');
assert.equal(stageOf(stageSession('failed')), null);
assert.equal(stageOf(stageSession('cancelled')), null);
assert.deepEqual(stageOf(stageSession('queued')), {
  kind: 'queued', labelKey: 'diag.runStage.queued', sinceMs: Date.parse('2026-01-01T00:00:00.000Z'),
});
assert.equal(stageOf(stageSession('waiting_approval', [stageStep('tool', { toolName: 'local.trialRun' })])).kind, 'waiting_approval', '等待审批优先于最后一步 kind');
assert.equal(stageOf(stageSession('queued', [stageStep('plan')])).kind, 'queued', '排队优先于最后一步 kind');
assert.equal(stageOf(stageSession('running')).kind, 'processing', '无 step 兜底 processing');
assert.equal(stageOf(stageSession('running', [stageStep('user'), stageStep('assistant')])).kind, 'processing');
assert.equal(stageOf(stageSession('running', [stageStep('plan')])).kind, 'plan');
assert.equal(stageOf(stageSession('running', [stageStep('trial')])).kind, 'trial');
assert.equal(stageOf(stageSession('running', [stageStep('verify')])).kind, 'verify');
assert.equal(stageOf(stageSession('running', [stageStep('file')])).kind, 'file');
assert.equal(stageOf(stageSession('running', [stageStep('system')])).kind, 'processing', 'system 归兜底');
assert.equal(stageOf(stageSession('running', [stageStep('tool', { toolName: 'local.preflight' })])).kind, 'read');
assert.equal(stageOf(stageSession('running', [stageStep('tool', { toolName: 'local.readWorkspace' })])).kind, 'read');
assert.equal(stageOf(stageSession('running', [stageStep('tool', { toolName: 'local.trialRun' })])).kind, 'trial');
assert.equal(stageOf(stageSession('running', [stageStep('tool', { toolName: 'shell' })])).kind, 'tool');
assert.equal(stageOf(stageSession('running', [stageStep('tool', {
  toolName: 'local.preflight',
  toolPart: { tool: 'local.preflight', status: 'ok', change: { path: 'a.ts', before: 'A', after: 'B' } },
})])).kind, 'write', 'tool step 有 change 即写入文件');
assert.equal(
  stageOf(stageSession('running', [stageStep('user'), stageStep('plan'), stageStep('assistant'), stageStep('verify')])).kind,
  'verify', '最后一条非 user/assistant step 决定阶段',
);
assert.equal(stageOf(stageSession('running', [stageStep('plan')])).sinceMs, Date.parse('2026-01-01T00:00:05.000Z'), 'sinceMs 取 updatedAt/step 的较近者');
assert.equal(stageOf(stageSession('running', [], 'bad-time')).sinceMs, undefined, '坏时间只显示阶段');
assert.equal(stageOf(stageSession('running', [stageStep('plan', { timestamp: 'bad' })], 'bad-time')).sinceMs, undefined);

// ㉞ 耗时格式化：秒/分钟补零/四舍五入/非法值
assert.equal(vm.formatRunElapsed(0), '0s');
assert.equal(vm.formatRunElapsed(12_400), '12s');
assert.equal(vm.formatRunElapsed(12_500), '13s');
assert.equal(vm.formatRunElapsed(60_000), '1m 00s');
assert.equal(vm.formatRunElapsed(65_000), '1m 05s');
assert.equal(vm.formatRunElapsed(-1), '');
assert.equal(vm.formatRunElapsed(Number.NaN), '');

// ㉟ FV-05 阶段文案 zh/en 成对（texts-diag.ts；缺键会回退键名）
{
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  if (!prevNav) {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  }
  try {
    let locale = 'zh';
    const diagJs = ts.transpileModule(readFileSync(resolve(root, 'texts-diag.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      fileName: 'texts-diag.ts',
    }).outputText;
    const diagMod = { exports: {} };
    new Function('exports', 'module', 'require', diagJs)(diagMod.exports, diagMod, (spec) => {
      if (spec === '../i18n') return { resolveRendererLocale: () => locale };
      throw new Error(`texts-diag selftest 出现未注入依赖 ${spec}`);
    });
    const diagText = diagMod.exports.tDiag;
    const pairs = [
      ['diag.runStage.queued', '排队等待', 'Queued'],
      ['diag.runStage.waitingApproval', '等待你的确认', 'Waiting for your approval'],
      ['diag.runStage.plan', '正在规划', 'Planning'],
      ['diag.runStage.read', '正在读取工作区', 'Reading workspace'],
      ['diag.runStage.tool', '正在调用工具', 'Calling tool'],
      ['diag.runStage.write', '正在写入文件', 'Writing files'],
      ['diag.runStage.trial', '正在试跑', 'Running a trial'],
      ['diag.runStage.verify', '正在验收', 'Verifying'],
      ['diag.runStage.file', '正在整理产物', 'Preparing artifacts'],
      ['diag.runStage.processing', '正在处理', 'Working'],
    ];
    for (const [key, zh, en] of pairs) {
      locale = 'zh';
      assert.equal(diagText(key), zh, `${key} 中文`);
      locale = 'en';
      assert.equal(diagText(key), en, `${key} 英文`);
    }
    locale = 'zh';
  } finally {
    if (!prevNav) delete globalThis.navigator;
  }
}

// ㊱ CR-04 新建文件（before 空串）仍算写入：preload 已保留空串，renderer 判据与阶段派生都必须认。
//    语义决定：{path, before:'', after:''} 仍算有变更（新建空文件/清空文件确实改了文件系统），
//    diff 面板显示空原文/空新文；只有非字符串才算无效（保持 hasChange 现状，不收紧）。
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: '', after: 'x' })), true, '新建文件：before 空串仍算变更');
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: '', after: '' })), true, '空文件新建/清空：三字段是字符串即算变更');
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: 'A', after: '' })), true, '删除文件：after 空串仍算变更');
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: null, after: 'x' })), false, '非字符串 before 仍是无效 change');
assert.equal(vm.hasChange(changeStep({ path: 'a.ts', before: '', after: 42 })), false, '非字符串 after 仍是无效 change');
// 最小 session fixture：deriveRunStage 只读 status/steps/updatedAt，最后一步是新建文件 tool。
const newFileStep = {
  seq: 3, kind: 'tool', summary: '工作区 edit 变更：new.md', timestamp: '2026-01-01T00:00:05.000Z',
  toolName: 'local.preflight',
  toolPart: { tool: 'local.preflight', status: 'ok', change: { path: 'new.md', before: '', after: '# hi' } },
};
const newFileSession = { status: 'running', updatedAt: '2026-01-01T00:00:05.000Z', steps: [newFileStep] };
assert.deepEqual(vm.deriveRunStage(newFileSession), {
  kind: 'write', labelKey: 'diag.runStage.write', sinceMs: Date.parse('2026-01-01T00:00:05.000Z'),
}, '最后一步是新建文件 tool → 正在写入文件');
assert.equal(
  vm.deriveRunStage({ ...newFileSession, steps: [{ ...newFileStep, toolPart: { tool: 'local.preflight', status: 'ok', change: { path: 'new.md', before: 'old', after: '# hi' } } }] }).kind,
  'write', '对照：覆盖已有文件同样是 write',
);
assert.equal(
  vm.deriveRunStage({ ...newFileSession, steps: [{ ...newFileStep, toolPart: { tool: 'local.preflight', status: 'ok', change: { path: 'empty.md', before: '', after: '' } } }] }).kind,
  'write', '空文件新建同样落 write',
);
assert.equal(
  vm.deriveRunStage({ ...newFileSession, steps: [{ ...newFileStep, toolPart: { tool: 'local.preflight', status: 'ok' } }] }).kind,
  'read', '无 change 时保持原判据（preflight → read）',
);
assert.deepEqual(vm.changedPathsOf([newFileStep]), ['new.md'], '新建文件仍进「本会话改动」清单');
// R387 WB-17/WB-08：会话 token 汇总只累加真实有限数字；running 写入不计入改动与产物。
assert.equal(vm.usageTotalTokensOf([
  { seq: 1, kind: 'assistant', summary: 'a', timestamp: 'x', usage: { totalTokens: 2000 } },
  { seq: 2, kind: 'assistant', summary: 'b', timestamp: 'x', usage: { totalTokens: 500 } },
  { seq: 3, kind: 'assistant', summary: 'c', timestamp: 'x' },
]), 2500, 'WB-17：usageTotalTokensOf 累加 totalTokens');
assert.equal(vm.usageTotalTokensOf([]), null, 'WB-17：无 usage 返回 null 而不是 0');
assert.equal(vm.usageTotalTokensOf([{ seq: 1, kind: 'tool', summary: 'x', timestamp: 'x', usage: { promptTokens: 12 } }]), null,
  'WB-17：缺 totalTokens 保持 null（不伪造 0）');
const runningChangeStep = {
  seq: 9, kind: 'tool', summary: '等待审批的写入', timestamp: '2026-01-01T00:00:09.000Z',
  toolPart: { tool: 'local.edit', status: 'running', change: { path: 'pending.md', before: '', after: '# x' } },
};
assert.deepEqual(vm.changedPathsOf([newFileStep, runningChangeStep]), ['new.md'], 'WB-08：running 写入不进入改动清单');
assert.deepEqual(vm.completionCountsOf([newFileStep, runningChangeStep]), { changedFiles: 1, artifacts: 0 }, 'WB-08：running 写入不计入改动数');

// ㊲ CR10-04：产品态 resolveProductLocale —— 显式 uiLanguage 必须优先于 --lang/系统语言。
//    节点自检没有 electronAPI，故先注入 window.electronAPI.getLocale 再求值 i18n.ts，
//    让模块走真实产品分支（PRODUCT_RENDERER=true），而不是 resolveUiLanguage 的测试分支。
{
  const uiLanguage = loadTsModule(resolve(root, '..', '..', 'main', 'ui-language.ts'));
  const workbenchTexts = loadTsModule(resolve(root, '..', 'workbench-texts.ts'));
  let systemLocale = 'zh-CN';
  const previousWindow = globalThis.window;
  globalThis.window = { electronAPI: { getLocale: () => systemLocale } };
  try {
    const i18n = loadTsModule(resolve(root, '..', 'i18n.ts'), {
      '../main/ui-language': uiLanguage,
      './workbench-texts': workbenchTexts,
    });
    const locale = (setting, sys) => {
      systemLocale = sys;
      i18n.setRendererLanguageSetting(setting);
      return i18n.resolveRendererLocale(() => 'fr-FR');
    };
    assert.equal(locale('en', 'zh-CN'), 'en', 'CR10-04：显式 en 必须赢过 zh 系统语言');
    assert.equal(locale('zh', 'en-US'), 'zh', 'CR10-04：显式 zh 必须赢过 en 系统语言');
    assert.equal(locale('auto', 'zh-CN'), 'zh', 'CR10-04：auto + zh 系统 → 中文');
    assert.equal(locale('auto', 'en-US'), 'en', 'CR10-04：auto + en 系统 → 英文');
    assert.equal(locale(undefined, 'zh-CN'), 'zh', 'CR10-04：未设置 + zh 系统 → 中文（跟随系统）');
    assert.equal(locale(undefined, 'en-US'), 'en', 'CR10-04：未设置 + en 系统 → 英文（跟随系统）');
    // EN-01：产品态下显式 setting 必须覆盖启动期持久值（语言切换判定依赖这一点）。
    systemLocale = 'zh-CN';
    i18n.setRendererLanguageSetting('zh');
    assert.equal(i18n.resolveRendererLocale(() => 'zh-CN', 'en'), 'en', 'EN-01：zh→en 的 after 必须解析为 en（不得沿用启动值）');
    i18n.setRendererLanguageSetting('en');
    assert.equal(i18n.resolveRendererLocale(() => 'zh-CN', 'auto'), 'zh', 'EN-01：auto + zh 系统必须解析为 zh');
    assert.equal(i18n.resolveRendererLocale(() => 'zh-CN', 'zh'), 'zh', 'EN-01：en→zh 的 after 必须解析为 zh');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

// ㊳ CR10-06：首屏落在工作台时，基线只同步角标，不得把历史待处理会话整批标已读。
//    用最小 React hook 运行时真执行 useWorkbenchAttention：listSessions 返回
//    1 待审批 + 3 失败，断言 badge=4；markSeen 只清一个；切走再回仍保留剩余角标。
{
  const previousWindow = globalThis.window;
  const sessions = [
    { id: 'need-approval', status: 'waiting_approval' },
    { id: 'fail-1', status: 'failed' },
    { id: 'fail-2', status: 'failed' },
    { id: 'fail-3', status: 'failed' },
    { id: 'done', status: 'succeeded' },
  ];
  globalThis.window = {
    electronAPI: {
      listSessions: async () => ({ ok: true, data: sessions }),
      onLocalAgentEvent: () => () => {},
    },
  };
  try {
    const slots = [];
    let cursor = 0;
    let pendingEffects = [];
    const react = {
      useState: (initial) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next;
        }];
      },
      useRef: (initial) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useCallback: (fn) => {
        const index = cursor++;
        if (!(index in slots)) slots[index] = fn;
        return slots[index];
      },
      useEffect: (fn) => { pendingEffects.push(fn); },
    };
    const hookModule = loadTsModule(resolve(root, 'useWorkbenchAttention.ts'), { react });
    let currentTab = 'workbench';
    const hook = () => hookModule.useWorkbenchAttention(currentTab);
    let mounted = false;
    const render = () => {
      cursor = 0;
      pendingEffects = [];
      const result = hook();
      if (!mounted) {
        mounted = true;
        for (const effect of pendingEffects) effect();
      }
      return result;
    };
    let state = render();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    state = render();
    assert.deepEqual(state.badge, { count: 4, failed: true }, 'CR10-06：首屏工作台基线必须保留 1 待审批 + 3 失败');
    assert.equal(state.firstNeedSessionId, 'need-approval', 'CR10-06：角标直达目标为首个待处理会话');
    assert.equal(typeof state.clearOnWorkbench, 'undefined', 'CR10-06：整批清角标的 clearOnWorkbench 必须删除');
    state.markSeen('need-approval');
    state = render();
    assert.deepEqual(state.badge, { count: 3, failed: true }, 'CR10-06：markSeen 只清被看到的那一个');
    currentTab = 'status';
    state = render();
    currentTab = 'workbench';
    state = render();
    assert.deepEqual(state.badge, { count: 3, failed: true }, 'CR10-06：切到状态页再回工作台不得误清剩余角标');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

// ㊴ CV-02：preload 工具 input/output 超限改为「码点安全截断 + 标记」，不再整段丢弃；
//     path/ID 等 safeLocalText 旧调用点仍保持超长丢弃。
{
  const preload = loadPreloadForTest();
  const toolPart = (part) => preload.projectLocalStep({
    seq: 1, kind: 'tool', summary: '读取文件', timestamp: '2026-01-01T00:00:00.000Z',
    toolPart: { tool: 'local.read', status: 'ok', ...part },
  }).toolPart;
  for (const [raw, shown, truncated] of [[1999, 1999, false], [2000, 2000, false], [2001, 2000, true], [12000, 2000, true]]) {
    const part = toolPart({ output: 'x'.repeat(raw) });
    assert.equal(part.output.length, shown, `${raw} 字符输出保留 ${shown}`);
    assert.equal(part.outputTruncated === true, truncated, `${raw} 字符截断标记`);
    if (truncated) assert.equal(part.outputChars, raw, `${raw} 字符输出记录原始码点数`);
  }
  assert.equal('output' in toolPart({ output: 42 }), false, '非字符串输出仍视为无输出');
  assert.equal('output' in toolPart({ output: '' }), false, '空串输出仍视为无输出');
  assert.equal(preload.safeLocalText('x'.repeat(2000), 2000).length, 2000, 'safeLocalText 短文本边界不变');
  assert.equal(preload.safeLocalText('x'.repeat(2001), 2000), '', 'safeLocalText 超长仍丢弃（其他调用点语义不变）');
  const redacted = toolPart({ output: `token sk-abcdefghijklmnop at /abs/path/secret.log\n${'x'.repeat(2100)}` });
  assert.match(redacted.output, /\[redacted\]/);
  assert.match(redacted.output, /\[path\]/);
  assert.ok(!redacted.output.includes('sk-abcdefgh') && !redacted.output.includes('/abs/path'), '截断后仍脱敏');
  const crossing = toolPart({ output: `${'x'.repeat(1995)} sk-abcdefghijklmnopqrstuvwxyz` });
  assert.ok(!crossing.output.includes('sk-'), '跨截断边界的 token 片段也不得泄漏');
  const emoji = toolPart({ output: '😀'.repeat(2100) });
  assert.equal(emoji.output, '😀'.repeat(2000), '按码点截断不拆代理对');
  assert.equal(toolPart({ input: 'i'.repeat(2001) }).input.length, 2000, 'input 同样截断并保留前 2,000 字符');
  // CV-05 跨切片：审批 reason/scope/tool 白名单投影；CV-10：writtenFiles 相对路径白名单。
  const approval = (extra) => preload.projectLocalApproval({
    key: 'ap-1', title: '审批', detail: '详情', createdAt: '2026-01-01T00:00:00.000Z', status: 'granted', ...extra,
  });
  assert.equal(approval({ reason: '拒绝理由', scope: 'workspace', tool: 'local.write' }).reason, '拒绝理由');
  assert.equal(approval({ reason: '拒绝理由', scope: 'workspace', tool: 'local.write' }).scope, 'workspace');
  assert.equal(approval({ reason: '拒绝理由', scope: 'workspace', tool: 'local.write' }).tool, 'local.write');
  assert.equal(approval({ reason: 42, scope: 'bad' }).reason, undefined);
  assert.equal(approval({ reason: 42, scope: 'bad' }).scope, undefined);
  assert.equal(approval({ reason: '', scope: 'session' }).reason, undefined);
  const filesOf = (writtenFiles) => preload.projectLocalStep({
    seq: 1, kind: 'assistant', summary: '完成', timestamp: '2026-01-01T00:00:00.000Z', writtenFiles,
  }).writtenFiles;
  assert.deepEqual(
    filesOf(['src/a.ts', 'src/a.ts', '/abs/path', '../escape', 'C:\\tmp\\x', 'https://x/a', '  ', 'docs/readme.md']),
    ['src/a.ts', 'docs/readme.md'],
  );
  assert.equal(filesOf(42), undefined);
  assert.equal(filesOf(['/abs/path', 42, '']), undefined);
  assert.equal(filesOf(Array.from({ length: 60 }, (_, i) => `out/f${i}.md`)).length, 50);
}

// ㊵ WB-06：单会话导出必须保留 format/version/exportedAt/conclusion 信封，
//     不能退化成只有会话字段的 projectLocalSession 投影。
{
  const preload = loadPreloadForTest();
  const exported = preload.projectLocalSessionExport({
    format: 'auto-code-flow-local-session',
    version: 1,
    exportedAt: '2026-12-13T00:00:00.000Z',
    id: 's-export', title: '导出会话', goal: '导出', workspaceRoot: '/data/project/acf-demo',
    model: 'local/demo', status: 'succeeded',
    createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z',
    steps: [{ seq: 1, kind: 'assistant', summary: '完成', detail: 'ok', timestamp: '2026-12-13T00:00:00.000Z' }],
    approvals: [],
    conclusion: { summary: '完成', detail: 'ok', timestamp: '2026-12-13T00:00:00.000Z' },
  });
  assert.equal(exported.format, 'auto-code-flow-local-session', 'WB-06：format 信封保留');
  assert.equal(exported.version, 1, 'WB-06：version 保留');
  assert.equal(exported.exportedAt, '2026-12-13T00:00:00.000Z', 'WB-06：exportedAt 保留');
  assert.equal(exported.conclusion?.summary, '完成', 'WB-06：conclusion 保留');
  assert.equal(exported.steps.length, 1, 'WB-06：steps 保留');
  assert.equal(exported.workspaceRoot, 'acf-demo', 'WB-06：workspaceRoot 仍按既有基名投影');
  assert.equal(preload.projectLocalSessionExport({ format: 'wrong', version: 1, exportedAt: 'x' }), null, 'WB-06：非契约信封拒绝');
  assert.equal(preload.projectLocalSessionExport({ format: 'auto-code-flow-local-session', version: 1 }), null, 'WB-06：缺 exportedAt 拒绝');
}

// ── R387 WB-17 / WB-08：顶栏模型选择、未配置、token 用量；改动/产物分列（running 排除）──
// 独立块而非塞进 workbench-ux：后者非注释行已贴 900 上限（899），不能继续增长。
{
  function createElement(type, props, ...children) {
    return {
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    };
  }
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb17.Fragment'),
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useRef(value) { return { current: value }; },
    useEffect() {},
    useCallback(fn) { return fn; },
  };
  react.default = react;
  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    (node.children || []).forEach((child) => walk(child, out));
    return out;
  }
  const byTestId = (tree, id) => walk(tree).filter((n) => n.props?.['data-testid'] === id);
  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  }
  const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  const IconStub = { __esModule: true, default: () => createElement('span', null) };

  // ① 文案：WB-17/WB-08 新键 zh/en 成对可解析。
  {
    let locale = 'zh';
    const texts = loadTsModule(resolve(root, 'texts.ts'), {
      '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => T },
    });
    const keys = [
      'localWb4.header.model.label', 'localWb4.header.model.empty', 'localWb4.header.model.configure',
      'localWb4.header.usage.label', 'localWb4.header.usage.title', 'localWb4.header.usage.emptyTitle',
      'localWb4.inspector.changeCounts',
    ];
    for (const key of keys) {
      locale = 'zh';
      const zh = texts.lt(key, '12,345', 2);
      locale = 'en';
      const en = texts.lt(key, '12,345', 2);
      assert.notEqual(zh, key, `${key} 中文可解析`);
      assert.notEqual(en, key, `${key} 英文可解析`);
      assert.notEqual(zh, en, `${key} zh/en 不同`);
    }
    locale = 'zh';
    assert.equal(texts.lt('localWb4.inspector.changeCounts', 2, 2), '改动 2 · 产物 2', 'WB-08 中文计数文案');
    locale = 'en';
    assert.equal(texts.lt('localWb4.inspector.changeCounts', 2, 2), 'Changed 2 · Artifacts 2', 'WB-08 英文计数文案');
  }

  // ② WB-08：completionCountsOf / changedPathsOf running 排除与去重。
  const wb08Steps = [
    { seq: 1, kind: 'tool', summary: '改 a', timestamp: 'x', toolPart: { tool: 'edit', status: 'ok', change: { path: 'src/a.ts', before: 'a', after: 'b' } } },
    { seq: 2, kind: 'tool', summary: '改 b', timestamp: 'x', toolPart: { tool: 'edit', status: 'ok', change: { path: 'src/b.ts', before: 'a', after: 'b' } } },
    { seq: 3, kind: 'assistant', summary: '产物', timestamp: 'x', writtenFiles: ['out/a.md', 'out/b.md'] },
    { seq: 4, kind: 'tool', summary: '等待审批', timestamp: 'x', toolPart: { tool: 'edit', status: 'running', change: { path: 'src/pending.ts', before: '', after: 'x' } } },
  ];
  assert.deepEqual(vm.completionCountsOf(wb08Steps), { changedFiles: 2, artifacts: 2 }, 'WB-08：2 真实改动 + 2 产物分列，running 排除');
  assert.deepEqual(vm.changedPathsOf(wb08Steps), ['src/a.ts', 'src/b.ts', 'out/a.md', 'out/b.md'], 'WB-08：running 不进入改动清单');
  assert.deepEqual(vm.completionCountsOf([
    { seq: 1, kind: 'tool', summary: '改 a', timestamp: 'x', toolPart: { tool: 'edit', status: 'ok', change: { path: 'src/a.ts', before: 'a', after: 'b' } } },
    { seq: 2, kind: 'assistant', summary: '产物', timestamp: 'x', writtenFiles: ['src/a.ts', 'out/x.md'] },
  ]), { changedFiles: 1, artifacts: 1 }, 'WB-08：writtenFiles 与真实改动同路径不重复计数');
  assert.deepEqual(vm.completionCountsOf([wb08Steps[3]]), { changedFiles: 0, artifacts: 0 }, 'WB-08：只有 running 写入时 0 改动 0 产物');

  // ③ WB-17：usageTotalTokensOf 只累加真实有限 totalTokens。
  assert.equal(vm.usageTotalTokensOf([
    { seq: 1, kind: 'assistant', summary: 'a', timestamp: 'x', usage: { totalTokens: 2000 } },
    { seq: 2, kind: 'assistant', summary: 'b', timestamp: 'x', usage: { totalTokens: 500 } },
    { seq: 3, kind: 'assistant', summary: 'c', timestamp: 'x' },
  ]), 2500, 'WB-17：sum step.usage.totalTokens');
  assert.equal(vm.usageTotalTokensOf([]), null, 'WB-17：无 usage 返回 null');
  assert.equal(vm.usageTotalTokensOf([{ seq: 1, kind: 'tool', summary: 'x', timestamp: 'x', usage: { promptTokens: 12 } }]), null, 'WB-17：缺 totalTokens 返回 null');

  // ④ WB-17：WorkbenchHeader 模型选择 / 未配置 / token 用量。
  const Header = loadTsModule(resolve(root, 'components/WorkbenchHeader.tsx'), {
    react,
    '../../components/Icon': IconStub,
    '../texts': { lt: T },
    './shared': {},
  }).default;
  const providers = [
    { id: 'p1', label: 'Provider One', model: 'model-1' },
    { id: 'p2', label: 'Provider Two', model: 'model-2' },
  ];
  const baseProps = {
    connectionText: '在线', connectionTone: 'ok', connectionOpen: false, hasSession: true, busy: false,
    drawer: 'none', railId: 'rail', connectionId: 'conn',
    models: providers, model: 'p2', relayReady: false, onModelChange: () => {}, usageTotal: 12345,
    onToggleConnection() {}, onNewSession() {}, onOpenConfig() {}, onToggleRail() {},
  };
  const changes = [];
  const headerTree = Header({ ...baseProps, onModelChange: (value) => changes.push(value) });
  const select = byTestId(headerTree, 'wb-model-select')[0];
  assert.ok(select, 'WB-17：有模型时渲染选择器');
  assert.equal(select.type, 'select', 'WB-17：原生 select（键盘可达）');
  assert.equal(select.props.value, 'p2', 'WB-17：当前值 = controller.model');
  assert.equal(select.props.title, 'Provider Two · model-2', 'WB-17：title 显示完整 label · model');
  assert.deepEqual(select.children.map((option) => option.props.value), ['p1', 'p2'], 'WB-17：列出全部可用模型');
  select.props.onChange({ target: { value: 'p1' } });
  assert.deepEqual(changes, ['p1'], 'WB-17：切换调用 onModelChange（即 c.setModel）');
  const usage = byTestId(headerTree, 'wb-header-usage')[0];
  assert.ok(textOf(usage).includes('12,345'), 'WB-17：token 千分位');
  assert.equal(usage.props.title, T('localWb4.header.usage.title', '12,345'), 'WB-17：title 说明总 token');
  const emptyUsage = byTestId(Header({ ...baseProps, usageTotal: null }), 'wb-header-usage')[0];
  assert.ok(textOf(emptyUsage).includes('—'), 'WB-17：无 usage 显示「—」');
  assert.equal(emptyUsage.props.title, T('localWb4.header.usage.emptyTitle'), 'WB-17：无 usage title');
  assert.equal(byTestId(Header({ ...baseProps, hasSession: false }), 'wb-header-usage').length, 0, 'WB-17：无 activeSession 不显示用量');
  let opened = 0;
  const emptyTree = Header({ ...baseProps, models: [], model: '', onOpenConfig: () => { opened += 1; } });
  assert.equal(byTestId(emptyTree, 'wb-model-select').length, 0, 'WB-17：无模型不渲染空 select');
  assert.ok(textOf(byTestId(emptyTree, 'wb-model-empty')[0]).includes('localWb4.header.model.empty'), 'WB-17：显示未配置模型');
  const configButton = byTestId(emptyTree, 'wb-model-config')[0];
  assert.equal(textOf(configButton), 'localWb4.header.model.configure', 'WB-17：去配置入口');
  configButton.props.onClick();
  assert.equal(opened, 1, 'WB-17：去配置复用 onOpenConfig');
  const relaySelect = byTestId(Header({ ...baseProps, models: [], model: '__relay__', relayReady: true }), 'wb-model-select')[0];
  assert.equal(relaySelect.children[0].props.value, '__relay__', 'WB-17：中台模型可选项');

  // ⑤ WB-08：SessionInspector「文件与改动」标题两数分列。
  const inspector = loadTsModule(resolve(root, 'components/SessionInspector.tsx'), {
    react,
    '../../components/Icon': IconStub,
    '../view-model': vm,
    '../types': {},
    '../api': {
      exportMarkdown: () => ({ ok: true }),
      hasRevealBridge: () => true,
      revealWorkspacePath: async () => ({ ok: true }),
    },
    './shared': {
      t: T,
      StatusChip: () => createElement('span', null),
      useDialogFocus: () => ({ onKeyDown() {} }),
      formatFileSize: (size) => `${size} B`,
    },
    '../texts': { lt: T },
    '../texts-result': { tResult: T },
    '../texts-context': { tCtx: T, ctxNumber: String, ctxCost: String },
    '../texts-revert': { tRevert: T },
    './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }) },
    './SessionInspectorExecution': { __esModule: true, default: function SessionInspectorExecution() { return null; } },
    './SessionInspectorArtifacts': { __esModule: true, default: function SessionInspectorArtifacts() { return null; } },
  });
  const inspectSession = { id: 's1', title: 't', goal: 'g', workspaceRoot: '/tmp/w', status: 'succeeded', createdAt: 'x', updatedAt: 'x', model: 'm', approvals: [] };
  const filesProps = {
    workspaceFiles: [], selectedPaths: [], filesError: null, filesLoading: false, previewError: null,
    onToggleFile: () => {}, onPreviewFile: () => {}, onRefreshFiles: () => {}, onReveal: () => {},
    revealReady: false, fileFilter: 'all', onFileFilterChange: () => {}, exportFeedback: null,
    revealFeedback: null, onExportMarkdown: () => {}, injectedFiles: 0, injectedChars: 0, filePreview: null,
  };
  let filesTree = inspector.FilesContent({ ...filesProps, activeSession: { ...inspectSession, steps: wb08Steps } });
  assert.equal(textOf(byTestId(filesTree, 'inspector-change-counts')[0]), T('localWb4.inspector.changeCounts', 2, 2), 'WB-08：改动 2 · 产物 2');
  assert.equal(byTestId(filesTree, 'inspector-changed-paths')[0].children.length, 4, 'WB-08：改动清单完整可定位');
  filesTree = inspector.FilesContent({ ...filesProps, activeSession: { ...inspectSession, steps: [wb08Steps[3]] } });
  assert.equal(textOf(byTestId(filesTree, 'inspector-change-counts')[0]), T('localWb4.inspector.changeCounts', 0, 0), 'WB-08：running 显示 0 改动 0 产物');
  assert.equal(byTestId(filesTree, 'inspector-changed-paths').length, 0, 'WB-08：running 不渲染改动清单');

  console.log('R387 WB-17/WB-08 自检: 模型选择/未配置/无用量/token 汇总/改动产物分列/running 排除 断言通过');
}

console.log(`L-UI local-agent 纯函数自检: 39 组断言通过（含 CR10-04 产品 locale / CR10-06 角标基线 / WB-06 导出契约）`);

// ── R388 DK-01/DK-06：审批/取消焦点归还 + 空态快捷箭头 ──────────────────
{
  const focusMod = loadTsModule(resolve(root, 'components', 'workbench-focus.ts'));
  const prevDocument = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  try {
    let frame = null;
    let focused = [];
    globalThis.requestAnimationFrame = (cb) => { frame = cb; };
    const inputNode = {
      isConnected: true, disabled: false,
      getClientRects: () => [{}], focus: () => focused.push('wb-composer-input'),
    };
    const conversationNode = {
      isConnected: true, getClientRects: () => [{}],
      focus: () => focused.push('wb-conversation'),
    };
    globalThis.document = {
      querySelector: (selector) => selector === '.wb-composer-input'
        ? inputNode
        : selector === '[data-testid="wb-conversation"]' ? conversationNode : null,
    };
    focusMod.focusWorkbenchConversation();
    frame();
    assert.deepEqual(focused, ['wb-composer-input'], 'DK-01：审批/取消成功后焦点必须回 composer 输入框');
    focused = [];
    inputNode.disabled = true;
    focusMod.focusWorkbenchConversation();
    frame();
    assert.deepEqual(focused, ['wb-conversation'], 'DK-01：输入框禁用时回退到 wb-conversation 可聚焦容器');
    focused = [];
    globalThis.document.querySelector = (selector) => selector === '.wb-composer-input' ? null : conversationNode;
    focusMod.focusWorkbenchConversation();
    frame();
    assert.deepEqual(focused, ['wb-conversation'], 'DK-01：输入框卸载时同样回退会话区');
  } finally {
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = prevRaf;
  }
  const controllerSrc = readFileSync(resolve(root, 'components', 'useLocalWorkbenchController.ts'), 'utf8');
  const decideBlock = controllerSrc.slice(controllerSrc.indexOf('async function decide('), controllerSrc.indexOf('/** 列表里点删除'));
  const cancelBlock = controllerSrc.slice(controllerSrc.indexOf('async function cancel()'), controllerSrc.indexOf('async function decide('));
  assert.ok(decideBlock.includes('focusWorkbenchConversation()'), 'DK-01：decide 成功回调必须归还焦点');
  assert.ok(cancelBlock.includes('focusWorkbenchConversation()'), 'DK-01：cancel 成功回调必须归还焦点');
  const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.ok(paneSrc.includes('data-testid="wb-conversation" tabIndex={-1}'), 'DK-01：会话区必须可程序化聚焦');

  const workbenchCss = readFileSync(resolve(root, '..', 'styles', 'local-workbench.css'), 'utf8');
  assert.match(workbenchCss, /\.wb-quick-arrow\s*\{\s*color:\s*var\(--text3\);\s*\}/, 'DK-06：快捷箭头颜色必须提到 --text3（暗色对比 ≥3）');
  const landingSrc = readFileSync(resolve(root, 'components', 'WorkbenchLanding.tsx'), 'utf8');
  assert.match(landingSrc, /className="wb-quick-arrow" aria-hidden="true"/, 'DK-06：装饰箭头必须 aria-hidden');
  console.log('R388 DK-01/DK-06 自检: 审批/取消焦点归还 composer/会话区 + 空态箭头对比/aria 断言通过');
}

// 工作台 UX 行为自检（首屏 loading / 抽屉语义 / 审批跳转 / 回退 scope 弹层）：
// 独立文件，真执行 TSX 组件并调用事件回调，接线后由 test:renderer 一并运行。
await import('./workbench-ux.selftest.mjs');
// R388 PERF-02/03/07：执行过程渐进渲染（60/+60）与 ConversationPane memo 接线。
await import('./perf-progressive.selftest.mjs');
