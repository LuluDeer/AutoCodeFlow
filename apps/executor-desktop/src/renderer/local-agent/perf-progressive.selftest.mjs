/**
 * R388 PERF-02/03/07 自检：执行过程渐进渲染 + ConversationPane memo 接线。
 *
 * 用最小 React stub 真执行两个 TSX 组件，断言：
 *  - 对话执行过程折叠时 0 个 StepRow（CV-14 不回归）；
 *  - 500 步展开首屏恰好 60，点击「显示更多」→120，继续点击到 500 全部可达；
 *  - Inspector 执行 Tab 500/200 步同口径（首屏 60、点击 +60、全部可达）；
 *  - ConversationPane 的 turns/pendingItems/decidedItems 确实经 React.useMemo 接线。
 * 真实 Electron 下的 DOM 节点数与滚动由 artifacts/verification/client-ui-r24/perf-progressive-probe.cjs 断言。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAntdXStub, createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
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
    throw new Error(`perf-progressive selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const messageRenderTexts = loadTsModule(resolve(here, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => 'zh' },
});

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((child) => walk(child, out));
  return out;
}
const byType = (tree, name) => walk(tree).filter((node) => node.type === name);
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
const byClass = (tree, cls) => walk(tree).filter((node) => String(node.props?.className || '').split(/\s+/).includes(cls));
const textOf = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
};

/** 真 texts.ts（zh 分支），保证按钮文案来自正式文案键而不是测试硬编码。 */
const texts = loadTsModule(resolve(here, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh', createCfgTexts: () => (key) => key },
});

const approvalScopeDeps = (createElement) => ({
  '../../ui': createUiStub(createElement), '../texts': { lt: (key) => key },
});

function makeReactStub() {
  let slots = [];
  let cursor = 0;
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('perf-progressive.Fragment'),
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
    reset() { slots = []; cursor = 0; },
    render(Comp, props) { cursor = 0; return Comp(props); },
  };
}

const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const sharedStub = {
  t: T,
  StatusChip: () => createElement('span', null),
  StepRow: function StepRow() { return null; },
  StepActionMenu: () => createElement('div', null),
  RewindScopePicker: () => createElement('div', null),
  RewindFeedback: () => createElement('div', null),
  rewindCheckpoints: () => [],
  rewindRequestOf: () => null,
  useDialogFocus: () => ({ onKeyDown() {} }),
};
const iconStub = { __esModule: true, default: () => createElement('span', null) };
const vm = loadTsModule(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': loadTsModule(resolve(here, 'context-budget.ts')),
  './followup-texts': { tFollow: (key) => key },
});
const scrollAnchors = loadTsModule(resolve(here, 'conversation/scroll-anchors.ts'));
const turnUnits = loadTsModule(resolve(here, 'conversation/turn-units.ts'));

function makeSteps(n) {
  return Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    kind: i % 3 === 0 ? 'tool' : i % 3 === 1 ? 'assistant' : 'file',
    summary: `步骤 ${i + 1}`,
    timestamp: '2026-12-13T00:00:00.000Z',
    ...(i % 3 === 0 ? { toolName: 'local.read', toolPart: { tool: 'local.read', status: 'ok', output: `out ${i + 1}` } } : {}),
  }));
}

function baseProps(session) {
  return {
    activeSession: session,
    steps: session.steps,
    approvals: [],
    detailError: null,
    error: null,
    onDismissError() {},
    message: '',
    busy: false,
    actingKey: null,
    canSend: true,
    canCancel: true,
    selectedPaths: [],
    onDecide() {},
    onMessageChange() {},
    onRemoveFile() {},
    onSend() {},
    onCancel() {},
    onOpenConfig() {},
    onRelaunch() {},
    onRetryDetail() {},
    onToggleInspector() {},
  };
}

