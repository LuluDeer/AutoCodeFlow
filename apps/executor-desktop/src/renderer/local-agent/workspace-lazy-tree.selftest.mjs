/**
 * R29「文件树按目录懒加载」renderer 自检。
 * 入口：node src/renderer/local-agent/workspace-lazy-tree.selftest.mjs（apps/executor-desktop 下）。
 *
 * 覆盖：目录归一化 / 可达目录展平 / 目录链别名 / 目录缓存模型（展开、回退、watcher、
 * 隐藏开关、dispose 竞态）/ api 桥 payload / hook+组件真实展开与全量回退 / 旧桥兼容 /
 * dev-mock / preload·d.ts·types·smoke 白名单接线。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const source = (rel) => readFileSync(resolve(here, rel), 'utf8');
const ipcErrorMessage = (err) => (err instanceof Error ? err.message : String(err ?? ''));

function loadTs(file, deps = {}, sourceOverride) {
  const js = ts.transpileModule(sourceOverride ?? readFileSync(file, 'utf8'), {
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
    throw new Error(`workspace-lazy-tree selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const priorElectronAPI = globalThis.electronAPI;
const priorLocalStorage = globalThis.localStorage;
const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

// ── 模块装载 ─────────────────────────────────────────────────────────────────
const lazyTree = loadTs(resolve(here, 'workspace-lazy-tree.ts'));
const dirApi = loadTs(resolve(here, 'workspace-dir-api.ts'), {
  '../ipc-error': { ipcErrorMessage },
});
const contextBudget = loadTs(resolve(here, 'context-budget.ts'));
const vm = loadTs(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: 'relay-local' },
  './context-budget': contextBudget,
  './followup-texts': { tFollow: (key) => key },
});
const apiMod = loadTs(resolve(here, 'api.ts'), {
  '../ipc-error': { ipcErrorMessage },
  './view-model': vm,
  './workspace-dir-api': dirApi,
});
const fileTreeTexts = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const fileTreeStatus = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': fileTreeTexts });
const fileTreeFilter = loadTs(resolve(here, 'file-tree-git-filter.ts'), { './file-tree-status': fileTreeStatus });
const fileTreeKeyboard = loadTs(resolve(here, 'file-tree-keyboard.ts'));
const fileTreeGuide = loadTs(resolve(here, 'file-tree-guide.ts'));
const fileTreeVirtual = loadTs(resolve(here, 'file-tree-virtual.ts'));

// ── 最小 React 替身（槽位固定；依赖变化才重跑 effect）───────────────────────
function createReactRuntime() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let pending = false;
  const react = {
    useState(init) {
      const index = cursor;
      cursor += 1;
      if (!slots[index]) slots[index] = { kind: 'state', value: typeof init === 'function' ? init() : init };
      const slot = slots[index];
      const set = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) { slot.value = value; pending = true; }
      };
      return [slot.value, set];
    },
    useRef(init) {
      const index = cursor;
      cursor += 1;
      if (!slots[index]) slots[index] = { kind: 'ref', ref: { current: init } };
      return slots[index].ref;
    },
    useEffect(effect, deps) {
      const index = cursor;
      cursor += 1;
      const prev = slots[index];
      const changed = !prev || deps === undefined || deps.some((dep, i) => !Object.is(dep, prev.deps[i]));
      slots[index] = { kind: 'effect', deps };
      if (changed) effects.push(effect);
    },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
    useMemo(factory) { return factory(); },
  };
  return {
    react,
    beginRender() { cursor = 0; },
    takeEffects() { const list = effects; effects = []; return list; },
    hasPending() { return pending; },
    clearPending() { pending = false; },
  };
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && typeof child !== 'boolean'),
  };
}
function createReactStub(react) {
  const base = { ...react, createElement };
  return { __esModule: true, default: base, ...base };
}
function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) findAll(child, pred, out); return out; }
  if (pred(node)) out.push(node);
  findAll(node.children, pred, out);
  return out;
}
const byTestId = (tree, id) => findAll(tree, (el) => el.props && el.props['data-testid'] === id);
const byRole = (tree, role) => findAll(tree, (el) => el.props && el.props.role === role);
const textOf = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
};

function loadViewModule(reactStub) {
  return loadTs(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), {
    react: reactStub,
    '../../ui': { Button: function Button() { return null; }, cn: (...values) => values.filter(Boolean).join(' ') },
    'lucide-react': new Proxy({ __esModule: true }, { get: () => () => null }),
    '../file-tree-context': { FileTreeContextMenu: () => null },
    '../file-tree-dnd': { buildWorkspaceFileDragPayload: () => null, WORKSPACE_FILE_DND_MIME: 'x' },
    '../file-tree-dnd-texts': { ftDnd: (key) => key },
    '../file-tree-git-filter': fileTreeFilter,
    '../file-tree-status': fileTreeStatus,
    '../file-tree-texts': fileTreeTexts,
    '../file-tree-keyboard': fileTreeKeyboard,
    '../file-tree-guide': fileTreeGuide,
    '../file-tree-virtual': fileTreeVirtual,
    '../workspace-lazy-tree': lazyTree,
  });
}

const hookApi = {
  ...apiMod,
  isPlatformConnected: async () => true,
  hasWorkspaceFileBridge: () => true,
  hasWorkspaceFileReadBridge: () => true,
  subscribeLocalAgentEvent: () => () => {},
  readWorkspaceFile: async () => ({ path: '', content: '', size: 0 }),
};

function loadHookModule(reactStub) {
  return loadTs(resolve(here, 'components', 'useWorkspaceFileContext.ts'), {
    react: reactStub,
    '../../ipc-error': { ipcErrorMessage },
    '../api': hookApi,
    '../texts': { lt: (key) => key },
    './shared': {
      clipPreviewText: (text) => ({ content: String(text), truncated: false, totalChars: String(text).length }),  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      looksBinaryText: () => false,
    },
    '../refresh-on-focus': {
      createRefreshGate: () => ({ lastAt: 0 }),
      finishRefresh: () => {},
      isRefreshableView: () => true,
      REFRESH_ON_FOCUS_MIN_GAP_MS: 8_000,
      tryBeginRefresh: () => false,
    },
    '../view-model': vm,
    '../workspace-lazy-tree': lazyTree,
  });
}

/** 同时驱动真实 hook 与真实 WorkspaceFileTreeView（各自 React 槽位 + 共享 props）。 */
function createHarness(args, extraViewProps = {}) {
  const hookRuntime = createReactRuntime();
  const viewRuntime = createReactRuntime();
  const hookModule = loadHookModule(hookRuntime.react);
  const viewModule = loadViewModule(createReactStub(viewRuntime.react));
  let hookState = null;
  let tree = null;
  let filterQuery = '';
  const hookCleanups = [];
  const viewCleanups = [];
  const hookRender = () => {
    hookRuntime.beginRender();
    hookState = hookModule.useWorkspaceFileContext(...args);
    for (const effect of hookRuntime.takeEffects()) {
      const off = effect();
      if (typeof off === 'function') hookCleanups.push(off);
    }
  };
  const viewRender = () => {
    viewRuntime.beginRender();
    tree = viewModule.WorkspaceFileTreeView({
      ...extraViewProps,
      entries: hookState.workspaceFiles,
      selectedPaths: hookState.selectedPaths,
      changedPaths: [],
      filterQuery,
      onFilterQueryChange: (value) => { filterQuery = value; viewRender(); },
      onToggleSelect: () => {},
      onPreview: () => {},
      showHidden: hookState.showHidden,
      onToggleHidden: () => hookState.setShowHidden(!hookState.showHidden),
    });
    for (const effect of viewRuntime.takeEffects()) {
      const off = effect();
      if (typeof off === 'function') viewCleanups.push(off);
    }
  };
  const settle = async () => {
    let idle = 0;
    for (let i = 0; i < 250 && idle < 5; i += 1) {
      await Promise.resolve();
      let changed = false;
      if (hookRuntime.hasPending()) { hookRuntime.clearPending(); hookRender(); changed = true; }
      if (viewRuntime.hasPending() || changed) { viewRuntime.clearPending(); viewRender(); changed = true; }
      idle = changed ? 0 : idle + 1;
    }
  };
  return {
    mount: async () => { hookRender(); viewRender(); await settle(); },
    settle,
    state: () => hookState,
    tree: () => tree,
    rerender: () => { hookRender(); viewRender(); },
    clickDir: async (path) => {
      const row = byTestId(tree, 'file-tree-dir').find((el) => el.props['data-path'] === path);
      assert.ok(row, `找不到目录行 ${path}`);
      row.props.onClick();
      await settle();
    },
    typeQuery: async (value) => {
      const input = byTestId(tree, 'file-tree-filter-input')[0];
      assert.ok(input, '找不到搜索框');
      input.props.onChange({ target: { value } });
      await settle();
    },
    toggleChanged: async () => {
      byTestId(tree, 'file-tree-changed-toggle')[0].props.onClick();
      await settle();
    },
    scrollTo: async (scrollTop) => {
      const scroller = byRole(tree, 'tree')[0];
      scroller.props.onScroll({ currentTarget: { scrollTop } });
      await settle();
    },
    unmount: () => {
      for (const off of hookCleanups.splice(0)) off();
      for (const off of viewCleanups.splice(0)) off();
    },
  };
}

