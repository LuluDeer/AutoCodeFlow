/**
 * W2 横幅叠层清理自检：流内一行轻提示 + 展开区 + 提示分级。
 * 真执行 ConversationFlowChrome（纯判定 / 摘要 / 组件 / transient hook），
 * 并断言 ConversationPane 不再在滚动区上方叠五层横幅、功能入口仍可达。
 * 不跑真浏览器；DOM 由最小 React 替身驱动。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks += 1; };
const eq = (actual, expected, msg) => { assert.equal(actual, expected, msg); checks += 1; };

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const lucideStub = createLucideStub(deps.react?.createElement);
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`conversation-flow-chrome selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let state = [];
let cursor = 0;
let capturedEffect = null;
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'string' ? type : (type.name || String(type)),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol('flow-chrome.Fragment'),
  useState(init) {
    const i = cursor++;
    if (!(i in state)) state[i] = typeof init === 'function' ? init() : init;
    return [state[i], (value) => { state[i] = typeof value === 'function' ? value(state[i]) : value; }];
  },
  useEffect(fn, deps) { capturedEffect = { fn, deps }; },
};
react.default = react;
function render(Comp, props, fresh = true) {
  if (fresh) state = [];
  cursor = 0;
  return Comp(props);
}
const flatten = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (typeof node === 'object' && 'children' in node) return [node, ...node.children.flatMap(flatten)];
  return typeof node === 'string' || typeof node === 'number' ? [node] : [];
};
const byTestId = (tree, id) => flatten(tree).filter((node) => node?.props?.['data-testid'] === id);
const textOf = (node) => flatten(node).filter((child) => typeof child === 'string').join('');

let locale = 'zh';
const i18n = { getRendererLocale: () => locale };
const chrome = loadTsModule(resolve(here, 'components/ConversationFlowChrome.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../conversation-status-texts': loadTsModule(resolve(here, 'conversation-status-texts.ts'), { '../i18n': i18n }),
  '../conversation/background-works-texts': loadTsModule(
    resolve(here, 'conversation/background-works-texts.ts'), { '../../i18n': i18n },
  ),
  '../conversation/subagents-texts': loadTsModule(
    resolve(here, 'conversation/subagents-texts.ts'), { '../../i18n': i18n },
  ),
});
const { ConversationFlowLine, flowNoticePlan, flowExpandSummaryOf, useFlowSuccessTransient } = chrome;

// ① 提示分级：同屏同级 ≤1，优先级与跨级共存。
const none = {
  actionError: false, forkError: false, rewindError: false, failure: false,
  detailError: false, stall: false, interrupted: false,
};
assert.deepEqual(flowNoticePlan(none), { error: null, warn: null }); checks += 1;
eq(flowNoticePlan({ ...none, failure: true, forkError: true, actionError: true }).error,
  'actionError', 'error 级：操作错误压过 fork 与失败态');
eq(flowNoticePlan({ ...none, failure: true, rewindError: true }).error,
  'rewindError', 'error 级：rewind 操作错误压过失败态');
eq(flowNoticePlan({ ...none, failure: true }).error, 'failure', '无操作错误时失败态浮现');
eq(flowNoticePlan({ ...none, interrupted: true, stall: true, detailError: true }).warn,
  'detailError', 'warn 级：详情失败压过卡住与中断');
eq(flowNoticePlan({ ...none, interrupted: true, stall: true }).warn, 'stall', 'warn 级：卡住压过中断');
assert.deepEqual(
  flowNoticePlan({ ...none, failure: true, detailError: true }),
  { error: 'failure', warn: 'detailError' },
); checks += 1;

// ② 展开摘要：真实计数 + zh/en 成对文案；皆无为 null。
eq(flowExpandSummaryOf({ backgroundCount: 0, subsessionCount: 0, activeSubsessionCount: 0 }),
  null, '无后台/子代理不渲染展开入口');
eq(flowExpandSummaryOf({ backgroundCount: 2, subsessionCount: 3, activeSubsessionCount: 1 }),
  '后台工作 2 项进行中 · 子代理 3 个（1 运行中）', 'zh 展开摘要');
locale = 'en';
eq(flowExpandSummaryOf({ backgroundCount: 1, subsessionCount: 0, activeSubsessionCount: 0 }),
  'Background work 1 in progress', 'en 展开摘要');
locale = 'zh';

// ③ 流内一行：状态段 / 待审批定位 / 排队 / 展开区入口保留。
let located = 0;
const status = {
  visible: true, goal: '对账', stageLabel: '等待你的确认', stageTone: 'warning',
  changedFiles: 2, pendingApprovals: 1,
};
const lineProps = {
  status,
  approvalsTitle: '跳到审批',
  queueText: '排队中 · 待恢复（第 1 位）',
  inlineEntries: createElement('span', { 'data-testid': 'wb-subagent-launch' }, '派生子会话'),
  expandSummary: '后台工作 2 项进行中',
  expandLabel: '展开',
  collapseLabel: '收起',
  expandable: createElement('div', { 'data-testid': 'wb-background-works' }, '面板'),
  onLocateApprovals: () => { located += 1; },
};
let tree = render(ConversationFlowLine, lineProps);
eq(byTestId(tree, 'wb-conversation-flow-line').length, 1, '流内只一行');
eq(textOf(byTestId(tree, 'wb-conversation-status-stage')[0]), '等待你的确认', '阶段进流内行');
eq(textOf(byTestId(tree, 'wb-conversation-status-goal')[0]), '目标对账', '目标进流内行');
eq(textOf(byTestId(tree, 'wb-conversation-status-changes')[0]), '改动 2', '改动数进流内行');
eq(byTestId(tree, 'wb-queue-hint').length, 1, '排队提示为行内轻提示而非盒子');
eq(byTestId(tree, 'wb-subagent-launch').length, 1, '子 agent 入口在流内行可达');
eq(byTestId(tree, 'wb-background-works').length, 0, '后台面板默认收进展开区');
const approvalsBtn = byTestId(tree, 'wb-conversation-status-approvals')[0];
eq(approvalsBtn.type, 'button', '待审批是可点定位入口');
approvalsBtn.props.onClick();
eq(located, 1, '点击待审批定位到审批卡');
const expandBtn = byTestId(tree, 'wb-conversation-flow-expand')[0];
eq(expandBtn.props['aria-expanded'], false, '展开按钮初始收起');
expandBtn.props.onClick();
tree = render(ConversationFlowLine, lineProps, false);
eq(byTestId(tree, 'wb-background-works').length, 1, '展开后后台面板入口可达');
eq(byTestId(tree, 'wb-conversation-flow-expand')[0].props['aria-expanded'], true, '展开态 aria 同步');

// 状态不可见（idle 空会话）时状态段不渲染，行内入口仍在。
tree = render(ConversationFlowLine, {
  ...lineProps, status: { ...status, visible: false }, queueText: null, expandSummary: null,
});
eq(byTestId(tree, 'wb-conversation-status-stage').length, 0, 'idle 不渲染状态段');
eq(byTestId(tree, 'wb-subagent-launch').length, 1, 'idle 仍保留子 agent 入口');
eq(byTestId(tree, 'wb-conversation-flow-expand').length, 0, '无摘要不渲染展开按钮');

// ④ 成功提示 transient：只清真值槽位，到时自动消退，cleanup 取消计时。
{
  const cleared = [];
  const timers = [];
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  globalThis.clearTimeout = (id) => { cleared.push(id); };
  try {
    let done = 0;
    useFlowSuccessTransient([
      { token: { ok: true }, clear: () => { done += 1; } },
      { token: null, clear: () => { done += 100; } },
    ]);
    ok(capturedEffect, 'transient hook 注册 effect');
    const cleanup = capturedEffect.fn();
    eq(timers.length, 1, '只为真值成功槽位计时');
    eq(timers[0].ms, chrome.FLOW_SUCCESS_TRANSIENT_MS, '消退时长用统一常量');
    timers[0].fn();
    eq(done, 1, '到时自动消退成功提示');
    cleanup();
    eq(cleared.length, 1, 'cleanup 取消未触发计时');
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// ⑤ ConversationPane 接线：滚动区上方零横幅，五层全部进流内；提示按 plan 门控。
const paneSrc = readFileSync(resolve(here, 'components/ConversationPane.tsx'), 'utf8');
const scrollMark = paneSrc.indexOf('className="wb-conversation-scroll');
ok(scrollMark > 0, '滚动区存在');
for (const marker of [
  'wb-conversation-status-strip', '<QuotaBanner', '<SubagentLauncher',
  '<BackgroundWorksPanel', '<subagentActivityStripRuntime.SubagentActivityStrip', '<ConversationFlowLine',
]) {
  const at = paneSrc.indexOf(marker);
  if (marker === 'wb-conversation-status-strip') {
    eq(at, -1, '顶部状态条 testid 已移除');
  } else {
    ok(at > scrollMark, `${marker} 已移入对话流（滚动区之后）`);
  }
}
ok(paneSrc.includes('flowNoticePlan({'), '提示分级判定接线');
ok(paneSrc.includes("noticePlan.error === 'actionError'"), '操作错误按 plan 门控');
ok(paneSrc.includes("noticePlan.error === 'failure'"), '失败卡按 plan 门控');
ok(paneSrc.includes("noticePlan.warn === 'detailError'"), '详情 warn 按 plan 门控');
ok(paneSrc.includes('useFlowSuccessTransient(['), '成功提示 transient 接线');
ok(paneSrc.includes('description={tDiag(failureCard.hintKey)}'), '失败描述只用人话 hint');
ok(!paneSrc.includes('failureRootCauseExcerpt'), 'rootCause 原文不再作描述摘录');
ok(paneSrc.includes("tDiag('diag.failure.root')"), 'rootCause 原文进折叠技术详情');
ok(paneSrc.includes('technical={detailError}'), '详情错误原文进折叠技术详情');
ok(paneSrc.includes('onLocateApprovals={jumpToApprovals}'), '待审批定位入口接既有 jumpToApprovals');

console.log(`conversation-flow-chrome selftest ok (${checks} checks)`);
