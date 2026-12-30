/** 会话栏交互：真实组件 + 内存 hooks/焦点替身，不连接 Electron。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const slots = [];
let cursor = 0;
const react = {
  createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((child) => child != null && typeof child !== 'boolean');
    return typeof type === 'function' ? type({ ...props, children: kids }) : { type, props: props ?? {}, children: kids };
  },
  memo: (fn) => fn, useMemo: (fn) => fn(), useEffect() {},
  useRef(value) { return slots[cursor++] ??= { current: value }; },
  useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  },
};
const stub = () => null;
const textKey = (key) => key;
const deps = {
  react, '../../ui': createUiStub(react.createElement), 'lucide-react': createLucideStub(react.createElement),
  '../texts': { lt: textKey }, '../texts-session': { tSession: textKey }, './shared': { t: textKey },
  '../../components/shell/ShellChromeContext': { useShellChrome: stub },
  '../../components/shell/ModeSwitch': stub, '../../components/shell/employee-attention': { useEmployeeAttentionBadge: stub },
  '../../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
  './ExecutorMetrics': stub, '../../assets/acf-fox.png': '', './session-rail-shell': {},
  '../i18n': { resolveRendererLocale: () => 'zh' }, '../view-model': {}, './rail-bridge': { hasRailMethod: () => false },
};
function load(file) {
  const source = readFileSync(new URL(`./components/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, (id) => {
    assert.ok(id in deps, `缺少依赖 ${id}`);
    return deps[id];
  });
  deps[file.replace(/\.tsx?$/, '')] = exports;
  return exports;
}
for (const file of ['../workspace-order.ts', '../error-copy.ts', '../rail-status-texts.ts', './rail-organization.ts',
  './rail-extra.tsx', './session-rail-parts.tsx', './session-rail-ordering.ts', './session-row.tsx', './session-rail-list.tsx']) load(file);
const Rail = load('./SessionRail.tsx').default;
await new Promise((done) => setImmediate(done)); // 让真实懒加载的未读入口与文案就位。

const frames = [];
const effects = [];
const oldWindow = globalThis.window;
const common = { workspaceRoot: '/work/a', status: 'failed', updatedAt: '2026-01-01T00:00:00Z', title: '修正导出' };
const matches = [
  { ...common, id: 'one', title: '修正 API 导出' },
  { ...common, id: 'two', goal: '这里有很长的执行目标，请处理 api 超时' },
  { ...common, id: 'hidden', workspaceRoot: '/work/hidden/' },
];
const props = {
  sessions: matches, selectedId: null, query: '', statusFilter: 'all', deletedCount: 1, showDeleted: false,
  workspaceRoots: ['/work/empty', '/work/a', '/work/hidden'], drawerOpen: true,
  onQueryChange(value) { props.query = value; }, onStatusFilterChange(value) { props.statusFilter = value; },
  onToggleShowDeleted() { effects.push('toggle'); props.showDeleted = !props.showDeleted; },
  onSelect(id) { effects.push(`select:${id}`); }, onRestore(id) { effects.push(`restore:${id}`); },
  onClose() { effects.push('close'); }, onRemove() { effects.push('remove'); },
};
function walk(node) { return node?.children ? [node, ...node.children.flatMap(walk)] : []; }
function text(node) { return node?.children ? node.children.map(text).join('') : String(node); }
let nodes;
const byId = (id) => nodes.find((node) => node.props['data-testid'] === id);
function render() {
  cursor = 0;
  nodes = walk(Rail(props));
  for (const node of nodes) {
    if (node.props.ref && typeof node.props.ref === 'object') {
      node.props.ref.current = { focus: () => effects.push(node.props['data-testid']) };
    }
  }
  for (const frame of frames.splice(0)) frame();
}
function click(id) { byId(id).props.onClick(); render(); }
function escape(target, composing = false) {
  const event = {
    key: 'Escape', nativeEvent: { isComposing: composing },
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
  };
  target.props.onKeyDown(event);
  assert.equal(Boolean(event.stopped && event.defaultPrevented), !composing);
  render();
}

try {
  globalThis.window = {
    requestAnimationFrame: (fn) => frames.push(fn),
    localStorage: { getItem: (key) => key === 'acf-wb-workspace-hidden-v1' ? '["/work/hidden"]' : null },
  };
  render();
  assert.equal(nodes.filter((n) => n.props['data-testid'] === 'wb-project-group').length, 2);
  click('wb-workspace-search');
  assert.equal(byId('wb-rail-scope'), undefined, '打开空搜索框不应显示筛选摘要');
  byId('wb-search').props.onChange({ target: { value: ' Api ' } });
  render();
  assert.match(text(byId('wb-rail-scope')), /2 个会话/);
  assert.equal(nodes.filter((n) => n.props['data-testid'] === 'wb-project-group').length, 1);
  assert.deepEqual(nodes.filter((n) => n.type === 'mark').map(text), ['API', 'api']);
  assert.match(text(byId('wb-session-goal-match')), /^….*api/);
  click('wb-workspace-filter');
  const group = walk(byId('wb-status-filter')).filter((n) => n.type === 'button');
  const focused = [];
  const parentElement = { querySelectorAll: () => group.map((_, i) => ({ focus: () => focused.push(i) })) };
  for (const key of ['ArrowDown', 'ArrowUp']) group[0].props.onKeyDown({ key, currentTarget: { parentElement }, preventDefault() {} });
  assert.deepEqual(focused, [1, 3]);
  click('wb-status-filter-failed');
  assert.notEqual(byId('wb-status-filter-unread').props.tabIndex, -1);
  click('wb-status-filter-unread');
  const filterArea = nodes.find((node) => node.children.includes(byId('wb-filter-panel')));
  escape(filterArea);
  assert.equal(byId('wb-filter-panel').props.hidden, true);
  assert.match(text(byId('wb-rail-scope')), /“Api” · localWb4\.rail\.filter\.failed · 按未读0 个会话/);
  assert.equal(byId('wb-rail-empty-new'), undefined);
  assert.equal(byId('wb-rail-drawer-clear'), undefined);
  click('wb-rail-reset-scope');
  assert.equal(props.statusFilter, 'failed');
  assert.equal(props.query, ' Api ');
  assert.match(text(byId('wb-rail-scope')), /2 个会话/);
  props.sessions = []; // 控制器已过滤掉所有标题和目标。
  render();
  assert.equal(byId('wb-rail-reset-scope'), undefined);
  assert.equal(byId('wb-empty-clear-filter'), undefined);
  assert.match(text(byId('wb-rail-drawer-empty')), /noMatchTitle/);
  assert.equal(byId('wb-rail-drawer-clear').type, 'button');
  props.drawerOpen = false;
  render();
  assert.equal(byId('wb-rail-drawer-empty'), undefined);
  assert.equal(byId('wb-rail-drawer-clear'), undefined);
  props.drawerOpen = true;
  render();
  click('wb-rail-drawer-clear');
  assert.equal(props.query, '');
  assert.equal(props.statusFilter, 'all');
  assert.equal(byId('wb-rail-drawer-clear'), undefined);
  assert.equal(effects.pop(), 'wb-search');
  props.sessions = matches;
  byId('wb-search').props.onChange({ target: { value: ' Api ' } });
  render();
  escape(byId('wb-search-overlay'), true);
  assert.equal(props.query, ' Api ');
  escape(byId('wb-search-overlay'));
  assert.equal(props.query, '');
  assert.deepEqual(effects, ['wb-workspace-filter', 'wb-search', 'wb-workspace-search']);
  click('wb-workspace-filter');
  click('wb-rail-deleted-entry');
  props.sessions = [{ ...common, id: 'trash', deletedAt: common.updatedAt }];
  render();
  assert.match(text(byId('wb-rail-scope')), /showDeleted/);
  assert.equal(byId('wb-rail-deleted-entry'), undefined);
  const restore = nodes.find((n) => n.type === 'button' && text(n).includes('localWb3.session.restore'));
  restore.props.onClick({ currentTarget: { closest: stub } });
  assert.deepEqual(effects.slice(3), ['wb-workspace-filter', 'toggle', 'restore:trash']);
  console.log('rail-ux: 组合筛选、工作区范围、命中、局部重置、键盘还焦、删除恢复通过（内存替身）');
} finally {
  if (oldWindow === undefined) delete globalThis.window;
  else globalThis.window = oldWindow;
}