// ── ① 目录结果归一化：直接子项 / 隐藏 / 保留目录 / 上限 / 绝对路径 ─────────────
{
  const raw = {
    entries: [
      { name: 'src', path: 'src', type: 'dir' },
      { name: 'empty', path: 'empty', type: 'dir' },
      { name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 },
      { name: '.env', path: '.env', type: 'file', size: 3 },
      { name: 'x', path: 'src/nested/x.ts', type: 'file', size: 1 },
      { name: 'bad', path: '../bad', type: 'file' },
      { name: 'abs', path: '/abs/file', type: 'file' },
      { name: 'git', path: '.git/config', type: 'file' },
      { name: 'nm', path: 'node_modules/x.js', type: 'file' },
      { name: 'mismatch', path: 'src/mismatch.ts', type: 'file' },
      { name: 'b.ts', path: 'src/b.ts', type: 'file', size: 7 },
      { name: 'b.ts', path: 'src/b.ts', type: 'file', size: 7 },
      { name: 'weird', path: 'src/weird', type: 'symlink' },
    ],
    total: 99,
    truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  };
  const root = dirApi.normalizeWorkspaceDirListing(raw, '', false);
  eq(root.entries.map((e) => e.path), ['src', 'empty'], '根层只留直接子项，隐藏/保留/越界/嵌套丢弃');
  eq(root.entries.map((e) => e.type), ['dir', 'dir']);
  eq(root.entries[0].size, undefined, '目录无 size');
  eq(root.total, 99, 'total 沿用服务端计数（不小于保留条数）');
  eq(root.truncated, true, 'total > entries.length 推导 truncated');
  const hidden = dirApi.normalizeWorkspaceDirListing(raw, '', true);
  ok(hidden.entries.some((e) => e.path === '.env'), 'showHidden=true 放行 .env');
  eq(hidden.entries.some((e) => e.path.startsWith('.git') || e.path.includes('node_modules')), false, '保留目录始终丢弃');
  const src = dirApi.normalizeWorkspaceDirListing(raw, 'src', false);
  eq(src.entries.map((e) => e.path), ['src/a.ts', 'src/b.ts'], '按 relDir 只留直接子项并去重');
  eq(src.entries[1].size, 7, '文件 size 归一');
  const capped = dirApi.normalizeWorkspaceDirListing(raw, 'src', false, 1);
  eq(capped.entries.length, 1, 'max 截断');
  eq(capped.truncated, true, 'max 截断后 truncated');
  eq(dirApi.normalizeWorkspaceDirListing(null, ''), { entries: [], truncated: false, total: 0 }, '坏载荷空结果');  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状
  eq(dirApi.normalizeWorkspaceDirListing({ entries: [{ name: 'a', path: 'a', type: 'file' }] }, '', false).truncated, false);
}

