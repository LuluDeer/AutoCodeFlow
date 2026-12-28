/**
 * R25 助手消息本地反馈自检（纯函数 + 持久化 + 组件渲染 + 源码接线）。
 *
 * 运行：node src/renderer/local-agent/conversation/message-feedback.selftest.mjs
 * 依赖全部显式注入；动态 import 在 CJS 转译后走 require shim，等一个事件循环再渲染。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAntdXStub, createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const root = resolve(here, '..');
const ts = (await import('typescript')).default;

let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks += 1; }
function eq(actual, expected, msg) { assert.equal(actual, expected, msg); checks += 1; }
function deepEq(actual, expected, msg) { assert.deepEqual(actual, expected, msg); checks += 1; }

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
    throw new Error(`message-feedback selftest: 未注入依赖 ${spec} (${file})`);
  });
  return mod.exports;
}

function fakeStorage(initial) {
  let raw = initial;
  return {
    getItem(key) { return key === 'acf.localAgent.messageFeedback.v1' ? (raw ?? null) : null; },
    setItem(key, value) { if (key === 'acf.localAgent.messageFeedback.v1') raw = String(value); },
    raw() { return raw; },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((n) => n.props?.['data-testid'] === id);
function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}

// ── ① 纯函数 / 持久化边界 ─────────────────────────────────────────────────
const fb = loadTsModule(resolve(here, 'message-feedback.ts'));
const {
  MESSAGE_FEEDBACK_STORAGE_KEY,
  MESSAGE_FEEDBACK_MAX_RECORDS,
  messageFeedbackKey,
  parseMessageFeedback,
  readMessageFeedback,
  writeMessageFeedback,
  getMessageFeedback,
  setMessageFeedback,
  getMessageFeedbackStorage,
} = fb;

{
  eq(MESSAGE_FEEDBACK_STORAGE_KEY, 'acf.localAgent.messageFeedback.v1', '稳定存储键');
  eq(MESSAGE_FEEDBACK_MAX_RECORDS, 200, '上限 200 条');
  eq(messageFeedbackKey('s1', 'step-1'), 's1::step-1', '键形如 sessionId::stepId');
  for (const [sid, stid] of [
    ['', 's'], ['s', ''], ['  ', 's'], ['s', '  '],
    ['a::b', 's'], ['s', 'a::b'], ['a\nb', 's'], ['s', 'a\tb'],
    ['s', 'x'.repeat(129)], ['x'.repeat(129), 's'], [42, 's'], ['s', 42], [null, 's'],
  ]) {
    eq(messageFeedbackKey(sid, stid), '', `坏锚点回落空串：${String(sid)}/${String(stid)}`);
  }
  deepEq(parseMessageFeedback(null), {}, 'null 回落空表');
  deepEq(parseMessageFeedback('x'), {}, '字符串回落空表');
  deepEq(parseMessageFeedback([]), {}, '数组回落空表');
  deepEq(parseMessageFeedback({ 's1::st1': 'sideways' }), {}, '非法档位丢弃');
  deepEq(parseMessageFeedback({ bad: 'up' }), {}, '坏键丢弃');
  deepEq(parseMessageFeedback({ 's1::st1': 'up', 's2::st2': 'down' }),
    { 's1::st1': 'up', 's2::st2': 'down' }, '合法键值保留');
  const many = {};
  for (let i = 0; i < 205; i += 1) many[`s::st${i}`] = 'up';
  eq(Object.keys(parseMessageFeedback(many)).length, 200, '解析最多保留 200 条');

  const storage = fakeStorage(undefined);
  deepEq(readMessageFeedback(storage), {}, '空 storage 回落空表');
  eq(getMessageFeedback('s1', 'st1', storage), null, '未标注返回 null');
  eq(setMessageFeedback('s1', 'st1', 'up', storage), 'up', '首次点击返回 up');
  eq(getMessageFeedback('s1', 'st1', storage), 'up', '首次点击落盘可读');
  eq(setMessageFeedback('s1', 'st1', 'up', storage), null, '同档再点取消');
  eq(getMessageFeedback('s1', 'st1', storage), null, '取消后无记录');
  eq(setMessageFeedback('s1', 'st1', 'down', storage), 'down', '异档切换为 down');
  eq(setMessageFeedback('s1', 'st1', 'sideways', storage), null, '非法档位不写入');
  eq(getMessageFeedback('s1', 'st1', storage), 'down', '非法档位不改原值');
  eq(setMessageFeedback('', 'st1', 'up', storage), null, '坏 sessionId 不写入');
  eq(setMessageFeedback('s1', '', 'up', storage), null, '坏 stepId 不写入');
  eq(setMessageFeedback('s1', 'st1', 'up', null), null, '无 storage 不写入');
  const denied = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  deepEq(readMessageFeedback(denied), {}, '读取异常回落空表');
  eq(setMessageFeedback('s1', 'st1', 'up', denied), null, '写入异常不谎报成功');

  const broken = fakeStorage('{bad json');
  deepEq(readMessageFeedback(broken), {}, '坏 JSON 回落空表');
  eq(setMessageFeedback('s1', 'st1', 'up', broken), 'up', '坏 JSON 后可重建并写入');
  eq(parseMessageFeedback(readMessageFeedback(broken))['s1::st1'], 'up', '重建值可读');
  eq(writeMessageFeedback(null, {}), false, '无 storage 写失败');

  const full = {};
  for (let i = 0; i < MESSAGE_FEEDBACK_MAX_RECORDS; i += 1) full[`s::st${i}`] = 'up';
  const capped = fakeStorage(JSON.stringify(full));
  eq(setMessageFeedback('s', 'new-step', 'down', capped), 'down', '满 200 仍可写新档');
  const cappedMap = readMessageFeedback(capped);
  eq(Object.keys(cappedMap).length, 200, '写入后仍不超过 200 条');
  eq(cappedMap['s::st0'], undefined, '最旧一条被淘汰');
  eq(cappedMap['s::new-step'], 'down', '新写入保留');

  const previousWindow = globalThis.window;
  try {
    globalThis.window = undefined;
    eq(getMessageFeedbackStorage(), null, '无 window 回落 null');
    globalThis.window = { localStorage: 'not-storage' };
    ok(getMessageFeedbackStorage() !== null, '有 localStorage 时返回句柄');
    Object.defineProperty(globalThis.window, 'localStorage', {
      get() { throw new Error('blocked'); }, configurable: true,
    });
    eq(getMessageFeedbackStorage(), null, 'localStorage 访问被拒回落 null');
  } finally {
    globalThis.window = previousWindow;
  }
}

// ── ② zh/en 文案成对 ──────────────────────────────────────────────────────
let locale = 'zh';
const textsModule = loadTsModule(resolve(here, 'message-feedback-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
{
  const { MESSAGE_FEEDBACK_TEXTS_ZH, MESSAGE_FEEDBACK_TEXTS_EN, messageFeedbackT } = textsModule;
  deepEq(Object.keys(MESSAGE_FEEDBACK_TEXTS_ZH).sort(),
    Object.keys(MESSAGE_FEEDBACK_TEXTS_EN).sort(), 'zh/en 键集一致');
  eq(messageFeedbackT('messageFeedback.saved'), '已记录本地反馈', 'zh 成功提示明确本地');
  ok(!/上报|提交|sent|submitted|reported/i.test(
    `${MESSAGE_FEEDBACK_TEXTS_ZH['messageFeedback.saved']}${MESSAGE_FEEDBACK_TEXTS_EN['messageFeedback.saved']}`,
  ), '文案不宣称上报/提交');
  locale = 'en';
  eq(messageFeedbackT('messageFeedback.saved'), 'Local feedback recorded', 'en 成功提示明确本地');
  locale = 'zh';
}

// ── ③ 组件渲染：assistant 显示 / user 与无 stepId 隐藏 / 切换 / 取消 / 坏值 ──
function createHarness() {
  const slots = [];
  let cursor = 0;
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true),
  });
  return {
    createElement,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect(fn) { const i = cursor++; if (!(i in slots)) { slots[i] = true; fn(); } },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    render(Component, props) { cursor = 0; return Component(props); },
    reset() { slots.length = 0; cursor = 0; },
  };
}

const env = createHarness();
const react = {
  __esModule: true,
  createElement: env.createElement,
  useState: (...args) => env.useState(...args),
  useRef: (...args) => env.useRef(...args),
  useEffect: (...args) => env.useEffect(...args),
  useMemo: (...args) => env.useMemo(...args),
  useCallback: (...args) => env.useCallback(...args),
  Fragment: Symbol.for('message-feedback.Fragment'),
};
react.default = react;
const noop = () => null;
const partsStub = new Proxy({}, { get: () => noop });
const messageRenderTexts = loadTsModule(resolve(root, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => 'zh' },
});
const ConversationStep = loadTsModule(resolve(root, 'components', 'ConversationStep.tsx'), {
  react,
  '@ant-design/x': createAntdXStub(),
  '../../components/Icon': { __esModule: true, default: noop },
  '../../ui': createUiStub(env.createElement),
  'lucide-react': createLucideStub(env.createElement),
  '../view-model': { formatClock: (v) => String(v), messageViewOf: () => ({ displayKind: 'message' }) },
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
  './MarkdownProse': {
    MarkdownProse: (props) => env.createElement('div', {}, props.text),
    copyTextToClipboard: async () => true,
  },
  './conversation-message-parts': partsStub,
  '../message-render-texts': messageRenderTexts,
  '../conversation/message-feedback': fb,
  '../conversation/message-feedback-texts': textsModule,
}).ConversationMessage;

const previousWindow = globalThis.window;
try {
  await new Promise((done) => { setTimeout(done, 0); }); // 等动态 import 落 runtime

  const storage = fakeStorage(undefined);
  globalThis.window = { localStorage: storage };
  const base = { text: '回复正文', detail: '', time: undefined, sessionId: 's1', stepId: 'st1' };
  const assistant = () => env.render(ConversationStep, { ...base, role: 'assistant' });

  let tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback-up').length, 1, 'assistant + stepId 显示赞');
  eq(byTestId(tree, 'wb-msg-feedback-down').length, 1, 'assistant + stepId 显示踩');
  eq(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, '初始未选中');
  ok(String(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-label']).length > 0, 'aria-label 来自文案');
  ok(String(byTestId(tree, 'wb-msg-feedback-up')[0].props.title).length > 0, 'title 来自文案');
  eq(byTestId(tree, 'wb-msg-feedback-notice')[0].props['aria-live'], 'polite', 'aria-live 区域存在');
  eq(textOf(byTestId(tree, 'wb-msg-feedback-notice')[0]), '', '初始无提示');
  // W1 去 chrome 税（DESIGN.md 第 2 节）：操作/元信息进 hover+focus-within 层，
  // 正文无 pl-7 缩进、走助手正文档位；按钮仍在焦点序（非 display:none）。
  const actions = byTestId(tree, 'wb-msg-actions');
  eq(actions.length, 1, 'W1：助手消息有 hover 操作层');
  ok(String(actions[0].props.className).includes('opacity-0'), 'W1：操作层默认不常驻');
  ok(String(actions[0].props.className).includes('group-hover/msg:opacity-100'), 'W1：hover 显形');
  ok(String(actions[0].props.className).includes('group-focus-within/msg:opacity-100'), 'W1：键盘 focus-within 显形');
  ok(!walk(tree).some((n) => String(n.props?.className ?? '').split(' ').includes('pl-7')), 'W1：正文无 pl-7 缩进');
  ok(walk(tree).some((n) => String(n.props?.className ?? '').includes('leading-[1.75]')), 'W1：正文 1.75 行高档');
  ok(walk(tree).some((n) => String(n.props?.className ?? '').includes('calc(var(--ui-font-size)_+_1px)')), 'W1：正文字号随基准 +1px');

  tree = env.render(ConversationStep, { ...base, role: 'user' });
  eq(byTestId(tree, 'wb-msg-feedback').length, 0, 'user 消息不显示反馈');
  tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback').length, 1, '切回 assistant 仍显示');
  tree = env.render(ConversationStep, { ...base, role: 'assistant', stepId: undefined });
  eq(byTestId(tree, 'wb-msg-feedback').length, 0, '无 stepId（旧数据）不显示');
  tree = env.render(ConversationStep, { ...base, role: 'assistant', sessionId: undefined });
  eq(byTestId(tree, 'wb-msg-feedback').length, 0, '无 sessionId 不显示');

  tree = assistant();
  byTestId(tree, 'wb-msg-feedback-up')[0].props.onClick();
  tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-pressed'], true, '点击赞后 aria-pressed=true');
  eq(getMessageFeedback('s1', 'st1', storage), 'up', '点击赞落盘');
  eq(textOf(byTestId(tree, 'wb-msg-feedback-notice')[0]), '已记录本地反馈', '可见 aria-live 本地提示');

  byTestId(tree, 'wb-msg-feedback-up')[0].props.onClick();
  tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, '同档再点取消');
  eq(getMessageFeedback('s1', 'st1', storage), null, '取消后存储清空');
  eq(textOf(byTestId(tree, 'wb-msg-feedback-notice')[0]), '已取消本地反馈', '取消提示同样明确本地');

  byTestId(tree, 'wb-msg-feedback-up')[0].props.onClick();
  tree = assistant();
  byTestId(tree, 'wb-msg-feedback-down')[0].props.onClick();
  tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, '切换后赞未选中');
  eq(byTestId(tree, 'wb-msg-feedback-down')[0].props['aria-pressed'], true, '切换后踩选中');
  eq(getMessageFeedback('s1', 'st1', storage), 'down', '切换落盘为 down');

  // R33 PERF：同一锚点的存储值按「锚点 + storage 句柄」缓存 —— 重复渲染不再 JSON.parse。
  let reads = 0;
  const countedStorage = {
    getItem(key) { reads += 1; return storage.getItem(key); },
    setItem(key, value) { storage.setItem(key, value); },
    raw: storage.raw,
  };
  globalThis.window = { localStorage: countedStorage };
  env.reset(); // 新消息实例（真实列表里每条消息各一个实例）
  const perfBase = { ...base, sessionId: 's1', stepId: 'st-perf' };
  const renderPerf = () => env.render(ConversationStep, { ...perfBase, role: 'assistant' });
  reads = 0;
  let perfTree = renderPerf();
  const readsAfterFirstRender = reads;
  eq(readsAfterFirstRender, 1, 'R33：新消息实例首渲染读一次反馈存储');
  for (let round = 0; round < 5; round += 1) perfTree = renderPerf();
  eq(reads - readsAfterFirstRender, 0, 'R33：同锚点重复渲染零次 getItem（不再每消息每渲染 JSON.parse）');
  eq(byTestId(perfTree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, 'R33：缓存命中的初始选中态仍为 false');
  byTestId(perfTree, 'wb-msg-feedback-up')[0].props.onClick();
  perfTree = renderPerf();
  eq(byTestId(perfTree, 'wb-msg-feedback-up')[0].props['aria-pressed'], true, 'R33：缓存后点击赞仍生效');
  eq(getMessageFeedback('s1', 'st-perf', countedStorage), 'up', 'R33：缓存后点击仍落盘');
  byTestId(perfTree, 'wb-msg-feedback-up')[0].props.onClick();
  perfTree = renderPerf();
  eq(byTestId(perfTree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, 'R33：同档再点仍取消');
  eq(getMessageFeedback('s1', 'st-perf', countedStorage), null, 'R33：取消后存储清空');
  eq(textOf(byTestId(perfTree, 'wb-msg-feedback-notice')[0]), '已取消本地反馈', 'R33：取消提示不变');

  const badStorage = fakeStorage(JSON.stringify({ 's1::st1': 'sideways' }));
  globalThis.window = { localStorage: badStorage };
  tree = assistant();
  eq(byTestId(tree, 'wb-msg-feedback-up').length, 1, '坏档位不阻断按钮渲染');
  eq(byTestId(tree, 'wb-msg-feedback-up')[0].props['aria-pressed'], false, '坏档位不误判选中');
  byTestId(tree, 'wb-msg-feedback-up')[0].props.onClick();
  tree = assistant();
  eq(getMessageFeedback('s1', 'st1', badStorage), 'up', '坏档位后仍可正常写入');

  globalThis.window = { localStorage: fakeStorage(undefined) };
  tree = env.render(ConversationStep, {
    ...base, role: 'user', onEdit: () => {}, editLabel: '编辑消息',
  });
  eq(byTestId(tree, 'wb-edit-user-message').length, 1, '复制/编辑行为未改：编辑按钮仍在');
  tree = assistant();
  ok(walk(tree).some((n) => textOf(n).includes('复制')), '复制入口仍在');
} finally {
  globalThis.window = previousWindow;
}

// ── ④ 源码接线：props / 按钮 / aria / 动态 import / 无 IPC ─────────────────
{
  const stepSrc = readFileSync(resolve(root, 'components', 'ConversationStep.tsx'), 'utf8');
  const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
  const feedbackSrc = readFileSync(resolve(here, 'message-feedback.ts'), 'utf8');
  for (const needle of [
    'sessionId?: string;', 'stepId?: string;',
    'data-testid="wb-msg-feedback-up"', 'data-testid="wb-msg-feedback-down"',
    'aria-pressed={currentFeedback === \'up\'}', 'aria-pressed={currentFeedback === \'down\'}',
    'aria-live="polite"',
    "import('../conversation/message-feedback')",
    "import('../conversation/message-feedback-texts')",
    'messageFeedbackKey(sessionId, stepId)',
  ]) {
    ok(stepSrc.includes(needle), `ConversationStep 接线包含：${needle}`);
  }
  ok(paneSrc.includes('sessionId={activeSession.id}'), 'ConversationPane 传 sessionId');
  ok(paneSrc.includes('stepId={step.stepId}'), 'ConversationPane 传 stepId');
  ok(feedbackSrc.includes(MESSAGE_FEEDBACK_STORAGE_KEY), '纯函数使用稳定键');
  ok(!/ipcRenderer|electronAPI/.test(feedbackSrc), '反馈模块不接 IPC');
}

console.log(`[message-feedback selftest] ${checks} checks passed`);
