/**
 * R16 派生子会话自检：纯函数 / zh-en 文案 / 内联表单真实回调 / 徽标 testid / 接线源码断言。
 * 不跑真实 DOM：TS → CJS + 最小 React 替身真执行组件函数；不伪造 IPC 结果。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const root = resolve(here, '..');
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`subagents selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(
    (value) => value !== null && value !== undefined && value !== false && value !== true,
  );
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props ?? {},
    children: flat,
  };
}

let states = [];
let stateIndex = 0;
let refs = [];
let refIndex = 0;
let effects = [];
let focusCalls = [];

const react = {
  __esModule: true,
  Fragment: Symbol('Fragment'),
  createElement,
  useState(initial) {
    const index = stateIndex;
    stateIndex += 1;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], (next) => {
      states[index] = typeof next === 'function' ? next(states[index]) : next;
    }];
  },
  useRef() {
    const index = refIndex;
    refIndex += 1;
    if (!(index in refs)) {
      refs[index] = { current: { focus: () => { focusCalls.push(index === 0 ? 'launch' : 'input'); } } };
    }
    return refs[index];
  },
  useEffect(fn) { effects.push(fn); },
};
react.default = react;

function resetHooks() {
  states = [];
  stateIndex = 0;
  refs = [];
  refIndex = 0;
  effects = [];
  focusCalls = [];
}

function renderLauncher(props) {
  stateIndex = 0;
  refIndex = 0;
  const tree = Launcher(props);
  for (const effect of effects.splice(0)) effect();
  return tree;
}

function byTestId(node, id, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.props?.['data-testid'] === id) out.push(node);
  for (const child of node.children ?? []) byTestId(child, id, out);
  return out;
}

function textOf(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (!Array.isArray(node) && typeof node === 'object') {
    for (const child of node.children ?? []) textOf(child, out);
  }
  return out;
}

const tick = () => new Promise((done) => setImmediate(done));

const subagents = loadTsModule(resolve(here, 'subagents.ts'));
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'subagents-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});

let createCalls = [];
let createImpl = async (input) => ({
  id: 'child-1',
  parentId: input.parentId,
  goal: input.goal,
  title: input.goal,
  workspaceRoot: 'AutoCodeFlow',
  model: 'default',
  status: 'running',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  steps: [],
  approvals: [],
});
const apiStub = {
  createSubsession: (input) => {
    createCalls.push(input);
    return createImpl(input);
  },
};
const Launcher = loadTsModule(resolve(root, 'components', 'SubagentLauncher.tsx'), {
  react,
  '../api': apiStub,
  '../conversation/subagents': subagents,
  '../conversation/subagents-texts': texts,
}).default;

// R18：api / dev-mock 真模块（仅注入纯函数替身，不伪造被测函数本身）。
const vmStub = {
  bridgeHasMethod: (api, name) => Boolean(api && typeof api[name] === 'function'),
  normalizeEnvelope: (raw, fallback) => {
    if (!raw || typeof raw !== 'object') throw new Error(fallback);
    if (raw.ok !== true) throw new Error(String(raw.error || fallback));
    return { ok: true, data: raw.data };
  },
  readEnvelopeData: (raw, fallback) => {
    if (!Object.prototype.hasOwnProperty.call(raw, 'data')) throw new Error(fallback);
    return raw.data;
  },
  expectArray: (value) => {
    if (!Array.isArray(value)) throw new Error('数组格式错误');
    return value;
  },
  relayConfigReady: () => false,
  normalizeWorkspaceFiles: () => [],
  readLocalAgentEvent: (event) => event,
};
const api = loadTsModule(resolve(root, 'api.ts'), {
  '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
  './view-model': vmStub,
  './workspace-dir-api': {},
});
const channelDeps = loadTsModule(resolve(root, '..', 'dev-mock', 'channel-deps.ts'));
const mockChannels = loadTsModule(resolve(root, '..', 'dev-mock', 'local-agent-channels.ts'), {
  './channel-deps': channelDeps,
    '../utils/workstation-playbooks': loadTsModule(resolve(root, '..', 'utils', 'workstation-playbooks.ts')),
  './local-agent-channels-parts': { createMockProviders: () => [] },
});

// ① 文案 zh/en 成对并跟随 locale。
assert.deepEqual(
  Object.keys(texts.SUBAGENTS_TEXTS_ZH).sort(),
  Object.keys(texts.SUBAGENTS_TEXTS_EN).sort(),
  'R16：子会话文案必须逐键成对',
);
assert.equal(texts.subagentsT('subagent.launch'), '派生子会话');
locale = 'en';
assert.equal(texts.subagentsT('subagent.launch'), 'Launch subsession');
locale = 'zh';

// ② 目标校验：空 / 脏 / 500 字边界 / 501 字拒绝。
assert.deepEqual(subagents.validateSubagentGoal('  子任务 A  '), { ok: true, goal: '子任务 A' });
assert.equal(subagents.validateSubagentGoal('   ').issue, 'empty');
assert.equal(subagents.validateSubagentGoal(null).issue, 'empty');
assert.equal(subagents.validateSubagentGoal(42).issue, 'empty');
assert.equal(subagents.validateSubagentGoal('标'.repeat(500)).ok, true, '500 字放行');
assert.equal(subagents.validateSubagentGoal('标'.repeat(501)).issue, 'tooLong', '501 字拒绝');
assert.equal(subagents.SUBAGENT_GOAL_MAX, 500);

// ③ 父 id 归一化与徽标投影：只有非空字符串才算子会话。
assert.equal(subagents.normalizeSubagentParentId('  p-1  '), 'p-1');
assert.equal(subagents.normalizeSubagentParentId(''), '');
assert.equal(subagents.normalizeSubagentParentId(7), '');
assert.equal(subagents.isSubsession({ parentId: 'p-1' }), true);
assert.equal(subagents.isSubsession({ parentId: '   ' }), false);
assert.equal(subagents.isSubsession(null), false);
assert.equal(subagents.isSubsessionOf({ parentId: 'p-1' }, 'p-1'), true);
assert.equal(subagents.isSubsessionOf({ parentId: 'p-2' }, 'p-1'), false);
assert.equal(subagents.isSubsessionOf({ parentId: 'p-1' }, ''), false);

// ④ 子会话列表只来自真实 sessions 中 parentId === 当前会话 id 的项。
{
  const sessions = [
    { id: 'parent', title: '当前会话', goal: '', status: 'running', workspaceRoot: '/w/p' },
    { id: 'c1', title: '子任务一', goal: '目标一', status: 'running', workspaceRoot: '/w/p', parentId: 'p-1' },
    { id: 'c2', title: '', goal: '子任务二', status: 'queued', workspaceRoot: '/w/p', parentId: 'p-1' },
    { id: 'c3', title: '别家的', goal: '', status: 'running', workspaceRoot: '/w/o', parentId: 'p-2' },
    { id: 'c4', title: '软删的', goal: '', status: 'running', workspaceRoot: '/w/p', parentId: 'p-1', deletedAt: '2026-01-01T00:00:00Z' },
    null,
    { id: 5, title: '脏 id', status: 'running', parentId: 'p-1' },
  ];
  const projected = subagents.projectSubagentSessions(sessions, 'p-1');
  assert.deepEqual(projected.map((item) => item.id), ['c1', 'c2'], '只收同父且未删的真实会话');
  assert.equal(projected[1].title, '', 'title 缺省不编造');
  assert.deepEqual(subagents.projectSubagentSessions(sessions, ''), [], '空父 id 不返回任何项');
  assert.deepEqual(subagents.projectSubagentSessions(null, 'p-1'), [], '脏列表不返回任何项');
}

// ⑤ 内联表单：入口 / 校验错误 / 真实成功回调 / Esc / busy / 无桥 / API 失败。
{
  resetHooks();
  createCalls = [];
  const created = [];
  const props = { parentId: 'p-1', onCreated: (session) => created.push(session) };
  let tree = renderLauncher(props);
  assert.equal(byTestId(tree, 'wb-subagent-launch').length, 1, '常驻入口按钮');
  assert.equal(byTestId(tree, 'wb-subagent-form').length, 0, '默认不展开表单');

  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(props);
  assert.equal(byTestId(tree, 'wb-subagent-goal').length, 1, '展开后显示目标输入');
  assert.equal(byTestId(tree, 'wb-subagent-submit').length, 1, '展开后显示确认按钮');
  assert.deepEqual(focusCalls, ['input'], '展开后焦点进入输入框');

  byTestId(tree, 'wb-subagent-goal')[0].props.onChange({ target: { value: '   ' } });
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  tree = renderLauncher(props);
  assert.equal(byTestId(tree, 'wb-subagent-error').length, 1, '空目标给出可见错误');
  assert.match(textOf(byTestId(tree, 'wb-subagent-error')[0]).join(''), /请输入子任务目标/);
  assert.equal(createCalls.length, 0, '校验失败不得发 IPC');

  byTestId(tree, 'wb-subagent-goal')[0].props.onChange({ target: { value: '  子任务目标  ' } });
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  await tick();
  tree = renderLauncher(props);
  assert.deepEqual(createCalls, [{ parentId: 'p-1', goal: '子任务目标' }], '只传父 id 与校验后的目标');
  assert.deepEqual(created.map((session) => session.id), ['child-1'], '成功回传真实会话');
  assert.equal(byTestId(tree, 'wb-subagent-form').length, 0, '成功后收起表单');
  assert.ok(focusCalls.includes('launch'), '成功后焦点归还入口按钮');

  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-form')[0].props.onKeyDown({
    key: 'Escape', preventDefault() {}, stopPropagation() {},
  });
  tree = renderLauncher(props);
  assert.equal(byTestId(tree, 'wb-subagent-form').length, 0, 'Esc 收起表单');
  assert.ok(focusCalls.filter((name) => name === 'launch').length >= 2, 'Esc 也归还焦点');
}

// ⑥ 在途 / 无桥：禁用确认并说明真实原因，不发 IPC。
for (const [extra, reason] of [
  [{ busy: true }, /操作进行中/],
  [{ bridgeReady: false }, /本地执行器桥不可用/],
]) {
  resetHooks();
  createCalls = [];
  const props = { parentId: 'p-1', onCreated() {}, ...extra };
  let tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(props);
  assert.equal(byTestId(tree, 'wb-subagent-submit')[0].props.disabled, true, '在途/无桥禁用确认');
  assert.match(textOf(byTestId(tree, 'wb-subagent-error')[0]).join(''), reason, '禁用原因可见');
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  assert.equal(createCalls.length, 0, '禁用态不得发 IPC');
}

// ⑦ API 失败：展示主进程真实错误，不伪造会话。
{
  resetHooks();
  createCalls = [];
  createImpl = async () => { throw new Error('父会话不存在或已删除'); };
  const created = [];
  const props = { parentId: 'missing', onCreated: (session) => created.push(session) };
  let tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-goal')[0].props.onChange({ target: { value: '子任务目标' } });
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  await tick();
  tree = renderLauncher(props);
  assert.match(textOf(byTestId(tree, 'wb-subagent-error')[0]).join(''), /父会话不存在或已删除/);
  assert.deepEqual(created, [], '失败不回调 onCreated');
  createImpl = async (input) => ({ id: 'child-2', ...input, title: input.goal, steps: [], approvals: [] });
}

// ⑧ 源码接线：类型 / api / 面板徽标 / ConversationPane 优先级 / 固定 testid / 无新 channel。
{
  const typesSrc = readFileSync(resolve(root, 'types.ts'), 'utf8');
  assert.ok((typesSrc.match(/parentId\?: string/g) ?? []).length >= 2, 'LocalSession 与 createSession 输入同形');
  assert.ok((typesSrc.match(/originStepId\?: string/g) ?? []).length >= 2, 'LocalSession 与 createSession 输入同带来源锚点');

  const apiSrc = readFileSync(resolve(root, 'api.ts'), 'utf8');
  assert.ok(apiSrc.includes('export async function createSubsession'), 'api 暴露 createSubsession');
  assert.ok(apiSrc.includes("bridgeHasMethod(bridge(), 'createSession')"), '旧桥缺失给出明确错误');
  assert.ok(apiSrc.includes('payload.parentId = parentId'), '仅透传非空 parentId');
  assert.ok(apiSrc.includes('payload.originStepId = originStepId'), '来源步骤仅在父会话分支透传');
  assert.ok(apiSrc.includes('SUBSESSION_ORIGIN_STEP_ID_MAX = 128'), '来源步骤 ID 上限与主进程一致');
  assert.ok(apiSrc.includes("SUBSESSION_INHERITED_PLACEHOLDER = '__inherited__'"), 'workspaceRoot/model 用非空占位，避免 IPC localAgentString 拒绝空串');
  assert.ok(!apiSrc.includes('localAgent:createSubsession'), '不新增 channel');

  const panelSrc = readFileSync(resolve(root, 'components', 'BackgroundWorksPanel.tsx'), 'utf8');
  assert.ok(panelSrc.includes('data-testid="wb-subagent-badge"'), '徽标 testid 固定');
  const launcherSrc = readFileSync(resolve(root, 'components', 'SubagentLauncher.tsx'), 'utf8');
  for (const id of ['wb-subagent-launch', 'wb-subagent-goal', 'wb-subagent-submit', 'wb-subagent-error', 'wb-subagent-origin-step']) {
    assert.ok(launcherSrc.includes(`data-testid="${id}"`), `${id} testid 固定`);
  }

  const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.ok(paneSrc.includes("import SubagentLauncher from './SubagentLauncher'"), '入口挂载');
  assert.match(paneSrc, /if \(onForkCreated\)[\s\S]*?onForkCreated\(session\);/, '优先走既有 fork 回调自动选中');
  assert.ok(paneSrc.includes('onOpenBackgroundWork?.(session.id)'), '不可用时退到既有打开回调');
  assert.match(paneSrc, /<SubagentLauncher[\s\S]*?\/>/, '入口位于状态条/后台工作附近');
  assert.ok(paneSrc.includes('steps={steps}'), 'ConversationPane 把真实步骤传给启动器');

  const inspectorSrcWiring = readFileSync(resolve(root, 'components', 'SessionInspector.tsx'), 'utf8');
  assert.ok(inspectorSrcWiring.includes('steps={activeSession?.steps ?? []}'), 'Inspector 把真实步骤下传');
  const shellSrcWiring = readFileSync(resolve(root, 'components', 'InspectorShell.tsx'), 'utf8');
  assert.ok(shellSrcWiring.includes('steps={steps}'), 'InspectorShell 把真实步骤下传目录');
  const directorySrcWiring = readFileSync(resolve(root, 'components', 'InspectorSubagentsContent.tsx'), 'utf8');
  assert.ok(directorySrcWiring.includes('data-testid="wb-subagent-origin-label"'), '来源标签 testid 固定');
  assert.ok(directorySrcWiring.includes('subagentOriginStepLabel(item.originStepId, steps, subagentsT)'), '目录行展示真实来源');
}

// ⑨ R17：目录只取真实子会话，最多 20 行；标题/目标/状态/时间都来自真实字段。
{
  const many = Array.from({ length: 25 }, (_, i) => ({
    id: `c${i}`, title: `子会话 ${i}`, goal: `目标 ${i}`, status: 'running',
    parentId: 'p-1', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:02:00.000Z',
  }));
  const projected = subagents.projectSubagentSessions(many, 'p-1');
  assert.equal(projected.length, 20, '目录最多 20 行');
  assert.deepEqual(projected.slice(0, 2).map((item) => item.id), ['c0', 'c1'], '按真实 sessions 顺序取前 20 行');
  assert.equal(subagents.SUBAGENT_DIRECTORY_MAX, 20);
  assert.equal(projected[0].title, '子会话 0', '标题来自真实字段');
  assert.equal(projected[0].goal, '目标 0', '目标来自真实字段');
  assert.equal(projected[0].status, 'running', '状态来自真实字段');
  assert.equal(projected[0].createdAt, '2026-12-20T00:00:00.000Z');
  assert.equal(projected[0].updatedAt, '2026-12-20T00:02:00.000Z');
  assert.equal(subagents.projectSubagentSessions(many, 'p-2').length, 0, '严格匹配父 id');
}

// ⑩ 时长口径：只由 createdAt / updatedAt 派生；非法或倒挂给稳定占位，不读系统时钟。
{
  assert.equal(
    subagents.subagentElapsedMs({
      createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:01:30.000Z',
    }),
    90000,
  );
  assert.equal(subagents.subagentElapsedMs({ createdAt: '', updatedAt: '2026-12-20T00:01:30.000Z' }), null);
  assert.equal(subagents.subagentElapsedMs({ createdAt: 'not-a-date', updatedAt: 'x' }), null);
  assert.equal(
    subagents.subagentElapsedMs({
      createdAt: '2026-12-20T00:02:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
    }),
    null,
    '时间倒挂不造负时长',
  );
  assert.equal(subagents.subagentElapsedMs(null), null);
  locale = 'zh';
  assert.equal(texts.subagentsDurationText(90000), '时长 1m 30s');
  assert.equal(texts.subagentsDurationText(null), '时长未知');
  locale = 'en';
  assert.equal(texts.subagentsDurationText(90000), 'Elapsed 1m 30s');
  assert.equal(texts.subagentsDurationText(null), 'Duration unknown');
  locale = 'zh';
  assert.equal(texts.subagentsStatusText('waiting_approval'), '等待审批');
  assert.equal(texts.subagentsStatusText('nonsense'), '未知状态');
  locale = 'en';
  assert.equal(texts.subagentsStatusText('succeeded'), 'Succeeded');
  locale = 'zh';
}

// ⑪ badge 只数真实活跃子会话；终态 / 空闲 / 脏值一律不计。
{
  const refs = [
    { status: 'queued' }, { status: 'running' }, { status: 'waiting_approval' },
    { status: 'succeeded' }, { status: 'failed' }, { status: 'cancelled' }, { status: 'idle' },
    null, { status: 'unknown' },
  ];
  assert.equal(subagents.countActiveSubagents(refs), 3, '只数 queued/running/waiting_approval');
  assert.equal(subagents.countActiveSubagents([]), 0);
  assert.equal(subagents.countActiveSubagents(null), 0);
}

// ⑫ 真实目录组件：testid / 真实字段 / 打开与取消回调 / busy 与无桥禁用取消。
{
  const uiStub = {
    Button: function Button(props) { return createElement('button', props, props.children); },
    cn: (...values) => values.filter(Boolean).join(' '),
  };
  const Directory = loadTsModule(resolve(root, 'components', 'InspectorSubagentsContent.tsx'), {
    react,
    '../../ui': uiStub,
    '../conversation/subagents': subagents,
    '../conversation/subagents-texts': texts,
  }).default;
  const renderDirectory = (props) => {
    resetHooks();
    return Directory(props);
  };

  let tree = renderDirectory({ subsessions: [], onOpen() {}, onCancel() {} });
  assert.equal(byTestId(tree, 'wb-inspector-subagents').length, 1, '目录根 testid 固定');
  assert.equal(byTestId(tree, 'wb-inspector-subagents-empty').length, 1, '空态 testid 固定');
  assert.equal(byTestId(tree, 'wb-inspector-subagent-row').length, 0, '空态不造占位行');

  const opened = [];
  const cancelled = [];
  const subsessions = [
    {
      id: 's1', title: '真实标题', goal: '真实目标', status: 'running',
      createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:01:30.000Z',
    },
    {
      id: 's2', title: '', goal: '兜底目标', status: 'queued',
      createdAt: 'bad', updatedAt: 'bad',
    },
  ];
  const props = {
    subsessions,
    onOpen: (id) => opened.push(id),
    onCancel: (id) => cancelled.push(id),
  };
  tree = renderDirectory(props);
  assert.equal(byTestId(tree, 'wb-inspector-subagent-row').length, 2, '每行对应一条真实子会话');
  const rendered = textOf(tree).join('');
  assert.match(rendered, /真实标题/, '展示真实标题');
  assert.match(rendered, /真实目标/, '展示真实目标');
  assert.match(rendered, /运行中/, '展示真实状态文案');
  assert.match(rendered, /时长 1m 30s/, '时长来自 createdAt/updatedAt');
  assert.match(rendered, /时长未知/, '非法时间显示稳定占位');
  byTestId(tree, 'wb-inspector-subagent-open')[0].props.onClick();
  byTestId(tree, 'wb-inspector-subagent-cancel')[0].props.onClick();
  assert.deepEqual(opened, ['s1'], '打开回传真实子会话 id');
  assert.deepEqual(cancelled, ['s1'], '取消回传真实子会话 id');
  for (const extra of [{ busy: true }, { bridgeReady: false }]) {
    const disabledTree = renderDirectory({ ...props, ...extra });
    const cancel = byTestId(disabledTree, 'wb-inspector-subagent-cancel')[0];
    assert.equal(cancel.props.disabled, true, 'busy / 无桥时禁用取消');
    assert.ok(String(cancel.props.title).length > 0, '禁用原因可见');
  }
}

// ⑬ 源码接线：第六 tab / 目录真实来源 / 回调复用 / 固定 testid / 不新增 IPC。
{
  const sideSrc = readFileSync(resolve(root, 'state', 'workbenchSidePane.ts'), 'utf8');
  assert.ok(sideSrc.includes("'approvals' | 'subagents'"), 'SidePaneTabId 含 subagents');
  assert.match(
    sideSrc,
    /\[\s*'overview',\s*'execution',\s*'files',\s*'artifacts',\s*'approvals',\s*'subagents',?\s*\]/,
    'subagents 在 approvals 之后进入默认顺序',
  );
  const inspectorSrc = readFileSync(resolve(root, 'components', 'SessionInspector.tsx'), 'utf8');
  assert.ok(
    inspectorSrc.includes("{ id: 'subagents', label: 'localWb4.inspector.tab.subagents' }"),
    '第六个 tab 配置存在',
  );
  assert.ok(inspectorSrc.includes('subsessions'), 'Inspector props 接子会话目录');
  const shellSrc = readFileSync(resolve(root, 'components', 'InspectorShell.tsx'), 'utf8');
  assert.ok(shellSrc.includes("tab === 'subagents'"), '内容区按第六 tab 切换');
  assert.ok(shellSrc.includes('<InspectorSubagentsContent'), '目录组件已挂载');
  const renderSrc = readFileSync(resolve(root, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  assert.ok(
    renderSrc.includes('projectSubagentSessions(c.sessions, c.activeSession.id)'),
    '目录只来自真实 sessions + 当前会话 id',
  );
  assert.ok(renderSrc.includes('onOpenSubagent: c.selectSession'), '打开复用 c.selectSession');
  assert.ok(renderSrc.includes('void c.cancelSession(id)'), '取消复用 c.cancelSession');
  const contentSrc = readFileSync(resolve(root, 'components', 'InspectorSubagentsContent.tsx'), 'utf8');
  for (const id of [
    'wb-inspector-subagents', 'wb-inspector-subagents-empty', 'wb-inspector-subagent-row',
    'wb-inspector-subagent-open', 'wb-inspector-subagent-cancel',
  ]) {
    assert.ok(contentSrc.includes(`data-testid="${id}"`), `${id} testid 固定`);
  }
  const textSrc = readFileSync(resolve(root, 'texts.ts'), 'utf8');
  assert.ok(textSrc.includes("'localWb4.inspector.tab.subagents': '子会话'"), '中文 tab 文案');
  assert.ok(textSrc.includes("'localWb4.inspector.tab.subagents': 'Sub-sessions'"), '英文 tab 文案');
}

// ⑭ R18：来源步骤标签解析（合法 / 未知 / 脏值 / 非法 seq / zh-en 文案）。
{
  const steps = [
    { seq: 1, stepId: 'step-1', kind: 'user', summary: '第一步', timestamp: '2026-12-20T00:00:00.000Z' },
    { seq: 2, stepId: 'step-2', kind: 'user', summary: '第二步', timestamp: '2026-12-20T00:01:00.000Z' },
    { seq: 3, stepId: 'step-3', kind: 'assistant', summary: '回答', timestamp: '2026-12-20T00:02:00.000Z' },
  ];
  assert.equal(subagents.subagentOriginStepLabel('step-2', steps), '来自第 2 步', 'stepId 精确命中真实 seq');
  assert.equal(subagents.subagentOriginStepLabel('  step-1  ', steps), '来自第 1 步', '首尾空白归一');
  assert.equal(subagents.subagentOriginStepLabel('step-3', steps), '来自第 3 步', '非 user 步骤也可作锚点');
  assert.equal(subagents.subagentOriginStepLabel('missing', steps), '来源步骤未知', '未知步骤走稳定占位');
  assert.equal(subagents.subagentOriginStepLabel(null, steps), '来源步骤未知', '脏 id 不伪造来源');
  assert.equal(subagents.subagentOriginStepLabel('step-1', null), '来源步骤未知', '缺步骤列表不伪造来源');
  assert.equal(
    subagents.subagentOriginStepLabel('step-1', [{ stepId: 'step-1', seq: 0 }]),
    '来源步骤未知',
    '非法 seq 不伪造序号',
  );
  locale = 'en';
  assert.equal(subagents.subagentOriginStepLabel('step-2', steps, texts.subagentsT), 'From step 2');
  assert.equal(subagents.subagentOriginStepLabel('missing', steps, texts.subagentsT), 'Origin step unknown');
  locale = 'zh';
}

// ⑮ R18：启动器默认选最近 user step / 最多 20 项 / 用户改写后按所选透传 / 无步骤保持旧行为。
{
  resetHooks();
  createCalls = [];
  createImpl = async (input) => ({
    id: 'child-1',
    parentId: input.parentId,
    goal: input.goal,
    title: input.goal,
    workspaceRoot: 'AutoCodeFlow',
    model: 'default',
    status: 'running',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    steps: [],
    approvals: [],
  });
  const created = [];
  const steps = Array.from({ length: 25 }, (_, i) => ({
    seq: i + 1,
    stepId: `u-${i + 1}`,
    kind: 'user',
    summary: `第 ${i + 1} 步`,
    timestamp: '2026-12-20T00:00:00.000Z',
  }));
  const props = { parentId: 'p-1', steps, onCreated: (session) => created.push(session) };
  let tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(props);
  const select = byTestId(tree, 'wb-subagent-origin-step')[0];
  assert.ok(select, '有真实 user stepId 时显示来源步骤下拉');
  const options = select.children.filter((child) => child.type === 'option');
  assert.equal(options.length, 20, '最多 20 个选项');
  assert.equal(select.props.value, 'u-25', '默认选最近一个 user step');
  assert.match(textOf(options[options.length - 1]).join(''), /来自第 25 步/, '选项使用真实 seq');

  byTestId(tree, 'wb-subagent-goal')[0].props.onChange({ target: { value: '子任务目标' } });
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-origin-step')[0].props.onChange({ target: { value: 'u-6' } });
  tree = renderLauncher(props);
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  await tick();
  tree = renderLauncher(props);
  assert.deepEqual(createCalls, [
    { parentId: 'p-1', goal: '子任务目标', originStepId: 'u-6' },
  ], '提交用户所选来源步骤');
  assert.deepEqual(created.map((session) => session.id), ['child-1'], '成功回传真实会话');
}

// ⑮b 无步骤 / 只有非 user 步骤：下拉缺席，createSubsession 入参保持旧形状。
{
  resetHooks();
  createCalls = [];
  const legacyProps = { parentId: 'p-1', onCreated() {} };
  let tree = renderLauncher(legacyProps);
  byTestId(tree, 'wb-subagent-launch')[0].props.onClick();
  tree = renderLauncher(legacyProps);
  assert.equal(byTestId(tree, 'wb-subagent-origin-step').length, 0, '无步骤不显示来源下拉');
  byTestId(tree, 'wb-subagent-goal')[0].props.onChange({ target: { value: '子任务目标' } });
  tree = renderLauncher(legacyProps);
  byTestId(tree, 'wb-subagent-submit')[0].props.onClick();
  await tick();
  assert.deepEqual(createCalls, [{ parentId: 'p-1', goal: '子任务目标' }], '旧路径不传 originStepId');
}

// ⑯ R18：api 透传 / 上限 / 空白降级 / 旧桥明确报错。
{
  const savedBridge = globalThis.electronAPI;
  try {
    const payloads = [];
    globalThis.electronAPI = {
      createSession: async (payload) => {
        payloads.push(payload);
        return { ok: true, data: { id: 'child-api', ...payload } };
      },
    };
    await api.createSubsession({ parentId: 'p-1', goal: '目标', originStepId: '  step-7  ' });
    assert.deepEqual(payloads[0], {
      goal: '目标',
      parentId: 'p-1',
      workspaceRoot: '__inherited__',
      model: '__inherited__',
      originStepId: 'step-7',
    }, 'trim 后的来源步骤随 createSession 透传');
    await api.createSubsession({ parentId: 'p-1', goal: '目标', originStepId: '   ' });
    assert.equal('originStepId' in payloads[1], false, '空白来源步骤视为未提供');
    await assert.rejects(
      () => api.createSubsession({ parentId: 'p-1', goal: '目标', originStepId: 'x'.repeat(129) }),
      /来源步骤不存在/,
      '超长来源步骤在 renderer 就地拒绝，不与主进程错误语义漂移',
    );
    await assert.rejects(
      () => api.createSubsession({ parentId: 'p-1', goal: '目标', originStepId: 42 }),
      /来源步骤不存在/,
      '非字符串脏输入不发 IPC',
    );
    assert.equal(payloads.length, 2, '校验失败不发起 IPC');
    globalThis.electronAPI = {};
    await assert.rejects(
      () => api.createSubsession({ parentId: 'p-1', goal: '目标' }),
      /createSession 缺失/,
      '旧桥缺失保留明确错误',
    );
  } finally {
    if (savedBridge === undefined) delete globalThis.electronAPI;
    else globalThis.electronAPI = savedBridge;
  }
}

// ⑰ R18：dev-mock 校验父步骤、落盘、summary 投影；错误语义与主进程一致。
{
  const state = {
    sessions: {
      'p-1': {
        id: 'p-1',
        title: '父会话',
        goal: '',
        workspaceRoot: '/w/p',
        model: 'default',
        status: 'running',
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
        steps: [
          { seq: 1, stepId: 'step-1', kind: 'user', summary: '第一步', timestamp: '2026-12-20T00:00:00.000Z' },
          { seq: 2, stepId: 'step-2', kind: 'user', summary: '第二步', timestamp: '2026-12-20T00:01:00.000Z' },
        ],
        approvals: [],
      },
    },
    configState: {},
    appEntries: [],
    runningApps: [],
  };
  const channels = mockChannels.createLocalAgentChannels({
    state,
    listeners: {
      agent: new Set(), status: new Set(), log: new Set(), history: new Set(), config: new Set(),
    },
    emitAgent() {},
    emitStatus() {},
    now: 0,
    iso: () => '2026-12-20T00:00:00.000Z',
    clone: (value) => JSON.parse(JSON.stringify(value)),
    toSummary: (session) => ({
      id: session.id,
      title: session.title,
      goal: session.goal,
      status: session.status,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      model: session.model,
    }),
  });
  const ok = await channels.createSession({ goal: '子任务', parentId: 'p-1', originStepId: 'step-2' });
  assert.equal(ok.ok, true, '合法来源步骤放行');
  assert.equal(ok.data.originStepId, 'step-2', '返回值带真实锚点');
  assert.equal(state.sessions[ok.data.id].originStepId, 'step-2', '锚点落到 mock 会话');
  const listed = await channels.listSessions();
  assert.equal(
    listed.data.find((session) => session.id === ok.data.id).originStepId,
    'step-2',
    'summary 投影来源锚点',
  );
  assert.deepEqual(
    await channels.createSession({ goal: 'x', parentId: 'p-1', originStepId: 'missing' }),
    { ok: false, error: '来源步骤不存在' },
    '父会话无该步骤时明确拒绝',
  );
  assert.deepEqual(
    await channels.createSession({ goal: 'x', parentId: 'p-1', originStepId: 42 }),
    { ok: false, error: '来源步骤不存在' },
    '非字符串脏锚点与主进程同语义',
  );
  assert.deepEqual(
    await channels.createSession({ goal: 'x', parentId: 'p-1', originStepId: 'x'.repeat(129) }),
    { ok: false, error: '来源步骤不存在' },
    '超长锚点直接拒绝，不截断误命中合法前缀',
  );
  assert.deepEqual(
    await channels.createSession({ goal: 'x', originStepId: 'step-1' }),
    { ok: false, error: 'invalid_input' },
    '无父会话却带锚点按 invalid_input 拒绝',
  );
  const blank = await channels.createSession({ goal: 'x', parentId: 'p-1', originStepId: '   ' });
  assert.equal(blank.ok, true, '空白锚点视为未提供');
  assert.equal('originStepId' in blank.data, false, '空白锚点不落盘');
}

// ⑱ R18：目录行展示真实来源 / 未知占位 / 旧数据不伪造 / testid 固定。
{
  const uiStub = {
    Button: function Button(props) { return createElement('button', props, props.children); },
    cn: (...values) => values.filter(Boolean).join(' '),
  };
  const Directory = loadTsModule(resolve(root, 'components', 'InspectorSubagentsContent.tsx'), {
    react,
    '../../ui': uiStub,
    '../conversation/subagents': subagents,
    '../conversation/subagents-texts': texts,
  }).default;
  const steps = [
    { seq: 1, stepId: 'step-1', kind: 'user', summary: '第一步', timestamp: '2026-12-20T00:00:00.000Z' },
    { seq: 2, stepId: 'step-2', kind: 'user', summary: '第二步', timestamp: '2026-12-20T00:01:00.000Z' },
  ];
  const base = {
    id: 's1', title: '真实标题', goal: '真实目标', status: 'running',
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:01:30.000Z',
  };
  const tree = Directory({
    subsessions: [{ ...base, originStepId: 'step-2' }], steps, onOpen() {}, onCancel() {},
  });
  assert.equal(byTestId(tree, 'wb-subagent-origin-label').length, 1, '来源标签 testid 固定');
  assert.match(textOf(byTestId(tree, 'wb-subagent-origin-label')[0]).join(''), /来自第 2 步/);
  const unknownTree = Directory({
    subsessions: [{ ...base, originStepId: 'missing' }], steps, onOpen() {}, onCancel() {},
  });
  assert.match(textOf(byTestId(unknownTree, 'wb-subagent-origin-label')[0]).join(''), /来源步骤未知/);
  const legacyTree = Directory({ subsessions: [base], steps, onOpen() {}, onCancel() {} });
  assert.equal(byTestId(legacyTree, 'wb-subagent-origin-label').length, 0, '旧数据不渲染来源标签');
  assert.equal(byTestId(legacyTree, 'wb-inspector-subagent-row').length, 1, '旧目录行仍存在');
}

console.log('R17 subagents selftest: 目录上限/时长口径/badge/回调/testid/接线 全部通过');