// ── ② 可达目录展平 / 目录链别名 / 展开判定 ──────────────────────────────────
{
  const flat = lazyTree.flattenLazyWorkspaceDirs({
    '': [
      { name: 'src', path: 'src', type: 'dir' },
      { name: 'README.md', path: 'README.md', type: 'file', size: 5 },
    ],
    src: [
      { name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 },
      { name: 'deep', path: 'src/deep', type: 'dir' },
    ],
    orphan: [{ name: 'x', path: 'orphan/x', type: 'file', size: 1 }],
  });
  eq(flat.map((e) => e.path), ['README.md', 'src', 'src/a.ts', 'src/deep'], '只展平从根可达的已加载目录');
  eq(flat.map((e) => e.type), ['file', 'dir', 'file', 'dir']);
  eq(flat.find((e) => e.path === 'src/a.ts').size, 10);
  eq(lazyTree.flattenLazyWorkspaceDirs({}), [], '空缓存空数组');

  const aliases = lazyTree.collectDirChainAliases([
    { type: 'dir', name: 'src/core/utils', path: 'src/core/utils', children: [] },
    { type: 'dir', name: 'lib', path: 'lib', children: [{ type: 'dir', name: 'core/utils', path: 'lib/core/utils', children: [] }] },
  ]);
  eq(aliases.get('src'), 'src/core/utils', '顶层合并链：src → src/core/utils');
  eq(aliases.get('src/core'), 'src/core/utils', '顶层合并链：src/core → src/core/utils');
  eq(aliases.get('lib'), undefined, '分支目录 lib 不被当作合并链别名');
  eq(aliases.get('lib/core'), 'lib/core/utils', '嵌套合并链：lib/core → lib/core/utils');

  const override = { src: true };
  eq(lazyTree.isDirExpandedWithAliases(override, 'src/core/utils', 0, false, true, aliases), true,
    '懒加载下别名来源的展开态命中合并行');
  eq(lazyTree.isDirExpandedWithAliases({}, 'src', 0, false, true, aliases), false, '懒加载默认折叠');
  eq(lazyTree.isDirExpandedWithAliases({}, 'src', 0, false, false, aliases), true, '旧全量模式 depth<2 默认展开');
  eq(lazyTree.isDirExpandedWithAliases({}, 'src', 1, false, false, aliases), true, '旧全量模式 depth 1 展开');
  eq(lazyTree.isDirExpandedWithAliases({}, 'src', 2, false, false, aliases), false, '旧全量模式 depth 2 折叠');
  eq(lazyTree.isDirExpandedWithAliases({}, 'src', 2, true, true, aliases), true, '过滤态全展开');
  eq(lazyTree.isDirExpandedWithAliases({ src: true, 'src/core/utils': false }, 'src/core/utils', 0, false, true, aliases), false,
    '显式 override 优先于别名');

  const extras = lazyTree.collectUnloadedDirStatuses(
    new Set(['src/a.ts']),
    ['src/a.ts', 'src/deep/b.ts'],
    new Map([['src/deep/b.ts', 'A'], ['docs/x.md', 'M']]),
    new Set(['src', 'src/deep', 'docs']),
  );
  eq(extras.get('src/deep'), { statuses: ['A'], count: 1 }, '未加载目录按最深已存在目录归属变更状态');
  eq(extras.get('src'), undefined, '不重复上卷到已归属子目录的父目录');
  eq(extras.get('docs'), { statuses: ['M'], count: 1 }, '已存在目录补 git 变更状态');
  eq(extras.has('src/a.ts'), false, '已加载条目不算未加载状态');
}

