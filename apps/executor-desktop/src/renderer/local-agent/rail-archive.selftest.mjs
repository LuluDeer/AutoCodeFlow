/**
 * R26 归档视图自检：投影（搜索/排序/空态）、组件交互、批量恢复成功/失败、既有视图不回归。
 * 运行：node src/renderer/local-agent/rail-archive.selftest.mjs
 * 边界：hook-runner + 假 bridge 的内存替身，证明分支逻辑与接线；不替代真实 Electron IPC/DOM。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const ts = (await import('typescript')).default;
let checks = 0;
const ok = (value, msg) => { checks += 1; assert.ok(value, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const tick = () => new Promise((done) => setImmediate(done));

function loadTs(file, deps = {}) {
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
    throw new Error(`rail-archive selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.children !== undefined) walk(node.children, out);
  return out;
}
function byTestId(node, id) {
  return walk(node).filter((candidate) => candidate.props?.['data-testid'] === id);
}
function textOf(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) textOf(child, out); return out; }
  if (typeof node === 'object' && node.children !== undefined) textOf(node.children, out);
  return out;
}
const text = (node) => textOf(node).join('');
const listIds = (tree) => walk(tree)
  .filter((node) => node.type === 'li' && typeof node.props?.['data-session-id'] === 'string')
  .map((node) => node.props['data-session-id']);

/** 最小 hooks 替身：state 槽位跨 render 保留，useMemo 按 deps 重算。 */
function makeReact() {
  const state = new Map();
  let cursor = 0;
  const changed = (prev, deps) => !prev || !deps || !prev.deps
    || deps.length !== prev.deps.length
    || deps.some((dep, index) => !Object.is(dep, prev.deps[index]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (next) => { state.set(i, typeof next === 'function' ? next(state.get(i)) : next); }];
    },
    useMemo(factory, deps) {
      const i = cursor++;
      const key = `memo:${i}`;
      const prev = state.get(key);
      if (changed(prev, deps)) state.set(key, { deps, value: factory() });
      return state.get(key).value;
    },
    useEffect() { cursor += 1; },
    useCallback(fn) { cursor += 1; return fn; },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
  };
  const createElement = (type, props, ...children) => {
    const kids = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true);
    if (typeof type === 'function') return type({ ...(props || {}), children: kids });
    return { type: String(type), props: props || {}, children: kids };
  };
  const react = {
    __esModule: true,
    default: { createElement, ...hooks },
    createElement,
    ...hooks,
    Fragment: Symbol.for('rail-archive.fragment'),
  };
  return { react, render(fn, props) { cursor = 0; return fn(props); } };
}

const texts = loadTs(resolve(here, 'rail-status-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const org = loadTs(resolve(here, 'components', 'rail-organization.ts'), {
  '../api': {},
  '../view-model': { projectKeyOf: () => '__default_workspace__' },
});
const bridge = loadTs(resolve(here, 'components', 'rail-bridge.ts'), {});
const runner = makeReact();
const ui = {
  cn: (...parts) => parts.filter(Boolean).join(' '),
  Button: ({ children, ...props }) => runner.react.createElement('button', { ...props, type: 'button' }, children),
};
const iconStub = new Proxy({}, { get: (_, key) => (typeof key === 'string' ? () => null : undefined) });
const extra = loadTs(resolve(here, 'components', 'rail-extra.tsx'), {
  react: runner.react,
  'lucide-react': iconStub,
  '../../ui': ui,
  '../rail-status-texts': texts,
  './rail-organization': org,
});

const session = (id, title, goal, updatedAt, archived = true) => ({
  id, title, goal, updatedAt, createdAt: updatedAt, archived,
  workspaceRoot: '/ws', status: 'succeeded', model: 'm', steps: [], approvals: [],
});
const fixtures = [
  session('a', 'Alpha task', 'goal one', '2026-01-01T00:00:00.000Z'),
  session('b', 'Beta task', 'Goal ALPHA', '2026-01-03T00:00:00.000Z'),
  session('c', 'Gamma task', 'zzz', '2026-01-02T00:00:00.000Z'),
  session('d', 'Active Alpha', 'Alpha', '2026-01-04T00:00:00.000Z', false),
];
const project = (query, sort) => org.projectArchivedSessions(fixtures, query, sort).map((item) => item.id);

