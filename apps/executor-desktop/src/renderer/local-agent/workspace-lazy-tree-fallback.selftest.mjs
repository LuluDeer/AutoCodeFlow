/**
 * R31 懒加载全量回退自检（搜索 / 仅看变更 / 外层仅变更 / loading / error / 重试）。
 * 入口：node src/renderer/local-agent/workspace-lazy-tree-fallback.selftest.mjs（apps/executor-desktop 下）。
 *
 * 用真实 `LazyWorkspaceTreeModel` + 真实 `useWorkspaceFileContext` + 真实
 * `WorkspaceFileTreeView`（最小 React 替身），并按 FilesTreePanel 的门控
 * （!filesError && !filesLoading && visibleFiles.length > 0）挂载/卸载树，
 * 以复现「全量 loading/error 期间树被卸载」的状态保留问题。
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
    throw new Error(`workspace-lazy-tree-fallback selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 模块装载（与 workspace-lazy-tree.selftest 同口径）───────────────────────────
const lazyTree = loadTs(resolve(here, 'workspace-lazy-tree.ts'));
const fileTreeTexts = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const fileTreeStatus = loadTs(resolve(here, 'file-tree-status.ts'), { './file-tree-texts': fileTreeTexts });
const fileTreeFilter = loadTs(resolve(here, 'file-tree-git-filter.ts'), { './file-tree-status': fileTreeStatus });
const fileTreeKeyboard = loadTs(resolve(here, 'file-tree-keyboard.ts'));
const fileTreeGuide = loadTs(resolve(here, 'file-tree-guide.ts'));
const fileTreeVirtual = loadTs(resolve(here, 'file-tree-virtual.ts'));
const contextBudget = loadTs(resolve(here, 'context-budget.ts'));
const vm = loadTs(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: 'relay-local' },
  './context-budget': contextBudget,
  './followup-texts': { tFollow: (key) => key },
});

// ── 最小 React 替身（支持卸载 reset，用于复现树被门控卸载后重挂）──────────────
function createReactRuntime() {
  let slots = [];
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
    useMemo(factory) { return factory(); },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
  };
  return {
    react,
    beginRender() { cursor = 0; },
    takeEffects() { const list = effects; effects = []; return list; },
    hasPending() { return pending; },
    clearPending() { pending = false; },
    reset() { slots = []; cursor = 0; effects = []; pending = false; },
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
  hasWorkspaceFileBridge: () => true,
  hasWorkspaceDirBridge: () => true,
  hasWorkspaceFileReadBridge: () => true,
  isPlatformConnected: async () => true,
  listWorkspaceDir: async (payload) => {
    const res = await globalThis.electronAPI.listWorkspaceDir(payload);
    if (!res || res.ok !== true) throw new Error((res && res.error) || 'listWorkspaceDir failed');
    return res.data;
  },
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

// ── 夹具：根目录懒加载条目 / 全量列表（含未加载目录里的文件）─────────────────────
const ROOT_ENTRIES = [
  { name: 'src', path: 'src', type: 'dir' },
  { name: 'docs', path: 'docs', type: 'dir' },
  { name: 'README.md', path: 'README.md', type: 'file', size: 5 },
];
const SRC_ENTRIES = [{ name: 'a.ts', path: 'src/a.ts', type: 'file', size: 10 }];
const FULL_ENTRIES = [
  { path: 'src/a.ts', type: 'file', size: 10 },
  { path: 'src/deep/b.ts', type: 'file', size: 20 },
  { path: 'docs/x.md', type: 'file', size: 30 },
  { path: 'other/z.ts', type: 'file', size: 40 },
  { path: 'README.md', type: 'file', size: 5 },
];

function installBridge() {
  const state = { dirCalls: [], listCalls: [], pendingListAll: [], watcher: null };
  globalThis.electronAPI = {
    listWorkspaceDir: async (payload) => {
      state.dirCalls.push(payload);
      const key = payload.relDir || '';
      if (key === '') return { ok: true, data: { entries: ROOT_ENTRIES, truncated: false, total: ROOT_ENTRIES.length } };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      if (key === 'src') return { ok: true, data: { entries: SRC_ENTRIES, truncated: false, total: SRC_ENTRIES.length } };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      return { ok: false, error: 'directory not found' };
    },
    listWorkspaceFiles: (payload) => {
      state.listCalls.push(payload);
      return new Promise((resolve) => { state.pendingListAll.push(resolve); });
    },
    onWorkspaceFilesChanged: (cb) => { state.watcher = cb; return () => {}; },
  };
  return state;
}
const resolveFull = (bridge, entries = FULL_ENTRIES) => {
  const pending = bridge.pendingListAll.shift();
  assert.ok(pending, '没有待决的全量 listWorkspaceFiles 请求');
  pending({ ok: true, data: entries });
};
const rejectFull = (bridge, error = 'boom') => {
  const pending = bridge.pendingListAll.shift();
  assert.ok(pending, '没有待决的全量 listWorkspaceFiles 请求');
  pending({ ok: false, error });
};

/**
 * 驱动真实 hook + 真实树。树挂载条件模拟 FilesTreePanel：
 * `!filesError && !filesLoading && visibleFiles.length > 0`。
 */