// ── ③ 目录缓存模型：展开 / 失败重试 / 全量回退 / watcher / reloadAll / dispose ──
{
  const dirCalls = [];
  const allCalls = [];
  const listings = {
    '': [{ name: 'src', path: 'src', type: 'dir' }],
    src: [{ name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 }],
  };
  let failNext = false;
  const model = new lazyTree.LazyWorkspaceTreeModel({
    listDir: async (relDir) => {
      dirCalls.push(relDir);
      if (failNext) { failNext = false; throw new Error('boom'); }
      const entries = listings[relDir];
      if (!entries) throw new Error('directory not found');
      return { entries, truncated: false, total: entries.length };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    },
    listAll: async () => {
      allCalls.push(1);
      return { entries: [{ path: 'src/a.ts', type: 'file', size: 10 }], truncated: false, total: 1 };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    },
    onUpdate: () => {},
  });
  await model.init();
  eq(dirCalls, [''], 'init 只拉根目录');
  eq(model.getSnapshot().entries.map((e) => e.path), ['src']);
  eq(model.getSnapshot().loading, false);
  await model.requestDir('src');
  eq(dirCalls, ['', 'src'], '展开才拉子目录');
  eq(model.getSnapshot().entries.map((e) => e.path), ['src', 'src/a.ts']);
  await model.requestDir('src');
  eq(dirCalls, ['', 'src'], '已加载目录不重复拉');
  failNext = true;
  await model.requestDir('missing');
  eq(dirCalls.length, 3, '失败目录尝试一次');
  await model.ensureDirLoaded('missing');
  eq(dirCalls.length, 3, 'ensure 不对失败目录自动重试（防无限循环）');
  await model.requestDir('missing', true);
  eq(dirCalls.length, 4, '用户再次展开可显式重试');
  await model.setFullNeeded(true);
  eq(allCalls.length, 1, '全量回退走 listAll');
  eq(model.getSnapshot().fullMode, true);
  eq(model.getSnapshot().entries.map((e) => e.path), ['src/a.ts']);
  await model.refresh();
  eq(allCalls.length, 2, '全量回退态刷新只重取全量');
  await model.setFullNeeded(false);
  eq(model.getSnapshot().fullMode, false);
  eq(model.getSnapshot().entries.map((e) => e.path), ['src', 'src/a.ts'], '退出回退回到懒加载缓存');
  const before = dirCalls.length;
  await model.refresh();
  eq(dirCalls.slice(before).sort(), ['', 'src'], 'watcher/刷新只重取已加载目录');
  eq(allCalls.length, 2, '懒加载态刷新不拉全量');
  const beforeAll = dirCalls.length;
  listings.src = [{ name: 'b.ts', path: 'src/b.ts', type: 'file', size: 3 }];
  await model.reloadAll();
  eq(dirCalls.slice(beforeAll).sort(), ['', 'src'], '隐藏开关切换重取根 + 已加载目录');
  eq(model.getSnapshot().entries.map((e) => e.path), ['src', 'src/b.ts']);
  model.dispose();
  const pending = [];
  const slow = new lazyTree.LazyWorkspaceTreeModel({
    listDir: () => new Promise((resolveDir) => { pending.push(resolveDir); }),
    listAll: async () => ({ entries: [], truncated: false, total: 0 }),  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状
    onUpdate: () => {},
  });
  const initPromise = slow.init();
  slow.dispose();
  pending[0]({ entries: [{ name: 'late', path: 'late', type: 'file' }], truncated: false, total: 1 });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  await initPromise;
  eq(slow.getSnapshot().entries, [], 'dispose 后迟到响应丢弃');
}

// ── ④ api 薄封装：payload 白名单 / showHidden 仅 true / 缺桥 ───────────────────
{
  const payloads = [];
  globalThis.electronAPI = {
    listWorkspaceDir: async (payload) => {
      payloads.push(payload);
      return { ok: true, data: { entries: [{ name: 'src', path: 'src', type: 'dir' }], total: 1, truncated: false } };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    },
  };
  eq(dirApi.hasWorkspaceDirBridge(), true, '有桥即可用');
  eq(typeof apiMod.listWorkspaceDir, 'function', 'api.ts re-export listWorkspaceDir');
  const root = await apiMod.listWorkspaceDir({ sessionId: 's1', relDir: '' });
  eq(payloads[0], { sessionId: 's1', relDir: '' }, '根目录 payload 含 relDir 空串');
  eq(root.entries.map((e) => e.path), ['src']);
  await apiMod.listWorkspaceDir({ sessionId: 's1', relDir: 'src', showHidden: true, root: '/r', workspaceRoot: '/w' });
  eq(payloads[1], { sessionId: 's1', relDir: 'src', root: '/r', workspaceRoot: '/w', showHidden: true }, '显式 true 才带 showHidden');
  await apiMod.listWorkspaceDir({ sessionId: 's1', relDir: 'src', showHidden: 'yes' });
  eq(payloads[2], { sessionId: 's1', relDir: 'src' }, '非布尔真值不带 showHidden');
  await assert.rejects(apiMod.listWorkspaceDir({ sessionId: 's1', relDir: '../x' }), /目录路径不合法/);
  await assert.rejects(apiMod.listWorkspaceDir({ sessionId: 's1', relDir: '/abs' }), /相对路径/);
  await assert.rejects(apiMod.listWorkspaceDir({ sessionId: '', relDir: '' }), /会话 ID/);
  globalThis.electronAPI = {};
  eq(dirApi.hasWorkspaceDirBridge(), false, '缺 listWorkspaceDir 桥');
  await assert.rejects(apiMod.listWorkspaceDir({ sessionId: 's1', relDir: '' }), /不可用/);
  delete globalThis.electronAPI;
}