// ── ① 投影：搜索 / 排序 / 空态 / 不污染既有视图 ─────────────────────────────
eq(project('', 'updated-desc'), ['b', 'c', 'a'], '默认按 updatedAt 新→旧');
eq(project('', 'updated-asc'), ['a', 'c', 'b'], '按 updatedAt 旧→新');
eq(project('', 'title'), ['a', 'b', 'c'], '按标题排序');
eq(project('  ALPHA  ', 'title'), ['a', 'b'], '搜索 trim + 大小写不敏感，标题与 goal 都命中');
eq(project('zzz', 'updated-desc'), ['c'], 'goal 命中');
eq(project('nope', 'updated-desc'), [], '无命中空态');
eq(fixtures.map((item) => item.id), ['a', 'b', 'c', 'd'], '投影不改入参顺序');
eq(org.applyView(fixtures, 'all', {}, null).map((item) => item.id), ['d'], '非归档视图仍排除已归档项');
eq(org.applyView(fixtures, 'archived', {}, null).map((item) => item.id), ['a', 'b', 'c'], '归档视图只含已归档项');

// ── ② 文案：zh/en 成对 ─────────────────────────────────────────────────────
eq(Object.keys(texts.RAIL_ZH).sort(), Object.keys(texts.RAIL_EN).sort(), '新增文案 zh/en 键集合一致');
eq(texts.rtForLocale('zh', 'rail.archive.restored'), '已恢复归档会话', 'zh 恢复反馈');
eq(texts.rtForLocale('en', 'rail.archive.restored'), 'Archived session restored', 'en 恢复反馈');
eq(texts.rtForLocale('zh', 'rail.archive.noMatch'), '没有匹配的归档会话', 'zh 空态文案');

// ── ③ 真实桥契约：成功 / 拒绝 / 缺桥 / 抛错 ────────────────────────────────
const prevWindow = globalThis.window;
const bridgeCalls = [];
globalThis.window = {
  electronAPI: {
    setSessionArchived: async (id, archived) => {
      bridgeCalls.push([id, archived]);
      return { ok: true, data: { id, archived } };
    },
  },
};
eq(await bridge.setSessionArchivedRpc('a', false), { ok: true }, '桥成功归一化');
eq(bridgeCalls, [['a', false]], '恢复调用 setSessionArchived(id,false)');
globalThis.window.electronAPI.setSessionArchived = async () => ({ ok: false, error: 'rejected' });
eq(await bridge.setSessionArchivedRpc('a', false), { ok: false, error: 'rejected' }, '桥拒绝失败不伪造成功');
globalThis.window = { electronAPI: {} };
eq(await bridge.setSessionArchivedRpc('a', false), { ok: false, unsupported: true }, '桥缺失返回 unsupported');
globalThis.window = { electronAPI: { setSessionArchived: async () => { throw new Error('boom'); } } };
eq(await bridge.setSessionArchivedRpc('a', false), { ok: false, error: 'boom' }, '桥抛错不吞成成功');

// ── ④ 组件交互：搜索 / Esc 清空 / 排序切换 / 空态 / 批量恢复 ────────────────
globalThis.window = {
  electronAPI: {
    setSessionArchived: async (id, archived) => {
      bridgeCalls.push([id, archived]);
      return { ok: true, data: { id, archived } };
    },
  },
};
let archived = fixtures.filter((item) => item.archived).map((item) => ({ ...item }));
let selected = new Set(['a', 'b']);
const restoreCalls = [];
async function onRestore(id) {
  const target = archived.find((item) => item.id === id && item.archived === true);
  if (!target) return;
  const result = await bridge.setSessionArchivedRpc(id, false);
  restoreCalls.push([id, result.ok]);
  if (result.ok) {
    archived = archived.filter((item) => item.id !== id);
    const next = new Set(selected);
    next.delete(id);
    selected = next;
  }
}
function toggle(id) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  selected = next;
}
const render = () => runner.render(extra.ArchivePanel, {
  sessions: archived, selected, busy: false,
  onToggle: toggle, onRestore, onDeleteSelected() {},
});
let tree = render();
const search = () => byTestId(tree, 'wb-rail-archive-search')[0];
const sortSelect = () => byTestId(tree, 'wb-rail-archive-sort')[0];
const restoreButton = () => byTestId(tree, 'wb-rail-archive-restore-selected')[0];

