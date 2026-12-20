/**
 * 工作台会话态顶栏「帮助与快捷键」菜单自检（矩阵 C6）。
 *
 * 覆盖：真实 zh/en 文案、按钮仅在 hasSession 显示、菜单项/快捷键清单、
 * aria-expanded、方向键/Home/End 焦点移动、Esc/外点关闭与焦点归还、
 * 打开命令中心接线、旧 More 菜单四项不受影响、源码接线与无假 URL。
 * 只做源码/内存替身断言，不装 DOM；验收边界为单测/内存替身（AGENTS.md §4.4 级别 2）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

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
    if (spec === 'lucide-react') return createLucideStub(createElement);
    throw new Error(`header-help selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false && value !== true),
  };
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
const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');

// ── ① zh/en 文案真解析 ──────────────────────────────────────────────────
const helpTexts = loadTsModule(resolve(here, 'header-help-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
{
  const keys = Object.keys(helpTexts.HEADER_HELP_ZH);
  assert.ok(keys.length >= 10, '帮助菜单文案键数量不应退化');
  for (const key of keys) {
    const zh = helpTexts.headerHelpTForLocale('zh', key);
    const en = helpTexts.headerHelpTForLocale('en', key);
    assert.notEqual(zh, key, `${key} 中文可解析（不得回退键名）`);
    assert.notEqual(en, key, `${key} 英文可解析（不得回退键名）`);
    assert.notEqual(zh, en, `${key} 中英文案不同（不是单侧兜底）`);
  }
  assert.equal(helpTexts.headerHelpTForLocale('zh', 'headerHelp.button.aria'), '帮助与快捷键');
  assert.equal(helpTexts.headerHelpTForLocale('en', 'headerHelp.action.openPalette'), 'Open command center');
  assert.match(helpTexts.headerHelpTForLocale('zh', 'headerHelp.note.conflicts'), /暂未提供/);
}

// ── ② 组件渲染与交互（最小 React 替身）──────────────────────────────────
const savedWindow = globalThis.window;
const savedDocument = globalThis.document;
const savedNavigator = globalThis.navigator;
const savedNode = globalThis.Node;
class FakeNode {}

let slots = [];
let cursor = 0;
let pendingEffects = [];
let cleanups = [];
const listeners = {};
const focused = [];
let activeElement = null;

const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('wb-header-help.Fragment'),
  useState(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
    return [slots[index], (value) => {
      slots[index] = typeof value === 'function' ? value(slots[index]) : value;
    }];
  },
  useRef(value) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: value };
    return slots[index];
  },
  useEffect(effect) {
    pendingEffects.push(effect);
    return undefined;
  },
  useCallback(fn) { return fn; },
  useMemo(fn) { return fn(); },
};
react.default = react;

const Help = loadTsModule(resolve(here, 'components', 'header-help-menu.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../header-help-texts': helpTexts,
}).WorkbenchHeaderHelpMenuButton;

globalThis.Node = FakeNode;
const doc = {
  addEventListener(type, fn) { listeners[type] = fn; },
  removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
  querySelector: () => null,
};
Object.defineProperty(doc, 'activeElement', { get: () => activeElement });
globalThis.document = doc;
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' },
  configurable: true,
});

function isEnabledMenuItem(node) {
  return node.props?.role === 'menuitem' && node.props?.['aria-disabled'] !== 'true';
}
function augmentTree(tree) {
  for (const node of walk(tree)) {
    // 让内存节点与真实 DOM 一样满足 `event.target instanceof Node`。
    Object.setPrototypeOf(node, FakeNode.prototype);
    if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node;
    node.contains = (child) => walk(node).includes(child);
    node.focus = () => { activeElement = node; focused.push(node); };
  }
  for (const node of walk(tree)) {
    if (node.props?.role !== 'menu') continue;
    node.querySelector = () => walk(node).find((child) => isEnabledMenuItem(child)) ?? null;
    node.querySelectorAll = () => walk(node).filter((child) => isEnabledMenuItem(child));
  }
}
function runRender(Component, props) {
  for (const cleanup of cleanups) cleanup?.();
  cleanups = [];
  pendingEffects = [];
  cursor = 0;
  const tree = Component(props);
  augmentTree(tree);
  const effects = pendingEffects;
  pendingEffects = [];
  for (const effect of effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
  return tree;
}
function renderHelp(props) {
  return runRender(Help, props);
}
function openHelp(props) {
  const closed = renderHelp(props);
  if (byTestId(closed, 'wb-header-help-menu').length === 0) {
    byTestId(closed, 'wb-header-help')[0].props.onClick();
  }
  return renderHelp(props);
}

const paletteCalls = [];
const propsWithPalette = { onOpenPalette: () => { paletteCalls.push('open'); } };

// ②-1 关闭态：按钮语义齐备，且不渲染菜单。
{
  const tree = renderHelp(propsWithPalette);
  const button = byTestId(tree, 'wb-header-help');
  assert.equal(button.length, 1, '渲染 wb-header-help');
  assert.equal(button[0].props.type, 'button', '触发钮是原生 button（Enter/Space 可达）');
  assert.equal(button[0].props['aria-haspopup'], 'menu', 'aria-haspopup=menu');
  assert.equal(button[0].props['aria-expanded'], false, '默认 aria-expanded=false');
  assert.equal(button[0].props['aria-label'], '帮助与快捷键', 'aria-label 使用本地文案');
  assert.ok(walk(button[0]).some((node) => node.type === 'HelpCircle'), '使用 HelpCircle 图标');
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '默认不渲染菜单');
}

// ②-2 打开态：role=menu、七条真实快捷键、动作项、说明文案、无假 URL。
{
  const tree = openHelp(propsWithPalette);
  const menu = byTestId(tree, 'wb-header-help-menu');
  assert.equal(menu.length, 1, '点击后渲染 wb-header-help-menu');
  assert.equal(menu[0].props.role, 'menu', '浮层 role=menu');
  assert.equal(byTestId(tree, 'wb-header-help')[0].props['aria-expanded'], true, '打开时 aria-expanded=true');

  const expected = [
    ['wb-header-help-shortcut-palette', '命令中心', ['Ctrl/⌘', 'K']],
    ['wb-header-help-shortcut-sidebar', '侧栏', ['Ctrl/⌘', 'B']],
    ['wb-header-help-shortcut-terminal', '终端', ['Ctrl/⌘', 'J']],
    ['wb-header-help-shortcut-settings', '设置', ['Ctrl/⌘', ',']],
    ['wb-header-help-shortcut-new-session', '新建会话', ['Ctrl/⌘', 'N']],
    ['wb-header-help-shortcut-bottom-terminal', '底部终端', ['Ctrl', '`']],
    ['wb-header-help-shortcut-approval', '审批卡', ['Y / N']],
  ];
  for (const [testId, label, keys] of expected) {
    const nodes = byTestId(tree, testId);
    assert.equal(nodes.length, 1, `${testId} 菜单项存在`);
    assert.equal(nodes[0].props.role, 'menuitem', `${testId} role=menuitem`);
    assert.equal(nodes[0].props['aria-disabled'], 'true', `${testId} 仅展示，aria-disabled`);
    const text = textOf(nodes[0]);
    assert.ok(text.includes(label), `${testId} 含中文标签 ${label}`);
    for (const key of keys) assert.ok(text.includes(key), `${testId} 含真实键位 ${key}`);
  }

  const action = byTestId(tree, 'wb-header-help-open-palette');
  assert.equal(action.length, 1, '有 onOpenPalette 时渲染「打开命令中心」');
  assert.equal(action[0].props.role, 'menuitem', '动作项 role=menuitem');
  assert.equal(action[0].props['aria-disabled'], undefined, '动作项不是 disabled');
  assert.ok(textOf(action[0]).includes('打开命令中心'), '动作项文案');
  assert.ok(textOf(action[0]).includes('K'), '动作项展示快捷键');

  assert.ok(textOf(byTestId(tree, 'wb-header-help-note')[0]).includes('暂未提供'), '诚实说明冲突/自定义未提供');
  assert.equal(walk(tree).filter((node) => node.type === 'a').length, 0, '不渲染假文档/反馈链接');
  assert.ok(!walk(tree).some((node) => Object.prototype.hasOwnProperty.call(node.props || {}, 'href')), '无 href');
  assert.ok(
    !walk(tree).some((node) => Object.values(node.props || {}).some((value) => typeof value === 'string' && value.includes('http'))),
    '无 http URL',
  );
}

// ②-3 打开后焦点落在动作项；方向键/Home/End 在可操作项内移动。
{
  const tree = openHelp(propsWithPalette);
  const menu = byTestId(tree, 'wb-header-help-menu')[0];
  assert.equal(focused.at(-1)?.props?.['data-testid'], 'wb-header-help-open-palette', '打开后焦点交给第一个动作项');

  activeElement = menu;
  menu.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
  assert.equal(activeElement?.props?.['data-testid'], 'wb-header-help-open-palette', 'ArrowDown 落到动作项');
  menu.props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} });
  assert.equal(activeElement?.props?.['data-testid'], 'wb-header-help-open-palette', 'ArrowUp 在单项内环绕');
  menu.props.onKeyDown({ key: 'Home', preventDefault() {}, stopPropagation() {} });
  assert.equal(activeElement?.props?.['data-testid'], 'wb-header-help-open-palette', 'Home 落到首项');
  menu.props.onKeyDown({ key: 'End', preventDefault() {}, stopPropagation() {} });
  assert.equal(activeElement?.props?.['data-testid'], 'wb-header-help-open-palette', 'End 落到末项');
}

// ②-4 选中「打开命令中心」：调用现有能力、关闭菜单、焦点回触发钮。
{
  let tree = openHelp(propsWithPalette);
  const action = byTestId(tree, 'wb-header-help-open-palette')[0];
  const before = focused.length;
  action.props.onClick();
  assert.deepEqual(paletteCalls, ['open'], '动作项调用 onOpenPalette 一次');
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '选中后菜单关闭');
  assert.equal(focused.length, before + 1, '关闭时焦点归还触发钮');
  assert.equal(focused.at(-1)?.props?.['data-testid'], 'wb-header-help', '焦点目标是 wb-header-help');
}

// ②-5 Esc：菜单内与文档级两条路径都关闭并归还焦点。
{
  let tree = openHelp(propsWithPalette);
  let menu = byTestId(tree, 'wb-header-help-menu')[0];
  const before = focused.length;
  menu.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '菜单内 Esc 关闭');
  assert.equal(focused.length, before + 1, '菜单内 Esc 归还焦点');
  assert.equal(focused.at(-1)?.props?.['data-testid'], 'wb-header-help', '菜单内 Esc 焦点回触发钮');

  tree = openHelp(propsWithPalette);
  assert.equal(typeof listeners.keydown, 'function', '打开后注册文档级 keydown');
  const beforeDoc = focused.length;
  listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '文档级 Esc 关闭');
  assert.equal(focused.length, beforeDoc + 1, '文档级 Esc 归还焦点');
  assert.equal(focused.at(-1)?.props?.['data-testid'], 'wb-header-help', '文档级 Esc 焦点回触发钮');
  assert.equal(listeners.keydown, undefined, '关闭后移除文档级 keydown');
}

// ②-6 外点关闭；点菜单内部不关闭；Tab 关闭释放焦点。
{
  let tree = openHelp(propsWithPalette);
  assert.equal(typeof listeners.pointerdown, 'function', '打开后注册文档级 pointerdown');
  listeners.pointerdown({ target: new FakeNode() });
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '外部 pointerdown 关闭');

  tree = openHelp(propsWithPalette);
  const menu = byTestId(tree, 'wb-header-help-menu')[0];
  listeners.pointerdown({ target: menu });
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 1, '菜单内部 pointerdown 不关闭');

  const menuAgain = byTestId(tree, 'wb-header-help-menu')[0];
  menuAgain.props.onKeyDown({ key: 'Tab', preventDefault() {}, stopPropagation() {} });
  tree = renderHelp(propsWithPalette);
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, 'Tab 关闭菜单让焦点继续移动');
}

// ②-7 无 onOpenPalette：不渲染动作项，但快捷键清单与说明仍在；焦点落菜单容器。
{
  const tree = openHelp({});
  assert.equal(byTestId(tree, 'wb-header-help-open-palette').length, 0, '无能力时不渲染动作项');
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 1, '无动作项仍渲染快捷键菜单');
  assert.equal(byTestId(tree, 'wb-header-help-shortcut-palette').length, 1, '快捷键清单仍在');
  assert.equal(focused.at(-1)?.props?.['data-testid'], 'wb-header-help-menu', '无动作项时焦点落菜单容器');
  byTestId(tree, 'wb-header-help-menu')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  renderHelp({});
}

// ②-8 键盘打开帮助时关闭已打开的 More，避免两个顶栏浮层重叠。
{
  renderHelp({});
  let moreClicked = 0;
  const originalQuerySelector = doc.querySelector;
  const moreMenuNode = { props: { 'data-testid': 'wb-header-more-menu' } };
  const moreButtonNode = { click() { moreClicked += 1; } };
  doc.querySelector = (selector) => {
    if (selector.includes('wb-header-more-menu')) return moreMenuNode;
    if (selector.includes('wb-header-more')) return moreButtonNode;
    return null;
  };
  const closed = renderHelp({});
  byTestId(closed, 'wb-header-help')[0].props.onClick();
  assert.equal(moreClicked, 1, '打开帮助前关闭已打开的 More 菜单');
  const openedTree = renderHelp({});
  byTestId(openedTree, 'wb-header-help-menu')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  renderHelp({});
  doc.querySelector = originalQuerySelector;
}

// ── ③ WorkbenchHeader 接线：仅在 hasSession 显示 + 旧 More 四项不变 ───────
{
  slots = [];
  cursor = 0;
  for (const cleanup of cleanups) cleanup?.();
  cleanups = [];
  pendingEffects = [];

  const headerPaletteCalls = [];
  const chrome = { onOpenPalette: () => { headerPaletteCalls.push('open'); } };
  const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
    react,
    '../../ui': createUiStub(createElement),
    '../../components/shell/ShellChromeContext': {
      useShellChrome: () => chrome,
      ShellWindowButtons: () => null,
    },
    '../texts': { lt: T },
    './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: Help },
  }).default;

  const baseProps = {
    connectionText: '离线可用', connectionTone: 'local', connectionOpen: false,
    hasSession: true, busy: false, drawer: 'none', railId: 'rail', connectionId: 'conn',
    pendingApprovals: 0,
    session: {
      id: 'session-42', title: '整理工作区', status: 'idle', statusText: '空闲',
      stateText: null, relaunchable: false, workspaceName: 'demo', branch: 'main',
      workspaceRoot: '/tmp/demo',
    },
    onOpenPendingApprovals() {}, onToggleConnection() {}, onNewSession() {},
    onOpenConfig() {}, onToggleRail() {}, onToggleInspector() {},
  };

  const landing = runRender(Header, { ...baseProps, hasSession: false, session: null });
  assert.equal(walk(landing).filter((node) => node.type === 'WorkbenchHeaderHelpMenuButton').length, 0, '落地页不渲染帮助入口');

  let tree = runRender(Header, baseProps);
  const helpNode = walk(tree).find((node) => node.type === 'WorkbenchHeaderHelpMenuButton');
  assert.ok(helpNode, '会话态渲染帮助入口');
  assert.equal(typeof helpNode.props.onOpenPalette, 'function', '帮助入口接到 chrome.onOpenPalette');
  helpNode.props.onOpenPalette();
  assert.deepEqual(headerPaletteCalls, ['open'], '接线调用现有命令中心能力');
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '父层渲染不自动打开帮助菜单');

  const moreButton = byTestId(tree, 'wb-header-more');
  assert.equal(moreButton.length, 1, '旧 More 入口仍在');
  moreButton[0].props.onClick();
  tree = runRender(Header, baseProps);
  const moreMenu = byTestId(tree, 'wb-header-more-menu');
  assert.equal(moreMenu.length, 1, '旧 More 菜单仍可打开');
  assert.equal(moreMenu[0].props.role, 'menu', '旧 More 仍 role=menu');
  for (const id of [
    'wb-header-more-copy-session',
    'wb-header-more-copy-workspace',
    'wb-header-more-reveal',
    'wb-header-more-settings',
  ]) {
    assert.equal(byTestId(tree, id).length, 1, `旧 More 菜单项 ${id} 不受帮助入口影响`);
  }
  assert.equal(byTestId(tree, 'wb-header-help-menu').length, 0, '旧 More 菜单打开时帮助菜单仍关闭');
  listeners.keydown({ key: 'Escape', stopPropagation() {} });
  tree = runRender(Header, baseProps);
  assert.equal(byTestId(tree, 'wb-header-more-menu').length, 0, '旧 More 的 Esc 关闭语义保持');
}

// ── ④ 源码接线与边界 ─────────────────────────────────────────────────────
{
  const headerSrc = readFileSync(resolve(here, 'components', 'WorkbenchHeader.tsx'), 'utf8');
  assert.match(headerSrc, /import \{ WorkbenchHeaderHelpMenuButton \} from '\.\/header-help-menu'/);
  assert.ok(headerSrc.includes('<WorkbenchHeaderHelpMenuButton'), '顶栏渲染帮助入口');
  assert.ok(headerSrc.includes('onOpenPalette={chrome?.onOpenPalette}'), '帮助入口接 chrome.onOpenPalette');
  assert.match(headerSrc, /hasSession \? \(\s*<WorkbenchHeaderHelpMenuButton/, '仅 hasSession 时渲染');
  assert.ok(headerSrc.includes('{headerMoreMenu}'), '保留旧 More 菜单渲染');

  const helpSrc = readFileSync(resolve(here, 'components', 'header-help-menu.tsx'), 'utf8');
  assert.ok(helpSrc.includes('data-testid="wb-header-help"'), '源码含 wb-header-help');
  assert.ok(helpSrc.includes('data-testid="wb-header-help-menu"'), '源码含 wb-header-help-menu');
  assert.ok(helpSrc.includes('role="menu"'), '源码 role=menu');
  assert.ok(helpSrc.includes("event.key === 'Escape'"), '源码含 Esc 关闭');
  assert.ok(helpSrc.includes("'Y / N'"), '源码含审批 Y/N');
  assert.ok(helpSrc.includes("'Ctrl', '`'"), '源码含 Ctrl+`');
  assert.ok(helpSrc.includes("'palette'") && helpSrc.includes("'bottom-terminal'"), '源码含真实快捷键清单');
  assert.ok(!/https?:\/\//.test(helpSrc), '不编造文档/反馈 URL');
}

globalThis.window = savedWindow;
globalThis.document = savedDocument;
globalThis.Node = savedNode;
Object.defineProperty(globalThis, 'navigator', { value: savedNavigator, configurable: true });

console.log('header-help selftest ok');