// ── ⑤ hook + 真实文件树：根目录首屏 / 展开加载 / 搜索与仅变更回退 / watcher / 隐藏开关 ──
async function lazyIntegrationTest() {
  const dirCalls = [];
  const listCalls = [];
  let watcherListener = null;
  let watcherOff = 0;
  const rootEntries = (showHidden) => [
    { name: 'src', path: 'src', type: 'dir' },
    { name: 'docs', path: 'docs', type: 'dir' },
    { name: 'other', path: 'other', type: 'dir' },
    { name: 'README.md', path: 'README.md', type: 'file', size: 5 },
    ...Array.from({ length: 10 }, (_, i) => ({
      name: `r${String(i).padStart(2, '0')}.txt`, path: `r${String(i).padStart(2, '0')}.txt`, type: 'file', size: 1,
    })),
    ...(showHidden ? [{ name: '.env', path: '.env', type: 'file', size: 3 }] : []),
  ];
  const dirs = {
    '': rootEntries,
    src: () => [
      { name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 },
      { name: 'deep', path: 'src/deep', type: 'dir' },
    ],
    'src/deep': () => [{ name: 'b.ts', path: 'src/deep/b.ts', type: 'file', size: 20 }],
    docs: () => [{ name: 'x.md', path: 'docs/x.md', type: 'file', size: 30 }],
    other: () => [{ name: 'z.ts', path: 'other/z.ts', type: 'file', size: 40 }],
  };
  const fullList = ['src/a.ts', 'src/deep/b.ts', 'docs/x.md', 'other/z.ts', 'README.md', 'r00.txt'];
  globalThis.electronAPI = {
    listWorkspaceDir: async (payload) => {
      dirCalls.push(payload);
      const key = payload.relDir || '';
      if (key === '') {
        const entries = rootEntries(payload.showHidden === true);
        return { ok: true, data: { entries, truncated: false, total: entries.length } };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      }
      const maker = dirs[key];
      if (typeof maker !== 'function') return { ok: false, error: 'directory not found' };
      const entries = maker();
      return { ok: true, data: { entries, truncated: false, total: entries.length } };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    },
    listWorkspaceFiles: async (payload) => {
      listCalls.push(payload);
      return { ok: true, data: fullList.slice() };
    },
    onWorkspaceFilesChanged: (cb) => {
      watcherListener = cb;
      return () => { watcherOff += 1; };
    },
  };
  const harness = createHarness([true, 'sess-lazy'], {
    gitEntries: [{ path: 'other/z.ts', status: 'M' }],
  });
  await harness.mount();
  eq(dirCalls, [{ sessionId: 'sess-lazy', relDir: '' }], '首屏只拉根目录一次');
  eq(listCalls.length, 0, '懒加载首屏不触发全量 listWorkspaceFiles');
  eq(harness.state().workspaceFiles.map((e) => e.path).slice(0, 3), ['README.md', 'docs', 'other'],
    '根条目含显式目录（空目录 / 未展开目录也可见）');
  ok(harness.state().workspaceFiles.some((e) => e.path === 'src' && e.type === 'dir'), '目录条目 type=dir');
  eq(byTestId(harness.tree(), 'file-tree-dir').map((el) => el.props['data-path']).sort(), ['docs', 'other', 'src'],
    '首屏只显示根目录的直接目录行');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/a.ts'), false,
    '懒加载默认折叠，不显示未加载子项');
  const otherDirRow = byTestId(harness.tree(), 'file-tree-dir').find((el) => el.props['data-path'] === 'other');
  ok(findAll(otherDirRow, (el) => el.props['data-testid'] === 'file-tree-dir-changed' && el.props['data-status'] === 'M').length === 1,
    '未加载目录仍按 git entries 聚合变更字母（不回归 Git 字母）');
  ok(typeof watcherListener === 'function', '懒加载首载也订阅 watcher');

  await harness.clickDir('src');
  eq(dirCalls[1], { sessionId: 'sess-lazy', relDir: 'src' }, '展开目录才请求其直接子项');
  eq(dirCalls.length, 2, '展开只发一次目录请求');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/a.ts'), true,
    '展开后子文件进入树');
  eq(byTestId(harness.tree(), 'file-tree-dir').some((el) => el.props['data-path'] === 'src/deep'), true,
    '展开后子目录行出现');

  // ── R33 PERF：展开态补齐 effect 收敛依赖 —— 纯重渲染不再重复 ensureDirLoaded ──────
  // 包一层宿主计数（同一宿主复用同一包装对象，避免自己制造 lazyHost 身份变化）。
  let ensureCalls = 0;
  const realGetActiveHost = lazyTree.getActiveLazyTreeHost;
  let wrappedHost = null;
  let wrappedFrom = null;
  lazyTree.getActiveLazyTreeHost = () => {
    const host = realGetActiveHost();
    if (!host) return host;
    if (wrappedFrom !== host) {
      wrappedFrom = host;
      wrappedHost = {
        isLazy: () => host.isLazy(),
        requestDir: (relDir) => host.requestDir(relDir),
        ensureDirLoaded: (relDir) => { ensureCalls += 1; host.ensureDirLoaded(relDir); },
        setFullListNeeded: (needed, source) => host.setFullListNeeded(needed, source),
      };
    }
    return wrappedHost;
  };
  try {
    harness.rerender(); // 吸收 lazyHost 换成计数包装的身份变化（effect 允许因此跑一次）
    await harness.settle();
    const ensureBefore = ensureCalls;
    harness.rerender();
    await harness.settle();
    harness.rerender();
    await harness.settle();
    eq(ensureCalls - ensureBefore, 0, 'R33：同一展开集合下纯重渲染不再重复 ensureDirLoaded（effect 有依赖）');
    await harness.clickDir('src/deep');
    ok(ensureCalls > ensureBefore, 'R33：展开集合变化后 effect 仍会补齐新展开目录');
  } finally {
    lazyTree.getActiveLazyTreeHost = realGetActiveHost;
  }
  eq(dirCalls[2], { sessionId: 'sess-lazy', relDir: 'src/deep' }, '第二层展开按需加载');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'), true);

  // watcher：只重取已加载目录（'', src, src/deep），不拉全量；展开态 / 滚动保持。
  const treeRowsBefore = byRole(harness.tree(), 'treeitem').map((el) => el.props['data-tree-key']);
  await harness.scrollTo(280);
  const scrolledFirstKey = byRole(harness.tree(), 'treeitem')[0]?.props['data-tree-key'];
  ok(treeRowsBefore.length > 0 && scrolledFirstKey !== treeRowsBefore[0], '滚动到 280 后虚拟窗口起点后移');
  const dirBefore = dirCalls.length;
  watcherListener({ sessionId: 'sess-lazy' });
  await harness.settle();
  eq(dirCalls.length - dirBefore, 3, 'watcher 事件只重取已加载的 3 个目录');
  eq(dirCalls.slice(dirBefore).map((p) => p.relDir).sort(), ['', 'src', 'src/deep'], '重取集合 = 已加载目录');
  eq(listCalls.length, 0, 'watcher 懒加载态不触发全量列表');
  eq(harness.state().filesLoading, false, 'watcher 自动刷新不置 loading（旧数据保持可见）');
  eq(byRole(harness.tree(), 'treeitem')[0]?.props['data-tree-key'], scrolledFirstKey, '刷新后滚动位置保持');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'), true,
    '刷新后展开态保持');

  // 搜索：需要全量 ⇒ listWorkspaceFiles；能命中未加载目录 other/z.ts。
  await harness.typeQuery('z.ts');
  ok(listCalls.length >= 1, '搜索触发 listWorkspaceFiles 全量回退');
  eq(listCalls[listCalls.length - 1].sessionId, 'sess-lazy');
  eq(harness.state().workspaceFiles.some((e) => e.path === 'other/z.ts'), true, '全量回退后命中未加载目录文件');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'other/z.ts'), true,
    '搜索结果渲染未加载目录文件');
  const listCallsAfterSearch = listCalls.length;
  const dirCallsBeforeClear = dirCalls.length;
  await harness.typeQuery('');
  eq(harness.state().workspaceFiles.some((e) => e.path === 'other/z.ts'), false, '清空搜索回到懒加载缓存条目');
  eq(listCalls.length, listCallsAfterSearch, '清空搜索不再拉全量');
  ok(dirCalls.length > dirCallsBeforeClear, '退出全量回退后重取已加载目录');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'), true,
    '清空搜索后展开态保持');

  // 仅变更：同样走全量回退，关闭后回懒加载。
  const beforeChanged = listCalls.length;
  await harness.toggleChanged();
  ok(listCalls.length > beforeChanged, '仅变更触发全量回退');
  await harness.toggleChanged();
  ok(harness.state().workspaceFiles.some((e) => e.path === 'src/a.ts'), '关闭仅变更回到懒加载条目');

  // 隐藏开关：按新口径重取根 + 已加载目录；展开态保持；.env 出现/消失。
  const hiddenBefore = dirCalls.length;
  await harness.state().setShowHidden(true);
  await harness.settle();
  const hiddenCalls = dirCalls.slice(hiddenBefore);
  ok(hiddenCalls.length >= 2 && hiddenCalls.every((p) => p.showHidden === true), '隐藏开关切换以 showHidden=true 重取');
  ok(hiddenCalls.some((p) => p.relDir === ''), '隐藏开关重取根目录');
  ok(harness.state().workspaceFiles.some((e) => e.path === '.env'), 'showHidden=true 后 .env 出现');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'), true,
    '隐藏开关切换后展开态保持');
  await harness.state().setShowHidden(false);
  await harness.settle();
  eq(harness.state().workspaceFiles.some((e) => e.path === '.env'), false, '关闭隐藏开关 .env 消失');
  harness.unmount();
  eq(watcherOff, 1, '卸载退订 watcher');
  delete globalThis.electronAPI;
}