ok(search(), '归档搜索框已接线');
eq(search().props.value, '', '搜索框初始为空');
ok(sortSelect(), '归档排序切换已接线');
eq(sortSelect().props.value, 'updated-desc', '排序默认新→旧');
eq(listIds(tree), ['b', 'c', 'a'], '默认列表顺序');
sortSelect().props.onChange({ target: { value: 'updated-asc' } });
tree = render();
eq(listIds(tree), ['a', 'c', 'b'], '切旧→新后列表重排');
sortSelect().props.onChange({ target: { value: 'title' } });
tree = render();
eq(listIds(tree), ['a', 'b', 'c'], '切标题后列表重排');

search().props.onChange({ target: { value: '  ALPHA ' } });
tree = render();
eq(listIds(tree), ['a', 'b'], '即时搜索标题/goal');
const esc = {
  key: 'Escape', prevented: false, stopped: false,
  preventDefault() { this.prevented = true; },
  stopPropagation() { this.stopped = true; },
};
search().props.onKeyDown(esc);
tree = render();
ok(esc.prevented && esc.stopped, 'Esc 不冒泡到抽屉关闭逻辑');
eq(search().props.value, '', 'Esc 清空搜索');
eq(listIds(tree), ['a', 'b', 'c'], 'Esc 后列表恢复');
search().props.onChange({ target: { value: 'qqq' } });
tree = render();
eq(listIds(tree), [], '无命中不渲染列表');
eq(text(byTestId(tree, 'wb-rail-archive-empty')[0]), texts.rt('rail.archive.noMatch'), '无命中空态文案');
const clear = walk(tree).find((node) => node.type === 'button' && node.props['aria-label'] === texts.rt('rail.archive.searchClear'));
ok(clear, '清空按钮已接线');
clear.props.onClick();
tree = render();
eq(listIds(tree), ['a', 'b', 'c'], '清空按钮恢复列表');

search().props.onChange({ target: { value: '' } });
sortSelect().props.onChange({ target: { value: 'updated-desc' } });
tree = render();
selected = new Set(['a', 'b']);
tree = render();
ok(restoreButton() && restoreButton().props.disabled === false, '选中归档项后批量恢复可用');
restoreButton().props.onClick();
await tick();
eq(restoreCalls.map((call) => call[0]), ['b', 'a'], '批量恢复只发已归档选中项');
eq(archived.map((item) => item.id), ['c'], '恢复成功从归档视图移除');
tree = render();
eq(listIds(tree), ['c'], '归档视图不再出现已恢复项');

// 失败 / 缺桥：不得从归档列表移除。
globalThis.window = { electronAPI: { setSessionArchived: async () => ({ ok: false, error: 'rejected' }) } };
selected = new Set(['c']);
tree = render();
restoreButton().props.onClick();
await tick();
eq(restoreCalls.at(-1), ['c', false], '恢复失败被记录');
eq(archived.map((item) => item.id), ['c'], '恢复失败不移除归档项');
globalThis.window = { electronAPI: {} };
tree = render();
restoreButton().props.onClick();
await tick();
eq(archived.map((item) => item.id), ['c'], '桥缺失不移除归档项');

// 非归档项即使被选中也不触发恢复。
const mixedSelected = new Set(['c', 'd']);
const mixedCalls = [];
const mixedTree = runner.render(extra.ArchivePanel, {
  sessions: [...archived, fixtures[3]], selected: mixedSelected, busy: false,
  onToggle() {}, onRestore: (id) => mixedCalls.push(id), onDeleteSelected() {},
});
byTestId(mixedTree, 'wb-rail-archive-restore-selected')[0].props.onClick();
eq(mixedCalls, ['c'], '批量恢复排除非归档项');

// ── ⑤ 既有视图不回归：源码接线仍保留 ────────────────────────────────────────
const railSrc = readFileSync(resolve(here, 'components', 'SessionRail.tsx'), 'utf8');
const listSrc = readFileSync(resolve(here, 'components', 'session-rail-list.tsx'), 'utf8');
ok(railSrc.includes('onRestore={c.core.handleRestoreArchive}'), '归档面板恢复走独立归档动作');
ok(railSrc.includes('setSessionArchivedRpc(id, false)'), '恢复走真实 setSessionArchived 桥');
ok(railSrc.includes("rt('rail.archive.restored')"), '成功有可见反馈文案');
ok(railSrc.includes('item.archived !== true) return'), '仅已归档项可恢复');
ok(!railSrc.includes('onRestore={onRestore}'), '不再误用软删除恢复桥');
ok(railSrc.includes('view={c.state.view}') && railSrc.includes('listMode={c.state.listMode}'), '视图/分组状态接线未改');
ok(listSrc.includes("props.view === 'archived'") && listSrc.includes("props.listMode === 'timeline'"), '既有归档/时间线分支保留');