// ── ① PERF-07：memo 接线静态断言（真 hook 是 React.useMemo，stub 缺失时才退化直算）──
{
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.match(paneSrc, /useMemo\?: typeof React\.useMemo/, 'PERF-07：ConversationPane 必须探测并使用 React.useMemo');
  assert.match(
    paneSrc,
    /const turns = usePaneMemo\(\(\) => conversationTurns\(activeSession\), \[activeSession\]\)/,
    'PERF-07：turns 必须按 [activeSession] memo',
  );
  assert.match(
    paneSrc,
    /const pendingItems = usePaneMemo\(\(\) => approvals\.filter\(\(item\) => item\.status === 'pending'\), \[approvals\]\)/,
    'PERF-07：pendingItems 必须按 [approvals] memo',
  );
  assert.match(
    paneSrc,
    /const decidedItems = usePaneMemo\(\(\) => decidedApprovalsOf\(approvals\), \[approvals\]\)/,
    'PERF-07：decidedItems 必须按 [approvals] memo',
  );
  console.log('PERF-07 memo 接线自检: turns/pendingItems/decidedItems 3 处断言通过');
}

// ── ② PERF-02：ConversationPane 执行过程渐进渲染（500 步首屏 60 → 点击 +60 → 500）──
{
  const env = makeReactStub();
  const MarkdownProse = loadTsModule(resolve(here, 'components/MarkdownProse.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    '../message-render-texts': messageRenderTexts,
  });
  const conversationMessageParts = loadTsModule(resolve(here, 'components/conversation-message-parts.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    './shared': sharedStub,
    './MarkdownProse': MarkdownProse,
    '../view-model': vm,
    '../texts': texts,
    '../message-render-texts': messageRenderTexts,
  });
  const ConversationStep = loadTsModule(resolve(here, 'components/ConversationStep.tsx'), {
    react: env.react,
    '@ant-design/x': createAntdXStub(),
    '../../components/Icon': iconStub,
    '../../ui': createUiStub(createElement),
    './shared': sharedStub,
    './MarkdownProse': MarkdownProse,
    '../view-model': vm,
    '../texts': texts,
    '../message-render-texts': messageRenderTexts,
    './ApprovalScopeControl': loadTsModule(resolve(here, 'components/ApprovalScopeControl.tsx'), {
      react: env.react, ...approvalScopeDeps(createElement),
    }),
    './conversation-message-parts': conversationMessageParts,
  });
  // R29：对话查找 runtime 也显式注入，才能断言 receipt 分支被 FindScope 包裹（含 activeIndex 对应）。
  const findHelper = loadTsModule(resolve(here, 'conversation-find.ts'));
  const findTexts = loadTsModule(resolve(here, 'conversation-find-texts.ts'), {
    '../i18n': { getRendererLocale: () => 'zh' },
  });
  // W2：流内行组件真模块注入（分级/transient 逻辑不走替身）。
  const flowI18n = { getRendererLocale: () => 'zh' };
  const flowChrome = loadTsModule(resolve(here, 'components/ConversationFlowChrome.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    '../conversation-status-texts': loadTsModule(resolve(here, 'conversation-status-texts.ts'), { '../i18n': flowI18n }),
    '../conversation/background-works-texts': loadTsModule(resolve(here, 'conversation/background-works-texts.ts'), { '../../i18n': flowI18n }),
    '../conversation/subagents-texts': loadTsModule(resolve(here, 'conversation/subagents-texts.ts'), { '../../i18n': flowI18n }),
  });
  // W4：StepGroupRow 真模块注入（组头人话摘要/受控开合不走替身），并供展开断言调用。
  const textsStepRow = loadTsModule(resolve(here, 'texts-step-row.ts'), {
    '../i18n': { getRendererLocale: () => 'zh' },
  });
  const stepRowHuman = loadTsModule(resolve(here, 'components/step-row-human.ts'), {
    '../texts-step-row': textsStepRow,
  });
  const stepRowParts = loadTsModule(resolve(here, 'components/step-row-parts.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    '../texts': texts,
    '../message-render-texts': messageRenderTexts,
    '../texts-step-row': textsStepRow,
  });
  const sharedStepRowReal = loadTsModule(resolve(here, 'components/shared-step-row.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    '../view-model': vm,
    '../api': { copyConclusionText: async () => ({ ok: true }), hasClipboardBridge: () => false },
    '../texts': texts,
    '../texts-result': { tResult: T },
    '../texts-context': { ctxNumber: (value) => String(value) },
    '../texts-step-row': textsStepRow,
    './step-row-parts': stepRowParts,
    './step-row-human': stepRowHuman,
  });
  sharedStub.StepGroupRow = sharedStepRowReal.StepGroupRow;
  const Pane = loadTsModule(resolve(here, 'components/ConversationPane.tsx'), {
    react: env.react,
    '@ant-design/x': createAntdXStub(),
    '../../ui': createUiStub(createElement),
    '../../components/Icon': iconStub,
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
    './useLocalWorkbenchController': {
      getConversationFileBridge: () => null,
      getActionErrorSnapshot: () => null,
    },
    './ConversationStep': ConversationStep,
    './ComposerSlashPopover': { ComposerSlashPopover: () => null, filterSlashCommands: () => [] },
    './ComposerMentionPopover': { ComposerMentionPopover: () => null, filterMentionFiles: () => [] },
    './ComposerToolbar': { ComposerToolbar: (p) => createElement('div', { className: 'wb-composer-actions' }, p.fileTriggerSlot) },
    './QuotaBanner': { __esModule: true, default: () => null },
    './ConversationFlowChrome': flowChrome,
    '../conversation/subagents': loadTsModule(resolve(here, 'conversation/subagents.ts')),
    './SelectionQuoteToolbar': { __esModule: true, default: () => null },
    '../conversation/selection-quote': {
      normalizeSelectionQuote: () => ({ text: '', truncated: false }),
      appendQuoteToDraft: (draft) => (typeof draft === 'string' ? draft : ''),
      selectionQuoteStateOf: () => null,
    },
    './ConversationTurnNavigator': { __esModule: true, default: () => null, ConversationTurnNavigator: () => null, turnNavItemsOf: () => [] },
    './WorkbenchDock': { focusApprovalDock: () => false },
    '../conversation/scroll-anchors': scrollAnchors,
    '../conversation/turn-units': turnUnits,
    '../conversation/conversation-find-request': loadTsModule(resolve(here, 'conversation', 'conversation-find-request.ts')),
    '../conversation-find': findHelper,
    '../conversation-find-texts': findTexts,
    './MarkdownProse': MarkdownProse,
    '../conversation/use-elevated-composer-inset': { __esModule: true, useElevatedComposerInset: () => undefined },
    '../usePromptHistory': { usePromptHistory: () => ({ items: [], append() {}, previous: () => ({ index: null, text: null }), next: () => ({ index: null, text: null }), clear() {} }) },
    './TodoPanel': { __esModule: true, default: () => null },
    '../conversation/planSteps': { parsePlanSteps: () => [] },
    '../conversation/status-strip': { conversationStatusOf: () => ({ visible: false }) },
    '../conversation-status-texts': { conversationStatusT: (key) => key },
    '../conversation/retry-turn': { retryTurnTargetOf: () => null, retryTurnStateOf: () => ({ targetStepId: null, reason: 'no-step' }) },
    '../conversation-retry-texts': { tRetryTurn: (key) => key, retryTurnReasonText: (reason) => reason },
    './MessageQueuePanel': { MessageQueuePanel: () => null },
    '../message-queue-texts': { messageQueueT: (key) => key },
    './UserMessageEditForm': { UserMessageEditForm: () => null },
    '../user-message-edit': {
      userMessageEditText: (step) => step?.detail || step?.summary || '',
      canEditUserMessage: () => false,
      buildUserMessageForkInput: (id, targetStepId, messageOverride) => ({ id, targetStepId, messageOverride }),
    },
    '../user-message-edit-texts': { userMessageEditT: (key) => key },
    './BackgroundWorksPanel': { __esModule: true, default: () => null },
    './SubagentLauncher': { __esModule: true, default: () => null },
    '../file-tree-dnd': {
      WORKSPACE_FILE_DND_MIME: 'application/x-acf-workspace-file',
      hasWorkspaceFileMime: () => false,
      readWorkspaceFileDragData: () => null,
      appendWorkspaceFileMentions: (text) => ({ text, added: [], changed: false }),
    },
  }).default;

  const session = {
    id: 's500', title: '500 步会话', goal: '500 步会话', status: 'running',
    createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:01:00.000Z',
    steps: makeSteps(500), approvals: [],
  };
  env.reset();
  const props = baseProps(session);
  const collapsed = env.render(Pane, props);
  assert.equal(byType(collapsed, 'StepRow').length, 0, 'PERF-02/CV-14：执行过程折叠时不挂载 StepRow');
  const summary = byType(collapsed, 'summary')[0];
  assert.ok(summary, 'PERF-02：执行过程 summary 必须存在');

  summary.props.onClick({ preventDefault() {} });
  let tree = env.render(Pane, props);
  assert.equal(byType(tree, 'StepRow').length, 60, 'PERF-02：500 步展开首屏恰好 60 个 StepRow');
  assert.equal(byClass(tree, 'wb-execution-step').length, 60, 'PERF-02：首屏执行行容器 60 个');
  const more = byTestId(tree, 'wb-execution-show-more');
  assert.equal(more.length, 1, 'PERF-02：首屏必须有「显示更多」按钮');
  assert.match(textOf(more[0]), /剩余 440 步/, 'PERF-02：按钮文案显示剩余 440 步');

  const pageCounts = [];
  for (let guard = 0; guard < 20; guard += 1) {
    const button = byTestId(tree, 'wb-execution-show-more')[0];
    if (!button) break;
    button.props.onClick();
    tree = env.render(Pane, props);
    pageCounts.push(byType(tree, 'StepRow').length);
  }
  assert.deepEqual(pageCounts, [120, 180, 240, 300, 360, 420, 480, 500], 'PERF-02：每次点击 +60，直至 500 全部可达');
  assert.equal(byTestId(tree, 'wb-execution-show-more').length, 0, 'PERF-02：全部加载后按钮消失');
  assert.equal(byType(tree, 'StepRow').length, 500, 'PERF-02：全部 500 步可达');

  // 收起 → 再展开：折叠不挂载、再次展开仍从首屏 60 开始。
  byType(tree, 'summary')[0].props.onClick({ preventDefault() {} });
  tree = env.render(Pane, props);
  assert.equal(byType(tree, 'StepRow').length, 0, 'PERF-02/CV-14：再次折叠后 StepRow 全部卸载');
  byType(tree, 'summary')[0].props.onClick({ preventDefault() {} });
  tree = env.render(Pane, props);
  assert.equal(byType(tree, 'StepRow').length, 60, 'PERF-02：再次展开重新从首屏 60 开始（不瞬时全量）');

  // ── R33 PERF：滚动按帧合并 —— 同一帧多次 scroll 只做一次 querySelectorAll/测量 ──
  {
    const scrollEl = byClass(tree, 'wb-conversation-scroll')[0];
    assert.ok(scrollEl, 'R33：对话滚动区可定位');
    const previousRaf = globalThis.requestAnimationFrame;
    const previousCancel = globalThis.cancelAnimationFrame;
    const frames = [];
    globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
    globalThis.cancelAnimationFrame = () => {};
    let queryCalls = 0;
    const scrollNode = {
      scrollTop: 120, scrollHeight: 4000, clientHeight: 800,
      getBoundingClientRect: () => ({ top: 0, bottom: 800, left: 0, right: 720 }),
      querySelectorAll: () => { queryCalls += 1; return []; },
      querySelector: () => null,
    };
    try {
      scrollEl.props.onScroll({ currentTarget: scrollNode });
      scrollEl.props.onScroll({ currentTarget: scrollNode });
      scrollEl.props.onScroll({ currentTarget: scrollNode });
      assert.equal(frames.length, 1, 'R33：同一帧 3 次 scroll 只排 1 个 rAF');
      assert.equal(queryCalls, 0, 'R33：rAF 回调前不做 querySelectorAll（同步今天为 3 次）');
      frames[0]();
      assert.equal(queryCalls, 1, 'R33：flush 后只做 1 次 querySelectorAll（合并前为 3 次）');
      scrollEl.props.onScroll({ currentTarget: scrollNode });
      assert.equal(frames.length, 2, 'R33：下一帧重新排程');
      frames[1]();
      assert.equal(queryCalls, 2, 'R33：下一帧各算一次');
    } finally {
      if (previousRaf === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = previousRaf;
      if (previousCancel === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = previousCancel;
    }
  }

  // ── R29：单步工具行只认真实 toolPart.status；思考标题走 zh/en 成对 i18n ──
  const singleToolTree = (status) => {
    env.reset();
    return env.render(Pane, baseProps({
      ...session,
      id: `s-single-${status}`,
      status: 'running',
      steps: [
        { seq: 1, kind: 'user', summary: '读取文件', timestamp: '2026-12-13T00:00:00.000Z' },
        { seq: 2, kind: 'tool', summary: '读取文件', toolName: 'local.read', timestamp: '2026-12-13T00:00:01.000Z',
          toolPart: { tool: 'local.read', status, output: 'ok' } },
      ],
    }));
  };
  // W4：组头已收进 StepGroupRow，展开一层真组件再断言既有 testid/图标语义。
  const expandActivity = (tree) => {
    const group = byType(tree, 'StepGroupRow')[0];
    assert.ok(group, 'W4：对话 activity 组头走 StepGroupRow');
    return sharedStepRowReal.StepGroupRow(group.props);
  };
  const completedTree = expandActivity(singleToolTree('ok'));
  const completedRow = byTestId(completedTree, 'wb-turn-activity-single')[0];
  const hasActivityIcon = (row, name) => walk(row).some((node) => node.type === name || node.props?.['data-icon'] === name);
  assert.ok(completedRow, 'R29：单步工具活动行保持 wb-turn-activity-single');
  assert.equal(hasActivityIcon(completedRow, 'Loader2'), false, 'R29：会话 running 但单步工具已完成 → 不再转圈');
  assert.equal(walk(completedRow).some((node) => String(node.props?.className || '').includes('animate-spin')), false, 'R29：已完成单步工具无旋转动画');
  assert.equal(walk(completedRow).some((node) => (node.type === 'Check' || node.props?.['data-icon'] === 'Check') && String(node.props?.className || '').includes('text-success')), true, 'R29：已完成单步工具显示成功勾');
  const runningTree = expandActivity(singleToolTree('running'));
  const runningRow = byTestId(runningTree, 'wb-turn-activity-single')[0];
  assert.ok(runningRow, 'R29：运行中单步工具活动行存在');
  assert.equal(walk(runningRow).some((node) => String(node.props?.className || '').includes('animate-pulse')), true, 'W4：toolPart.status=running 的单步工具显示运行脉冲点（替代转圈）');
  assert.equal(hasActivityIcon(runningRow, 'Loader2'), false, 'W4：运行中组头不再用 Loader2 转圈');
  assert.equal(hasActivityIcon(runningRow, 'Check'), false, 'R29：运行中单步工具不显示成功勾');

  const enTexts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'en', createCfgTexts: () => (key) => key },
  });
  assert.equal(texts.lt('localWb2.tool.thinking'), '思考过程', 'R29：zh 思考过程文案');
  assert.equal(enTexts.ltForLocale('en', 'localWb2.tool.thinking'), 'Thinking process', 'R29：en 思考过程文案成对，不回退中文');
  assert.notEqual(enTexts.ltForLocale('en', 'localWb2.tool.thinking'), texts.lt('localWb2.tool.thinking'), 'R29：en/zh 标题不同');
  env.reset();
  const planTree = env.render(Pane, baseProps({
    ...session, id: 's-plan-fallback', status: 'running', steps: [
      { seq: 1, kind: 'user', summary: '规划一下', timestamp: '2026-12-13T00:00:00.000Z' },
      { seq: 2, kind: 'plan', summary: '长'.repeat(80), detail: '计划正文', timestamp: '2026-12-13T00:00:01.000Z' },
    ],
  }));
  const planRow = byTestId(expandActivity(planTree), 'wb-turn-activity-single')[0];
  assert.ok(planRow, 'R29：单步 plan 活动行存在');
  assert.ok(textOf(planRow).includes(texts.lt('localWb2.tool.thinking')), 'R29：超长 plan 摘要的折叠标题走 i18n 文案');
  const paneSrcR29 = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.ok(!paneSrcR29.includes('思考过程'), 'R29：ConversationPane 不再硬编码中文「思考过程」');
  assert.ok(paneSrcR29.includes('<StepGroupRow'), 'W4：ConversationPane 组头走 StepGroupRow');
  const stepRowSrcR29 = readFileSync(resolve(here, 'components', 'shared-step-row.tsx'), 'utf8');
  assert.ok(stepRowSrcR29.includes("lt('localWb2.tool.thinking')"), 'W4：plan 组头标题走 localWb2.tool.thinking（随组头迁入 StepGroupRow）');
  const humanSrcR29 = readFileSync(resolve(here, 'components', 'step-row-human.ts'), 'utf8');
  assert.match(humanSrcR29, /const status = step\.toolPart\?\.status;/, 'R29/W4：运行态只认真实 toolPart.status');
  assert.ok(!humanSrcR29.includes('activeSession'), 'R29/W4：运行态不得用会话 running 兜底');
  // ── W4：多步组头人话摘要 + 受控展开/折叠（缓存驱动、折叠不挂载 StepRow）──
  env.reset();
  const groupProps = baseProps({
    ...session,
    id: 's-group-w4',
    status: 'succeeded',
    steps: [
      { seq: 1, kind: 'user', summary: '改两个文件', timestamp: '2026-12-13T00:00:00.000Z' },
      { seq: 2, kind: 'tool', summary: '读取 src/a.ts', toolName: 'local.read', stepId: 'g1', timestamp: '2026-12-13T00:00:01.000Z',
        toolPart: { tool: 'local.read', status: 'ok', output: 'ok' } },
      { seq: 3, kind: 'tool', summary: '修改 src/b.ts', toolName: 'local.edit', stepId: 'g2', timestamp: '2026-12-13T00:00:02.000Z',
        toolPart: { tool: 'local.edit', status: 'error', output: 'boom' } },
    ],
  });
  let groupTreeW4 = expandActivity(env.render(Pane, groupProps));
  const groupToggle = byTestId(groupTreeW4, 'wb-turn-activity-toggle')[0];
  assert.ok(groupToggle, 'W4：多步组头保持 wb-turn-activity-toggle');
  assert.equal(textOf(byTestId(groupTreeW4, 'step-group-summary')[0]), '有 1 步没成功 · 共 2 步', 'W4：多步组头是人话摘要，不是 kind 列表·条数');
  assert.equal(byTestId(groupTreeW4, 'wb-turn-activity-failed').length, 1, 'W4：失败徽标保留');
  assert.equal(byTestId(groupTreeW4, 'wb-turn-activity-list').length, 0, 'W4：折叠时不挂载活动列表');
  assert.equal(byType(groupTreeW4, 'StepRow').length, 0, 'W4：折叠时不挂载 StepRow（CV-14）');
  groupToggle.props.onClick({ preventDefault() {}, stopPropagation() {} });
  groupTreeW4 = expandActivity(env.render(Pane, groupProps));
  const groupList = byTestId(groupTreeW4, 'wb-turn-activity-list')[0];
  assert.ok(groupList, 'W4：点击组头展开活动列表');
  assert.ok(String(groupList.props.id || '').endsWith('-list'), 'W4：列表 id 保持 activityKey-list 定位语义');
  assert.equal(byType(groupTreeW4, 'StepRow').length, 2, 'W4：展开后每步一行 StepRow');
  assert.deepEqual(byClass(groupTreeW4, 'wb-turn-activity-step').map((node) => node.props['data-step-id']), ['g1', 'g2'], 'W4：步骤定位 data-step-id 保留');
  byTestId(groupTreeW4, 'wb-turn-activity-toggle')[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
  groupTreeW4 = expandActivity(env.render(Pane, groupProps));
  assert.equal(byTestId(groupTreeW4, 'wb-turn-activity-list').length, 0, 'W4：再点组头折叠（缓存翻转）');

  console.log('R29 单步工具行自检: 已完成不转圈+成功勾 / running 脉冲点 / 思考过程 zh-en 成对与接线通过');

  // ── R29 对话查找：assistant 结论（receipt）分支也被 FindScope 包裹，计数与 activeIndex 一一对应 ──
  await new Promise((done) => { setTimeout(done, 0); }); // 等动态 import 落 runtime（conversation-find / MarkdownProse）
  env.reset();
  const findSession = {
    ...session,
    id: 's-find-receipt',
    status: 'succeeded',
    steps: [
      { seq: 1, kind: 'user', summary: '请查 needle', timestamp: '2026-12-13T00:00:00.000Z' },
      { seq: 2, kind: 'assistant', summary: '结论：needle 已确认，另有 needle 复核', timestamp: '2026-12-13T00:00:01.000Z', stepId: 'find-r1' },
    ],
  };
  const findProps = baseProps(findSession);
  let findTree = env.render(Pane, findProps);
  const findWrap = walk(findTree).find((node) => String(node.props?.className || '').includes('wb-conversation-wrap'));
  assert.ok(findWrap, 'R29-find：ConversationPane 渲染 wb-conversation-wrap');
  findWrap.props.onKeyDown({
    key: 'f', ctrlKey: true, target: { tagName: 'DIV' }, nativeEvent: {},
    preventDefault() {}, stopPropagation() {},
  });
  findTree = env.render(Pane, findProps);
  const findInput = byTestId(findTree, 'wb-conversation-find-input')[0];
  assert.ok(findInput, 'R29-find：Ctrl+F 打开查找条');
  findInput.props.onChange({ target: { value: 'needle' } });
  findTree = env.render(Pane, findProps);
  assert.equal(textOf(byTestId(findTree, 'wb-conversation-find-count')[0]), '1/3', 'R29-find：计数含 user 1 处 + receipt 2 处 = 3');
  const scopes = byType(findTree, 'MarkdownProseFindScope');
  assert.equal(scopes.length, 2, 'R29-find：user 与 assistant receipt 都套 FindScope');
  const receiptScope = scopes.find((node) => walk(node).some((child) => child.type === 'ConversationReceiptCard'));
  const userScope = scopes.find((node) => walk(node).some((child) => child.type === 'ConversationMessage'));
  assert.ok(receiptScope, 'R29-find：receipt 分支被 FindScope 包裹');
  assert.ok(userScope, 'R29-find：user 文本分支仍被 FindScope 包裹');
  assert.equal(receiptScope.props.find.query, 'needle', 'R29-find：receipt FindScope 携带 query');
  assert.equal(receiptScope.props.find.activeIndex, -1, 'R29-find：当前项在 user 片段时 receipt activeIndex=-1');
  assert.equal(userScope.props.find.activeIndex, 0, 'R29-find：当前项在 user 片段时 user activeIndex=0');
  const receiptCard = walk(receiptScope).find((node) => node.type === 'ConversationReceiptCard');
  assert.equal(receiptCard.props.summary, '结论：needle 已确认，另有 needle 复核', 'R29-find：receipt 摘要原样传递');
  byTestId(findTree, 'wb-conversation-find-next')[0].props.onClick();
  findTree = env.render(Pane, findProps);
  assert.equal(textOf(byTestId(findTree, 'wb-conversation-find-count')[0]), '2/3', 'R29-find：下一条到 2/3');
  let scopesNext = byType(findTree, 'MarkdownProseFindScope');
  let receiptScopeNext = scopesNext.find((node) => walk(node).some((child) => child.type === 'ConversationReceiptCard'));
  let userScopeNext = scopesNext.find((node) => walk(node).some((child) => child.type === 'ConversationMessage'));
  assert.equal(receiptScopeNext.props.find.activeIndex, 0, 'R29-find：2/3 时 receipt 第 1 个命中为当前');
  assert.equal(userScopeNext.props.find.activeIndex, -1, 'R29-find：2/3 时 user activeIndex=-1');
  byTestId(findTree, 'wb-conversation-find-next')[0].props.onClick();
  findTree = env.render(Pane, findProps);
  assert.equal(textOf(byTestId(findTree, 'wb-conversation-find-count')[0]), '3/3', 'R29-find：下一条到 3/3');
  scopesNext = byType(findTree, 'MarkdownProseFindScope');
  receiptScopeNext = scopesNext.find((node) => walk(node).some((child) => child.type === 'ConversationReceiptCard'));
  assert.equal(receiptScopeNext.props.find.activeIndex, 1, 'R29-find：3/3 时 receipt 第 2 个命中为当前');
  byTestId(findTree, 'wb-conversation-find-close')[0].props.onClick();
  findTree = env.render(Pane, findProps);
  assert.equal(byType(findTree, 'MarkdownProseFindScope').length, 0, 'R29-find：关闭查找后不再套 FindScope');
  assert.equal(byType(findTree, 'ConversationReceiptCard').length, 1, 'R29-find：关闭查找后 receipt 旧渲染仍在');
  assert.equal(byType(findTree, 'ConversationReceiptCard')[0].props.summary, '结论：needle 已确认，另有 needle 复核', 'R29-find：关闭后 receipt 摘要不变');
  console.log('R29 对话查找 receipt 自检: 计数 1/3→2/3→3/3 与 FindScope activeIndex 一一对应，关闭后旧渲染通过');
  console.log('PERF-02 ConversationPane 渐进渲染自检: 折叠 0 / 首屏 60 / 120→…→500 / 再折叠 0 通过');
}