// ── ⑥ 缺 listWorkspaceDir 的旧桥：退回既有全量列表（行为兼容）────────────────
async function legacyFallbackTest() {
  const listCalls = [];
  globalThis.electronAPI = {
    listWorkspaceFiles: async (payload) => {
      listCalls.push(payload);
      return { ok: true, data: ['src/a.ts', 'src/deep/b.ts', 'docs/x.md', 'README.md'] };
    },
  };
  const harness = createHarness([true, 'sess-legacy']);
  await harness.mount();
  eq(listCalls, [{ sessionId: 'sess-legacy' }], '旧桥只调既有全量 listWorkspaceFiles');
  eq(harness.state().workspaceFiles.map((e) => e.path), ['src/a.ts', 'src/deep/b.ts', 'docs/x.md', 'README.md']);
  eq(harness.state().workspaceFiles.every((e) => e.type === 'file'), true, '旧全量条目仍为 file 类型');
  eq(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'), true,
    '旧全量模式 depth<2 默认展开行为不变');
  harness.unmount();
  delete globalThis.electronAPI;
}

// ── ⑦ dev-mock：同源夹具派生目录列举（默认 / 隐藏 / 越界）──────────────────────
async function devMockTest() {
  const channelDeps = loadTs(resolve(here, '..', 'dev-mock', 'channel-deps.ts'));
  const mock = loadTs(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'), {
    './mock-data': {},
    './channel-deps': channelDeps,
    '../utils/workstation-playbooks': loadTs(resolve(here, '..', 'utils', 'workstation-playbooks.ts')),
    './local-agent-channels-parts': { createMockProviders: () => [] },
  });
  const root = mock.mockWorkspaceDirListing('', false);
  eq(root.ok, true);
  eq(root.data.entries.map((e) => e.path), ['apps'], 'dev-mock 根目录只有 apps 目录');
  eq(root.data.entries[0].type, 'dir');
  const apps = mock.mockWorkspaceDirListing('apps', false);
  eq(apps.data.entries.map((e) => e.path), ['apps/executor-desktop']);
  const src = mock.mockWorkspaceDirListing('apps/executor-desktop/src', false);
  ok(src.data.entries.some((e) => e.path === 'apps/executor-desktop/src/renderer' && e.type === 'dir'));
  const hidden = mock.mockWorkspaceDirListing('', true);
  ok(hidden.data.entries.some((e) => e.path === '.env' && e.type === 'file'), 'dev-mock showHidden 含 .env');
  ok(hidden.data.entries.some((e) => e.path === '.github' && e.type === 'dir'), 'dev-mock showHidden 含 .github');
  eq(mock.mockWorkspaceDirListing('.github', true).data.entries.map((e) => e.path), ['.github/config.yml']);
  eq(mock.mockWorkspaceDirListing('', false).data.entries.some((e) => e.path === '.env'), false);
  eq(mock.mockWorkspaceDirListing('../x', false).ok, false, 'dev-mock 拒越界 relDir');
  eq(mock.mockWorkspaceDirListing('/etc', false).ok, false, 'dev-mock 拒绝对路径 relDir');
  eq(mock.mockWorkspaceDirListing('nope', false).ok, false, 'dev-mock 不存在目录报错');
  const deps = {
    state: { sessions: {}, configState: { gitWriteEnabled: true } },
    listeners: { agent: new Set(), status: new Set(), log: new Set(), history: new Set(), config: new Set() },
    emitAgent: () => {}, emitStatus: () => {}, now: 0, iso: () => '',
    clone: (value) => value, toSummary: () => ({}),
  };
  const channels = mock.createLocalAgentChannels(deps);
  const viaChannel = await channels.listWorkspaceDir({ relDir: '', showHidden: false });
  eq(viaChannel.ok, true);
  eq(viaChannel.data.entries.map((e) => e.path), ['apps']);
  const viaHidden = await channels.listWorkspaceDir({ relDir: '', showHidden: true });
  ok(viaHidden.data.entries.some((e) => e.path === '.env'));
}