// ── ⑥ 失败/禁用文案：按操作区分，zh/en 成对，禁用态有可读 title/aria ──────────
for (const [key, zh, en] of [
  ['rail.pin.fail', '置顶失败，请重试', 'Could not pin the session. Try again.'],
  ['rail.unpin.fail', '取消置顶失败，请重试', 'Could not unpin the session. Try again.'],
  ['rail.archive.fail', '归档失败，请重试', 'Could not archive the session. Try again.'],
  ['rail.archive.restoreFail', '恢复归档失败，请重试', 'Could not restore the archived session. Try again.'],
  ['rail.group.fail', '分组操作失败，请重试', 'Could not update the session group. Try again.'],
  ['rail.move.fail', '排序失败，请重试', 'Could not reorder the sessions. Try again.'],
  ['rail.retry', '重试', 'Retry'],
  ['rail.busyReason', '正在处理中，请稍候', 'Working — try again shortly'],
  ['rail.archive.deleteSelected.none', '请先选择要删除的归档会话', 'Select archived sessions to delete first'],
  ['rail.archive.restoreSelected.none', '请先选择要恢复的归档会话', 'Select archived sessions to restore first'],
]) {
  eq(texts.rtForLocale('zh', key), zh, `${key} zh 文案`);
  eq(texts.rtForLocale('en', key), en, `${key} en 文案`);
  ok(zh !== en, `${key} zh/en 不共用一侧`);
}
eq(Object.keys(texts.RAIL_ZH).sort(), Object.keys(texts.RAIL_EN).sort(), '新增文案仍 zh/en 成对');
ok(!texts.RAIL_ZH['rail.pin.fail'].includes('诊断报告'), '置顶失败不再复用诊断报告文案');

const archiveOnly = fixtures.filter((item) => item.archived);
const panelProps = (overrides = {}) => ({
  sessions: archiveOnly, selected: new Set(), busy: false,
  onToggle() {}, onRestore() {}, onDeleteSelected() {}, ...overrides,
});
const deleteOf = (tree) => byTestId(tree, 'wb-rail-archive-delete-selected')[0];
const restoreOf = (tree) => byTestId(tree, 'wb-rail-archive-restore-selected')[0];
let panelTree = runner.render(extra.ArchivePanel, panelProps());
ok(deleteOf(panelTree).props.disabled, '未选时删除禁用');
eq(deleteOf(panelTree).props.title, texts.rt('rail.archive.deleteSelected.none'), '未选删除 title 给原因');
ok(String(deleteOf(panelTree).props['aria-label']).includes(texts.rt('rail.archive.deleteSelected.none')), '未选删除 aria 给原因');
ok(restoreOf(panelTree).props.disabled, '未选时恢复禁用');
eq(restoreOf(panelTree).props.title, texts.rt('rail.archive.restoreSelected.none'), '未选恢复 title 给原因');
ok(String(restoreOf(panelTree).props['aria-label']).includes(texts.rt('rail.archive.restoreSelected.none')), '未选恢复 aria 给原因');
panelTree = runner.render(extra.ArchivePanel, panelProps({ selected: new Set(['a']), busy: true }));
eq(deleteOf(panelTree).props.title, texts.rt('rail.busyReason'), 'busy 删除 title 给原因');
eq(restoreOf(panelTree).props.title, texts.rt('rail.busyReason'), 'busy 恢复 title 给原因');
const rowRestoreStub = byTestId(panelTree, 'wb-rail-archive-row-restore')[0];
ok(rowRestoreStub, '行内恢复按钮可定位');
eq(rowRestoreStub.props.title, texts.rt('rail.busyReason'), 'busy 行内恢复 title 给原因');
ok(String(rowRestoreStub.props['aria-label']).includes(texts.rt('rail.busyReason')), 'busy 行内恢复 aria 给原因');
panelTree = runner.render(extra.ArchivePanel, panelProps({ selected: new Set(['a']) }));
eq(deleteOf(panelTree).props.disabled, false, '有可见选中时删除可用');
eq(deleteOf(panelTree).props.title, undefined, '可用时不残留禁用原因');

