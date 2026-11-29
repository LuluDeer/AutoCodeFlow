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
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: 'view-model.ts',
}).outputText;
const mod = { exports: {} };
const requireShim = (spec) => {
  if (spec === './types') return { RELAY_MODEL_ID: '__relay__' };
  throw new Error(`local-agent selftest 出现未注入依赖 ${spec}`);
};
new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
const vm = mod.exports;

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
    assert.equal(text('localWb2.exec.offHint'), '当前权限档位不允许执行代码，任务会失败');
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
    assert.match(text('localWb2.exec.offHint'), /permission profile/i);
    assert.equal(text('localWb2.exec.enableStandard'), 'Enable sandbox execution (standard)');
    assert.equal(text('localWb2.exec.enableFailed'), 'Failed to enable sandbox execution');
    assert.equal(text('localWb2.no.such.key'), 'localWb2.no.such.key');
  } finally {
    if (!prevNav) delete globalThis.navigator;
  }
}

// ㉔ 终态结论：判据 + StepRow 样式类 + 默认展开的 detail（不折叠）
assert.equal(vm.stepKindLabelKey('assistant'), 'localWb.step.assistant');
assert.equal(vm.isConclusionStep({ seq: 1, kind: 'assistant', summary: '已完成', timestamp: '' }), true);
assert.equal(vm.isConclusionStep({ seq: 1, kind: 'plan', summary: '第 1 轮完成规划', timestamp: '' }), false);
assert.equal(vm.isConclusionStep(null), false);
{
  const shared = readFileSync(resolve(root, 'components/shared.tsx'), 'utf8');
  assert.match(shared, /isConclusion \? ' is-conclusion'/);
  assert.match(shared, /isConclusion \? ' is-conclusion-summary'/);
  assert.match(shared, /lt\('localWb\.step\.assistant'\)/);
  assert.match(shared, /<div className="localwb-step-detail is-conclusion-detail">/);
  assert.match(shared, /<pre>\{step\.detail\}<\/pre>/);
}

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

// ㉘ StepRow 渲染结构化 diff：可展开 details + 双色 pre + 路径头 + 截断提示
{
  const shared = readFileSync(resolve(root, 'components/shared.tsx'), 'utf8');
  assert.match(shared, /<details className="localwb-diff">/);
  assert.match(shared, /localwb-diff-before/);
  assert.match(shared, /localwb-diff-after/);
  assert.match(shared, /localwb-diff-path/);
  assert.match(shared, /formatDiff\(step\.toolPart\?\.change\)/);
  assert.match(shared, /localWb2\.diff\.truncated/);
}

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

// ㉚ controller 返回形状 + 写盘内容：execOff / enableStandardExecution 供 lead 接线
{
  const ctrl = readFileSync(resolve(root, 'components/useLocalWorkbenchController.ts'), 'utf8');
  assert.ok(ctrl.includes('codeExecutionOff(execConfig)'), '必须从 execConfig 计算 execOff');
  assert.ok(ctrl.includes('void loadExecConfig();'), 'bootstrap 必须读一次权限配置且不阻断');
  assert.ok(ctrl.includes("agentPermissionProfile: 'standard'"), '写 standard');
  assert.ok(ctrl.includes("agentCodeExecution: 'sandbox'"), '写 sandbox');
  assert.ok(ctrl.includes('await loadExecConfig();'), '写成功后刷新 execConfig');
  assert.ok(ctrl.includes('execOff, enableStandardExecution, canSend'), '返回对象含两项接线契约');
}

// ㉛ SessionRail 新增两个 props + 非阻断黄色警告条
{
  const rail = readFileSync(resolve(root, 'components/SessionRail.tsx'), 'utf8');
  assert.ok(rail.includes('execOff: boolean;'), 'props.execOff');
  assert.ok(rail.includes('onEnableExec: () => void;'), 'props.onEnableExec');
  assert.ok(rail.includes("lt('localWb2.exec.offHint')"), '警告文案');
  assert.ok(rail.includes("lt('localWb2.exec.enableStandard')"), '启用按钮文案');
  // 2026-11-29 重签：黄色警示改由 CSS 类承担（.localwb-alert.is-warn），
  // 竖排布局类 localwb-alert-stack 保证文案整行可读；不再钉内联样式。
  assert.ok(rail.includes('localwb-alert is-warn localwb-alert-stack'), '非阻断黄色警告条（竖排类）');
  const wbCss = readFileSync(resolve(root, '../styles/local-workbench.css'), 'utf8');
  assert.ok(/\.localwb-alert\.is-warn\s*\{[^}]*var\(--yellow-bg\)/.test(wbCss), '黄色底色（CSS 类）');
  assert.ok(rail.includes('disabled={busy || !goal.trim()'), 'submit 条件未含 execOff（非阻断）');
}

// ㉜ IPC 新建会话自动选中判据 + controller 接线（不依赖侧栏位置）
{
  assert.equal(vm.isUnseenSessionId('fresh', new Set(['old'])), true, '未见过的会话事件应自动选中');
  assert.equal(vm.isUnseenSessionId('old', new Set(['old'])), false, '已见过的会话事件保持原选中语义');
  assert.equal(vm.isUnseenSessionId('', new Set()), false, '空 id 不触发自动选中');
  assert.equal(vm.isUnseenSessionId(undefined, new Set()), false, '缺 id 不触发自动选中');
  const ctrl = readFileSync(resolve(root, 'components/useLocalWorkbenchController.ts'), 'utf8');
  assert.ok(
    ctrl.includes('isUnseenSessionId(event.sessionId, knownIdsRef.current)'),
    'localAgent 事件必须按未见 id 自动选中新会话',
  );
  assert.ok(
    ctrl.includes('autoSelectedIdRef.current = event.sessionId'),
    '自动选中必须跨 bootstrap 保留，避免被旧列表首项盖回',
  );
}

console.log(`L-UI local-agent 纯函数自检: 32 组断言通过`);