// ── ⑧ preload 投影 + 桥参数白名单（真实 preload 模块，electron 替身）──────────────
async function preloadBridgeTest() {
  const preloadFile = resolve(here, '..', '..', 'preload', 'index.ts');
  const calls = [];
  let exposed = null;
  const electronMock = {
    contextBridge: { exposeInMainWorld: (name, api) => { if (name === 'electronAPI') exposed = api; } },
    ipcRenderer: {
      sendSync: () => null,
      on: () => () => undefined,
      removeListener: () => undefined,
      invoke: async (channel, payload) => {
        calls.push([channel, payload]);
        if (channel === 'localAgent:listWorkspaceDir') {
          return {
            ok: true,
            data: {
              entries: [
                { name: 'src', path: 'src', type: 'dir' },
                { name: 'a.ts', path: 'a.ts', type: 'file', size: 5.9 },
                { name: 'abs', path: '/etc/passwd', type: 'file' },
                { name: 'up', path: '../x', type: 'file' },
                { name: 'git', path: '.git/config', type: 'file' },
                { name: 'b.ts', path: 'b.ts', type: 'file', size: -1 },
              ],
              total: 5,
              truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
            },
          };
        }
        return {};
      },
    },
  };
  const preload = loadTs(preloadFile, {
    electron: electronMock,
    './bridge-args': loadTs(resolve(here, '..', '..', 'preload', 'bridge-args.ts')),
    './local-app-control-view': loadTs(resolve(here, '..', '..', 'preload', 'local-app-control-view.ts')),
    '../main/switch-tab-buffer': loadTs(resolve(here, '..', '..', 'main', 'switch-tab-buffer.ts')),
  }, `${readFileSync(preloadFile, 'utf8')}\nexport { projectWorkspaceDirListing };\n`);
  ok(typeof exposed === 'object' && exposed !== null, 'preload 暴露 electronAPI');
  ok(typeof exposed.listWorkspaceDir === 'function', 'electronAPI.listWorkspaceDir 已暴露');

  const projected = preload.projectWorkspaceDirListing({
    entries: [
      { name: 'src', path: 'src', type: 'dir' },
      { name: 'a.ts', path: 'a.ts', type: 'file', size: 5.9 },
      { name: 'abs', path: '/etc/passwd', type: 'file' },
      { name: 'up', path: '../x', type: 'file' },
      { name: 'win', path: 'C:\\secret', type: 'file' },
      { name: 'git', path: '.git/config', type: 'file' },
      { name: 'b.ts', path: 'b.ts', type: 'file', size: -1 },
      { name: 'dup', path: 'b.ts', type: 'file', size: 1 },
      { name: 'bad', path: 'src/nested/x.ts', type: 'file' },
      { name: 'weird', path: 'weird', type: 'symlink' },
    ],
    total: 5,
    truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  });
  eq(projected.entries.map((e) => e.path), ['src', 'a.ts', 'b.ts'], 'preload 投影丢弃绝对路径/越界/保留目录/坏形状');
  eq(projected.entries[0], { name: 'src', path: 'src', type: 'dir' }, '目录条目无 size');
  eq(projected.entries[1], { name: 'a.ts', path: 'a.ts', type: 'file', size: 5 }, '文件 size 取整');
  eq(projected.entries[2], { name: 'b.ts', path: 'b.ts', type: 'file' }, '非法 size 省略');
  eq(projected.total, 5);
  eq(projected.truncated, true, 'total > 投影后条数 → truncated');
  const many = preload.projectWorkspaceDirListing({
    entries: Array.from({ length: 250 }, (_, i) => ({ name: `f${i}.txt`, path: `f${i}.txt`, type: 'file' })),
    total: 250,
    truncated: true,  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
  });
  eq(many.entries.length, 200, 'preload 投影单层上限 200');
  eq(many.truncated, true);
  eq(preload.projectWorkspaceDirListing(null), { entries: [], truncated: false, total: 0 }, '坏投影载荷空结果');  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状

  const res = await exposed.listWorkspaceDir({ sessionId: 's1', relDir: 'src', showHidden: true, root: '/r' });
  const call = calls.find(([channel]) => channel === 'localAgent:listWorkspaceDir');
  ok(Array.isArray(call), 'preload 调用固定通道 localAgent:listWorkspaceDir');
  eq(call[1], { sessionId: 's1', relDir: 'src', root: '/r', showHidden: true }, 'preload payload 白名单 + 严格布尔 showHidden');
  eq(res.ok, true);
  eq(res.data.entries.map((e) => e.path), ['src', 'a.ts', 'b.ts'], '桥返回值经过投影');
  await exposed.listWorkspaceDir({ sessionId: 's1', relDir: '', showHidden: 'yes' });
  const second = calls.filter(([channel]) => channel === 'localAgent:listWorkspaceDir')[1];
  eq(second[1], { sessionId: 's1', relDir: '' }, '非布尔 showHidden 不进入 payload');
}