// ── ⑦ 批量删除/恢复只作用于当前筛选后的可见选中集 ───────────────────────────
const deleteCalls = [];
const restoreVisibleCalls = [];
const filteredPanelProps = () => panelProps({
  selected: new Set(['a', 'b']),
  onDeleteSelected: (ids) => deleteCalls.push(ids),
  onRestore: (id) => restoreVisibleCalls.push(id),
});
panelTree = runner.render(extra.ArchivePanel, filteredPanelProps());
byTestId(panelTree, 'wb-rail-archive-search')[0].props.onChange({ target: { value: 'Beta' } });
panelTree = runner.render(extra.ArchivePanel, filteredPanelProps());
eq(listIds(panelTree), ['b'], '搜索后仅 b 可见');
ok(text(panelTree).includes(texts.rt('rail.archive.selected', 1)), '选中计数按可见集显示');
deleteOf(panelTree).props.onClick();
eq(deleteCalls, [['b']], '删除所选只传可见选中 b，不传被筛掉的 a');
restoreOf(panelTree).props.onClick();
eq(restoreVisibleCalls, ['b'], '恢复所选同样只发可见选中 b');

// ── ⑧ SessionRail RPC：ok:false / reject 文案 + 点重试真重发 + 可见选中软删 ──
/** 独立 hook 替身：state 槽位跨 render 保留；useMemo 不缓存，避免视图切换后槽位串味。 */
function makeRailRunner() {
  const slots = new Map();
  let cursor = 0;
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!slots.has(i)) slots.set(i, typeof init === 'function' ? init() : init);
      return [slots.get(i), (next) => {
        slots.set(i, typeof next === 'function' ? next(slots.get(i)) : next);
      }];
    },
    useMemo(factory) { cursor += 1; return factory(); },
    useEffect() { cursor += 1; },
    useCallback(fn) { cursor += 1; return fn; },
    useRef(init) {
      const i = cursor++;
      if (!slots.has(i)) slots.set(i, { current: init });
      return slots.get(i);
    },
  };
  const createElement = (type, props, ...children) => {
    const kids = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true);
    if (typeof type === 'function') return type({ ...(props || {}), children: kids });
    return { type: String(type), props: props || {}, children: kids };
  };
  const fragment = Symbol.for('rail-rpc.fragment');
  const react = {
    __esModule: true,
    createElement,
    Fragment: fragment,
    memo: (component) => component,
    ...hooks,
    default: { createElement, Fragment: fragment, memo: (component) => component, ...hooks },
  };
  return { react, render(fn, props) { cursor = 0; return fn(props); } };
}

const railRunner = makeRailRunner();
const rpcUi = createUiStub(railRunner.react.createElement);
const rpcIcons = createLucideStub(railRunner.react.createElement);
const keyOf = (key) => key;
const bridgeBehavior = {
  pinned: () => ({ ok: true }),
  archived: () => ({ ok: true }),
  group: () => ({ ok: true }),
  reorder: () => ({ ok: true }),
};
const rpcCalls = { pinned: [], archived: [], group: [], reorder: [] };
const rpcBridge = {
  ...bridge,
  setSessionPinnedRpc: (id, value) => {
    rpcCalls.pinned.push([id, value]);
    return Promise.resolve().then(() => bridgeBehavior.pinned());
  },
  setSessionArchivedRpc: (id, value) => {
    rpcCalls.archived.push([id, value]);
    return Promise.resolve().then(() => bridgeBehavior.archived());
  },
  setSessionGroupRpc: (id, value) => {
    rpcCalls.group.push([id, value]);
    return Promise.resolve().then(() => bridgeBehavior.group());
  },
  reorderSessionRpc: (id, before) => {
    rpcCalls.reorder.push([id, before]);
    return Promise.resolve().then(() => bridgeBehavior.reorder());
  },
};
const storageMap = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => storageMap.get(key) ?? null,
    setItem: (key, value) => { storageMap.set(key, String(value)); },
    removeItem: (key) => { storageMap.delete(key); },
    clear: () => storageMap.clear(),
  },
  electronAPI: {
    setSessionPinned: async () => ({ ok: true }),
    setSessionArchived: async () => ({ ok: true }),
    setSessionGroup: async () => ({ ok: true }),
    reorderSession: async () => ({ ok: true }),
    exportDiagnosticReport: async () => ({ ok: true }),
  },
};
storageMap.set('acf-wb-rail-groups-v1', JSON.stringify([{ id: 'g1', name: 'Group 1', color: 'accent' }]));