function createHarness(options = {}) {
  const { changedPaths = [], gitEntries = [] } = options;
  const hookRuntime = createReactRuntime();
  const viewRuntime = createReactRuntime();
  const hookModule = loadHookModule(hookRuntime.react);
  const viewModule = loadViewModule(createReactStub(viewRuntime.react));
  let hookState = null;
  let tree = null;
  let filterQuery = '';
  let viewMounted = false;
  const hookCleanups = [];
  let viewCleanups = [];

  const hookRender = () => {
    hookRuntime.beginRender();
    hookState = hookModule.useWorkspaceFileContext(true, 'sess-fallback');
    for (const effect of hookRuntime.takeEffects()) {
      const off = effect();
      if (typeof off === 'function') hookCleanups.push(off);
    }
  };
  const unmountView = () => {
    if (!viewMounted) return;
    viewMounted = false;
    for (const off of viewCleanups.splice(0)) off();
    viewRuntime.reset();
    tree = null;
  };
  const viewRender = () => {
    if (!hookState || hookState.filesError || hookState.filesLoading || hookState.workspaceFiles.length === 0) {
      unmountView();
      return;
    }
    if (!viewMounted) {
      viewMounted = true;
      viewRuntime.reset();
      viewCleanups = [];
    }
    viewRuntime.beginRender();
    tree = viewModule.WorkspaceFileTreeView({
      entries: hookState.workspaceFiles,
      selectedPaths: hookState.selectedPaths,
      changedPaths,
      gitEntries,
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
  const settle = async (rounds = 120) => {
    let idle = 0;
    for (let i = 0; i < rounds && idle < 5; i += 1) {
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
    rerender: async () => { hookRender(); viewRender(); await settle(); },
    setQuery: async (value) => { filterQuery = value; viewRender(); await settle(); },
    clickTestId: async (id) => {
      const el = byTestId(tree, id)[0];
      assert.ok(el, `找不到 ${id}`);
      el.props.onClick();
      await settle();
    },
    unmount: () => {
      unmountView();
      for (const off of hookCleanups.splice(0)) off();
    },
  };
}

const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const priorElectronAPI = globalThis.electronAPI;

async function run() {
  // 无 window/document：跳过 hook 的 focus/visibility 监听（与 workspace-lazy-tree.selftest 同口径）。
  delete globalThis.window;
  delete globalThis.document;

  // ── ① 模型层：全量在途 loading / 失败 error 不吞 / 同值不自动重试 / 手动重试 ──
  {
    const calls = [];
    let rejectNext = null;
    let resolveNext = null;
    const model = new lazyTree.LazyWorkspaceTreeModel({
      listDir: async () => ({ entries: [], truncated: false, total: 0 }),  // mutation-residue-ok: 空目录早退：零条目零总量且未截断，属正常返回形状
      listAll: () => {
        calls.push(1);
        return new Promise((resolve, reject) => { resolveNext = resolve; rejectNext = reject; });
      },
      onUpdate: () => {},
    });
    await model.init();
    const first = model.setFullNeeded(true);
    eq(model.getSnapshot().fullMode, true, '进入全量回退');
    eq(model.getSnapshot().loading, true, '全量在途 snapshot.loading=true（loading 态可见）');
    eq(model.getSnapshot().error, null, '在途不残留错误');
    rejectNext(new Error('boom'));
    await first;
    eq(model.getSnapshot().loading, false, '失败后 loading 收尾');
    eq(model.getSnapshot().error, 'boom', '全量失败不吞错，snapshot.error 可见');
    await model.setFullNeeded(true);
    eq(calls.length, 1, '同值 setFullNeeded(true) 不自动重试');
    await model.refresh({ auto: true });
    eq(calls.length, 1, 'auto 刷新失败后不自动重试');
    const manual = model.refresh();
    eq(model.getSnapshot().loading, true, '手动重试重新进入 loading');
    eq(model.getSnapshot().error, null, '重试开始时清旧错误');
    resolveNext({ entries: [{ path: 'other/z.ts', type: 'file', size: 40 }], truncated: false, total: 1 });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    await manual;
    eq(calls.length, 2, '手动 refresh 触发重试');
    eq(model.getSnapshot().loading, false, '重试成功 loading=false');
    eq(model.getSnapshot().error, null, '重试成功清空 error');
    eq(model.getSnapshot().entries.map((entry) => entry.path), ['other/z.ts'], '重试成功拿到全量条目');
    await model.setFullNeeded(false);
    eq(model.getSnapshot().fullMode, false, '退出全量回退回到懒加载');
    model.dispose();
  }

  // ── ② 搜索触发全量：loading 可见 → 成功后命中未加载目录 → 清空回懒加载 ──────
  {
    const bridge = installBridge();
    const harness = createHarness();
    await harness.mount();
    eq(bridge.listCalls.length, 0, '首屏懒加载不拉全量');
    eq(harness.tree() !== null, true, '首屏树已挂载');
    eq(harness.state().filesLoading, false);

    await harness.setQuery('b.ts');
    eq(bridge.listCalls.length, 1, '搜索触发全量 listWorkspaceFiles');
    eq(harness.state().filesLoading, true, '全量在途 hook.filesLoading=true（loading 态可见）');
    eq(harness.state().filesError, null, 'loading 期间无错误');
    eq(harness.tree(), null, 'loading 期间 FilesTreePanel 门控卸载树');

    resolveFull(bridge);
    await harness.settle();
    eq(harness.state().filesLoading, false, '全量成功后 loading=false');
    eq(harness.state().filesError, null, '全量成功后无错误');
    ok(harness.state().workspaceFiles.some((entry) => entry.path === 'src/deep/b.ts'), '全量回退后命中未加载目录文件');
    ok(harness.tree() !== null, '全量成功后树重新挂载');
    ok(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'),
      '搜索结果渲染未加载目录文件');
    eq(byTestId(harness.tree(), 'file-tree-loading').length, 0, 'loading 结束后 loading 文案消失');

    await harness.setQuery('');
    eq(bridge.listCalls.length, 1, '清空搜索不再拉全量');
    ok(harness.state().workspaceFiles.every((entry) => entry.path !== 'src/deep/b.ts'), '清空搜索回到懒加载缓存条目');
    ok(harness.state().workspaceFiles.some((entry) => entry.path === 'src'), '懒加载缓存根条目保留');
    harness.unmount();
  }

  // ── ③ 仅看变更（树内）触发全量：loading 卸载树后 onlyChanged 仍保留 ───────────
  {
    const bridge = installBridge();
    const harness = createHarness({ changedPaths: ['src/deep/b.ts'] });
    await harness.mount();
    eq(bridge.listCalls.length, 0, '懒加载首屏不拉全量');
    ok(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts') === false,
      '未加载目录里的变更文件尚不可见');

    await harness.clickTestId('file-tree-changed-toggle');
    eq(bridge.listCalls.length, 1, '仅看变更触发全量 listWorkspaceFiles');
    eq(harness.state().filesLoading, true, '仅变更全量在途 filesLoading=true');
    eq(harness.tree(), null, 'loading 期间树被卸载（仅变更状态需保留）');

    resolveFull(bridge);
    await harness.settle();
    eq(harness.state().filesLoading, false, '仅变更全量成功 loading=false');
    ok(harness.tree() !== null, '成功后树重新挂载');
    const toggle = byTestId(harness.tree(), 'file-tree-changed-toggle')[0];
    eq(toggle.props['aria-pressed'], true, '树卸载重挂后「仅看变更」仍为按下态');
    ok(byTestId(harness.tree(), 'file-tree-file').some((el) => el.props['data-path'] === 'src/deep/b.ts'),
      '仅变更命中未加载目录里的变更文件');
    eq(bridge.listCalls.length, 1, '树重挂后不重复拉全量（同来源需求幂等）');

    await harness.clickTestId('file-tree-changed-toggle');
    eq(bridge.listCalls.length, 1, '关闭仅变更不拉全量');
    ok(harness.state().workspaceFiles.every((entry) => entry.path !== 'src/deep/b.ts'),
      '关闭仅变更回到懒加载缓存条目');
    eq(byTestId(harness.tree(), 'file-tree-changed-toggle')[0].props['aria-pressed'], false, '仅变更已关闭');
    harness.unmount();
  }

  // ── ④ 全量失败 → 错误态 → 不自动重试 → 手动重试成功 ──────────────────────────
  {
    const bridge = installBridge();
    const harness = createHarness();
    await harness.mount();
    await harness.setQuery('z.ts');
    eq(bridge.listCalls.length, 1, '搜索触发全量（失败用例）');
    rejectFull(bridge, 'boom');
    await harness.settle();
    eq(harness.state().filesError, 'boom', '全量失败不吞错：filesError 带出错误文案');
    eq(harness.state().filesLoading, false, '失败后 loading 收尾');
    eq(harness.tree(), null, '错误态下 FilesTreePanel 门控卸载树');
    eq(bridge.listCalls.length, 1);

    await harness.state().refreshFiles({ auto: true });
    await harness.settle();
    eq(bridge.listCalls.length, 1, 'auto 刷新在失败后不自动重试');
    if (typeof bridge.watcher === 'function') {
      bridge.watcher({ sessionId: 'sess-fallback' });
      await harness.settle();
    }
    eq(bridge.listCalls.length, 1, 'watcher 自动刷新在失败后不自动重试');
    await harness.rerender();
    eq(bridge.listCalls.length, 1, '重渲染不会自动重试失败的全量');

    const retryPromise = harness.state().refreshFiles();
    await harness.settle();
    eq(bridge.listCalls.length, 2, '手动 refreshFiles 触发重试');
    eq(harness.state().filesLoading, true, '重试在途 loading 可见');
    eq(harness.state().filesError, null, '重试开始清掉旧错误');
    resolveFull(bridge);
    await harness.settle();
    await retryPromise;
    eq(harness.state().filesError, null, '重试成功错误态清除');
    eq(harness.state().filesLoading, false, '重试成功 loading 收尾');
    ok(harness.state().workspaceFiles.some((entry) => entry.path === 'other/z.ts'), '重试成功命中未加载目录文件');
    ok(harness.tree() !== null, '重试成功后树重新挂载');
    harness.unmount();
  }

  // ── ⑤ 外层「仅变更」来源 key：按来源聚合，互不误清；全部清零才退出全量 ───────
  {
    const bridge = installBridge();
    const harness = createHarness();
    await harness.mount();
    eq(bridge.listCalls.length, 0);

    lazyTree.setLazyTreeFullListDemand(lazyTree.LAZY_TREE_DEMAND_INSPECTOR_CHANGED, true);
    await harness.settle();
    eq(bridge.listCalls.length, 1, '外层「仅变更」登记来源即触发全量回退');
    eq(harness.state().filesLoading, true, '外层仅变更全量在途 loading 可见');

    await harness.setQuery('z.ts');
    eq(bridge.listCalls.length, 1, '另一来源加入时聚合仍为 true，不重复拉全量');
    resolveFull(bridge);
    await harness.settle();
    eq(harness.state().filesLoading, false);
    ok(harness.state().workspaceFiles.some((entry) => entry.path === 'other/z.ts'), '外层仅变更命中未加载目录文件');

    lazyTree.setLazyTreeFullListDemand(lazyTree.LAZY_TREE_DEMAND_INSPECTOR_CHANGED, false);
    await harness.settle();
    eq(harness.state().workspaceFiles.some((entry) => entry.path === 'other/z.ts'), true,
      '另一来源（搜索）仍需要全量时，清掉外层来源不退出全量');
    eq(bridge.listCalls.length, 1, '清掉一个来源不重新拉全量');

    await harness.setQuery('');
    await harness.settle();
    eq(harness.state().workspaceFiles.some((entry) => entry.path === 'other/z.ts'), false,
      '全部来源清零后退出全量回退，回到懒加载缓存');
    harness.unmount();
    // 卸载后清掉外层来源不应报错/影响后续。
    lazyTree.setLazyTreeFullListDemand(lazyTree.LAZY_TREE_DEMAND_INSPECTOR_CHANGED, false);
  }

  // ── ⑥ 接线锚点：外层 fileFilter 登记 / 重试按钮 / loading 文案 / 树来源 key ──
  {
    const filesContent = source('components/InspectorFilesContent.tsx');
    ok(filesContent.includes('setInspectorChangedFullListDemand(fileFilter === \'changed\')'),
      'InspectorFilesContent 外层仅变更登记全量需求');
    ok(filesContent.includes('return () => setInspectorChangedFullListDemand(false)'),
      '外层仅变更来源在卸载/切换时清 false');
    ok(filesContent.includes('data-testid="file-tree-retry"'), '错误态提供重试按钮');
    ok(filesContent.includes('data-testid="file-tree-loading"'), 'loading 态文案有稳定锚点');
    ok(filesContent.includes('data-testid="file-tree-error"'), '错误态文案有稳定锚点');
    const viewSource = source('components/WorkspaceFileTreeView.tsx');
    ok(viewSource.includes('setFullListNeeded(fullListNeeded, LAZY_TREE_DEMAND_TREE_FILTER)'),
      '树内搜索/仅变更用独立来源 key 登记全量需求');
    ok(viewSource.includes('setLazyTreeFullListDemand(LAZY_TREE_DEMAND_INSPECTOR_CHANGED, needed === true)'),
      '外层仅变更通过树模块转出的入口登记全量需求');
    ok(viewSource.includes('readLazyTreeFilterState') && viewSource.includes('rememberLazyTreeFilterState'),
      '树内筛选态按宿主作用域在卸载期间保留');
    const hookSource = source('components/useWorkspaceFileContext.ts');
    ok(hookSource.includes('model.refresh({ auto: options?.auto === true })'),
      'hook 把 auto 透传给模型（失败后不自动重试）');
    ok(hookSource.includes('setFullNeeded(has)'), '宿主按来源聚合后只调用一次 setFullNeeded');
  }
}

try {
  await run();
} finally {
  if (priorElectronAPI === undefined) delete globalThis.electronAPI;
  else globalThis.electronAPI = priorElectronAPI;
  if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
  if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument);
}

console.log(`workspace-lazy-tree-fallback selftest passed (${checks} checks)`);