// ── ③ PERF-03：Inspector 执行 Tab 渐进渲染（500 步首屏 60；200 步 60→120→200）──
{
  const env = makeReactStub();
  const Execution = loadTsModule(resolve(here, 'components/SessionInspectorExecution.tsx'), {
    react: env.react,
    '../../ui': createUiStub(createElement),
    './shared': { t: T, StepRow: sharedStub.StepRow },
    '../texts': texts,
    '../types': {},
  }).default;

  const sessionOf = (n) => ({
    id: `s${n}`, title: `${n} 步`, goal: `${n} 步`, workspaceRoot: '/tmp/w', status: 'succeeded',
    createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:01:00.000Z', model: 'm',
    steps: makeSteps(n), approvals: [],
  });

  env.reset();
  const session500 = sessionOf(500);
  let tree = env.render(Execution, { activeSession: session500 });
  assert.equal(byType(tree, 'StepRow').length, 60, 'PERF-03：500 步执行 Tab 首屏恰好 60 个 StepRow');
  assert.equal(textOf(byTestId(tree, 'inspector-execution-total')[0]), texts.lt('localWb4.inspector.execution.total', 500), 'PERF-03：汇总仍显示 500 步（只渐进渲染，不截断数据）');
  assert.match(textOf(byTestId(tree, 'inspector-execution-show-more')[0]), /剩余 440 步/, 'PERF-03：按钮文案显示剩余 440 步');
  const inspectorCounts = [];
  for (let guard = 0; guard < 20; guard += 1) {
    const button = byTestId(tree, 'inspector-execution-show-more')[0];
    if (!button) break;
    button.props.onClick();
    tree = env.render(Execution, { activeSession: session500 });
    inspectorCounts.push(byType(tree, 'StepRow').length);
  }
  assert.deepEqual(inspectorCounts, [120, 180, 240, 300, 360, 420, 480, 500], 'PERF-03：Inspector 每次点击 +60，直至 500');
  assert.equal(byTestId(tree, 'inspector-execution-show-more').length, 0, 'PERF-03：Inspector 全部加载后按钮消失');

  env.reset();
  const session200 = sessionOf(200);
  tree = env.render(Execution, { activeSession: session200 });
  assert.equal(byType(tree, 'StepRow').length, 60, 'PERF-03：200 步首屏 60');
  byTestId(tree, 'inspector-execution-show-more')[0].props.onClick();
  tree = env.render(Execution, { activeSession: session200 });
  assert.equal(byType(tree, 'StepRow').length, 120, 'PERF-03：200 步第一次点击后 120');
  byTestId(tree, 'inspector-execution-show-more')[0].props.onClick();
  tree = env.render(Execution, { activeSession: session200 });
  assert.equal(byType(tree, 'StepRow').length, 180, 'PERF-03：200 步第二次点击后 180');
  byTestId(tree, 'inspector-execution-show-more')[0].props.onClick();
  tree = env.render(Execution, { activeSession: session200 });
  assert.equal(byType(tree, 'StepRow').length, 200, 'PERF-03：200 步第三次点击后全部 200 可达');
  assert.equal(byTestId(tree, 'inspector-execution-show-more').length, 0, 'PERF-03：200 步全部加载后按钮消失');

  const empty = env.render(Execution, { activeSession: { ...session200, steps: [] } });
  assert.equal(byTestId(empty, 'inspector-execution-empty').length, 1, 'PERF-03：空 steps 仍显示执行空态');
  assert.equal(byType(empty, 'StepRow').length, 0, 'PERF-03：空 steps 不渲染 StepRow');
  console.log('PERF-03 Inspector 渐进渲染自检: 500 步 60→…→500、200 步 60→120→200、空态通过');
}

console.log('R388 PERF-02/03/07 自检通过：渐进渲染首屏 60 / 点击 +60 / 全部可达；memo 接线 3 处');