const orderModule = loadTs(resolve(here, 'workspace-order.ts'), {});
const orgDeps = { '../api': {}, '../view-model': { projectKeyOf: () => '/ws' } };
const railOrg = loadTs(resolve(here, 'components', 'rail-organization.ts'), orgDeps);
const railOrdering = loadTs(resolve(here, 'components', 'session-rail-ordering.ts'), orgDeps);
const rpcExtra = loadTs(resolve(here, 'components', 'rail-extra.tsx'), {
  react: railRunner.react, 'lucide-react': rpcIcons, '../../ui': rpcUi,
  '../rail-status-texts': texts, './rail-organization': railOrg,
});
const railParts = loadTs(resolve(here, 'components', 'session-rail-parts.tsx'), {
  react: railRunner.react, 'lucide-react': rpcIcons, '../../ui': rpcUi,
  './shared': { t: keyOf }, '../texts': { lt: keyOf },
  '../rail-status-texts': texts, './rail-bridge': rpcBridge,
  './rail-organization': railOrg, './rail-extra': rpcExtra,
});
await tick(); // 动态 import 就位后 useRailRuntime 才拿得到 bridge
const railShell = loadTs(resolve(here, 'components', 'session-rail-shell.tsx'), {
  react: railRunner.react, 'lucide-react': rpcIcons, '../../ui': rpcUi, '../texts': { lt: keyOf },
  '../../i18n': { createCfgTexts: () => keyOf, getRendererLocale: () => 'zh' },
});
const railRow = loadTs(resolve(here, 'components', 'session-row.tsx'), {
  react: railRunner.react, 'lucide-react': rpcIcons, '../../ui': rpcUi,
  './shared': { t: keyOf }, '../texts': { lt: keyOf }, '../texts-session': { tSession: keyOf },
  './session-rail-parts': railParts,
});
const railList = loadTs(resolve(here, 'components', 'session-rail-list.tsx'), {
  react: railRunner.react, 'lucide-react': rpcIcons, '../../ui': rpcUi, '../texts': { lt: keyOf },
  './session-rail-parts': railParts, '../workspace-order': orderModule,
});
const railModule = loadTs(resolve(here, 'components', 'SessionRail.tsx'), {
  react: railRunner.react, '../../ui': rpcUi,
  '../../assets/acf-fox.png': { __esModule: true, default: '' },
  '../../components/shell/ModeSwitch': { __esModule: true, default: () => null },
  '../../components/shell/employee-attention': { useEmployeeAttentionBadge: () => null },
  '../../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
  './ExecutorMetrics': { __esModule: true, default: () => null },
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null },
  '../error-copy': { railLoadErrorKeyOf: () => null },
  './shared': { t: keyOf }, '../texts': { lt: keyOf }, '../texts-session': { tSession: keyOf },
  './session-rail-parts': railParts, './session-rail-ordering': railOrdering,
  './session-rail-shell': railShell, './session-rail-list': railList,
  './session-row': railRow, '../workspace-order': orderModule,
});

