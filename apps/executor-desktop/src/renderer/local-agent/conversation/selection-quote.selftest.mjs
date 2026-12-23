/**
 * R15 对话选区引用到输入框自检。
 *
 * 真跑：纯 helper（normalize/append/选区判定/几何）、zh/en 文案、工具条组件渲染&键盘/隐藏。
 * 静态接线：ConversationPane 只在 wb-conversation 正文挂 mouseup/keyup/scroll 跟踪，
 * composer 不绑定选区引用；引用 handler 只写草稿 + 聚焦 + 清选区，不发送/不 IPC。
 * 真机浏览器路径由 e2e/workbench-ux 验收覆盖，本文件不伪造浏览器布局。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub } from '../selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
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
    throw new Error(`selection-quote selftest: ${file} 出现未注入依赖 ${spec}`);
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

const effects = [];
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('selection-quote.Fragment'),
  useRef(value) { return { current: value }; },
  useEffect(fn) { effects.push(fn); },
};
react.default = react;

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const item of node) walk(item, out); return out; }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((node) => node?.props?.['data-testid'] === id);
const textOf = (node) => walk(node).filter((item) => typeof item === 'string').join('');

const helper = loadTsModule(resolve(here, 'selection-quote.ts'));
const {
  SELECTION_QUOTE_MAX_CHARS,
  appendQuoteToDraft,
  normalizeSelectionQuote,
  selectionQuotePlacement,
  selectionQuoteStateOf,
} = helper;

// ── ① normalizeSelectionQuote：正常 / 空 / 多行 / 零宽 / 坏值 ──────────────
assert.deepEqual(normalizeSelectionQuote('  hello  '), { text: '> hello', truncated: false }, '正常文本 trim 后加前缀');
assert.deepEqual(normalizeSelectionQuote('a\nb'), { text: '> a\n> b', truncated: false }, '多行逐行前缀');
assert.deepEqual(normalizeSelectionQuote('a\r\nb\rc'), { text: '> a\n> b\n> c', truncated: false }, 'CRLF/CR 统一为 LF');
assert.deepEqual(normalizeSelectionQuote('a\n\nb'), { text: '> a\n> \n> b', truncated: false }, '空行也保留 `> ` 前缀');
assert.deepEqual(normalizeSelectionQuote('  \n\t '), { text: '', truncated: false }, '纯空白 → 空引用');
assert.deepEqual(normalizeSelectionQuote('\u200B\u200C\u200D\uFEFF\u2060'), { text: '', truncated: false }, '零宽字符 → 空引用');
assert.deepEqual(normalizeSelectionQuote('he\u200Bll\u200Do'), { text: '> hello', truncated: false }, '正文里的零宽字符被移除');
assert.deepEqual(normalizeSelectionQuote(null), { text: '', truncated: false }, 'null 安全降级');
assert.deepEqual(normalizeSelectionQuote(undefined), { text: '', truncated: false }, 'undefined 安全降级');
assert.deepEqual(normalizeSelectionQuote(42), { text: '', truncated: false }, '非字符串安全降级');
assert.deepEqual(normalizeSelectionQuote({ text: 'x' }), { text: '', truncated: false }, '对象安全降级');
assert.deepEqual(normalizeSelectionQuote('> already quoted'), { text: '> > already quoted', truncated: false }, '每行只统一加一层前缀');

// ── ② normalizeSelectionQuote：4000 字上限 + 截断标记 ─────────────────────
const exact = 'x'.repeat(SELECTION_QUOTE_MAX_CHARS - 2);
assert.deepEqual(normalizeSelectionQuote(exact), { text: `> ${exact}`, truncated: false }, '恰好 4000 字不截断');
const over = 'x'.repeat(SELECTION_QUOTE_MAX_CHARS + 1000);
const truncated = normalizeSelectionQuote(over);
assert.equal(truncated.truncated, true, '超长标记 truncated');
assert.ok(truncated.text.length <= SELECTION_QUOTE_MAX_CHARS, '截断后总长不超过 4000');
assert.ok(truncated.text.startsWith('> x'), '截断后仍以 `> ` 前缀开头');
assert.ok(truncated.text.endsWith('\n> …'), '截断后追加可见标记行');
for (const line of truncated.text.split('\n')) assert.ok(line.startsWith('> '), '截断后每行都有 `> ` 前缀');
const multiLong = normalizeSelectionQuote(`${'a'.repeat(3000)}\n${'b'.repeat(3000)}`);
assert.equal(multiLong.truncated, true, '多行超长也截断');
assert.ok(multiLong.text.length <= SELECTION_QUOTE_MAX_CHARS, '多行截断后总长受限');
assert.ok(multiLong.text.split('\n').every((line) => line.startsWith('> ')), '多行截断不破坏行前缀');

// ── ③ appendQuoteToDraft：空草稿 / 已有草稿 / 坏值 ────────────────────────
assert.equal(appendQuoteToDraft('', '> quote'), '> quote', '空草稿只放引用');
assert.equal(appendQuoteToDraft('   \n', '> quote'), '> quote', '纯空白草稿视为空');
assert.equal(appendQuoteToDraft('hello', '> quote'), 'hello\n\n> quote', '已有正文用两个换行分隔');
assert.equal(appendQuoteToDraft('hello\n\n', '> quote'), 'hello\n\n> quote', '已有换行不叠加成三行');
assert.equal(appendQuoteToDraft('hello', { text: '> quote', truncated: false }), 'hello\n\n> quote', '接受 normalize 结果对象');
assert.equal(appendQuoteToDraft('hello', null), 'hello', '空引用不改草稿');
assert.equal(appendQuoteToDraft('hello', 42), 'hello', '坏引用不改草稿');
assert.equal(appendQuoteToDraft(null, '> quote'), '> quote', 'null 草稿安全');
assert.equal(appendQuoteToDraft(42, '> quote'), '> quote', '非字符串草稿安全');
assert.equal(appendQuoteToDraft(null, null), '', '双坏值返回空串');

// ── ④ selectionQuotePlacement：跟随 rect / 上下翻转 / 视口钳制 / 隐藏 ─────
const viewport = { width: 1000, height: 800 };
const rect = (left, top, width = 120, height = 20) => ({
  left, top, right: left + width, bottom: top + height, width, height,
});
let placement = selectionQuotePlacement(rect(100, 200), viewport);
assert.deepEqual(placement, { left: 62, top: 156, visible: true }, '默认居中浮在选区上方');
placement = selectionQuotePlacement(rect(100, 4), viewport);
assert.deepEqual(placement, { left: 62, top: 32, visible: true }, '上方放不下时翻到下方');
assert.equal(selectionQuotePlacement(rect(0, 200, 20), viewport).left, 8, '靠左边时钳制到视口边距');
placement = selectionQuotePlacement(rect(960, 200), viewport);
assert.equal(placement.left, 1000 - 196 - 8, '靠近右边时水平钳制在视口内');
placement = selectionQuotePlacement(rect(100, 790), viewport);
assert.ok(placement.top + 36 <= 800 - 8, '靠近底部时垂直钳制在视口内');
assert.deepEqual(selectionQuotePlacement(rect(100, 900), viewport), { left: 0, top: 0, visible: false }, '选区滚出视口 → 隐藏');
assert.deepEqual(selectionQuotePlacement(null, viewport), { left: 0, top: 0, visible: false }, '无 rect → 隐藏');
assert.deepEqual(selectionQuotePlacement(rect(Number.NaN, 10), viewport), { left: 0, top: 0, visible: false }, '坏 rect → 隐藏');
assert.deepEqual(selectionQuotePlacement(rect(10, 10), { width: 0, height: 0 }), { left: 0, top: 0, visible: false }, '坏视口 → 隐藏');

// ── ⑤ selectionQuoteStateOf：只认对话正文选区（composer/查找条/按钮不触发）──
const fakeRect = rect(100, 200);
const textNode = (parentElement) => ({ nodeType: 3, parentElement });
const plainElement = { closest: () => null };
const convText = textNode(plainElement);
const convOther = textNode(plainElement);
const composerText = textNode(plainElement);
const findText = textNode(plainElement);
const buttonText = textNode({ closest: (selector) => (selector.includes('button') ? { tagName: 'BUTTON' } : null) });
const conversationBody = { contains: (node) => node === convText || node === convOther || node === buttonText };
const selectionOf = (startContainer, endContainer, text = 'line1\nline2', overrides = {}) => ({
  rangeCount: 1,
  isCollapsed: false,
  toString: () => text,
  getRangeAt: () => ({ startContainer, endContainer, getBoundingClientRect: () => fakeRect, ...overrides }),
});
const stateInput = (selection, body = conversationBody, vp = viewport, bounds = null) => ({
  selection, body, viewport: vp, bounds,
});

let state = selectionQuoteStateOf(stateInput(selectionOf(convText, convOther)));
assert.ok(state, '对话正文内跨节点选区可引用');
assert.equal(state.source, 'line1\nline2', '选区跨节点取 selection.toString() 纯文本');
assert.equal(state.quote.text, '> line1\n> line2', 'state 带规范化预览');
assert.equal(state.quote.truncated, false, '短选区不标记截断');
assert.deepEqual(state.rect, fakeRect, 'state 回传选区 rect');
assert.equal(state.viewport.width, 1000, 'state 回传视口宽度');

assert.equal(selectionQuoteStateOf(stateInput(selectionOf(composerText, composerText))), null, 'composer 内部选区不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(findText, findText))), null, '查找条输入选区不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, composerText))), null, '跨到 composer 的选区不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(buttonText, buttonText))), null, '按钮/菜单文本选区不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther, '\u200B\uFEFF'))), null, '零宽-only 选区不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther, ''))), null, '空文本选区不触发');
assert.equal(selectionQuoteStateOf(stateInput({ rangeCount: 0, isCollapsed: true, toString: () => '' })), null, '无 range 不触发');
assert.equal(selectionQuoteStateOf(stateInput({ rangeCount: 1, isCollapsed: true, toString: () => 'x', getRangeAt: () => ({}) })), null, 'collapsed 不触发');
assert.equal(selectionQuoteStateOf(null), null, '无输入不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther, 'x'), conversationBody, { width: 0 })), null, '坏视口不触发');
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther, 'x', { getBoundingClientRect: () => rect(10, 9999) }))), null, '选区滚出视口不触发');
const scrollBounds = { left: 0, top: 300, right: 1000, bottom: 800, width: 1000, height: 500 };
assert.equal(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther), conversationBody, viewport, scrollBounds)), null, '选区滚出对话滚动区时隐藏');
assert.ok(selectionQuoteStateOf(stateInput(selectionOf(convText, convOther), conversationBody, viewport, { left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 })), '选区仍在滚动区内时可见');

// ── ⑥ 文案 zh/en 成对 ────────────────────────────────────────────────────
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'selection-quote-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
assert.deepEqual(
  Object.keys(texts.SELECTION_QUOTE_TEXTS_ZH).sort(),
  Object.keys(texts.SELECTION_QUOTE_TEXTS_EN).sort(),
  'zh/en 键集合一致',
);
assert.equal(texts.selectionQuoteT('selectionQuote.action'), '引用到输入框', 'zh 按钮文案');
assert.equal(texts.selectionQuoteT('selectionQuote.aria'), '引用选区', 'zh 工具条 aria');
assert.equal(texts.selectionQuoteT('selectionQuote.truncated'), '已截断至 4000 字', 'zh 截断提示');
locale = 'en';
assert.equal(texts.selectionQuoteT('selectionQuote.action'), 'Quote to input', 'en 按钮文案');
assert.equal(texts.selectionQuoteT('selectionQuote.aria'), 'Quote selection', 'en 工具条 aria');
assert.equal(texts.selectionQuoteT('selectionQuote.truncated'), 'Truncated to 4,000 characters', 'en 截断提示');
locale = 'zh';

// ── ⑦ 工具条组件：渲染 / 位置 / 按钮 / 隐藏 / 键盘 / Esc ───────────────────
const Toolbar = loadTsModule(resolve(here, '..', 'components', 'SelectionQuoteToolbar.tsx'), {
  react,
  'lucide-react': createLucideStub(createElement),
  '../conversation/selection-quote': helper,
  '../conversation/selection-quote-texts': texts,
}).default;

let quoted = 0;
let dismissed = 0;
effects.length = 0;
let tree = Toolbar({
  rect: rect(100, 200),
  viewport,
  onQuote: () => { quoted += 1; },
  onDismiss: () => { dismissed += 1; },
});
assert.equal(byTestId(tree, 'wb-selection-quote').length, 1, '有选区时只渲染一个工具条实例');
const toolbar = byTestId(tree, 'wb-selection-quote')[0];
assert.equal(toolbar.props.role, 'toolbar', '工具条 role=toolbar');
assert.equal(toolbar.props['aria-label'], '引用选区', '工具条 aria-label 走 zh 文案');
assert.equal(toolbar.props.style.left, 62, '工具条 left 居中于选区 rect');
assert.equal(toolbar.props.style.top, 156, '工具条 top 浮在选区上方');
const quoteButton = byTestId(tree, 'wb-selection-quote-button')[0];
assert.ok(quoteButton, '渲染 wb-selection-quote-button');
assert.equal(quoteButton.type, 'button', '按钮是原生 button（Tab/Enter/Space 可达）');
assert.equal(quoteButton.props.type, 'button', 'type=button');
assert.equal(quoteButton.props.tabIndex, undefined, '按钮走默认 Tab 序');
assert.equal(quoteButton.props['aria-label'], '引用到输入框', '按钮 aria-label');
assert.equal(textOf(quoteButton), '引用到输入框', '按钮文案');
assert.equal(byTestId(tree, 'wb-selection-quote-truncated').length, 0, '未截断不显示提示');
quoteButton.props.onClick();
assert.equal(quoted, 1, '按钮点击触发 onQuote');

tree = Toolbar({ rect: rect(100, 200), viewport, truncated: true, onQuote: () => {}, onDismiss: () => {} });
assert.equal(byTestId(tree, 'wb-selection-quote-truncated').length, 1, '截断时显示截断标记');

locale = 'en';
tree = Toolbar({ rect: rect(100, 200), viewport, onQuote: () => {}, onDismiss: () => {} });
assert.equal(byTestId(tree, 'wb-selection-quote')[0].props['aria-label'], 'Quote selection', 'en aria 生效');
assert.equal(textOf(byTestId(tree, 'wb-selection-quote-button')[0]), 'Quote to input', 'en 按钮生效');
locale = 'zh';

assert.equal(Toolbar({ rect: rect(100, 900), viewport, onQuote: () => {} }), null, '选区滚出视口 → 工具条不渲染');
assert.equal(Toolbar({ rect: null, viewport, onQuote: () => {} }), null, '无选区 rect → 工具条不渲染');

// Esc / 点击空白：跑真实 effect，document 用最小替身。
const listeners = new Map();
const fakeDocument = {
  addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
  removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
};
let clearedRanges = 0;
const fakeWindow = { getSelection: () => ({ removeAllRanges: () => { clearedRanges += 1; } }) };
const previousDocument = globalThis.document;
const previousWindow = globalThis.window;
globalThis.document = fakeDocument;
globalThis.window = fakeWindow;
try {
  effects.length = 0;
  dismissed = 0;
  Toolbar({ rect: rect(100, 200), viewport, onQuote: () => {}, onDismiss: () => { dismissed += 1; } });
  assert.equal(effects.length, 1, '工具条挂载一个全局隐藏 effect');
  const cleanup = effects[0]();
  for (const fn of listeners.get('keydown') || []) fn({ key: 'Escape' });
  assert.equal(dismissed, 1, 'Esc 隐藏工具条');
  assert.equal(clearedRanges, 1, 'Esc 隐藏时清除选区（避免 keyup 再次唤出）');
  for (const fn of listeners.get('mousedown') || []) fn({ target: { closest: (selector) => (selector.includes('wb-selection-quote') ? null : null) } });
  assert.equal(dismissed, 2, '点击空白隐藏工具条');
  for (const fn of listeners.get('mousedown') || []) fn({ target: { closest: () => ({}) } });
  assert.equal(dismissed, 2, '点击工具条自身不隐藏');
  cleanup();
  assert.equal(listeners.get('keydown').size, 0, '卸载清理 keydown');
  assert.equal(listeners.get('mousedown').size, 0, '卸载清理 mousedown');
} finally {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}

// ── ⑧ ConversationPane 源码接线：只挂正文、引用只写草稿 ──────────────────
const paneSrc = readFileSync(resolve(here, '..', 'components', 'ConversationPane.tsx'), 'utf8');
assert.ok(paneSrc.includes("import SelectionQuoteToolbar from './SelectionQuoteToolbar'"), 'ConversationPane 静态挂载工具条');
assert.ok(paneSrc.includes("from '../conversation/selection-quote'"), 'ConversationPane 复用纯 helper');
assert.ok(paneSrc.includes('selectionQuoteStateOf({ body, selection, viewport, bounds })'), '选区判定走纯 helper');
assert.ok(paneSrc.includes('scroller.querySelector<HTMLElement>(\'[data-testid="wb-conversation"]\')'), '选区根限定在 wb-conversation 正文');
assert.equal((paneSrc.match(/<SelectionQuoteToolbar\b/g) || []).length, 1, 'ConversationPane 只有一个工具条实例');
assert.ok(paneSrc.includes('{selectionQuote ? ('), '无选区不渲染工具条');

const scrollTag = paneSrc.slice(paneSrc.indexOf('className="wb-conversation-scroll'), paneSrc.indexOf('>', paneSrc.indexOf('className="wb-conversation-scroll')));
assert.ok(scrollTag.includes('onMouseUp={handleSelectionQuotePointerUp}'), '滚动区 mouseup 跟踪选区');
assert.ok(scrollTag.includes('onKeyUp={handleSelectionQuoteKeyUp}'), '滚动区 keyup 跟踪键盘选区');
assert.ok(!paneSrc.includes('document.addEventListener'), 'ConversationPane 不新增全局 document 监听');
assert.ok(!paneSrc.includes("window.addEventListener('keydown'"), 'ConversationPane 不新增全局键盘监听');

const textareaTag = paneSrc.slice(paneSrc.indexOf('<textarea'), paneSrc.indexOf('/>', paneSrc.indexOf('<textarea')));
assert.ok(!textareaTag.includes('handleSelectionQuote'), 'composer textarea 不绑定选区引用');
assert.ok(textareaTag.includes('onSelect={(e) => composerCore.setCaret('), 'composer 选区仍只更新 caret');

const quoteHandlerStart = paneSrc.indexOf('function quoteSelectionToComposer()');
assert.ok(quoteHandlerStart > 0, 'quoteSelectionToComposer 存在');
const quoteHandler = paneSrc.slice(quoteHandlerStart, paneSrc.indexOf('\n  function ', quoteHandlerStart + 10));
assert.ok(quoteHandler.includes('normalizeSelectionQuote(current.source)'), '点击时把选区规范化为引用块');
assert.ok(quoteHandler.includes('appendQuoteToDraft(message, quote.text)'), '追加到当前草稿末尾');
assert.ok(quoteHandler.includes('onMessageChange('), '只写草稿');
assert.ok(quoteHandler.includes('removeAllRanges'), '引用后清除选区');
assert.ok(quoteHandler.includes('composerInputRef.current'), '聚焦 composer');
assert.ok(quoteHandler.includes('input.focus()'), '调用 focus');
assert.ok(!quoteHandler.includes('onSend('), '引用不直接发送');
assert.ok(!quoteHandler.includes('sendMessage') && !quoteHandler.includes('electronAPI'), '引用不新增 IPC');
assert.ok(!quoteHandler.includes('innerHTML'), '引用不拼 HTML');

const scrollHandlerStart = paneSrc.indexOf('function handleScroll(');
const scrollHandler = paneSrc.slice(scrollHandlerStart, paneSrc.indexOf('\n  function ', scrollHandlerStart + 10));
// R33：滚动事件按帧合并 —— handleScroll 只调度，状态更新集中在 applyScrollState（仍含选区重算）。
assert.ok(scrollHandler.includes('applyScrollState(node)'), '滚动事件走统一的 applyScrollState');
assert.ok(scrollHandler.includes('requestAnimationFrame('), '同一帧多次 scroll 合并成一次测量');
const scrollApplyStart = paneSrc.indexOf('function applyScrollState(');
assert.ok(scrollApplyStart > 0, '滚动后的状态更新集中在 applyScrollState');
const scrollApply = paneSrc.slice(scrollApplyStart, paneSrc.indexOf('\n  function ', scrollApplyStart + 10));
assert.ok(scrollApply.includes('refreshSelectionQuote()'), '滚动时更新/隐藏工具条');
assert.ok(scrollApply.includes('syncActiveTurnNav(node)'), '滚动时仍同步当前轮次导航');
assert.ok(paneSrc.includes("window.addEventListener('resize', refresh)"), '窗口尺寸变化时重算');
assert.ok(paneSrc.includes('new ResizeObserver(refresh)'), '滚动区尺寸变化时重算');

const toolbarSrc = readFileSync(resolve(here, '..', 'components', 'SelectionQuoteToolbar.tsx'), 'utf8');
assert.ok(toolbarSrc.includes("role=\"toolbar\""), '工具条 role 在组件内');
assert.ok(toolbarSrc.includes("document.addEventListener('keydown'"), 'Esc 由工具条自身监听并在卸载时清理');
assert.ok(toolbarSrc.includes("document.addEventListener('mousedown', handleMouseDown, true)"), '点击空白由工具条自身监听');
assert.ok(!toolbarSrc.includes('innerHTML') && !toolbarSrc.includes('dangerouslySetInnerHTML'), '工具条不用 innerHTML');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(toolbarSrc), '不新增硬编码颜色');
assert.equal((toolbarSrc.match(/<div\b/g) || []).length, 1, '工具条只有一个根节点（单实例）');

console.log('R15 selection-quote selftest: helper/文案/工具条/正文限定/接线 全部通过');
