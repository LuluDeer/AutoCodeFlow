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
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}
function findButtonByText(tree, text) {
  return walk(tree).find((n) => n.type === 'button' && textOf(n).includes(text));
}
let fileBridgeSnapshot = null;
let injectedSnapshot = { sessionId: null, files: [], totalChars: 0, lastSent: null };

const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const i18nStub = { resolveRendererLocale: () => 'zh', createCfgTexts: () => T };
const texts = { lt: T };
const IconStub = { __esModule: true, default: () => createElement('span', null) };
const budget = loadTsModule(resolve(here, 'context-budget.ts'));
const vm = loadTsModule(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' }, './context-budget': budget,
});
const shared = {
  t: T,
  StatusChip: () => createElement('span', null),
  StepRow: () => createElement('div', null),
  StepActionMenu: () => createElement('div', null),
  RewindScopePicker: () => createElement('div', null),
  RewindFeedback: () => createElement('div', null),
  rewindCheckpoints: () => [],
  rewindRequestOf: () => null,
  // GAP-03：焦点 hook 在真机验证；自检替身只提供稳定 API 形状。
  useDialogFocus: () => ({ onKeyDown: () => {} }),
};
const landing = loadTsModule(resolve(here, 'components/WorkbenchLanding.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../texts': texts,
  '../texts-workspace': { tWs: T },
  './shared': shared,
}).default;
const conversationStep = loadTsModule(resolve(here, 'components/ConversationStep.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../view-model': vm,
  './shared': shared,
  '../texts': texts,
});
const scrollAnchors = loadTsModule(resolve(here, 'conversation/scroll-anchors.ts'));
const turnUnits = loadTsModule(resolve(here, 'conversation/turn-units.ts'));
const pane = loadTsModule(resolve(here, 'components/ConversationPane.tsx'), {
  react,
  '../../components/Icon': IconStub,
  '../api': { hasForkBridge: () => false, forkSession: async () => ({ ok: true }) },
  '../../ipc-error': { ipcErrorMessage: String },
  '../view-model': vm,
  './shared': shared,
  '../rewind-bridge': { callRewindToCheckpoint: async () => ({ ok: false }), hasRewindBridge: () => false },
  '../../time-tick': { useNowTicker: () => Date.now() },
  '../texts': texts,
  '../texts-session': { tSession: T },
  '../texts-diag': { tDiag: T },
  '../texts-context': { tCtx: T },
  '../texts-revert': { tRevert: T, hasRevertBridge: () => false },
  './useWorkspaceFileContext': {
    useInjectedContextSnapshot: () => injectedSnapshot,
  },
  './useLocalWorkbenchController': { getConversationFileBridge: () => fileBridgeSnapshot },
  './ConversationStep': conversationStep,
  '../conversation/scroll-anchors': scrollAnchors,
  '../conversation/turn-units': turnUnits,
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

function paneProps(session, extra = {}) {
  return {
    activeSession: session,
    steps: [], approvals: [], detailError: null, error: null, onDismissError() {},
    message: '', busy: false, actingKey: null, canSend: false, canCancel: false, selectedPaths: [],
    onDecide() {}, onMessageChange() {}, onRemoveFile() {}, onSend() {}, onCancel() {},
    onOpenConfig() {}, onRelaunch() {}, onRetryDetail() {}, onToggleInspector() {},
    ...extra,
  };
}

test('⑤ WB-01：queued 算活跃态，排队提示上屏且取消按钮可用', () => {
  slots = [];
  assert.equal(vm.isActiveStatus('queued'), true, 'queued 必须算活跃，cancel 才可用');
  assert.equal(vm.isActiveStatus('running'), true);
  assert.equal(vm.isActiveStatus('succeeded'), false);
  const session = {
    id: 's-queued', title: '排队任务', goal: '排队任务', workspaceRoot: '/tmp/w',
    status: 'queued', resumeQueuePosition: 2, resumeQueueTotal: 3,
    createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const tree = render(pane, paneProps(session, { canCancel: true }));
  assert.equal(byTestId(tree, 'wb-queue-hint').length, 1, '缺排队提示');
  assert.ok(textOf(tree).includes('待恢复（第 2 位）'), `排队位置未上屏：${textOf(tree).slice(0, 120)}`);
  const cancel = findButtonByText(tree, T('localWb.action.cancel'));
  assert.ok(cancel, '排队态应渲染取消按钮');
  assert.equal(cancel.props.disabled, false, '排队态取消应可用');
  assert.equal(walk(tree).some((n) => n.props?.className === 'wb-msg is-working'), false,
    '排队态不应显示「正在处理你的要求」');
});

test('⑥ WB-09：失败卡正文直出根因首行，会话头不再重复「重新发起」', () => {
  slots = [];
  const root = 'spawn npm ENOENT：解释器未就绪';
  const session = {
    id: 's-failed', title: '失败任务', goal: '失败任务', workspaceRoot: '/tmp/w',
    status: 'failed', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [], error: `${root}\n第二段完整错误`,
    lastFailure: { code: 'unknown', stage: 'run', hint: root, retryable: true },
  };
  const tree = render(pane, paneProps(session));
  // ConversationNotice 是函数组件，最小替身不递归渲染其内部 <article>，按 props 定位。
  const card = walk(tree).find((n) => n.props?.testId === 'failure-card');
  assert.ok(card, '缺失败卡');
  assert.equal(vm.failureRootCauseExcerpt(`${root}\n第二段完整错误`), root, '根因应取首行');
  assert.equal(vm.failureRootCauseExcerpt('x'.repeat(200)).length, 121, '超长根因截断到 120 + 省略号');
  assert.ok(String(card.props.description).includes(root), `失败卡正文应直出根因：${card.props.description}`);
  // EN-05：技术细节里的根因标签统一半角冒号（根因正文自身的中文标点不动）。
  const technical = String(card.props.technical || '');
  assert.ok(technical.includes(`${T('diag.failure.root')}: `), 'EN-05：根因标签后必须是半角冒号');
  assert.ok(!technical.includes(`${T('diag.failure.root')}：`), 'EN-05：根因标签后不得出现全角冒号');
  assert.equal(byTestId(tree, 'timeline-relaunch').length, 0, '失败态会话头不得有第二个重新发起');
  assert.equal(card.props.ctaLabel, T('diag.failure.relaunch'), '失败卡内应保留重新发起');
});

test('⑦ WB-04：composer 添加文件入口打开轻量弹层并列出文件', () => {
  slots = [];
  const refreshed = [];
  fileBridgeSnapshot = {
    workspaceFiles: [{ path: 'src/main.ts', size: 12 }], selectedPaths: [],
    filesError: null, filesLoading: false,
    injectedContext: { sessionId: 's-1', files: [], totalChars: 0, lastSent: null },
    toggleFile() {}, removeFile() {}, refreshFiles: () => refreshed.push('refresh'),
  };
  const session = {
    id: 's-1', title: '文件任务', goal: '文件任务', workspaceRoot: '/tmp/w',
    status: 'running', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const first = render(pane, paneProps(session));
  const add = byTestId(first, 'wb-add-file')[0];
  assert.ok(add, '缺添加文件入口');
  assert.equal(add.props.className.includes('btn-outline'), false,
    '添加文件不得用 btn-outline，避免污染 cancel-consistency 的取消定位');
  assert.equal(byTestId(first, 'wb-file-picker').length, 0, '弹层默认关闭');
  add.props.onClick();
  assert.deepEqual(refreshed, ['refresh'], '打开弹层应刷新文件列表');
  const second = render(pane, paneProps(session));
  const picker = byTestId(second, 'wb-file-picker')[0];
  assert.ok(picker, '点击后应出现文件选择弹层');
  assert.ok(textOf(picker).includes('src/main.ts'), '弹层应列出工作区文件');
  assert.equal(walk(picker).filter((n) => n.type === 'input').length, 1, '每个文件一个复选框');
  fileBridgeSnapshot = null;
});

test('⑧ WB-14/15：chip 可访问名含「移除」+ 载入状态；终态隐藏取消', () => {
  slots = [];
  const realTexts = loadTsModule(resolve(here, 'texts.ts'), { '../i18n': i18nStub });
  assert.ok(realTexts.lt('localWb2.files.remove').includes('移除'), '移除文案本身应含「移除」');
  injectedSnapshot = {
    sessionId: 's-1',
    files: [
      { path: 'a.txt', content: 'ok', size: 2, chars: 2, truncated: false, failed: false },
      { path: 'b.bin', content: '\u0000PNG', size: 4, chars: 0, truncated: false,
        binary: true, omitted: true, omittedReason: 'binary' },
    ],
    totalChars: 2, lastSent: null,
  };
  const session = {
    id: 's-1', title: '状态任务', goal: '状态任务', workspaceRoot: '/tmp/w',
    status: 'succeeded', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const tree = render(pane, paneProps(session, { selectedPaths: ['a.txt', 'b.bin'], canCancel: false }));
  const chips = byClass(tree, 'wb-file-chip');
  const chip = chips[0];
  assert.ok(chip, '缺文件 chip');
  assert.ok(String(chip.props['aria-label']).includes(T('localWb2.files.remove')), 'chip aria-label 应带移除动作');
  assert.ok(String(chip.props['aria-label']).includes('a.txt'), 'chip aria-label 应带路径');
  // EN-05：aria-label 的「移除该文件: 路径」统一半角冒号。
  assert.ok(String(chip.props['aria-label']).includes(`${T('localWb2.files.remove')}: `), 'EN-05：文件 chip aria-label 应为半角冒号');
  assert.ok(!String(chip.props['aria-label']).includes('：'), 'EN-05：文件 chip aria-label 不得出现全角冒号');
  assert.ok(textOf(chip).includes(T('ctx.files.ready')), 'chip 应显示已就绪状态');
  // DL-20：二进制 chip 必须标记 binary，且不能误报成「超出总量」。
  const binaryChip = chips.find((node) => String(node.props.title ?? '').includes('b.bin'));
  assert.ok(binaryChip, '二进制文件也应有 chip');
  assert.equal(binaryChip.props['data-binary'], 'true', '二进制 chip 必须带 data-binary');
  assert.ok(textOf(binaryChip).includes(T('localWb2.files.binaryOmitted')), 'chip 必须显示未注入正文');
  assert.ok(!textOf(binaryChip).includes(T('ctx.files.omitted')), '二进制不得误报成超总量');
  assert.equal(findButtonByText(tree, T('localWb.action.cancel')), undefined, '终态不应渲染禁用的取消按钮');
  injectedSnapshot = { sessionId: null, files: [], totalChars: 0, lastSent: null };
});

test('⑨ WB-05：有改动时在消息下方直接给查看/撤销轻量入口', () => {
  slots = [];
  const session = {
    id: 's-1', title: '改动任务', goal: '改动任务', workspaceRoot: '/tmp/w',
    status: 'succeeded', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const steps = [{
    seq: 2, kind: 'tool', summary: '写入文件', timestamp: session.createdAt,
    toolPart: { change: { path: 'a.txt', before: 'old', after: 'new' } },
  }];
  const tree = render(pane, paneProps(session, { steps }));
  const entry = byTestId(tree, 'wb-changes-entry')[0];
  assert.ok(entry, '缺改动入口');
  assert.ok(textOf(entry).includes(T('localWb4.result.changeCounts', 1, 0)), '入口应报改动文件数与产物数');
  assert.equal(byTestId(tree, 'wb-changes-undo').length, 0, '桥缺失时不应渲染可点的撤销');
  assert.ok(textOf(entry).includes(T('change.entry.unsupported')), '不可用时给出具体原因');
  byTestId(tree, 'wb-changes-view')[0].props.onClick();
  assert.equal(byTestId(render(pane, paneProps(session, { steps })), 'wb-execution-details')[0].props.open, true,
    '「查看」应展开执行过程');
});

test('⑩ FV-02：结论产物进入改动入口，完成态固定 action row 有真实回调', () => {
  slots = [];
  let inspectorClicks = 0;
  const session = {
    id: 's-1', title: '产物任务', goal: '产物任务', workspaceRoot: '/tmp/w',
    status: 'succeeded', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:01:00.000Z',
    model: 'm', steps: [], approvals: [],
  };
  const steps = [{
    seq: 2, kind: 'assistant', summary: '已完成：产物任务', timestamp: session.createdAt,
    detail: '已创建/修改 2 个文件：main.js、verify.js；试跑 1 轮通过，验收通过。',
  }];
  const tree = render(pane, paneProps(session, {
    steps,
    onToggleInspector: () => { inspectorClicks += 1; },
  }));
  const entry = byTestId(tree, 'wb-changes-entry')[0];
  assert.ok(entry, '结论 detail 的 2 个产物应触发改动入口');
  assert.ok(textOf(entry).includes(T('localWb4.result.changeCounts', 0, 2)), '改动入口应报实际数量 0 改动 + 2 产物');
  const actions = byTestId(tree, 'wb-result-actions')[0];
  assert.ok(actions, '完成态应渲染结果 action row');
  const viewButton = byTestId(tree, 'wb-result-view-artifacts')[0];
  assert.ok(viewButton, '缺「查看产物」按钮');
  viewButton.props.onClick();
  assert.equal(inspectorClicks, 1, '「查看产物」触发打开会话详情/文件区');
  const copyButton = byTestId(tree, 'wb-result-copy')[0];
  assert.ok(copyButton, '缺「复制结论」按钮');
  assert.equal(copyButton.props.disabled, true, '复制桥缺失时按钮禁用而不是空按钮');
});

test('⑪ EN-05：连接胶囊 aria-label 使用半角冒号', () => {
  slots = [];
  const header = loadTsModule(resolve(here, 'components/WorkbenchHeader.tsx'), {
    react,
    '../../components/Icon': IconStub,
    '../texts': texts,
    './shared': {},
  }).default;
  const tree = header({
    connectionText: 'Works offline · runs locally',
    connectionTone: 'local',
    connectionOpen: false,
    hasSession: false,
    busy: false,
    drawer: 'none',
    railId: 'wb-rail',
    connectionId: 'wb-connection',
    onToggleConnection() {}, onNewSession() {}, onOpenConfig() {}, onToggleRail() {},
  });
  const pill = byTestId(tree, 'wb-connection-status')[0];
  assert.ok(pill, '缺连接胶囊');
  const label = String(pill.props['aria-label']);
  assert.ok(label.includes(`${T('localWb4.connection.expand')}: `), 'EN-05：连接胶囊 aria-label 应为半角冒号');
  assert.ok(!label.includes('：'), 'EN-05：连接胶囊 aria-label 不得出现全角冒号');
});

console.log(`wb-ia selftest ok (${passed} cases)`);