const rpcSessions = [
  { id: 's1', title: 'First', goal: '', status: 'succeeded', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', workspaceRoot: '/ws', steps: [], approvals: [] },
  { id: 's2', title: 'Second', goal: '', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', workspaceRoot: '/ws', steps: [], approvals: [] },
  { id: 'arch-a', title: 'Alpha archived', goal: '', status: 'succeeded', createdAt: '2026-01-04T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z', archived: true, workspaceRoot: '/ws', steps: [], approvals: [] },
  { id: 'arch-b', title: 'Beta archived', goal: '', status: 'succeeded', createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z', archived: true, workspaceRoot: '/ws', steps: [], approvals: [] },
];
const removeCalls = [];
const rpcProps = {
  sessions: rpcSessions, selectedId: 's1', query: '', onQueryChange() {}, onSelect() {},
  onNewSession() {}, onRename() {}, onExport() {}, onAskDelete() {}, onCancelDelete() {},
  onRemove: (id) => removeCalls.push(id), onRestore() {}, confirmDeleteId: null,
  showDeleted: false, deletedCount: 0, onToggleShowDeleted() {}, onExportAll() {},
  busy: false, loading: false, listError: null, providerError: null, onRetry() {},
  statusFilter: 'all', onStatusFilterChange() {}, showNewSession: true,
  panelId: 'rpc-rail', workspaceRoots: [],
};
const renderRail = () => railRunner.render(railModule.default, rpcProps);
const rowAction = (tree, label) => {
  for (const details of walk(tree).filter((node) => typeof node.props?.className === 'string'
    && node.props.className.includes('wb-row-menu'))) {
    const button = walk(details).find((node) => node.type === 'button' && text(node).includes(label));
    if (button) return button;
  }
  return undefined;
};
const menuClick = (button) => button.props.onClick({ currentTarget: { closest: () => null } });
const noticeText = (tree) => {
  const node = byTestId(tree, 'wb-rail-notice')[0];
  if (!node) return null;
  const span = walk(node).find((child) => child.type === 'span');
  return text(span ?? node);
};
const retryOf = (tree) => byTestId(tree, 'wb-rail-notice-retry')[0];
const checkboxesOf = (tree) => walk(tree).filter((node) => node.type === 'input' && node.props?.type === 'checkbox');

let railTree = renderRail();
ok(byTestId(railTree, 'wb-rail'), 'SessionRail 在 RPC 替身下可渲染');

// 置顶：ok:false → 专属文案 + 重试真重发，重试成功清 notice。
bridgeBehavior.pinned = () => ({ ok: false, error: 'rejected' });
const pinButton = rowAction(railTree, texts.rt('rail.pin'));
ok(pinButton, '置顶菜单项已接线');
menuClick(pinButton);
await tick();
railTree = renderRail();
eq(noticeText(railTree), texts.rt('rail.pin.fail'), '置顶失败显示置顶专属文案（非诊断报告）');
ok(retryOf(railTree), '置顶失败 notice 带重试按钮');
eq(rpcCalls.pinned.length, 1, '置顶 RPC 首次发一次');
bridgeBehavior.pinned = () => ({ ok: true });
retryOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.pinned.length, 2, '点重试真的重发置顶 RPC');
eq(rpcCalls.pinned[1], rpcCalls.pinned[0], '重试参数与首次一致');
eq(noticeText(railTree), null, '重试成功后失败文案消失');

// 归档：reject（操作直接抛错）也必须显示对应文案且可重试。
bridgeBehavior.archived = () => { throw new Error('boom'); };
menuClick(rowAction(railTree, texts.rt('rail.archive')));
await tick();
railTree = renderRail();
eq(noticeText(railTree), texts.rt('rail.archive.fail'), '归档 RPC reject 也显示归档专属文案');
ok(retryOf(railTree), 'reject 后同样可重试');
const beforeArchiveRetry = rpcCalls.archived.length;
bridgeBehavior.archived = () => ({ ok: false });
retryOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.archived.length, beforeArchiveRetry + 1, 'reject 后重试重发归档 RPC');
eq(noticeText(railTree), texts.rt('rail.archive.fail'), '再失败仍是归档文案');

// 归档视图：批量删除/恢复只认当前搜索后可见的选中项。
railTree = renderRail();
byTestId(railTree, 'wb-rail-view-archived')[0].props.onClick();
railTree = renderRail();
eq(checkboxesOf(railTree).length, 2, '归档视图两个归档项');
checkboxesOf(railTree)[0].props.onChange();
railTree = renderRail();
checkboxesOf(railTree)[1].props.onChange();
railTree = renderRail();
byTestId(railTree, 'wb-rail-archive-search')[0].props.onChange({ target: { value: 'Beta' } });
railTree = renderRail();
eq(listIds(railTree), ['arch-b'], '搜索 Beta 后仅 arch-b 可见');
eq(deleteOf(railTree).props.disabled, false, '可见选中非空时删除可用');
deleteOf(railTree).props.onClick();
eq(removeCalls, ['arch-b'], '批量删除只软删可见选中 arch-b，不碰被筛掉的 arch-a');
bridgeBehavior.archived = () => ({ ok: true });
const beforeVisibleRestore = rpcCalls.archived.length;
restoreOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.archived.slice(beforeVisibleRestore).map((call) => call[0]), ['arch-b'], '批量恢复也只发可见选中集');

