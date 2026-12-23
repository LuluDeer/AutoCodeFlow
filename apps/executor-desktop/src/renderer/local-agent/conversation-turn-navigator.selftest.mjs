/**
 * 对话问题导航自检：真执行 turnNavItemsOf 纯函数 + 用最小 React 替身渲染 Navigator。
 *
 * 覆盖：userText / assistantText 取值与兜底（空助手 / 最后且 running）、
 * >=2 才显示、aria 属性、点击 onJump、hover/focus tooltip、源码接线。
 * 验收边界：单测/内存替身（AGENTS.md §4.4 级别 2）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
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
    throw new Error(`turn navigator selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const textMap = {
  'localWb4.turnNav.label': '对话问题导航',
  'localWb4.turnNav.userFallback': '用户输入',
  'localWb4.turnNav.emptyAssistant': '暂无助手正文',
  'localWb4.turnNav.runningAssistant': '助手仍在工作',
};
function lt(key, ...args) {
  if (key === 'localWb4.turnNav.jumpTo') return `跳转到第 ${args[0]} 条问题`;
  return textMap[key] ?? key;
}

let slots = [];
let cursor = 0;
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('turn-nav.Fragment'),
  useState(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
    return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  },
  useRef(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: init };
    return slots[index];
  },
  useEffect() {},
  useMemo(factory) { return factory(); },
  useCallback(fn) { return fn; },
};
react.default = react;

function render(Component, props) {
  cursor = 0;
  return Component(props);
}

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}

const uiStub = {
  __esModule: true,
  cn: (...inputs) => inputs.flat(Infinity).filter((value) => typeof value === 'string' && value.trim()).join(' '),
};
const navModule = loadTsModule(resolve(here, 'components', 'ConversationTurnNavigator.tsx'), {
  react,
  '../../ui': uiStub,
  '../texts': { lt },
});
const { turnNavItemsOf, ConversationTurnNavigator } = navModule;
const turnUnits = loadTsModule(resolve(here, 'conversation', 'turn-units.ts'));
const conversationTurnGroups = turnUnits.conversationTurnGroups;

const at = (second) => `2026-12-19T10:00:${String(second).padStart(2, '0')}.000Z`;

check('① turnNavItemsOf：每轮第一问 + 首条非空助手正文，保留顺序与 key', () => {
  const groups = conversationTurnGroups([
    { seq: 1, kind: 'user', summary: '  第一问  ', timestamp: at(0) },
    { seq: 2, kind: 'assistant', summary: '   ', timestamp: at(1) },
    { seq: 3, kind: 'assistant', summary: '第一轮答复', timestamp: at(2) },
    { seq: 4, kind: 'user', summary: '第二问', timestamp: at(3) },
    { seq: 5, kind: 'assistant', summary: '第二轮答复', timestamp: at(4) },
  ]);
  const items = turnNavItemsOf(groups);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.index), [0, 1]);
  assert.deepEqual(items.map((item) => item.key), groups.map((group) => group.key));
  assert.equal(items[0].userText, '第一问', 'userText 取组内第一条 user message 并 trim');
  assert.equal(items[0].assistantText, '第一轮答复', '第一条非空 assistant summary');
  assert.equal(items[1].userText, '第二问');
  assert.equal(items[1].assistantText, '第二轮答复');
  assert.equal(items[0].isRunning, false);
  assert.equal(items[1].isRunning, false);
});

check('② 空助手兜底：非最后 -> 暂无助手正文；最后且 running -> 助手仍在工作', () => {
  const groups = conversationTurnGroups([
    { seq: 1, kind: 'user', summary: '第一问', timestamp: at(0) },
    { seq: 2, kind: 'user', summary: '第二问', timestamp: at(1) },
  ]);
  const idle = turnNavItemsOf(groups, false);
  assert.equal(idle[0].assistantText, '暂无助手正文');
  assert.equal(idle[1].assistantText, '暂无助手正文');
  assert.equal(idle[1].isRunning, false);

  const running = turnNavItemsOf(groups, true);
  assert.equal(running[0].assistantText, '暂无助手正文', '只有最后一组显示 running 文案');
  assert.equal(running[0].isRunning, false);
  assert.equal(running[1].assistantText, '助手仍在工作');
  assert.equal(running[1].isRunning, true);

  const viaOptions = turnNavItemsOf(groups, { running: true });
  assert.equal(viaOptions[1].assistantText, '助手仍在工作', 'options 形态同效');
});

check('③ 空用户文案兜底与空列表', () => {
  const groups = conversationTurnGroups([
    { seq: 1, kind: 'assistant', summary: '只有回答', timestamp: at(0) },
  ]);
  const items = turnNavItemsOf(groups);
  assert.equal(items.length, 1);
  assert.equal(items[0].userText, '用户输入');
  assert.equal(items[0].assistantText, '只有回答');
  assert.deepEqual(turnNavItemsOf([]), []);
});

check('④ Navigator：>=2 才显示，aria/点击/active 契约', () => {
  const items = [
    { index: 0, key: 'k0', userText: 'Q0', assistantText: 'A0', isRunning: false },
    { index: 1, key: 'k1', userText: 'Q1', assistantText: 'A1', isRunning: true },
  ];
  slots = [];
  assert.equal(render(ConversationTurnNavigator, { items: [items[0]], activeIndex: 0, onJump() {} }), null, '只有 1 项不渲染');

  slots = [];
  const calls = [];
  const props = { items, activeIndex: 1, onJump: (index) => calls.push(index) };
  const tree = render(ConversationTurnNavigator, props);
  const nav = byTestId(tree, 'wb-turn-navigator')[0];
  assert.ok(nav, '缺 wb-turn-navigator');
  assert.equal(nav.props['aria-label'], '对话问题导航');
  assert.ok(String(nav.props.className).includes('absolute inset-y-0 left-3 z-10 w-6'), '绝对定位左缘');
  assert.ok(String(nav.props.className).includes('hidden lg:flex'), '窄容器隐藏');

  const zero = byTestId(tree, 'wb-turn-nav-item-0')[0];
  const one = byTestId(tree, 'wb-turn-nav-item-1')[0];
  assert.equal(zero.props['aria-label'], '跳转到第 1 条问题');
  assert.equal(one.props['aria-label'], '跳转到第 2 条问题');
  assert.equal(zero.props['aria-current'], undefined);
  assert.equal(one.props['aria-current'], 'location');
  assert.equal(zero.props['aria-posinset'], 1);
  assert.equal(one.props['aria-posinset'], 2);
  assert.equal(zero.props['aria-setsize'], 2);
  one.props.onClick();
  assert.deepEqual(calls, [1], '点击调 onJump(item.index)');
});

check('⑤ Navigator：hover/focus 显示 role=tooltip 预览，离开隐藏', () => {
  const items = [
    { index: 0, key: 'k0', userText: '用户问题文本', assistantText: '助手预览文本', isRunning: false },
    { index: 1, key: 'k1', userText: 'Q1', assistantText: 'A1', isRunning: false },
  ];
  const target = { getBoundingClientRect: () => ({ top: 10, height: 10 }) };
  slots = [];
  let tree = render(ConversationTurnNavigator, { items, activeIndex: 0, onJump() {} });
  assert.equal(byTestId(tree, 'wb-turn-nav-tooltip-0').length, 0, '初始不显示');

  byTestId(tree, 'wb-turn-nav-item-0')[0].props.onMouseEnter({ currentTarget: target });
  tree = render(ConversationTurnNavigator, { items, activeIndex: 0, onJump() {} });
  const tip = byTestId(tree, 'wb-turn-nav-tooltip-0')[0];
  assert.ok(tip, 'hover 显示 tooltip');
  assert.equal(tip.props.role, 'tooltip');
  assert.ok(textOf(tip).includes('用户问题文本'));
  assert.ok(textOf(tip).includes('助手预览文本'));
  assert.equal(byTestId(tree, 'wb-turn-nav-item-0')[0].props['aria-describedby'], 'wb-turn-nav-tooltip-0');
  assert.ok(walk(tip).some((node) => String(node.props?.className).includes('line-clamp-2')));
  assert.ok(walk(tip).some((node) => String(node.props?.className).includes('line-clamp-3')));
  assert.ok(String(tip.props.className).includes('w-80'));

  byTestId(tree, 'wb-turn-nav-item-0')[0].props.onMouseLeave();
  tree = render(ConversationTurnNavigator, { items, activeIndex: 0, onJump() {} });
  assert.equal(byTestId(tree, 'wb-turn-nav-tooltip-0').length, 0, '离开隐藏');

  byTestId(tree, 'wb-turn-nav-item-0')[0].props.onFocus({ currentTarget: target });
  tree = render(ConversationTurnNavigator, { items, activeIndex: 0, onJump() {} });
  assert.equal(byTestId(tree, 'wb-turn-nav-tooltip-0').length, 1, '键盘 focus 也显示');
  byTestId(tree, 'wb-turn-nav-item-0')[0].props.onBlur();
  tree = render(ConversationTurnNavigator, { items, activeIndex: 0, onJump() {} });
  assert.equal(byTestId(tree, 'wb-turn-nav-tooltip-0').length, 0, 'blur 隐藏');
});

check('⑥ 源码接线：ConversationPane 挂载 Navigator 并提供滚动联动', () => {
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  const navSrc = readFileSync(resolve(here, 'components', 'ConversationTurnNavigator.tsx'), 'utf8');
  assert.ok(paneSrc.includes("from './ConversationTurnNavigator'"), 'import ConversationTurnNavigator');
  assert.ok(paneSrc.includes('<ConversationTurnNavigator'), 'ConversationPane 挂载 Navigator');
  assert.ok(paneSrc.includes('turnNavItemsOf'), 'ConversationPane 用 turnNavItemsOf');
  assert.ok(paneSrc.includes('activeTurnNavIndex'), 'activeTurnNavIndex state');
  assert.ok(paneSrc.includes('data-turn-index'), '按 data-turn-index 定位');
  assert.ok(paneSrc.includes('wb-turn-navigator'), 'wb-turn-navigator 挂载注释');
  assert.ok(paneSrc.includes('prefersReduced'), 'respects reduced motion');
  assert.ok(navSrc.includes('data-testid="wb-turn-navigator"'));
  assert.ok(navSrc.includes('role="tooltip"'));
  assert.ok(navSrc.includes('line-clamp-2') && navSrc.includes('line-clamp-3'));
  assert.ok(navSrc.includes('focus-visible:ring-2'));
  assert.ok(navSrc.includes('motion-reduce:transition-none'));
});

console.log(`conversation-turn-navigator selftest ok (${passed} cases)`);
