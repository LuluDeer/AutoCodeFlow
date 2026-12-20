/**
 * S6 右侧工作区完整视图 + 动态多标签自检。
 * 覆盖 owner 隔离、稳定 sourceKey 复用、关闭/重开、完整视图快照与双语入口；
 * 验收级别：纯函数 + 内存 React 替身，不证明真机布局。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require(resolve(here, '../../../../node_modules/typescript'));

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
    throw new Error(`full-view.selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const S = loadTsModule(resolve(here, '..', 'state', 'workbenchSidePane.ts'));
const map = new Map();
const storage = {
  getItem: (key) => (map.has(key) ? map.get(key) : null),
  setItem: (key, value) => map.set(key, String(value)),
};
const ownerA = { sessionId: 's1', workspaceRoot: '/w1' };
const ownerB = { sessionId: 's1', workspaceRoot: '/w2' };
const keyA = S.sidePaneOwnerKey(ownerA);
const keyB = S.sidePaneOwnerKey(ownerB);
assert.notEqual(keyA, keyB, '同一 session、不同 workspaceRoot 必须隔离');
assert.equal(S.sidePaneOwnerKey(null), S.sidePaneOwnerKey({ sessionId: '', workspaceRoot: '' }), '空 owner 稳定');

let state = S.createSidePaneTabState('overview', 0);
assert.deepEqual(state.open.map((entry) => entry.tab), S.SIDE_PANE_TAB_ORDER, '默认 6 个 tab 共存且顺序固定');
assert.deepEqual(
  S.SIDE_PANE_TAB_ORDER,
  ['overview', 'execution', 'files', 'artifacts', 'approvals', 'subagents'],
  '第六个 subagents tab 位于 approvals 之后',
);

// F4：纯重排边界。source 插到 target 之前；坏值/同源/目标不存在返回原 state，且不改入参。
{
  const reorderBase = S.createSidePaneTabState('overview', 7);
  const before = JSON.stringify(reorderBase);
  const source = S.tabSourceKey('overview');
  const target = S.tabSourceKey('artifacts');
  const moved = S.reorderSidePaneTab(reorderBase, source, target);
  assert.deepEqual(
    moved.open.map((entry) => entry.tab),
    ['execution', 'files', 'overview', 'artifacts', 'approvals', 'subagents'],
    '重排把 source 插到 target 之前',
  );
  assert.equal(moved.activeSourceKey, reorderBase.activeSourceKey, '重排不改 activeSourceKey');
  assert.equal(moved.recentlyClosed, reorderBase.recentlyClosed, '重排不改 recentlyClosed');
  assert.notEqual(moved.open, reorderBase.open, '重排返回新 open 数组');
  assert.equal(JSON.stringify(reorderBase), before, '重排不修改入参');
  assert.equal(S.reorderSidePaneTab(reorderBase, source, source), reorderBase, '同源返回原 state');
  assert.equal(S.reorderSidePaneTab(reorderBase, source, 'tab:missing'), reorderBase, '目标不存在返回原 state');
  assert.equal(S.reorderSidePaneTab(reorderBase, 'tab:missing', target), reorderBase, '源不存在返回原 state');
  assert.equal(S.reorderSidePaneTab(reorderBase, '', target), reorderBase, '空 source 返回原 state');
  assert.equal(S.reorderSidePaneTab(reorderBase, source, undefined), reorderBase, '坏 target 返回原 state');
  const restored = S.reorderSidePaneTab(moved, source, S.tabSourceKey('execution'));
  assert.deepEqual(restored.open.map((entry) => entry.tab), S.SIDE_PANE_TAB_ORDER, '反向重排恢复默认顺序');
}

state = S.closeSidePaneTab(state, S.tabSourceKey('files'));
assert.equal(state.open.length, 5, '关闭后从 tab 栏移除');
assert.equal(state.recentlyClosed[0].tab, 'files', '关闭进入最近关闭栈');
state = S.reopenLastSidePaneTab(state);
assert.equal(state.open.length, 6, '重开恢复 tab');
assert.equal(state.activeSourceKey, S.tabSourceKey('files'), '重开激活该 tab');
state = S.ensureSidePaneTab(state, S.tabSourceKey('files'), 'files', 3);
assert.equal(state.open.length, 6, 'stable sourceKey 复用，绝不重复挂载');
// R17：旧持久化里的未知 tab（含近似名）一律过滤，且不得成为 active。
{
  const legacy = {
    requestId: 11,
    open: [
      { sourceKey: 'tab:overview', tab: 'overview' },
      { sourceKey: 'tab:legacy', tab: 'legacy' },
      { sourceKey: 'tab:subagents', tab: 'subagents' },
    ],
    activeSourceKey: 'tab:legacy',
    recentlyClosed: [{ sourceKey: 'tab:unknown', tab: 'unknown' }],
  };
  S.writeSidePaneTabState(keyA, legacy, storage);
  const read = S.readSidePaneTabState(keyA, storage);
  assert.deepEqual(read.open.map((entry) => entry.tab), ['overview', 'subagents'], '旧持久化未知 tab 被过滤');
  assert.equal(read.activeSourceKey, 'tab:overview', '未知 tab 不得成为 active');
  assert.deepEqual(read.recentlyClosed, [], '最近关闭里的未知 tab 同样被过滤');
}
state = S.closeOtherSidePaneTabs(state, S.tabSourceKey('artifacts'));
assert.deepEqual(state.open.map((entry) => entry.tab), ['artifacts'], '关闭其他只保留目标 tab');
state = S.closeAllSidePaneTabs(state);
assert.equal(state.open.length, 0, '关闭全部允许空 tab 栏');
state = S.reopenLastSidePaneTab(state);
assert.equal(state.open.length, 1, '最近关闭可重新打开');
S.writeSidePaneTabState(keyA, state, storage);
assert.equal(S.readSidePaneTabState(keyB, storage), null, '不同 owner 不串 tab 状态');
assert.equal(S.readSidePaneTabState(keyA, storage).open.length, 1, 'tab 状态按 owner 读回');

// F4：读取持久化顺序时只过滤非法项，不按默认顺序重排；新开/重开都追加到末尾。
{
  const persisted = S.createSidePaneTabState('overview', 4);
  const custom = {
    ...persisted,
    open: [persisted.open[3], persisted.open[0], persisted.open[2]],
  };
  S.writeSidePaneTabState(keyA, custom, storage);
  const readBack = S.readSidePaneTabState(keyA, storage);
  assert.deepEqual(readBack.open.map((entry) => entry.tab), ['artifacts', 'overview', 'files'], '读取保留用户顺序');
  assert.equal(readBack.activeSourceKey, custom.activeSourceKey, '自定义顺序下 activeSourceKey 仍按持久化值校验');
  const withInvalid = {
    ...custom,
    open: [
      { sourceKey: 'bad', tab: 'nope' },
      custom.open[0],
      { sourceKey: 123, tab: 'files' },
      custom.open[1],
    ],
  };
  S.writeSidePaneTabState(keyA, withInvalid, storage);
  assert.deepEqual(
    S.readSidePaneTabState(keyA, storage).open.map((entry) => entry.tab),
    ['artifacts', 'overview'],
    '非法项被过滤且剩余顺序不变',
  );
  const appended = S.ensureSidePaneTab(custom, S.tabSourceKey('execution'), 'execution', 5);
  assert.deepEqual(appended.open.map((entry) => entry.tab), ['artifacts', 'overview', 'files', 'execution'], '新 tab 追加到末尾');
  const closed = S.closeSidePaneTab(custom, S.tabSourceKey('files'));
  const reopened = S.reopenLastSidePaneTab(closed);
  assert.equal(reopened.open[reopened.open.length - 1].tab, 'files', '重开最近追加到末尾，不重排用户顺序');
}

const snapshot = {
  inspectorWidth: 420, terminalOpen: true, sidebarCollapsed: true, drawer: 'inspector',
};
S.writeFullViewRecord(keyA, { active: true, snapshot, tab: 'artifacts' }, storage);
const record = S.readFullViewRecord(keyA, storage);
assert.equal(record.active, true, '完整视图状态按 owner 持久化');
assert.deepEqual(record.snapshot, snapshot, '进入前布局被快照，用于退出还原');
assert.equal(S.readFullViewRecord(keyB, storage), null, '完整视图不跨 owner 泄漏');
S.writeFullViewRecord(keyA, { active: false, snapshot: null, tab: 'artifacts' }, storage);
assert.equal(S.readFullViewRecord(keyA, storage).active, false, '退出写入非激活态');

const previousWindow = globalThis.window;
try {
  globalThis.window = {};
  assert.equal(S.isElectronRenderer(), false, 'Web / 无 electronAPI 不显示入口');
  globalThis.window = { electronAPI: {} };
  assert.equal(S.isElectronRenderer(), true, 'Electron 宿主显示入口');
} finally {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}

let locale = 'zh';
const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const setNavigator = (value) => Object.defineProperty(globalThis, 'navigator', {
  configurable: true, writable: true, value,
});
try {
  setNavigator({ language: 'zh-CN' });
  const { tSidePane, SIDE_PANE_TEXT_KEYS } = loadTsModule(resolve(here, 'texts.ts'), {
    '../../i18n': { resolveRendererLocale: () => locale },
  });
  assert.equal(SIDE_PANE_TEXT_KEYS.length, 11, '局部文案表 zh/en 键集一致');
  assert.equal(tSidePane('fullView.enter'), '进入完整视图', '中文入口文案');
  assert.equal(tSidePane('fullView.surface.conversation'), '对话', '中文对话 surface 文案');
  assert.equal(tSidePane('fullView.surface.inspector'), '详情', '中文详情 surface 文案');
  locale = 'en';
  setNavigator({ language: 'en-US' });
  assert.equal(tSidePane('fullView.exit'), 'Exit full view', '英文入口文案');
  assert.equal(tSidePane('fullView.surface.conversation'), 'Conversation', '英文对话 surface 文案');
  assert.equal(tSidePane('fullView.surface.inspector'), 'Details', '英文详情 surface 文案');
  assert.equal(tSidePane('tab.closeAll'), 'Close all tabs', '英文菜单文案');

  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'Component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false),
  });
  const iconStub = new Proxy({ __esModule: true }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      const icon = (props) => createElement('svg', props);
      Object.defineProperty(icon, 'name', { value: prop });
      return icon;
    },
  });
  const texts = { tSidePane };
  const Toggle = loadTsModule(resolve(here, 'FullViewToggle.tsx'), {
    react: { createElement, default: { createElement } },
    'lucide-react': iconStub,
    '../../ui': { IconButton: (props) => createElement('button', props, props.children) },
    './texts': texts,
  }).default;
  const toggleTree = Toggle({ active: true, onToggle() {} });
  assert.equal(toggleTree.props['data-testid'], 'wb-inspector-full-view-toggle', '完整视图按钮有稳定 testid');
  assert.equal(toggleTree.props.title, 'Exit full view', '按钮文案随当前语言切换');

  const Menu = loadTsModule(resolve(here, 'TabActionsMenu.tsx'), {
    react: { createElement, default: { createElement } },
    './texts': texts,
  }).default;
  const menuTree = Menu({
    open: true,
    onClose() {},
    items: [
      { id: 'a', label: 'A', onSelect() {} },
      { id: 'b', label: 'B', disabled: true, onSelect() {} },
    ],
  });
  assert.equal(menuTree.props.role, 'menu', '右键菜单有 menu 语义');
  assert.equal(menuTree.children.length, 2, '菜单项按传入动作渲染');
  assert.equal(menuTree.children[1].props.disabled, true, '禁用项不可点');
} finally {
  if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  else delete globalThis.navigator;
}

const previousHookWindow = globalThis.window;
globalThis.window = { localStorage: storage, electronAPI: {} };
let slots = [];
let cursor = 0;
const reactStub = {
  useState(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
    return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  },
  useRef(value) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: value };
    return slots[index];
  },
  useCallback(fn) { return fn; },
  useEffect() {},
};
const hookModule = loadTsModule(resolve(here, 'useFullView.ts'), {
  react: reactStub,
  '../state/workbenchSidePane': S,
});
const applied = [];
slots = [];
cursor = 0;
let fullView = hookModule.useFullViewState(
  ownerA,
  true,
  'artifacts',
  { inspectorWidth: 360, terminalOpen: true, sidebarCollapsed: true, drawer: 'inspector' },
  (patch) => applied.push(patch),
);
fullView.enter();
cursor = 0;
fullView = hookModule.useFullViewState(ownerA, true, 'artifacts', { inspectorWidth: 360, terminalOpen: true, sidebarCollapsed: true, drawer: 'inspector' }, (patch) => applied.push(patch));
assert.equal(fullView.active, true, '进入完整视图后状态为激活');
assert.deepEqual(applied[0], { drawer: 'inspector', terminalOpen: false, sidebarCollapsed: false }, '进入时收起终端、展开左栏');
fullView.exit();
cursor = 0;
fullView = hookModule.useFullViewState(ownerA, true, 'artifacts', { inspectorWidth: 360, terminalOpen: true, sidebarCollapsed: true, drawer: 'inspector' }, (patch) => applied.push(patch));
assert.equal(fullView.active, false, '退出完整视图后状态复位');
assert.equal(applied[1].terminalOpen, true, '退出还原终端开合');
assert.equal(applied[1].sidebarCollapsed, true, '退出还原侧栏显隐');
assert.equal(applied[1].inspectorWidth, 360, '退出还原右栏宽度');

const inspectorSource = readFileSync(resolve(here, '..', 'components', 'InspectorShell.tsx'), 'utf8');
for (const token of [
  'reorderSidePaneTab', 'draggable', 'onDragStart', 'onDragOver', 'onDrop',
  'data-drag-source={sourceKey}', 'event.altKey',
]) {
  assert.ok(inspectorSource.includes(token), `SessionInspector 必须接线 ${token}`);
}

if (previousHookWindow === undefined) delete globalThis.window;
else globalThis.window = previousHookWindow;

console.log('full-view.selftest ok: owner 隔离 / tab 重排与持久化顺序 / tab 生命周期 / 完整视图快照 / 双语入口');