// ── ⑧ 接线静态钉子：preload / d.ts / types / smoke 白名单 ─────────────────────
{
  const preload = source('../../preload/index.ts');
  ok(preload.includes("ipcRenderer.invoke('localAgent:listWorkspaceDir'"), 'preload 调用固定通道');
  ok(preload.includes('projectWorkspaceDirListing(data)'), 'preload 接入投影');
  ok(preload.includes('listWorkspaceDir:'), 'preload 暴露 listWorkspaceDir');
  ok(preload.includes('relDir: asString('), 'preload 投影 relDir 白名单');
  const dts = source('../electron-api.d.ts');
  ok(dts.includes('listWorkspaceDir?:'), 'd.ts 声明可选方法（旧 preload 缺桥兼容）');
  ok(dts.includes('WorkspaceDirListingView') && dts.includes('WorkspaceDirEntryView'), 'd.ts 目录类型');
  ok(source('types.ts').includes('listWorkspaceDir?:'), 'LocalAgentBridge 同步可选通道');
  ok(source('types.ts').includes('WorkspaceDirListInput'), 'types 目录输入类型');
  ok(source('../../main/local-agent/ipc.ts').includes("ipcMain.handle('localAgent:listWorkspaceDir'"), '主进程注册新通道');
  ok(source('../../main/local-agent/workspace.ts').includes('export function listWorkspaceDir('), '主进程目录列举实现');
  ok(readFileSync(resolve(here, '../../../e2e/desktop-smoke.spec.js'), 'utf8').includes("'listWorkspaceDir'"),
    '新通道进入 desktop-smoke 白名单');
  ok(source('components/useWorkspaceFileContext.ts').includes("from '../workspace-lazy-tree'"), 'hook 接线懒加载模型');
  ok(source('components/WorkspaceFileTreeView.tsx').includes('getActiveLazyTreeHost()'), '文件树读取懒加载宿主');
  ok(source('api.ts').includes("from './workspace-dir-api'"), 'api.ts 导出目录懒加载薄封装');
}

try {
  // 聚合入口里前面的 selftest 可能留下无 addEventListener 的 window/document 替身；
  // 本 selftest 与 file-tree-hidden 同口径：无 window/document 时 hook 跳过 focus 订阅。
  delete globalThis.window;
  delete globalThis.document;
  await lazyIntegrationTest();
  await legacyFallbackTest();
  await devMockTest();
  await preloadBridgeTest();
} finally {
  if (priorElectronAPI === undefined) delete globalThis.electronAPI;
  else globalThis.electronAPI = priorElectronAPI;
  if (priorLocalStorage === undefined) delete globalThis.localStorage;
  else Object.defineProperty(globalThis, 'localStorage', { value: priorLocalStorage, configurable: true });
  if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
  if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument);
}

console.log(`workspace-lazy-tree selftest passed (${checks} checks)`);
