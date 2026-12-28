/**
 * K6「Esc 停止当前轮」自检（焦点门禁）。
 *
 * 真跑：纯函数判定（Esc / IME / defaultPrevented / editable / overlay / 审批 / 状态门禁）、
 *       覆盖层 open 过滤（hidden / data-state / aria-hidden）、真实组件 keydown 处理器接线；
 * 静态：ConversationPane 仍把审批 Esc 留给 cancelDeny，查找条 Esc 仍 stopPropagation。
 * 不伪造浏览器布局；真实焦点路径由浏览器验收覆盖。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const root = resolve(here, '..');
const ts = (await import('typescript')).default;

let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks += 1; }
function eq(actual, expected, msg) { assert.equal(actual, expected, msg); checks += 1; }
function deepEq(actual, expected, msg) { assert.deepEqual(actual, expected, msg); checks += 1; }

/** TS/TSX → CJS 内存求值；依赖必须显式注入（lucide-react 例外，走公共替身）。 */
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
  const lucideStub = createLucideStub(
    deps.react?.createElement ?? ((type, props, ...children) => ({ type: String(type), props: props || {}, children })),
  );
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`escape-stop selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((child) => walk(child, out));
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);

// ── ① 纯函数：escapeStopEligible（全部门禁） ────────────────────────────
const escapeStop = loadTsModule(resolve(here, 'escape-stop.ts'));
const {
  escapeStopEligible,
  escapeStopEditableTarget,
  escapeStopOverlayOpen,
  ESCAPE_STOP_EDITABLE_SELECTOR,
  ESCAPE_STOP_OVERLAY_SELECTOR,
} = escapeStop;

const base = {
  key: 'Escape', isComposing: false, keyCode: 27, defaultPrevented: false,
  editable: false, overlayOpen: false, pendingApproval: false,
  active: true, canCancel: true, busy: false,
};
eq(escapeStopEligible(base), true, '正常可停：活跃 + 可取消 + 非 busy + 无门禁');
for (const [label, patch] of [
  ['非 Esc', { key: 'Enter' }],
  ['非 Esc（esc 小写）', { key: 'esc' }],
  ['缺省 key', { key: undefined }],
  ['输入法 isComposing', { isComposing: true }],
  ['输入法 keyCode 229', { keyCode: 229 }],
  ['已被 preventDefault', { defaultPrevented: true }],
  ['可编辑 target', { editable: true }],
  ['覆盖层打开', { overlayOpen: true }],
  ['待审批', { pendingApproval: true }],
  ['canCancel=false', { canCancel: false }],
  ['空闲/终态（active=false）', { active: false }],
  ['busy=true', { busy: true }],
]) {
  eq(escapeStopEligible({ ...base, ...patch }), false, `${label} 不停止`);
}
eq(escapeStopEligible(null), false, 'null 输入保守拒绝');
eq(escapeStopEligible(undefined), false, 'undefined 输入保守拒绝');
eq(escapeStopEligible({ key: 'Escape' }), false, '缺省状态字段不能证明可停');

// ── ② 纯函数：editable target ────────────────────────────────────────────
for (const tag of ['INPUT', 'textarea', 'Select']) {
  eq(escapeStopEditableTarget({ tagName: tag }), true, `${tag} 视为可编辑`);
}
eq(escapeStopEditableTarget({ tagName: 'DIV' }), false, '普通 DIV 非可编辑');
eq(escapeStopEditableTarget(null), false, 'null target 非可编辑');
eq(escapeStopEditableTarget({ tagName: 'DIV', isContentEditable: true }), true, 'isContentEditable 视为可编辑');
for (const value of ['', 'true', 'plaintext-only', 'TRUE']) {
  eq(
    escapeStopEditableTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? value : null) }),
    true,
    `contenteditable=${JSON.stringify(value)} 视为可编辑`,
  );
}
eq(
  escapeStopEditableTarget({ tagName: 'DIV', getAttribute: () => 'false' }),
  false,
  'contenteditable=false 不算可编辑',
);
eq(
  escapeStopEditableTarget({ tagName: 'SPAN', closest: (sel) => (sel === ESCAPE_STOP_EDITABLE_SELECTOR ? {} : null) }),
  true,
  '祖先 contenteditable 也被 closest 命中',
);
ok(ESCAPE_STOP_EDITABLE_SELECTOR.includes('[contenteditable]:not([contenteditable="false"])'), '可编辑选择器排除 contenteditable=false');

// ── ③ 纯函数：覆盖层 open 过滤（rail 过滤器常挂载 hidden dialog 必须不算） ──
ok(ESCAPE_STOP_OVERLAY_SELECTOR.includes('[role="dialog"]'), '覆盖层选择器含 dialog');
ok(ESCAPE_STOP_OVERLAY_SELECTOR.includes('[role="menu"]'), '覆盖层选择器含 menu');
ok(ESCAPE_STOP_OVERLAY_SELECTOR.includes('[role="listbox"]'), '覆盖层选择器含 listbox');
ok(ESCAPE_STOP_OVERLAY_SELECTOR.includes('[data-radix-popper-content-wrapper]'), '覆盖层选择器含 popper wrapper');
eq(escapeStopOverlayOpen(null), false, '无根节点不算覆盖层');
eq(escapeStopOverlayOpen({}), false, '无 query 能力不算覆盖层');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [] }), false, '无候选节点不算覆盖层');
const node = (attrs = {}) => ({
  hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
  getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
  closest: (sel) => (attrs.__ancestorHidden && sel.includes('[hidden]') ? {} : null),
});
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ role: 'dialog' })] }), true, 'role=dialog 视为打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ role: 'menu' })] }), true, 'role=menu 视为打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ role: 'listbox' })] }), true, 'role=listbox 视为打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ 'data-radix-popper-content-wrapper': '' })] }), true, 'popper wrapper 视为打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ 'data-state': 'open' })] }), true, 'data-state=open 视为打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ hidden: '' })] }), false, 'hidden 对话框不算打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ 'data-state': 'closed' })] }), false, 'data-state=closed 不算打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ 'aria-hidden': 'true' })] }), false, 'aria-hidden 节点不算打开');
eq(escapeStopOverlayOpen({ querySelectorAll: () => [node({ __ancestorHidden: true })] }), false, 'hidden 祖先里的节点不算打开');
eq(
  escapeStopOverlayOpen({ querySelectorAll: () => [node({ hidden: '' }), node({ role: 'menu' })] }),
  true,
  '隐藏节点不遮住同页真实打开的菜单',
);

// ── ④ ConversationPane 源码接线（审批 Esc 语义不降级，查找条 Esc 仍关闭） ──
const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
const handlerStart = paneSrc.indexOf('function handlePaneKeyDown');
const handlerEnd = paneSrc.indexOf('function openConversationFind', handlerStart);
ok(handlerStart >= 0 && handlerEnd > handlerStart, 'ConversationPane 仍有 handlePaneKeyDown');
const handlerSrc = paneSrc.slice(handlerStart, handlerEnd);
ok(paneSrc.includes("import('../conversation/escape-stop')"), '纯 helper 走动态 import，不扩旧 selftest 严格依赖表');
ok(handlerSrc.includes("event.key === 'Escape'"), 'handler 仍识别 Escape');
ok(handlerSrc.includes('api.cancelDeny()'), '有待审批时 Esc 保留 cancelDeny');
ok(handlerSrc.indexOf('api.cancelDeny()') < handlerSrc.indexOf('escapeStopEligible'), '审批分支先于停止分支');
ok(handlerSrc.includes('escapeStopOverlayOpen(document)'), '停止前查询覆盖层');
ok(handlerSrc.includes('event.preventDefault()') && handlerSrc.includes('onCancel()'), '停止时 preventDefault + onCancel');
ok(paneSrc.includes('onKeyDown={handlePaneKeyDown}'), 'handler 仍挂在对话滚动区，不是全局监听');
ok(!paneSrc.includes("document.addEventListener('keydown'"), '不新增 document 全局 keydown');
ok(!paneSrc.includes("window.addEventListener('keydown'"), '不新增 window 全局 keydown');
ok(
  paneSrc.includes('event.stopPropagation()') && paneSrc.includes('closeConversationFind()'),
  '查找条 Esc 仍 stopPropagation + 关闭查找条',
);

// ── ⑤ 真实组件 handler：用最小 React stub 跑 ConversationPane ────────────
function makeReactStub() {
  let slots = [];
  let cursor = 0;
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('escape-stop.Fragment'),
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: value };
      return slots[i];
    },
    useEffect() {},
    useMemo(factory) { return factory(); },
    useCallback(fn) { return fn; },
  };
  react.default = react;
  return {
    react,
    render(Comp, props) { cursor = 0; return Comp(props); },
  };
}

const texts = loadTsModule(resolve(root, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', createCfgTexts: () => (key) => key },
});
const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const sharedStub = {
  t: T,
  StatusChip: () => createElement('span', null),
  StepRow: () => null,
  StepGroupRow: () => null,
  StepActionMenu: () => null,
  RewindScopePicker: () => null,
  RewindFeedback: () => null,
  rewindCheckpoints: () => [],
  rewindRequestOf: () => null,
  useDialogFocus: () => ({ onKeyDown() {} }),
};
const vm = loadTsModule(resolve(root, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(root, 'context-budget.ts')),
  './followup-texts': { tFollow: (key) => key },
});
const turnUnits = loadTsModule(resolve(here, 'turn-units.ts'));
const scrollAnchors = loadTsModule(resolve(here, 'scroll-anchors.ts'));
const ConversationStepStub = {
  ConversationMessage: () => null,
  ConversationApprovalCard: () => createElement('article', { 'data-wb-approval-card': '' }),
  ConversationNotice: () => null,
  ConversationAskCard: () => null,
  ConversationReceiptCard: () => null,
  EmptySessionCard: () => null,
  conversationTurns: () => [],
};

// W2：流内行组件真模块注入（分级/transient 逻辑不走替身）。
function loadFlowChrome(react) {
  const i18n = { getRendererLocale: () => 'zh' };
  return loadTsModule(resolve(root, 'components', 'ConversationFlowChrome.tsx'), {
    react,
    '../../ui': createUiStub(createElement),
    '../conversation-status-texts': loadTsModule(resolve(root, 'conversation-status-texts.ts'), { '../i18n': i18n }),
    '../conversation/background-works-texts': loadTsModule(resolve(here, 'background-works-texts.ts'), { '../../i18n': i18n }),
    '../conversation/subagents-texts': loadTsModule(resolve(here, 'subagents-texts.ts'), { '../../i18n': i18n }),
  });
}

function makeDeps(react) {
  return {
    react,
    '@ant-design/x': {},
    '../../ui': createUiStub(createElement),
    '../../components/Icon': { __esModule: true, default: () => null },
    '../api': { hasForkBridge: () => false, forkSession: async () => ({ ok: true }), hasClipboardBridge: () => false },
    '../../ipc-error': { ipcErrorMessage: () => '' },
    '../view-model': vm,
    './shared': sharedStub,
    '../rewind-bridge': { callRewindToCheckpoint: async () => ({ ok: false }), hasRewindBridge: () => false },
    '../../time-tick': { useNowTicker: () => Date.now() },
    '../texts': texts,
    '../texts-session': { tSession: (key) => key },
    '../texts-diag': { tDiag: (key) => key },
    '../texts-context': { tCtx: (key) => key },
    '../texts-revert': { tRevert: (key) => key, hasRevertBridge: () => false },
    './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ files: [], totalChars: 0, lastSent: null }) },
    './useLocalWorkbenchController': { getConversationFileBridge: () => null, getActionErrorSnapshot: () => null },
    './ConversationStep': ConversationStepStub,
    './ComposerSlashPopover': { ComposerSlashPopover: () => null, filterSlashCommands: () => [] },
    './ComposerMentionPopover': {
      ComposerMentionPopover: () => null, filterMentionFiles: () => [],
      tComposer: (key) => key, isLongPaste: () => false, formatAttachmentSize: () => '',
    },
    './ComposerToolbar': { ComposerToolbar: () => null },
    './MessageQueuePanel': { MessageQueuePanel: () => null },
    '../message-queue-texts': { messageQueueT: (key) => key },
    './BackgroundWorksPanel': { __esModule: true, default: () => null },
    './SubagentLauncher': { __esModule: true, default: () => null },
    '../file-tree-dnd': {
      WORKSPACE_FILE_DND_MIME: 'application/x-acf-workspace-file',
      hasWorkspaceFileMime: () => false,
      readWorkspaceFileDragData: () => null,
      appendWorkspaceFileMentions: (text) => ({ text, added: [], changed: false }),
    },
    './UserMessageEditForm': { UserMessageEditForm: () => null },
    '../user-message-edit': {
      userMessageEditText: (step) => step?.detail || step?.summary || '',
      canEditUserMessage: () => false,
      buildUserMessageForkInput: (id, targetStepId, messageOverride) => ({ id, targetStepId, messageOverride }),
    },
    '../user-message-edit-texts': { userMessageEditT: (key) => key },
    '../usePromptHistory': {
      usePromptHistory: () => ({ items: [], append() {}, previous: () => ({ index: null, text: null }), next: () => ({ index: null, text: null }), clear() {} }),
    },
    './TodoPanel': { __esModule: true, default: () => null },
    '../conversation/planSteps': { parsePlanSteps: () => [] },
    '../conversation/status-strip': { conversationStatusOf: () => ({ visible: false }) },
    '../conversation-status-texts': { conversationStatusT: (key) => key },
    '../conversation/scroll-anchors': scrollAnchors,
    '../conversation/turn-units': turnUnits,
    '../conversation/conversation-find-request': loadTsModule(resolve(here, 'conversation-find-request.ts')),
    '../conversation/retry-turn': { retryTurnTargetOf: () => null, retryTurnStateOf: () => ({ targetStepId: null, reason: 'no-step' }) },
    '../conversation-retry-texts': { tRetryTurn: (key) => key, retryTurnReasonText: (reason) => reason },
    '../conversation/use-elevated-composer-inset': { __esModule: true, useElevatedComposerInset: () => undefined },
    '../conversation/escape-stop': escapeStop,
    './ConversationTurnNavigator': { __esModule: true, default: () => null, turnNavItemsOf: () => [] },
    './WorkbenchDock': { focusApprovalDock: () => false },
    './QuotaBanner': { __esModule: true, default: () => null },
    './ConversationFlowChrome': loadFlowChrome(react),
    '../conversation/subagents': loadTsModule(resolve(here, 'subagents.ts')),
    './SelectionQuoteToolbar': { __esModule: true, default: () => null },
    '../conversation/selection-quote': {
      normalizeSelectionQuote: () => ({ text: '', truncated: false }),  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      appendQuoteToDraft: (draft) => (typeof draft === 'string' ? draft : ''),
      selectionQuoteStateOf: () => null,
    },
  };
}

const env = makeReactStub();
const deps = makeDeps(env.react);
const Pane = loadTsModule(resolve(root, 'components', 'ConversationPane.tsx'), deps).default;
// 动态 import 在 Promise 微任务里落 runtime；等它就绪再派发 keydown。
await new Promise((done) => { setTimeout(done, 0); });

function scenario({ status = 'running', approvals = [], canCancel = true, busy = false, onCancel = () => {} } = {}) {
  const session = {
    id: 's1', title: '会话', goal: '目标', workspaceRoot: '/tmp/w', status,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'm', steps: [], approvals,
  };
  const props = {
    activeSession: session, steps: [], approvals, detailError: null, error: null,
    onDismissError() {}, message: '', busy, actingKey: null, canSend: true, canCancel,
    selectedPaths: [], onDecide() {}, onMessageChange() {}, onRemoveFile() {}, onSend() {}, onCancel,
    onOpenConfig() {}, onRelaunch() {}, onRetryDetail() {}, onToggleInspector() {},
  };
  const tree = env.render(Pane, props);
  const scroller = walk(tree).find((node) => String(node.props?.className || '').includes('wb-conversation-scroll'));
  ok(Boolean(scroller), 'ConversationPane 必须渲染 wb-conversation-scroll');
  return { props, tree, scroller };
}

function keyEvent(patch = {}) {
  const rec = { prevented: 0, stopped: 0 };
  const event = {
    key: 'Escape',
    target: { tagName: 'DIV' },
    nativeEvent: { isComposing: false, keyCode: 27 },
    defaultPrevented: false,
    preventDefault() { rec.prevented += 1; event.defaultPrevented = true; },
    stopPropagation() { rec.stopped += 1; },
    ...patch,
  };
  return { event, rec };
}

// 组件 handler 场景统一在受控 document 下跑：runner 中前置 selftest 可能残留
// querySelector 桩（任何选择器都返回节点），会被覆盖层门禁误判为「有打开的弹层」。
const savedDocumentForScenarios = globalThis.document;
globalThis.document = { querySelectorAll: () => [] };
try {

// 正常可停：preventDefault + 一次 onCancel，不重复。
{
  let cancels = 0;
  const { scroller } = scenario({ onCancel: () => { cancels += 1; } });
  const { event, rec } = keyEvent();
  scroller.props.onKeyDown(event);
  eq(cancels, 1, '活跃运行态对话区内 Esc 停止一次');
  eq(rec.prevented, 1, 'Esc 停止时 preventDefault 一次');
  eq(rec.stopped, 0, '不额外 stopPropagation');
}

// 非 Esc / IME / defaultPrevented / editable target 均不停止。
for (const [label, patch] of [
  ['非 Esc', { key: 'Enter' }],
  ['IME isComposing', { nativeEvent: { isComposing: true, keyCode: 27 } }],
  ['IME keyCode 229', { nativeEvent: { isComposing: false, keyCode: 229 } }],
  ['已 defaultPrevented', { defaultPrevented: true }],
  ['INPUT target', { target: { tagName: 'INPUT' } }],
  ['TEXTAREA target', { target: { tagName: 'TEXTAREA' } }],
  ['SELECT target', { target: { tagName: 'SELECT' } }],
  ['contenteditable target', { target: { tagName: 'DIV', isContentEditable: true } }],
]) {
  let cancels = 0;
  const { scroller } = scenario({ onCancel: () => { cancels += 1; } });
  const { event, rec } = keyEvent(patch);
  scroller.props.onKeyDown(event);
  eq(cancels, 0, `${label} 不停止`);
  eq(rec.prevented, 0, `${label} 不 preventDefault`);
}

// 覆盖层打开 / 待审批 / 不可取消 / busy / 终态：一律不停止。
{
  const savedDocument = globalThis.document;
  try {
    globalThis.document = { querySelectorAll: () => [{ hasAttribute: () => false, getAttribute: () => null }] };
    let cancels = 0;
    const { scroller } = scenario({ onCancel: () => { cancels += 1; } });
    scroller.props.onKeyDown(keyEvent().event);
    eq(cancels, 0, '打开中的覆盖层阻止 Esc 停止');
  } finally {
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
  }
}
for (const [label, opts] of [
  ['有待审批', { approvals: [{ key: 'ap-1', title: '审批', detail: '细节', createdAt: '2026-01-01T00:00:00.000Z', status: 'pending' }] }],
  ['canCancel=false', { canCancel: false }],
  ['busy=true', { busy: true }],
  ['终态会话', { status: 'succeeded' }],
]) {
  let cancels = 0;
  const { scroller } = scenario({ ...opts, onCancel: () => { cancels += 1; } });
  const { event, rec } = keyEvent();
  scroller.props.onKeyDown(event);
  eq(cancels, 0, `${label} 不停止`);
  eq(rec.prevented, 0, `${label} 不 preventDefault`);
}

// 查找条：Ctrl+F 打开后，查找条内 Esc 关闭查找条且不停止运行。
{
  let cancels = 0;
  const { props, tree } = scenario({ onCancel: () => { cancels += 1; } });
  const wrap = walk(tree).find((node) => String(node.props?.className || '').includes('wb-conversation-wrap'));
  ok(Boolean(wrap), 'ConversationPane 必须渲染 wb-conversation-wrap');
  wrap.props.onKeyDown(keyEvent({ key: 'f', ctrlKey: true }).event);
  let opened = env.render(Pane, props);
  const bar = byTestId(opened, 'wb-conversation-find')[0];
  ok(Boolean(bar), 'Ctrl+F 打开对话查找条');
  bar.props.onKeyDown(keyEvent({ stopPropagation() {} }).event);
  opened = env.render(Pane, props);
  eq(byTestId(opened, 'wb-conversation-find').length, 0, '查找条内 Esc 关闭查找条');
  eq(cancels, 0, '查找条内 Esc 不停止运行');
}

// 审批回执：同一请求在异步返回前后重渲染，不能把提交意图或其它记录当成结果。
{
  const request = { key: 'receipt-key', title: '审批请求', detail: '', createdAt: '2026-01-01T00:00:00Z', status: 'pending' };
  const { props, tree } = scenario({ status: 'waiting_approval', approvals: [request] });
  const card = walk(tree).find((node) => node.props.item?.key === request.key && node.props.onDecide);
  ok(card, '待审批卡应接入决策回调');
  card.props.onDecide(request.key, 'grant', { scope: 'workspace' });

  function renderResult(record, { id = props.activeSession.id, error = null } = {}) {
    const approvals = [record];
    return env.render(Pane, { ...props, activeSession: { ...props.activeSession, id, approvals }, approvals, error });
  }
  const receiptOf = (result) => byTestId(result, 'wb-approval-receipt')[0];
  const content = (node) => typeof node === 'string' ? node : (node.children ?? []).map(content).join('');
  const denied = { ...request, title: '已确认的操作', status: 'denied', scope: 'workspace' };
  ok(!receiptOf(renderResult(request)), '仍在等待时不展示回执');
  ok(!receiptOf(renderResult(request, { error: '提交失败' })), '提交失败后不展示成功回执');
  ok(!receiptOf(renderResult({ ...denied, key: 'another' })), '其他已处理记录不能冒充本次回执');
  ok(!receiptOf(renderResult(denied, { id: 'other-session' })), '不同会话即便审批键相同也不显示回执');

  const denial = renderResult(denied);
  eq(receiptOf(denial).props.role, 'status', '回执保留读屏状态');
  ok(content(receiptOf(denial)).includes('localWb.approval.denied'), '请求允许但实际被拒时以已决状态为准');
  ok(content(receiptOf(denial)).includes(denied.title), '回执使用已决标题');
  const history = byTestId(denial, 'wb-decided-approvals')[0];
  ok(!/仅这次|本会话|本工作区/.test(content(history)), '拒绝回执和历史不能显示任何授权范围');
  for (const [scope, label] of [[undefined, '仅这次'], ['session', '本会话'], ['workspace', '本工作区']]) {
    const grant = renderResult({ ...denied, status: 'granted', scope });
    ok(content(receiptOf(grant)).includes(`localWb.approval.granted · ${label}`), `允许回执使用实际范围：${label}`);
  }
}

} finally {
  if (savedDocumentForScenarios === undefined) delete globalThis.document;
  else globalThis.document = savedDocumentForScenarios;
}

console.log(`escape-stop selftest: ${checks} 项断言通过`);
