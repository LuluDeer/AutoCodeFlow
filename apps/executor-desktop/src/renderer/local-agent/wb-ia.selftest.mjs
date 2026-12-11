/**
 * 新工作台 IA 行为自检：真执行组件函数并调用事件回调，断言首屏填词/提交、
 * 会话态唯一审批卡、执行过程默认折叠与展开。旧 renderToStaticMarkup + includes
 * 断言已删除；真 DOM 可见性与焦点由 e2e/workbench-ux.spec.js 覆盖。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`wb-ia selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// 最小 React 替身：支持 useState/useRef，保留 props 与 children，真调用事件回调。
let slots = [];
let cursor = 0;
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
  Fragment: Symbol.for('wb-ia.Fragment'),
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
  },
  useRef(value) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = { current: value };
    return slots[i];
  },
};
react.default = react;
function render(Comp, props) { cursor = 0; return Comp(props); }
function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((child) => walk(child, out));
  return out;
}
function byTestId(tree, id) { return walk(tree).filter((n) => n.props?.['data-testid'] === id); }
function byClass(tree, cls) { return walk(tree).filter((n) => String(n.props?.className || '').split(/\s+/).includes(cls)); }

const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const i18nStub = { resolveRendererLocale: () => 'zh', createCfgTexts: () => T };
const texts = { lt: T };
const IconStub = { __esModule: true, default: () => createElement('span', null) };
const vm = loadTsModule(resolve(here, 'view-model.ts'), { './types': { RELAY_MODEL_ID: '__relay__' } });
const shared = {
  t: T,
  StatusChip: () => createElement('span', null),
  StepRow: () => createElement('div', null),
  StepActionMenu: () => createElement('div', null),
  RewindScopePicker: () => createElement('div', null),
  RewindFeedback: () => createElement('div', null),
  rewindRequestOf: () => null,
};
const landing = loadTsModule(resolve(here, 'components/WorkbenchLanding.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../texts': texts,
  './shared': shared,
}).default;
const conversationStep = loadTsModule(resolve(here, 'components/ConversationStep.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../view-model': vm,
  './shared': shared,
  '../texts': texts,
});
const pane = loadTsModule(resolve(here, 'components/ConversationPane.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../api': { hasForkBridge: () => false, forkSession: async () => ({ ok: true }) },
  '../../ipc-error': { ipcErrorMessage: String },
  '../view-model': vm,
  './shared': shared,
  '../rewind-bridge': { callRewindToCheckpoint: async () => ({ ok: false }), hasRewindBridge: () => false },
  '../texts': texts,
  '../texts-session': { tSession: T },
  '../texts-diag': { tDiag: T },
  './ConversationStep': conversationStep,
}).default;

let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

test('① 首屏一句话启动：输入框/按钮/五张起步卡齐备，空输入不可提交', () => {
  slots = [];
  let started = null;
  const props = {
    busy: false, error: null, onDismissError() {}, onStart: (v) => { started = v; },
    models: [], model: '', onModelChange() {}, workspace: '', recentWorkspaces: [],
    onUseRecent() {}, onPick() {}, execOff: false, onEnableExec() {}, relayReady: false,
    relayHint: null, advancedGoal: '', onAdvancedGoalChange() {}, onAdvancedCreate() {},
    canAdvancedCreate: false, onOpenConfig() {},
  };
  const tree = render(landing, props);
  assert.equal(byTestId(tree, 'wb-start-input').length, 1, '缺 wb-start-input');
  assert.equal(byTestId(tree, 'wb-start-submit')[0].props.disabled, true, '空输入提交应禁用');
  const cards = walk(tree).filter((n) => String(n.props?.['data-testid'] || '').startsWith('wb-quick-start-'));
  assert.deepEqual(cards.map((n) => n.props['data-testid']).sort(), [
    'wb-quick-start-explain', 'wb-quick-start-plan', 'wb-quick-start-risk',
    'wb-quick-start-test', 'wb-quick-start-weekly',
  ], '五张起步卡齐全');
  assert.equal(started, null, '渲染不得产生启动副作用');
});

test('② quick card 真填词，提交把 prompt 交给 onStart', () => {
  slots = [];
  let started = null;
  const props = {
    busy: false, error: null, onDismissError() {}, onStart: (v) => { started = v; },
    models: [], model: '', onModelChange() {}, workspace: '', recentWorkspaces: [],
    onUseRecent() {}, onPick() {}, execOff: false, onEnableExec() {}, relayReady: false,
    relayHint: null, advancedGoal: '', onAdvancedGoalChange() {}, onAdvancedCreate() {},
    canAdvancedCreate: false, onOpenConfig() {},
  };
  const first = render(landing, props);
  const plan = walk(first).find((n) => n.props?.['data-testid'] === 'wb-quick-start-plan');
  plan.props.onClick();
  const second = render(landing, props);
  const input = byTestId(second, 'wb-start-input')[0];
  assert.equal(input.props.value, T('localWb4.quick.planPrompt'), '起步卡应把文案填进输入框');
  assert.equal(byTestId(second, 'wb-start-submit')[0].props.disabled, false, '填词后提交可点');
  byTestId(second, 'wb-start-submit')[0].props.onClick();
  assert.equal(started, T('localWb4.quick.planPrompt'), '提交应带真实 prompt');
});

test('③ 缺项错误条可操作：每个缺项一个动作按钮 + 保留关闭，点击走对应出口', () => {
  slots = [];
  const calls = [];
  const base = {
    busy: false, error: '还没有选择工作文件夹；还没有接入模型', onDismissError: () => calls.push('dismiss'),
    onStart() {}, models: [], model: '', onModelChange() {}, workspace: '', recentWorkspaces: [],
    onUseRecent() {}, onPick: () => calls.push('pick'), execOff: true, onEnableExec() {}, relayReady: false,
    relayHint: null, advancedGoal: '', onAdvancedGoalChange() {}, onAdvancedCreate() {},
    canAdvancedCreate: false, onOpenConfig: () => calls.push('config'),
  };
  const missing = [
    { field: 'workspace', action: 'pick-workspace' }, { field: 'model', action: 'open-config' },
  ];
  const tree = render(landing, { ...base, missingItems: missing });
  const alert = walk(tree).find((n) => n.props?.role === 'alert');
  assert.ok(alert, '错误条应为 role=alert');
  const buttons = walk(alert).filter((n) => n.type === 'button' && typeof n.props?.onClick === 'function');
  assert.equal(buttons.length, 3, '两个缺项动作 + 关闭');
  assert.equal(byTestId(tree, 'wb-missing-pick-workspace').length, 1, '缺工作区应有「选择工作文件夹」动作');
  assert.equal(byTestId(tree, 'wb-missing-open-config').length, 1, '缺模型应有「接入模型」动作');
  byTestId(tree, 'wb-missing-pick-workspace')[0].props.onClick();
  byTestId(tree, 'wb-missing-open-config')[0].props.onClick();
  walk(alert).filter((n) => n.type === 'button').at(-1).props.onClick();
  assert.deepEqual(calls, ['pick', 'config', 'dismiss'], '动作按钮分别走选目录 / 去配置 / 关闭');

  // 不传 missingItems（旧调用方）保持纯文案错误条：只有「关闭」，不凭空出现动作。
  const plain = render(landing, { ...base, missingItems: undefined });
  const plainAlert = walk(plain).find((n) => n.props?.role === 'alert');
  assert.equal(walk(plainAlert).filter((n) => n.type === 'button').length, 1, '无缺项时错误条只有关闭');

  // 没有任何可用模型时，「更多选项」不再只有灰掉的「暂无可用本地模型」，而是给出「接入模型」出口。
  const connect = byTestId(tree, 'wb-model-connect');
  assert.equal(connect.length, 1, '无模型时应有「接入模型」动作');
  connect[0].props.onClick();
  assert.equal(calls.at(-1), 'config', '「接入模型」应跳到配置');
  assert.equal(walk(tree).some((n) => n.type === 'option' && n.props?.value === ''), false,
    '无模型时不再渲染空的「暂无可用本地模型」下拉项');
});

test('④ 会话态：审批唯一主卡 + 执行过程默认折叠/可展开', () => {
  slots = [];
  const decided = [];
  let inspectorToggles = 0;
  const session = {
    id: 's-1', title: '一句话启动', goal: '一句话启动', workspaceRoot: '/tmp/w',
    status: 'running', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const props = {
    activeSession: session,
    steps: [{ seq: 1, kind: 'user', summary: '帮我做计划', timestamp: session.createdAt }],
    approvals: [{ key: 'a-1', title: '执行本地脚本', detail: '会写入文件', status: 'pending', createdAt: session.createdAt }],
    detailError: null, error: null, onDismissError() {}, message: '', busy: false, actingKey: null,
    canSend: false, canCancel: false, selectedPaths: [],
    onDecide: (...args) => decided.push(args), onMessageChange() {}, onRemoveFile() {},
    onSend() {}, onCancel() {}, onOpenConfig() {}, onRelaunch() {}, onRetryDetail() {},
    onToggleInspector: () => { inspectorToggles += 1; },
  };
  const first = render(pane, props);
  assert.equal(byTestId(first, 'wb-session-head').length, 1, '缺会话头');
  assert.equal(byTestId(first, 'wb-conversation').length, 1, '缺对话流');
  assert.equal(byTestId(first, 'timeline-approvals').length, 1, '审批锚点应唯一');
  const details = byTestId(first, 'wb-execution-details')[0];
  assert.equal(details.props.open, false, '执行过程默认折叠');
  byTestId(first, 'wb-inspector-toggle')[0].props.onClick();
  assert.equal(inspectorToggles, 1, '详情入口应触发抽屉');
  const summary = walk(details).find((n) => n.props?.className === 'wb-execution-toggle');
  summary.props.onClick({ preventDefault() {} });
  const second = render(pane, props);
  assert.equal(byTestId(second, 'wb-execution-details')[0].props.open, true, '点击后执行过程展开');

  // 审批卡的 onClick 在原子组件里，单独真执行它，避免替身不递归渲染函数组件。
  slots = [];
  const approvalTree = render(conversationStep.ConversationApprovalCard, {
    item: { key: 'a-1', title: '执行本地脚本', detail: '会写入文件', status: 'pending', createdAt: session.createdAt },
    actingKey: null,
    onDecide: (...args) => decided.push(args),
  });
  const grant = byClass(approvalTree, 'btn-primary').find((n) => typeof n.props?.onClick === 'function');
  assert.ok(grant, '缺审批主按钮');
  grant.props.onClick();
  assert.deepEqual(decided[0], ['a-1', 'grant', { scope: 'once' }], '审批应带 scope=once');
});

console.log(`wb-ia selftest ok (${passed} cases)`);
