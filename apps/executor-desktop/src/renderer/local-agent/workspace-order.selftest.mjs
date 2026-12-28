/**
 * R15 工作区分组拖拽排序自检（无浏览器依赖）。
 * 覆盖：纯 helper（坏值/去重/缺失/新项/上移下移首尾/落点几何）、
 *       SessionRail / session-rail-list 源码接线（持久化键、testid、拖拽/键盘回调）、
 *       RailListBody 组件级回调（最小 React hooks 替身驱动，非真实 DOM/浏览器）、
 *       既有 rail testid 保留。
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
    throw new Error(`workspace-order selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── ① 纯 helper ────────────────────────────────────────────────────────────
const helper = loadTsModule(resolve(here, 'workspace-order.ts'));
const {
  WORKSPACE_ORDER_STORAGE_KEY, WORKSPACE_DRAG_MIME, WORKSPACE_ORDER_MAX_KEYS,
  normalizeWorkspaceKey, normalizeWorkspaceOrder, applyWorkspaceOrder,
  moveWorkspaceInOrder, moveWorkspaceByOffset, moveWorkspaceToEdge, workspaceDropPosition,
} = helper;

assert.equal(WORKSPACE_ORDER_STORAGE_KEY, 'acf-wb-workspace-order', '持久化键固定');
assert.equal(typeof WORKSPACE_DRAG_MIME, 'string');
assert.ok(WORKSPACE_DRAG_MIME && WORKSPACE_DRAG_MIME !== 'text/plain', '自有 MIME 与会话行 text/plain 隔离');
assert.equal(normalizeWorkspaceKey('  /w/a//  '), '/w/a', '去空白 + 尾随分隔符');
assert.equal(normalizeWorkspaceKey('C:\\w\\b\\'), 'C:\\w\\b', 'Windows 反斜杠同样归一');
assert.equal(normalizeWorkspaceKey(null), '', '非字符串归一为空');
assert.equal(normalizeWorkspaceKey('   '), '', '空白归一为空');

// 坏值 / 坏 JSON / 非数组 / 重复 / 非字符串项 安全回落。
for (const bad of [null, undefined, 42, true, {}, '', '   ', 'not json', '{"a":1}', '"str"', '[1,2]', 'null']) {
  assert.deepEqual(normalizeWorkspaceOrder(bad), [], `坏持久化值 ${JSON.stringify(bad)} → []`);
}
assert.deepEqual(normalizeWorkspaceOrder(['/w/a', '/w/a', '', '   ', 42, null, {}, '/w/b/']), ['/w/a', '/w/b'], '去重 + 过滤坏项 + 尾随分隔符归一');
assert.deepEqual(normalizeWorkspaceOrder('["/w/a","/w/a","/w/b/"]'), ['/w/a', '/w/b'], 'JSON 字符串输入按原样解析并去重');
assert.deepEqual(normalizeWorkspaceOrder(['  /w/a  ', '/w/a']), ['/w/a'], '归一后判重');
assert.deepEqual(normalizeWorkspaceOrder(Array.from({ length: 300 }, (_, i) => `/w/${i}`)).length, WORKSPACE_ORDER_MAX_KEYS, '超上限截断');

// applyWorkspaceOrder：只重排真实存在项，缺失/新项追加末尾，未知 key 忽略，不改入参。
const buckets = [
  { key: '/w/a', label: 'a' }, { key: '/w/b', label: 'b' }, { key: '/w/c', label: 'c' },
];
const snapshot = JSON.stringify(buckets);
assert.deepEqual(
  applyWorkspaceOrder(buckets, ['/w/c', '/w/a', '/w/b']).map((b) => b.key),
  ['/w/c', '/w/a', '/w/b'],
  '按 order 重排',
);
assert.deepEqual(
  applyWorkspaceOrder(buckets, ['/w/c']).map((b) => b.key),
  ['/w/c', '/w/a', '/w/b'],
  'order 未登记的分组按原相对顺序追加末尾',
);
assert.deepEqual(
  applyWorkspaceOrder(buckets, ['/w/missing', '/w/b']).map((b) => b.key),
  ['/w/b', '/w/a', '/w/c'],
  'order 中不存在的 root 被忽略',
);
assert.deepEqual(
  applyWorkspaceOrder(buckets, []).map((b) => b.key),
  ['/w/a', '/w/b', '/w/c'],
  '空 order 保持原顺序',
);
assert.deepEqual(
  applyWorkspaceOrder(buckets, ['/w/b', '/w/b', '/w/a']).map((b) => b.key),
  ['/w/b', '/w/a', '/w/c'],
  '重复 order 项不影响结果',
);
assert.deepEqual(
  applyWorkspaceOrder(buckets, ['/w/b', '/w/c']).map((b) => b.key),
  ['/w/b', '/w/c', '/w/a'],
  '缺失项（新工作区）追加末尾',
);
assert.deepEqual(
  applyWorkspaceOrder([{ key: '/w/a', n: 1 }, { key: '/w/a', n: 2 }], []).map((b) => b.n),
  [1],
  '重复 key 的项只保留第一项',
);
assert.equal(JSON.stringify(buckets), snapshot, 'applyWorkspaceOrder 不修改入参');
assert.deepEqual(applyWorkspaceOrder(null, ['/w/a']), [], '坏 items 安全返回 []');
assert.deepEqual(applyWorkspaceOrder(buckets, 'garbage').map((b) => b.key), ['/w/a', '/w/b', '/w/c'], '坏 order 回落原顺序');

// moveWorkspaceInOrder：上方/下方、首尾、越界、同项。
const base = ['/w/a', '/w/b', '/w/c'];
assert.deepEqual(moveWorkspaceInOrder(base, '/w/c', '/w/a', 'before'), ['/w/c', '/w/a', '/w/b'], '拖到目标上方');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/a', '/w/c', 'after'), ['/w/b', '/w/c', '/w/a'], '拖到目标下方');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/a', '/w/b', 'after'), ['/w/b', '/w/a', '/w/c'], '向后挪一位');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/c', '/w/b', 'before'), ['/w/a', '/w/c', '/w/b'], '向前挪一位');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/a', '/w/a', 'before'), base, '同项不移动');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/a', '/w/none', 'before'), base, '目标不存在原样返回');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/new', '/w/b', 'after'), ['/w/a', '/w/b', '/w/new', '/w/c'], '未登记的新项插到目标旁边');
assert.deepEqual(moveWorkspaceInOrder(base, '', '/w/a', 'before'), base, '空来源不移动');
assert.deepEqual(moveWorkspaceInOrder([], '/w/a', '/w/b', 'before'), [], '空表安全');
assert.deepEqual(moveWorkspaceInOrder(base, '/w/c', '/w/a'), ['/w/c', '/w/a', '/w/b'], '缺省落点为上方');

// moveWorkspaceByOffset：上移/下移/边界/坏入参。
assert.deepEqual(moveWorkspaceByOffset(base, '/w/b', -1), ['/w/b', '/w/a', '/w/c'], '上移一格');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/b', 1), ['/w/a', '/w/c', '/w/b'], '下移一格');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/a', -1), base, '首项上移是空操作');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/c', 1), base, '末项下移是空操作');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/none', 1), base, '未知 key 不移动');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/a', 0), base, '偏移 0 不动');
assert.deepEqual(moveWorkspaceByOffset(base, '/w/a', Number.NaN), base, 'NaN 偏移不动');
assert.deepEqual(moveWorkspaceByOffset(['/w/a', '/w/b'], '/w/a', 1), ['/w/b', '/w/a'], '两项表下移');

// moveWorkspaceToEdge：Home/End 到首尾。
assert.deepEqual(moveWorkspaceToEdge(base, '/w/c', 'start'), ['/w/c', '/w/a', '/w/b'], 'Home 到首');
assert.deepEqual(moveWorkspaceToEdge(base, '/w/a', 'end'), ['/w/b', '/w/c', '/w/a'], 'End 到尾');
assert.deepEqual(moveWorkspaceToEdge(base, '/w/a', 'start'), base, '已在首位是空操作');
assert.deepEqual(moveWorkspaceToEdge(base, '/w/c', 'end'), base, '已在末位是空操作');
assert.deepEqual(moveWorkspaceToEdge(base, '/w/none', 'end'), base, '未知 key 不移动');

// 落点几何：上半区 before、下半区 after、坏几何回落 before。
assert.equal(workspaceDropPosition(105, 100, 20), 'before', '上半区 → 上方');
assert.equal(workspaceDropPosition(119, 100, 20), 'after', '下半区 → 下方');
assert.equal(workspaceDropPosition(110, 100, 20), 'before', '中线归上方');
assert.equal(workspaceDropPosition(Number.NaN, 100, 20), 'before', 'NaN 回落 before');
assert.equal(workspaceDropPosition(105, 100, 0), 'before', '零高度回落 before');

// ── ② 源码接线断言 ─────────────────────────────────────────────────────────
const railSrc = readFileSync(resolve(here, 'components', 'SessionRail.tsx'), 'utf8');
const listSrc = readFileSync(resolve(here, 'components', 'session-rail-list.tsx'), 'utf8');
const helperSrc = readFileSync(resolve(here, 'workspace-order.ts'), 'utf8');
const aggregateSrc = readFileSync(resolve(here, 'local-agent.selftest.mjs'), 'utf8');
assert.ok(aggregateSrc.includes("await import('./workspace-order.selftest.mjs')"), '新 selftest 已接入 local-agent.selftest.mjs');

assert.ok(!/^\s*import\s/m.test(helperSrc), 'workspace-order.ts 零运行时 import');
assert.ok(railSrc.includes("from '../workspace-order'"), 'SessionRail 引用 workspace-order');
assert.ok(railSrc.includes('WORKSPACE_ORDER_STORAGE_KEY'), 'SessionRail 用共享持久化键');
assert.ok(railSrc.includes('normalizeWorkspaceOrder(readStored<unknown>(WORKSPACE_ORDER_STORAGE_KEY, []))'), '读取时归一坏值');
assert.match(railSrc, /writeStored\(WORKSPACE_ORDER_STORAGE_KEY,\s*(workspaceOrder|normalized)\)/, '写入持久化键');
assert.ok(railSrc.includes('workspaceOrder={workspaceOrder}'), 'SessionRail 传 workspaceOrder');
assert.ok(railSrc.includes('onWorkspaceOrderChange={changeWorkspaceOrder}'), 'SessionRail 传排序回调');
assert.ok(railSrc.includes('function changeWorkspaceOrder(next: string[]): void'), '有排序状态更新函数');
assert.ok(!railSrc.includes('reorderWorkspace'), '不新增工作区排序 IPC');

assert.ok(listSrc.includes("from '../workspace-order'"), 'session-rail-list 引用 workspace-order');
assert.ok(listSrc.includes('applyWorkspaceOrder('), '列表用 applyWorkspaceOrder 排序');
assert.ok(listSrc.includes('moveWorkspaceInOrder('), '列表用 moveWorkspaceInOrder 处理 drop');
assert.ok(listSrc.includes('moveWorkspaceByOffset('), '列表用 moveWorkspaceByOffset 处理键盘上下');
assert.ok(listSrc.includes('moveWorkspaceToEdge('), '列表用 moveWorkspaceToEdge 处理 Home/End');
assert.ok(listSrc.includes('WORKSPACE_DRAG_MIME'), '拖拽用自有 MIME');
assert.ok(listSrc.includes('data-testid="wb-workspace-drag"'), '分组头拖拽锚点 testid');
assert.ok(listSrc.includes('data-testid="wb-workspace-drop-indicator"'), 'drop 指示 testid');
assert.ok(listSrc.includes('data-drop-position="before"') && listSrc.includes('data-drop-position="after"'), '上下两向 drop 指示');
assert.ok(listSrc.includes('data-testid="wb-project-group"'), '保留既有分组 testid');
assert.ok(listSrc.includes('data-project-key={bucket.key}'), '保留既有 data-project-key');
assert.ok(listSrc.includes('data-workspace-root={bucket.key}'), '分组加 data-workspace-root');
assert.ok(listSrc.includes('draggable'), '分组头可拖拽');
assert.ok(listSrc.includes('onDragStart=') && listSrc.includes('onDragEnd=') && listSrc.includes('onDrop=') && listSrc.includes('onDragOver='), '拖拽回调齐全');
assert.ok(listSrc.includes("(event.ctrlKey || event.metaKey) && event.altKey"), 'Ctrl/Cmd+Alt 组合判定');
assert.ok(listSrc.includes("event.key === 'ArrowUp'") && listSrc.includes("event.key === 'ArrowDown'"), '上下方向键');
assert.ok(listSrc.includes("event.key === 'Home'") && listSrc.includes("event.key === 'End'"), 'Home/End 到首尾');
assert.ok(listSrc.includes('focusWorkspaceDrag('), '操作后焦点回到分组头');
assert.ok(listSrc.includes('data-testid="wb-workspace-menu-trigger"'), '保留工作区菜单 testid');
assert.ok(listSrc.includes('data-testid="wb-workspace-new-session"'), '保留工作区新会话 testid');
assert.ok(listSrc.includes('data-testid="wb-rail-timeline"'), '保留时间线 testid');
assert.ok(listSrc.includes('data-testid="wb-pinned-group"'), '保留置顶分组 testid');

// ── ③ 组件级：RailListBody 拖拽/键盘回调（最小 hooks 替身） ─────────────────
function createElement(type, props, ...children) {
  const kids = children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true);
  if (typeof type === 'function') return type({ ...(props || {}), children: kids });
  return { type, props: props || {}, children: kids };
}

function sameDeps(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((v, i) => Object.is(v, b[i]));
}

let slots = [];
let cursor = 0;
let pendingEffects = [];
let activeElement = null;
let focusLog = [];
let querySelectorLog = [];
let stubTree = null;

const ReactStub = {
  __esModule: true,
  createElement,
  Fragment: Symbol('workspace-order.Fragment'),
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
  },
  useRef(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = { current: init };
    return slots[i];
  },
  useMemo(fn) { cursor++; return fn(); },
  useCallback(fn) { cursor++; return fn; },
  useEffect(fn, deps) { pendingEffects.push({ index: cursor++, fn, deps }); },
};
ReactStub.default = ReactStub;

const originalDocument = globalThis.document;
globalThis.document = {
  get activeElement() { return activeElement; },
  querySelector(selector) {
    querySelectorLog.push(selector);
    const node = findDragNode(selector);
    if (node) {
      node.focus = () => { activeElement = node; focusLog.push(node); };
      return node;
    }
    return null;
  },
};

function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children ?? []) walk(child, out);
  return out;
}

function findDragNode(selector) {
  const match = selector.match(/data-workspace-root="([^"]*)"/);
  if (!match) return null;
  return walk(stubTree).find((n) => n.props?.['data-testid'] === 'wb-workspace-drag'
    && n.props?.['data-workspace-root'] === match[1]) ?? null;
}

const railParts = loadTsModule(resolve(here, 'components', 'session-rail-parts.tsx'), {
  react: ReactStub,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
});

const railListModule = loadTsModule(resolve(here, 'components', 'session-rail-list.tsx'), {
  react: ReactStub,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../texts': { lt: (key) => key },
  './session-rail-parts': railParts,
  '../workspace-order': helper,
});
const RailListBody = railListModule.RailListBody;

function flushEffects() {
  const list = pendingEffects.splice(0);
  for (const { index, fn, deps } of list) {
    const prev = slots[index];
    if (prev && typeof prev === 'object' && Array.isArray(prev.deps) && sameDeps(prev.deps, deps)) continue;
    const cleanup = fn();
    slots[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
  }
}

function render(props) {
  cursor = 0;
  pendingEffects = [];
  const tree = RailListBody(props);
  stubTree = tree;
  flushEffects();
  return tree;
}

function resetHarness() {
  slots = [];
  cursor = 0;
  pendingEffects = [];
  activeElement = null;
  focusLog = [];
  querySelectorLog = [];
  stubTree = null;
}

function makeDataTransfer(initial = {}) {
  const store = { ...initial };
  return {
    get types() { return Object.keys(store); },
    getData: (type) => store[type] ?? '',
    setData: (type, value) => { store[type] = String(value); },
    effectAllowed: 'unrestricted',
    dropEffect: 'none',
  };
}

function makeEvent(extra = {}) {
  const record = { prevented: 0, stopped: 0 };
  return {
    record,
    preventDefault() { record.prevented += 1; },
    stopPropagation() { record.stopped += 1; },
    ...extra,
  };
}

function makeSessions() {
  return [
    { id: 's-a1', title: 'A1', workspaceRoot: '/w/a', status: 'idle', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 's-b1', title: 'B1', workspaceRoot: '/w/b', status: 'idle', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 's-c1', title: 'C1', workspaceRoot: '/w/c', status: 'idle', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  ];
}

function makeProps(overrides = {}) {
  return {
    pinned: [],
    rest: makeSessions(),
    workspaceRoots: ['/w/a', '/w/b', '/w/c'],
    workspaceNames: {},
    hiddenWorkspaces: [],
    listMode: 'project',
    sort: 'updated',
    view: 'all',
    groups: [],
    activeGroupId: null,
    expanded: {},
    labels: { active: 'active', recent: 'recent', pinned: 'pinned', top: 'top', showMore: (n) => `more ${n}`, collapse: 'collapse', count: (n) => `${n}` },
    renderRow: (item) => createElement('li', { 'data-session-id': item.id }, item.title),
    onToggleGroup() {}, onToggleExpand() {}, onSelectGroup() {}, onCreateGroup() {},
    onRenameGroup() {}, onRecolorGroup() {}, onDeleteGroup() {},
    canGroup: false, archived: [], archiveSelected: new Set(), busy: false,
    onToggleArchive() {}, onRestore() {}, onDeleteArchiveSelected() {},
    emptyNode: null,
    ...overrides,
  };
}

function groupKeys(tree) {
  return walk(tree)
    .filter((n) => n.props?.['data-testid'] === 'wb-project-group')
    .map((n) => n.props['data-workspace-root']);
}

function dragNode(tree, root) {
  return walk(tree).find((n) => n.props?.['data-testid'] === 'wb-workspace-drag'
    && n.props?.['data-workspace-root'] === root);
}

function headerNode(tree, root) {
  const section = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-project-group'
    && n.props?.['data-workspace-root'] === root);
  return walk(section).find((n) => typeof n.props?.className === 'string' && n.props.className.includes('group/proj'));
}

// 初始渲染：既有 testid 保留，分组按 workspaceOrder 排序，带 data-workspace-root。
resetHarness();
let tree = render(makeProps({ workspaceOrder: ['/w/c', '/w/a', '/w/b'] }));
assert.deepEqual(groupKeys(tree), ['/w/c', '/w/a', '/w/b'], '按 workspaceOrder 渲染分组顺序');
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-project-group').length, 3, '三个分组都渲染');
assert.equal(dragNode(tree, '/w/a').props.draggable, true, '分组头 draggable');
assert.ok(String(dragNode(tree, '/w/a').props.className).includes('cursor-grab'), '分组头有抓手光标');
assert.ok(walk(tree).some((n) => n.props?.['data-testid'] === 'wb-workspace-menu-trigger'), '工作区菜单仍在');
assert.ok(walk(tree).some((n) => n.props?.['data-testid'] === 'wb-workspace-new-session'), '工作区新会话按钮仍在');
assert.equal(walk(tree).filter((n) => n.props?.['data-session-id']).length, 3, '分组内会话行不变');
for (const [root, id] of [['/w/a', 's-a1'], ['/w/b', 's-b1'], ['/w/c', 's-c1']]) {
  const section = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-project-group'
    && n.props['data-workspace-root'] === root);
  assert.deepEqual(
    walk(section).filter((n) => n.props?.['data-session-id']).map((n) => n.props['data-session-id']),
    [id],
    `工作区 ${root} 的会话行仍归在该分组内`,
  );
}
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 0, '未拖拽时无 drop 指示');

// 同名目录仅展示一个排重片段；不同盘符但父目录相同用不随排序变化的序号。
resetHarness();
const roots = ['/home/secret/alpha/repo', '/home/secret/beta/repo', 'C:\\dev\\db', 'D:\\dev\\db', '/local/other'];
const hints = (order) => {
  const grouped = render(makeProps({ workspaceRoots: roots, workspaceOrder: order, rest: [] }));
  return roots.map(root => walk(dragNode(grouped, root)).find(node => node.props?.['data-testid'] === 'wb-workspace-hint')?.children[0]);
};
assert.deepEqual(hints(roots), ['alpha', 'beta', '#1', '#2', undefined]);
assert.deepEqual(hints([...roots].reverse()), ['alpha', 'beta', '#1', '#2', undefined]);
const visibleTabStops = [];
render(makeProps({ rovingId: 's-a1', expanded: { 'collapsed:/w/a': true }, renderRow(item, tabStop) {
  if (item.id === tabStop) visibleTabStops.push(item.id);
  return createElement('li', { 'data-session-id': item.id }, item.title);
} }));
assert.deepEqual(visibleTabStops, ['s-b1'], '当前会话所在分组折叠时，首个可见会话接管 Tab 入口');

// 坏 order 值：回落原顺序。
resetHarness();
tree = render(makeProps({ workspaceOrder: 'not-an-array' }));
assert.deepEqual(groupKeys(tree), ['/w/a', '/w/b', '/w/c'], '坏 workspaceOrder 回落原顺序');

// 隐藏工作区仍按 order 过滤，不显示但保留顺序表位置。
resetHarness();
tree = render(makeProps({ workspaceOrder: ['/w/c', '/w/a', '/w/b'], hiddenWorkspaces: ['/w/a'] }));
assert.deepEqual(groupKeys(tree), ['/w/c', '/w/b'], '隐藏工作区不渲染');

// 拖拽：dragstart 写入自有 MIME；dragover 在上/下半区给出可见指示；drop 提交新顺序。
resetHarness();
let orderChanges = [];
const dragProps = makeProps({
  workspaceOrder: ['/w/a', '/w/b', '/w/c'],
  onWorkspaceOrderChange: (next) => orderChanges.push(next),
});
tree = render(dragProps);
const transfer = makeDataTransfer();
const sourceNode = dragNode(tree, '/w/a');
sourceNode.props.onDragStart(makeEvent({ dataTransfer: transfer }));
assert.equal(transfer.getData(WORKSPACE_DRAG_MIME), '/w/a', 'dragstart 写入自有 MIME 数据');
assert.equal(transfer.effectAllowed, 'move', 'dragstart effectAllowed=move');
tree = render(dragProps);

// 拖到 /w/c 的上半区 → before
let target = headerNode(tree, '/w/c');
let overEvent = makeEvent({
  dataTransfer: transfer,
  clientY: 205,
  currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 24 }), contains: () => false },
});
target.props.onDragOver(overEvent);
assert.equal(overEvent.record.prevented, 1, '合法拖拽 dragover 调用 preventDefault');
tree = render(dragProps);
let indicators = walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator');
assert.equal(indicators.length, 1, 'dragover 后出现 drop 指示');
assert.equal(indicators[0].props['data-drop-position'], 'before', '上半区 → 上方指示');

// 移到 /w/c 下半区 → after
target = headerNode(tree, '/w/c');
overEvent = makeEvent({
  dataTransfer: transfer,
  clientY: 225,
  currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 24 }), contains: () => false },
});
target.props.onDragOver(overEvent);
tree = render(dragProps);
indicators = walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator');
assert.equal(indicators[0].props['data-drop-position'], 'after', '下半区 → 下方指示');

// drop 到 /w/c 下方 → 顺序 ['/w/b','/w/c','/w/a']
target = headerNode(tree, '/w/c');
const dropEvent = makeEvent({
  dataTransfer: transfer,
  clientY: 225,
  currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 24 }), contains: () => false },
});
target.props.onDrop(dropEvent);
assert.equal(dropEvent.record.prevented, 1, 'drop 调用 preventDefault');
assert.deepEqual(orderChanges.at(-1), ['/w/b', '/w/c', '/w/a'], 'drop 到目标下方提交新顺序');
tree = render(dragProps);
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 0, 'drop 后指示消失');

// drop 到 /w/b 上方 → ['/w/a','/w/c','/w/b']
orderChanges = [];
transfer.setData(WORKSPACE_DRAG_MIME, '/w/c');
tree = render(dragProps);
target = headerNode(tree, '/w/b');
target.props.onDrop(makeEvent({
  dataTransfer: transfer,
  clientY: 105,
  currentTarget: { getBoundingClientRect: () => ({ top: 100, height: 24 }), contains: () => false },
}));
assert.deepEqual(orderChanges.at(-1), ['/w/a', '/w/c', '/w/b'], 'drop 到目标上方提交新顺序');

// 拖到自己身上：不产生顺序变更，也不出指示。
orderChanges = [];
tree = render(dragProps);
const selfTransfer = makeDataTransfer();
dragNode(tree, '/w/a').props.onDragStart(makeEvent({ dataTransfer: selfTransfer }));
tree = render(dragProps);
target = headerNode(tree, '/w/a');
target.props.onDragOver(makeEvent({
  dataTransfer: selfTransfer,
  clientY: 205,
  currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 24 }), contains: () => false },
}));
tree = render(dragProps);
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 0, '拖到自己身上不出指示');
target = headerNode(tree, '/w/a');
target.props.onDrop(makeEvent({
  dataTransfer: selfTransfer,
  clientY: 205,
  currentTarget: { getBoundingClientRect: () => ({ top: 200, height: 24 }), contains: () => false },
}));
assert.equal(orderChanges.length, 0, '拖到自己身上不提交');
dragNode(tree, '/w/a').props.onDragEnd(makeEvent());
tree = render(dragProps);

// 会话行拖拽的 text/plain 不触发工作区分组 dragover。
tree = render(dragProps);
target = headerNode(tree, '/w/b');
const foreignOver = makeEvent({
  dataTransfer: makeDataTransfer({ 'text/plain': 's-a1' }),
  clientY: 105,
  currentTarget: { getBoundingClientRect: () => ({ top: 100, height: 24 }), contains: () => false },
});
target.props.onDragOver(foreignOver);
assert.equal(foreignOver.record.prevented, 0, '非工作区 MIME 的拖拽不被分组头接管');
tree = render(dragProps);
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 0, '会话行拖拽不产生工作区指示');

// dragend 清理状态。
tree = render(dragProps);
const dragEndTransfer = makeDataTransfer();
dragNode(tree, '/w/a').props.onDragStart(makeEvent({ dataTransfer: dragEndTransfer }));
tree = render(dragProps);
target = headerNode(tree, '/w/b');
target.props.onDragOver(makeEvent({
  dataTransfer: dragEndTransfer,
  clientY: 105,
  currentTarget: { getBoundingClientRect: () => ({ top: 100, height: 24 }), contains: () => false },
}));
tree = render(dragProps);
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 1, 'dragend 前指示仍在');
dragNode(tree, '/w/a').props.onDragEnd(makeEvent());
tree = render(dragProps);
assert.equal(walk(tree).filter((n) => n.props?.['data-testid'] === 'wb-workspace-drop-indicator').length, 0, 'dragend 清理 drop 指示');

// 键盘：Ctrl/Cmd+Alt+↑/↓ 上移下移，Home/End 到首尾，焦点回到同一分组头。
function keyEvent(key, mods = {}) {
  return makeEvent({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
}
orderChanges = [];
focusLog = [];
querySelectorLog = [];
let currentOrder = ['/w/a', '/w/b', '/w/c'];
const controlledProps = () => ({
  workspaceOrder: currentOrder,
  onWorkspaceOrderChange: (next) => { orderChanges.push(next); currentOrder = next; },
});
tree = render(makeProps(controlledProps()));
let keyDown = keyEvent('ArrowDown', { ctrlKey: true, altKey: true });
dragNode(tree, '/w/a').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 1, 'Ctrl+Alt+↓ 被接管');
assert.deepEqual(orderChanges.at(-1), ['/w/b', '/w/a', '/w/c'], 'Ctrl+Alt+↓ 下移一格');
assert.equal(focusLog.length, 1, '操作后调用 focus');
assert.equal(focusLog[0].props['data-workspace-root'], '/w/a', '焦点留在被移动的分组头');
assert.ok(querySelectorLog.at(-1).includes('wb-workspace-drag'), '按 testid 定位分组头');
assert.ok(querySelectorLog.at(-1).includes('data-workspace-root="/w/a"'), '按 workspace root 定位同一个分组头');
tree = render(makeProps(controlledProps()));
assert.deepEqual(groupKeys(tree), ['/w/b', '/w/a', '/w/c'], '受控父级更新后分组顺序反映新 order');

orderChanges = [];
focusLog = [];
keyDown = keyEvent('ArrowUp', { metaKey: true, altKey: true });
dragNode(tree, '/w/c').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 1, 'Cmd+Alt+↑ 被接管');
assert.deepEqual(orderChanges.at(-1), ['/w/b', '/w/c', '/w/a'], 'Cmd+Alt+↑ 上移一格');
assert.equal(focusLog[0].props['data-workspace-root'], '/w/c', '上移后焦点留在该分组头');
tree = render(makeProps(controlledProps()));
assert.deepEqual(groupKeys(tree), ['/w/b', '/w/c', '/w/a'], '上移后分组顺序更新');

orderChanges = [];
focusLog = [];
keyDown = keyEvent('Home');
dragNode(tree, '/w/c').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 1, 'Home 被接管');
assert.deepEqual(orderChanges.at(-1), ['/w/c', '/w/b', '/w/a'], 'Home 到首');
assert.equal(focusLog[0].props['data-workspace-root'], '/w/c', 'Home 后焦点留在该分组头');
tree = render(makeProps(controlledProps()));
assert.deepEqual(groupKeys(tree), ['/w/c', '/w/b', '/w/a'], 'Home 后分组顺序更新');

orderChanges = [];
focusLog = [];
keyDown = keyEvent('End');
dragNode(tree, '/w/c').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 1, 'End 被接管');
assert.deepEqual(orderChanges.at(-1), ['/w/b', '/w/a', '/w/c'], 'End 到尾');
assert.equal(focusLog[0].props['data-workspace-root'], '/w/c', 'End 后焦点留在该分组头');
tree = render(makeProps(controlledProps()));
assert.deepEqual(groupKeys(tree), ['/w/b', '/w/a', '/w/c'], 'End 后分组顺序更新');

// 边界：已在首/尾再移不产生变更。
orderChanges = [];
tree = render(makeProps(controlledProps()));
keyDown = keyEvent('ArrowUp', { ctrlKey: true, altKey: true });
dragNode(tree, '/w/b').props.onKeyDown(keyDown);
assert.equal(orderChanges.length, 0, '首项上移不提交');
keyDown = keyEvent('Home');
dragNode(tree, '/w/b').props.onKeyDown(keyDown);
assert.equal(orderChanges.length, 0, '首项 Home 不提交');

// 无修饰键的 ↑/↓（会话行 roving 键位）不被分组头接管。
orderChanges = [];
currentOrder = ['/w/a', '/w/b', '/w/c'];
tree = render(makeProps(controlledProps()));
keyDown = keyEvent('ArrowDown');
dragNode(tree, '/w/a').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 0, '裸 ArrowDown 不拦截（让给会话行导航）');
assert.equal(orderChanges.length, 0, '裸 ArrowDown 不移动分组');
keyDown = keyEvent('ArrowUp', { altKey: true });
dragNode(tree, '/w/a').props.onKeyDown(keyDown);
assert.equal(orderChanges.length, 0, '仅 Alt 不移动分组');
keyDown = keyEvent('ArrowUp', { ctrlKey: true });
dragNode(tree, '/w/a').props.onKeyDown(keyDown);
assert.equal(orderChanges.length, 0, '仅 Ctrl 不移动分组');
keyDown = keyEvent('Enter');
dragNode(tree, '/w/a').props.onKeyDown(keyDown);
assert.equal(keyDown.record.prevented, 0, 'Enter 不拦截（保留点击折叠/展开）');

// 新工作区（order 里没有）追加末尾，但拖拽时用当前可见完整顺序写回。
resetHarness();
orderChanges = [];
const freshProps = makeProps({
  workspaceRoots: ['/w/a', '/w/b', '/w/c', '/w/new'],
  workspaceOrder: ['/w/c', '/w/a', '/w/b'],
  onWorkspaceOrderChange: (next) => orderChanges.push(next),
});
tree = render(freshProps);
assert.deepEqual(groupKeys(tree), ['/w/c', '/w/a', '/w/b', '/w/new'], '新工作区追加末尾');
keyDown = keyEvent('ArrowUp', { ctrlKey: true, altKey: true });
dragNode(tree, '/w/new').props.onKeyDown(keyDown);
assert.deepEqual(orderChanges.at(-1), ['/w/c', '/w/a', '/w/new', '/w/b'], '新工作区参与排序后整表写回');

// 既有折叠/分页行为不变：折叠时不渲染子行，展开后才渲染。
resetHarness();
tree = render(makeProps({ expanded: { 'collapsed:/w/a': true } }));
const sectionA = walk(tree).find((n) => n.props?.['data-testid'] === 'wb-project-group' && n.props['data-workspace-root'] === '/w/a');
assert.equal(walk(sectionA).filter((n) => n.props?.['data-session-id']).length, 0, '折叠后不渲染该组会话行');
assert.equal(walk(tree).filter((n) => n.props?.['data-session-id']).length, 2, '其他组会话行不受影响');

// 超过 5 条只显示前 5 条（首屏 5 条不变）。
resetHarness();
const many = Array.from({ length: 7 }, (_, i) => ({
  id: `s-${i}`, title: `T${i}`, workspaceRoot: '/w/a', status: 'idle',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}));
tree = render(makeProps({ rest: many, workspaceRoots: ['/w/a'] }));
assert.equal(walk(tree).filter((n) => n.props?.['data-session-id']).length, 5, '首屏只渲染 5 条');
assert.ok(walk(tree).some((n) => typeof n.children?.includes === 'function' && n.children.includes('more 2')), '显示 showMore(2)');

// ── ④ 持久化坏值（localStorage 原样字符串） ──────────────────────────────────
const storage = new Map();
storage.set(WORKSPACE_ORDER_STORAGE_KEY, '{bad json');
const rawBad = storage.get(WORKSPACE_ORDER_STORAGE_KEY);
assert.deepEqual(normalizeWorkspaceOrder(rawBad), [], 'localStorage 坏 JSON → []');
storage.set(WORKSPACE_ORDER_STORAGE_KEY, JSON.stringify(['/w/c', '/w/c', 42, '/w/a/']));
assert.deepEqual(normalizeWorkspaceOrder(storage.get(WORKSPACE_ORDER_STORAGE_KEY)), ['/w/c', '/w/a'], 'localStorage 重复/坏项被清洗');
storage.set(WORKSPACE_ORDER_STORAGE_KEY, JSON.stringify(['/w/c', '/w/a', '/w/b']));
const persisted = normalizeWorkspaceOrder(storage.get(WORKSPACE_ORDER_STORAGE_KEY));
assert.deepEqual(
  applyWorkspaceOrder(makeProps().rest.length ? [
    { key: '/w/a' }, { key: '/w/b' }, { key: '/w/c' },
  ] : [], persisted).map((b) => b.key),
  ['/w/c', '/w/a', '/w/b'],
  '刷新/重挂载后按持久化 order 恢复',
);

globalThis.document = originalDocument;

console.log('✔ workspace-order selftest: 全部通过');