// 归档恢复失败：文案与归档失败区分，重试真的重发并给出成功反馈。
byTestId(railTree, 'wb-rail-archive-search')[0].props.onChange({ target: { value: '' } });
railTree = renderRail();
eq(listIds(railTree), ['arch-a'], '清空搜索后 arch-a 仍在归档视图');
bridgeBehavior.archived = () => ({ ok: false, error: 'rejected' });
byTestId(railTree, 'wb-rail-archive-row-restore')[0].props.onClick();
await tick();
railTree = renderRail();
eq(noticeText(railTree), texts.rt('rail.archive.restoreFail'), '恢复失败文案与归档失败区分');
eq(rpcCalls.archived.at(-1), ['arch-a', false], '恢复走 setSessionArchived(id,false)');
bridgeBehavior.archived = () => ({ ok: true });
const beforeRestoreRetry = rpcCalls.archived.length;
retryOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.archived.length, beforeRestoreRetry + 1, '恢复重试真的重发');
eq(noticeText(railTree), texts.rt('rail.archive.restored'), '恢复成功给出可见反馈');

// 分组：失败文案独立，重试重发 setSessionGroup。
byTestId(railTree, 'wb-rail-view-all')[0].props.onClick();
railTree = renderRail();
bridgeBehavior.group = () => ({ ok: false });
const groupButton = rowAction(railTree, 'Group 1');
ok(groupButton, '行内分组菜单项已接线');
menuClick(groupButton);
await tick();
railTree = renderRail();
eq(noticeText(railTree), texts.rt('rail.group.fail'), '分组失败显示分组专属文案');
bridgeBehavior.group = () => ({ ok: true });
const beforeGroupRetry = rpcCalls.group.length;
retryOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.group.length, beforeGroupRetry + 1, '分组重试真的重发');
eq(noticeText(railTree), null, '分组重试成功后文案消失');

// 排序：失败文案独立，重试重发 reorderSession。
const manualSort = walk(railTree).find((node) => node.type === 'button' && text(node).includes(texts.rt('rail.sort.manual')));
ok(manualSort, '手动排序选项可定位');
manualSort.props.onClick();
railTree = renderRail();
const reorderHandle = byTestId(railTree, 'wb-row-reorder')[0];
ok(reorderHandle, '手动排序后行拖拽手柄出现');
bridgeBehavior.reorder = () => ({ ok: false });
reorderHandle.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
await tick();
railTree = renderRail();
eq(noticeText(railTree), texts.rt('rail.move.fail'), '排序失败显示排序专属文案');
bridgeBehavior.reorder = () => ({ ok: true });
const beforeReorderRetry = rpcCalls.reorder.length;
retryOf(railTree).props.onClick();
await tick();
railTree = renderRail();
eq(rpcCalls.reorder.length, beforeReorderRetry + 1, '排序重试真的重发');
eq(noticeText(railTree), null, '排序重试成功后文案消失');

// ── R33 PERF：renderRow 不再逐行 `railSessions.find`（O(S) × S 行 = O(S²)）────────
// 用会计数的 Array 子类：map/filter 经 Symbol.species 保持同一子类，任何渲染期对
// 会话数组的 find 都会被计数。修复后应恰好为 0（改为一次建 Map + O(1) 查表）。
{
  let findCalls = 0;
  class CountingSessions extends Array {
    find(...args) { findCalls += 1; return super.find(...args); }
  }
  const many = Array.from({ length: 48 }, (_, index) => ({
    id: `perf-${index}`, title: `Perf ${index}`, goal: `Perf ${index}`, status: 'succeeded',
    createdAt: `2026-02-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
    updatedAt: `2026-02-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
    workspaceRoot: '/ws', steps: [], approvals: [],
  }));
  const sessions = CountingSessions.from(many);
  const manyProps = { ...rpcProps, sessions, selectedId: 'perf-0', query: '' };
  let manyTree = railRunner.render(railModule.default, manyProps);
  // 切到「按时间」扁平分组，让 48 行全部进入 renderRow（默认 project 模式每组只展示 5 条）。
  const modeButtons = byTestId(manyTree, 'wb-rail-group-toggle');
  ok(modeButtons.length >= 2, 'R33：分组切换按钮可定位');
  modeButtons[1].props.onClick();
  manyTree = railRunner.render(railModule.default, manyProps);
  eq(listIds(manyTree).length, 48, 'R33：48 个会话全部渲染（索引不丢行/不改变分组）');
  eq(findCalls, 0, 'R33：渲染期零次会话数组 find（O(S²) → O(S) 索引）');
  eq(listIds(manyTree)[0], 'perf-0', 'R33：选中会话仍是首行（选择态不受索引影响）');
}

globalThis.window = prevWindow;
console.log(`ok - ${checks} checks · rail-archive selftest passed`);
