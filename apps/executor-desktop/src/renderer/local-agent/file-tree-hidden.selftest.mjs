/**
 * R20「文件树显示隐藏文件开关」自检。
 * 入口：node src/renderer/local-agent/file-tree-hidden.selftest.mjs（apps/executor-desktop 下）。
 *
 * 不依赖 DOM / 浏览器：typescript.transpileModule 在内存里加载 TS，React 用最小替身；
 * 覆盖纯函数（归一化 / 持久化 / payload）、hook 真实刷新行为、dev-mock 差异与源码接线。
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
const paths = (entries) => entries.map((entry) => entry.path);

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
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
    throw new Error(`file-tree-hidden selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const source = (rel) => readFileSync(resolve(here, rel), 'utf8');
const ipcErrorMessage = (err) => (err instanceof Error ? err.message : String(err ?? ''));
// 本文件会被 local-agent.selftest.mjs 串行 import：测完把全局替身还原，避免污染后续用例。
const priorElectronAPI = globalThis.electronAPI;
const priorLocalStorage = globalThis.localStorage;

// ── 内存替身：只实现 getItem/setItem，读写异常可注入 ─────────────────────────
function memoryStorage(initial = {}, options = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      if (options.failRead) throw new Error('storage read failed');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (options.failWrite) throw new Error('storage write failed');
      data.set(key, String(value));
    },
  };
}
function setLocalStorage(storage) {
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
}
function clearLocalStorage() {
  delete globalThis.localStorage;
}

// ── 模块装载 ─────────────────────────────────────────────────────────────────
let fakeLocale = 'zh';
const texts = loadTs(resolve(here, 'file-tree-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => fakeLocale },
});
// R28：组件新增键盘导航 / 引导线静态依赖，按严格依赖表显式注入（不改断言）。
const fileTreeKeyboard = loadTs(resolve(here, 'file-tree-keyboard.ts'));
const fileTreeGuide = loadTs(resolve(here, 'file-tree-guide.ts'));
const workspaceLazyTree = loadTs(resolve(here, 'workspace-lazy-tree.ts'));
const contextBudget = loadTs(resolve(here, 'context-budget.ts'));
const vm = loadTs(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: 'relay-local' },
  './context-budget': contextBudget,
  './followup-texts': { tFollow: (key) => key },
});
const apiMod = loadTs(resolve(here, 'api.ts'), {
  '../ipc-error': { ipcErrorMessage },
  './view-model': vm,
  './workspace-dir-api': {},
});

// ── 最小 React 替身：槽位按 hook 调用顺序固定，effect 首渲染全跑、依赖变了才重跑 ──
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
        if (!Object.is(value, slot.value)) {
          slot.value = value;
          pending = true;
        }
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
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
    useMemo(factory) {
      return factory();
    },
  };
  return {
    react,
    beginRender() { cursor = 0; },
    takeEffects() { const list = effects; effects = []; return list; },
    hasPending() { return pending; },
    clearPending() { pending = false; },
  };
}

/** 渲染 hook 并把异步链跑完：每次 await 让一轮微任务通过，settle 最多 30 轮。 */
function createHookHarness(args) {
  const runtime = createReactRuntime();
  const hookModule = loadHookModule(runtime.react);
  let latest = null;
  const cleanups = [];
  const render = () => {
    runtime.beginRender();
    latest = hookModule.useWorkspaceFileContext(...args);
    for (const effect of runtime.takeEffects()) {
      const off = effect();
      if (typeof off === 'function') cleanups.push(off);
    }
  };
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) {
      await Promise.resolve();
      if (!runtime.hasPending()) continue;
      runtime.clearPending();
      render();
    }
  };
  return {
    mount: async () => { render(); await settle(); return latest; },
    current: () => latest,
    settle,
    act: async (mutate) => { mutate(latest); await settle(); return latest; },
    unmount: () => { for (const off of cleanups.splice(0)) off(); },
  };
}

function loadHookModule(reactStub) {
  const hookApi = {
    isPlatformConnected: async () => true,
    hasWorkspaceFileBridge: () => true,
    hasWorkspaceFileReadBridge: () => true,
    subscribeLocalAgentEvent: () => () => {},
    readWorkspaceFile: async () => ({ path: '', content: '', size: 0 }),
  };
  const mod = loadTs(resolve(here, 'components', 'useWorkspaceFileContext.ts'), {
    react: reactStub,
    '../../ipc-error': { ipcErrorMessage },
    '../api': hookApi,
    '../texts': { lt: (key) => key },
    './shared': {
      clipPreviewText: (text) => ({ content: String(text), truncated: false, totalChars: String(text).length }),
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
    '../workspace-lazy-tree': workspaceLazyTree,
  });
  return mod;
}

// ── 组件渲染替身：只生成元素树（不 diff / 不展开子组件），足够断言 header 元素 ──
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && typeof child !== 'boolean'),
  };
}
function createReactStub(runtime) {
  const base = { ...runtime.react, createElement };
  return { __esModule: true, default: base, ...base };
}
function findElementByTestId(node, testId, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findElementByTestId(child, testId, out);
    return out;
  }
  if (node.props && node.props['data-testid'] === testId) out.push(node);
  findElementByTestId(node.children, testId, out);
  return out;
}
function renderFileTree(props) {
  const runtime = createReactRuntime();
  const textsReal = texts;
  const status = { aggregateDirStatus: () => null, gitStatusByPathOf: () => new Map(), statusTitleOf: () => 'status' };
  const filter = {
    filterFileTreeEntries: () => [],
    normalizeFileTreePath: (path) => String(path ?? ''),
  };
  const icon = () => null;
  const mod = loadTs(resolve(here, 'components', 'WorkspaceFileTreeView.tsx'), {
    react: createReactStub(runtime),
    '../../ui': {
      Button: function Button() { return null; },
      cn: (...values) => values.filter(Boolean).join(' '),
    },
    'lucide-react': {
      __esModule: true,
      ChevronDown: icon, ChevronRight: icon, Eye: icon, EyeOff: icon, File: icon, FileCode2: icon,
      FileJson: icon, FileText: icon, Filter: icon, Folder: icon, FolderOpen: icon, Search: icon, X: icon,
    },
    '../file-tree-context': { FileTreeContextMenu: () => null },
    '../file-tree-dnd': { buildWorkspaceFileDragPayload: () => null, WORKSPACE_FILE_DND_MIME: 'x' },
    '../file-tree-dnd-texts': { ftDnd: (key) => key },
    '../file-tree-git-filter': filter,
    '../file-tree-status': status,
    '../file-tree-texts': textsReal,
    '../file-tree-keyboard': fileTreeKeyboard,
    '../file-tree-guide': fileTreeGuide,
    '../workspace-lazy-tree': workspaceLazyTree,
    '../file-tree-virtual': {
      FILE_TREE_OVERSCAN: 4,
      FILE_TREE_ROW_HEIGHT: 28,
      compactDirectoryChains: (nodes) => nodes,
      flattenVisibleTree: () => [],
      sliceVisibleRows: () => ({ rows: [], start: 0 }),
    },
  });
  runtime.beginRender();
  const tree = mod.WorkspaceFileTreeView({ entries: [], selectedPaths: [], onToggleSelect: () => {}, onPreview: () => {}, ...props });
  for (const effect of runtime.takeEffects()) effect();
  return tree;
}

// ① 归一化：默认拒隐藏项；allowHidden 只放行「.」开头的普通路径，禁区不变。
{
  const mixed = [
    '.env', '.github/config.yml', '.gitignore', 'src/app.ts',
    '.git/config', 'node_modules/x.js', 'dist/x.js', 'build/x.js',
    '../etc/passwd', 'src/../escape.ts', '/abs/x.ts', 'C:\\x\\y.ts',
  ];
  eq(paths(vm.normalizeWorkspaceFiles(mixed)), ['src/app.ts'], '默认拒隐藏项且禁区保持不变');
  eq(
    paths(vm.normalizeWorkspaceFiles(mixed, 200, true)),
    ['.env', '.github/config.yml', '.gitignore', 'src/app.ts'],
    'allowHidden 放行 .env / .github/config.yml，仍拒 .git / node_modules / dist / build / ..',
  );
  eq(
    paths(vm.normalizeWorkspaceFiles(['.env', '.gitignore', 'src/app.ts'], 2, true)),
    ['.env', '.gitignore'],
    'allowHidden 仍受 max 数量闸约束',
  );
  eq(vm.normalizeWorkspaceFiles(['.env'], 200).length, 0, '第三参缺省 false，默认行为不变');
  eq(paths(vm.normalizeWorkspaceFiles({ files: ['.env', 'ok.ts'] }, 200, true)), ['.env', 'ok.ts'], '信封形态同样放行');
}

// ② api 透传：只有严格布尔 true 才带 showHidden，归一化口径同步。
{
  const payloads = [];
  const raw = ['src/app.ts', '.env', '.github/config.yml', '.git/config'];
  globalThis.electronAPI = {
    listWorkspaceFiles: async (payload) => {
      payloads.push(payload);
      return { ok: true, data: raw.slice() };
    },
  };
  const off = await apiMod.listWorkspaceFiles({ sessionId: 's1' });
  eq(payloads[0], { sessionId: 's1' }, '默认 payload 不带 showHidden');
  eq(paths(off), ['src/app.ts'], '默认归一化丢弃隐藏项');

  const on = await apiMod.listWorkspaceFiles({ sessionId: 's1', showHidden: true });
  eq(payloads[1], { sessionId: 's1', showHidden: true }, '开启时 payload 带 showHidden=true');
  eq(paths(on), ['src/app.ts', '.env', '.github/config.yml'], '开启时隐藏文件进入结果，.git 仍被拒');

  await apiMod.listWorkspaceFiles({ sessionId: 's1', showHidden: false });
  eq(payloads[2], { sessionId: 's1' }, '显式 false 不进 payload');

  await apiMod.listWorkspaceFiles({ sessionId: 's1', showHidden: 'yes' });
  eq(payloads[3], { sessionId: 's1' }, '非布尔真值不当作开启');
  delete globalThis.electronAPI;
}

// ③ 持久化：坏值 / 读失败一律降级 false；写入失败不抛。
{
  const mod = loadHookModule(createReactRuntime().react);
  eq(mod.FILE_TREE_SHOW_HIDDEN_KEY, 'localwb.files.showHidden.v1', 'localStorage 键固定');
  eq(mod.readStoredShowHidden(memoryStorage({ 'localwb.files.showHidden.v1': '1' })), true, "'1' 视为开启");
  eq(mod.readStoredShowHidden(memoryStorage({ 'localwb.files.showHidden.v1': 'TRUE' })), true, "'TRUE' 大小写不敏感");
  for (const bad of ['0', '', 'yes', '2', 'null', ' ']) {
    eq(mod.readStoredShowHidden(memoryStorage({ 'localwb.files.showHidden.v1': bad })), false, `坏值 ${JSON.stringify(bad)} 降级 false`);
  }
  eq(mod.readStoredShowHidden(memoryStorage({})), false, '缺键降级 false');
  eq(mod.readStoredShowHidden(null), false, '无 storage 降级 false');
  eq(mod.readStoredShowHidden(memoryStorage({ 'localwb.files.showHidden.v1': '1' }, { failRead: true })), false, '读异常降级 false');
  const writable = memoryStorage({});
  mod.writeStoredShowHidden(writable, true);
  eq(writable.getItem('localwb.files.showHidden.v1'), '1', '开启写 1');
  mod.writeStoredShowHidden(writable, false);
  eq(writable.getItem('localwb.files.showHidden.v1'), '0', '关闭写 0');
  mod.writeStoredShowHidden(memoryStorage({}, { failWrite: true }), true);
  mod.writeStoredShowHidden(null, true);
  ok(true, '写入失败 / 无 storage 不抛错');
  eq(mod.workspaceFileListPayload('s1', false), { sessionId: 's1' }, 'payload 助手：关闭不带键');
  eq(mod.workspaceFileListPayload('s1', true), { sessionId: 's1', showHidden: true }, 'payload 助手：开启带键');
}

// ④ hook 行为：持久化初值生效、首次挂载不多发一次 IPC、切换后真实重取。
{
  const bridgeCalls = [];
  const visible = ['src/app.ts', 'docs/readme.md'];
  const hidden = ['.env', '.github/config.yml'];
  globalThis.electronAPI = {
    listWorkspaceFiles: async (payload) => {
      bridgeCalls.push(payload);
      return { ok: true, data: payload.showHidden === true ? [...visible, ...hidden] : [...visible] };
    },
  };

  setLocalStorage(memoryStorage({ 'localwb.files.showHidden.v1': '1' }));
  const hook = createHookHarness([true, 'sess-1']);
  await hook.mount();
  eq(bridgeCalls.length, 1, '首次挂载只发一次列表 IPC（开关 effect 不重复刷新）');
  eq(bridgeCalls[0], { sessionId: 'sess-1', showHidden: true }, '持久化的开启状态进入首次 payload');
  eq(hook.current().showHidden, true, '持久化初值恢复为开启');
  ok(paths(hook.current().workspaceFiles).includes('.env'), '开启时隐藏文件出现在列表');
  ok(typeof hook.current().setShowHidden === 'function', '对外暴露 setShowHidden（controller 展开透传）');

  await hook.act((state) => state.setShowHidden(false));
  eq(bridgeCalls.length, 2, '关闭开关触发真实重取，不是纯 UI 切换');
  eq(bridgeCalls[1], { sessionId: 'sess-1' }, '关闭后 payload 不带 showHidden');
  ok(!paths(hook.current().workspaceFiles).includes('.env'), '关闭后隐藏文件从真实结果里消失');
  eq(globalThis.localStorage.getItem('localwb.files.showHidden.v1'), '0', '关闭写回 localStorage');

  await hook.act((state) => state.setShowHidden(true));
  eq(bridgeCalls.length, 3, '再次开启也真实重取');
  eq(bridgeCalls[2], { sessionId: 'sess-1', showHidden: true }, '再次开启 payload 恢复 showHidden');
  ok(paths(hook.current().workspaceFiles).includes('.env'), '再次开启隐藏文件回来');
  eq(globalThis.localStorage.getItem('localwb.files.showHidden.v1'), '1', '开启写回 localStorage');

  await hook.act((state) => state.setShowHidden(true));
  eq(bridgeCalls.length, 3, '同值再设不重复刷新');
  clearLocalStorage();
}

// ⑤ 持久化坏值 → hook 默认关闭，且不发多余 IPC。
{
  const bridgeCalls = [];
  globalThis.electronAPI = {
    listWorkspaceFiles: async (payload) => {
      bridgeCalls.push(payload);
      return { ok: true, data: ['src/app.ts', '.env'] };
    },
  };
  setLocalStorage(memoryStorage({ 'localwb.files.showHidden.v1': 'yes' }));
  const hook = createHookHarness([true, 'sess-2']);
  await hook.mount();
  eq(hook.current().showHidden, false, '坏值按关闭渲染');
  eq(bridgeCalls, [{ sessionId: 'sess-2' }], '坏值不把 showHidden 发到主进程');
  ok(!paths(hook.current().workspaceFiles).includes('.env'), '默认口径仍丢弃隐藏文件');
  clearLocalStorage();
  delete globalThis.electronAPI;
}

// ⑤b R26-B：文件变化旁路 → force 重取；异会话 / 畸形 / 缺桥静默，卸载退订。
{
  const bridgeCalls = [];
  let listener = null;
  let offCount = 0;
  globalThis.electronAPI = {
    listWorkspaceFiles: async (payload) => {
      bridgeCalls.push(payload);
      return { ok: true, data: ['src/app.ts'] };
    },
    onWorkspaceFilesChanged: (cb) => {
      listener = cb;
      return () => { offCount += 1; };
    },
  };
  setLocalStorage(memoryStorage({}));
  const hook = createHookHarness([true, 'sess-watch']);
  await hook.mount();
  eq(bridgeCalls.length, 1, '首载仍只发一次列表 IPC');
  ok(typeof listener === 'function', 'hook 订阅文件变化旁路通道');

  listener({ sessionId: 'sess-watch', path: '/secret/a.ts', filename: 'a.ts' });
  await hook.settle();
  eq(bridgeCalls.length, 2, '命中会话触发强制重取');
  eq(bridgeCalls[1], { sessionId: 'sess-watch' }, '刷新 payload 不携带任何路径字段');
  ok(paths(hook.current().workspaceFiles).includes('src/app.ts'), '刷新后文件树仍有内容');

  listener({ sessionId: 'other' });
  await hook.settle();
  eq(bridgeCalls.length, 2, '其它会话信号被忽略');
  for (const bad of [null, undefined, {}, { sessionId: 42 }, '/abs/path']) listener(bad);
  await hook.settle();
  eq(bridgeCalls.length, 2, '畸形 / 含路径的载荷被忽略');

  hook.unmount();
  eq(offCount, 1, '卸载后退订 watcher 通道');
  listener({ sessionId: 'sess-watch' });
  await hook.settle();
  eq(bridgeCalls.length, 2, '退订后迟到信号不再刷新');
  clearLocalStorage();
  delete globalThis.electronAPI;
}

// ⑤b2 R30：自动刷新（watcher）不置 loading、旧数据保持可见；手动刷新仍显示 loading。
{
  const bridgeCalls = [];
  let listener = null;
  let pending = null;
  let data = ['src/app.ts'];
  const deferred = () => {
    let resolvePromise;
    const promise = new Promise((resolve) => { resolvePromise = resolve; });
    return { promise, resolve: resolvePromise };
  };
  globalThis.electronAPI = {
    listWorkspaceFiles: (payload) => {
      bridgeCalls.push(payload);
      return pending ? pending.promise : Promise.resolve({ ok: true, data: data.slice() });
    },
    onWorkspaceFilesChanged: (cb) => {
      listener = cb;
      return () => {};
    },
  };
  setLocalStorage(memoryStorage({}));
  const hook = createHookHarness([true, 'sess-auto']);
  await hook.mount();
  eq(hook.current().filesLoading, false, '首载完成 loading=false');
  eq(paths(hook.current().workspaceFiles), ['src/app.ts'], '首载数据就位');

  data = ['src/app.ts', 'src/b.ts'];
  pending = deferred();
  listener({ sessionId: 'sess-auto' });
  await hook.settle();
  eq(bridgeCalls.length, 2, 'watcher 命中会话触发重取');
  eq(hook.current().filesLoading, false, '自动刷新不置 loading');
  eq(paths(hook.current().workspaceFiles), ['src/app.ts'], '自动刷新在途时旧数据保持可见');
  pending.resolve({ ok: true, data: data.slice() });
  await hook.settle();
  eq(paths(hook.current().workspaceFiles), ['src/app.ts', 'src/b.ts'], '自动刷新完成后原位替换数据');
  eq(hook.current().filesLoading, false, '自动刷新收尾不残留 loading');

  data = ['src/app.ts', 'src/b.ts', 'src/c.ts'];
  pending = deferred();
  const manual = hook.current().refreshFiles();
  await hook.settle();
  eq(bridgeCalls.length, 3, '手动刷新发起重取');
  eq(hook.current().filesLoading, true, '手动刷新仍显示 loading');
  pending.resolve({ ok: true, data: data.slice() });
  await manual;
  await hook.settle();
  eq(hook.current().filesLoading, false, '手动刷新收尾 loading=false');
  eq(paths(hook.current().workspaceFiles), ['src/app.ts', 'src/b.ts', 'src/c.ts'], '手动刷新替换数据');

  bridgeCalls.length = 0;
  data = ['src/app.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'];
  pending = deferred();
  hook.current().refreshFiles();
  await hook.settle();
  eq(hook.current().filesLoading, true, '自动刷新后手动刷新仍可再次显示 loading');
  pending.resolve({ ok: true, data: data.slice() });
  await hook.settle();
  eq(hook.current().filesLoading, false);

  hook.unmount();
  clearLocalStorage();
  delete globalThis.electronAPI;
}

// ⑤c 缺桥：旧 preload 没有 onWorkspaceFilesChanged 时静默降级，不影响首载。
{
  const bridgeCalls = [];
  globalThis.electronAPI = {
    listWorkspaceFiles: async () => {
      bridgeCalls.push(1);
      return { ok: true, data: ['src/app.ts'] };
    },
  };
  setLocalStorage(memoryStorage({}));
  const hook = createHookHarness([true, 'sess-legacy']);
  await hook.mount();
  eq(bridgeCalls.length, 1, '缺 watcher 桥时首载照常');
  ok(true, '缺 watcher 桥不抛错（noop 订阅）');
  hook.unmount();
  clearLocalStorage();
  delete globalThis.electronAPI;
}

// ⑤d 桥投影 / 声明 / 白名单接线：只投 sessionId，新通道同步进类型与 e2e 白名单。
{
  const watcher = loadTs(resolve(here, '../../main/local-agent/workspace-file-watcher.ts'));
  eq(watcher.WORKSPACE_FILE_CHANGE_CHANNEL, 'localAgent:workspaceFilesChanged', '旁路通道名固定');
  eq(watcher.projectWorkspaceFileChange({ sessionId: ' s ', path: '/secret' }), { sessionId: 's' },
    '投影只留 sessionId，路径字段丢弃');
  eq(watcher.projectWorkspaceFileChange({ sessionId: 'x'.repeat(257) }), null, '超长会话 id 丢弃');

  const preload = source('../../preload/index.ts');
  ok(preload.includes("ipcRenderer.on('localAgent:workspaceFilesChanged', handler)"), 'preload 订阅固定通道');
  ok(preload.includes('boundedText(raw.sessionId)'), 'preload 投影只取有界 sessionId');
  ok(preload.includes('cb({ sessionId })'), 'preload 回调只带 sessionId');

  const dts = source('../electron-api.d.ts');
  ok(dts.includes('onWorkspaceFilesChanged?'), '桥类型声明为可选方法');
  ok(dts.includes("_Eq<keyof WorkspaceFileChangeEvent, 'sessionId'>"), '事件形状钉死单键');
  ok(source('types.ts').includes('onWorkspaceFilesChanged?'), 'LocalAgentBridge 同步可选通道');
  ok(readFileSync(resolve(here, '../../../e2e/desktop-smoke.spec.js'), 'utf8').includes("'onWorkspaceFilesChanged'"),
    '新通道进入 desktop-smoke 白名单');
  ok(source('components/useWorkspaceFileContext.ts').includes('subscribeWorkspaceFileChanges(selectedId'),
    'hook 订阅旁路信号');
}

// ⑥ 文案 zh/en 成对（编译期由 Record<keyof ZH> 兜底，这里再钉一次运行时口径）。
{
  eq(Object.keys(texts.FILE_TREE_ZH).sort().join('|'), Object.keys(texts.FILE_TREE_EN).sort().join('|'), 'zh/en 键集一致');
  fakeLocale = 'zh';
  eq(texts.ft('fileTree.hidden.toggle'), '隐藏文件', '中文开关文案');
  ok(texts.ft('fileTree.hidden.title').includes('.git'), '中文说明点名始终排除的目录');
  fakeLocale = 'en';
  eq(texts.ft('fileTree.hidden.toggle'), 'Hidden files', '英文开关文案');
  ok(/hidden/i.test(texts.ft('fileTree.hidden.title')), '英文说明可读');
  fakeLocale = 'zh';
}

// ⑦ 源码接线：固定 testid / aria / props 链路 / 渲染层不伪造隐藏文件。
{
  const view = source('components/WorkspaceFileTreeView.tsx');
  ok(view.includes('data-testid="file-tree-hidden-toggle"'), 'header 开关 testid 固定');
  ok(view.includes('aria-pressed={showHidden === true}'), '开关 aria-pressed 绑定布尔状态');
  ok(view.includes('showHidden = false'), '默认关闭');
  ok(view.includes('onToggleHidden ? ('), '未接线时不渲染开关（旧调用方行为不变）');
  ok(view.includes('data-testid="file-tree-file"'), '隐藏文件行沿用 file-tree-file');
  ok(view.includes("data-hidden={isHiddenTreePath(node.path) ? 'true' : undefined}"), '隐藏文件行标记 data-hidden');
  ok(view.includes("some((segment) => segment.startsWith('.'))"), '隐藏判定覆盖 .github/config.yml 这类嵌套路径');

  const files = source('components/InspectorFilesContent.tsx');
  ok(files.includes('showHidden={showHidden}') && files.includes('onToggleHidden={onToggleShowHidden}'), 'Inspector 文件树接线开关');

  const inspector = source('components/SessionInspector.tsx');
  ok(inspector.includes('showHidden,') && inspector.includes('onToggleShowHidden,'), 'SessionInspector 透传开关');
  ok(inspector.includes('onToggleShowHidden?: () => void'), 'SessionInspector 对外 props 可选');

  const shell = source('components/InspectorShell.tsx');
  ok(shell.includes("showHidden: FilesContentProps['showHidden']"), 'InspectorShell 只做类型透传');

  const render = source('../pages/LocalWorkbenchRender.tsx');
  ok(render.includes('showHidden: c.showHidden'), 'LocalWorkbenchRender 从 controller 取状态');
  ok(render.includes('onToggleShowHidden: () => c.setShowHidden(!c.showHidden)'), 'LocalWorkbenchRender 接切换回调');

  const hook = source('components/useWorkspaceFileContext.ts');
  ok(hook.includes("'localwb.files.showHidden.v1'"), '持久化键只此一处');
  ok(hook.includes('workspaceFileListPayload(sessionId, showHidden)'), 'loader 用统一 payload 助手');
  ok(hook.includes('refreshFiles({ force: true })'), '切换后强制真实刷新');
  ok(hook.includes('refreshFiles({ force: true, auto: true })'), 'watcher 自动刷新走 auto，不置 loading');
  ok(hook.includes('refreshFiles({ auto: true })'), '可见轮询 / 终态自动刷新走 auto');
  ok(hook.includes('}, [showHidden]);'), '刷新效应只跟随开关变量');

  const apiSrc = source('api.ts');
  ok(apiSrc.includes('if (input?.showHidden === true) payload.showHidden = true;'), 'api 仅 true 时带 showHidden');
  ok(apiSrc.includes('normalizeWorkspaceFiles(raw, 200, input?.showHidden === true)'), 'api 归一化同步 allowHidden');

  const vmSrc = source('view-model.ts');
  ok(vmSrc.includes('allowHidden = false'), '归一化新增参数默认 false');
  ok(vmSrc.includes("FILE_IGNORED_DIRS.has(p)"), 'allowHidden 仍拒 .git / node_modules / dist / build');
}

// ⑧ dev-mock：默认 3 条；showHidden=true 才追加 .env / .github/config.yml。
{
  const channelDeps = loadTs(resolve(here, '..', 'dev-mock', 'channel-deps.ts'));
  const mock = loadTs(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'), {
    './mock-data': {},
    './channel-deps': channelDeps,
    '../utils/workstation-playbooks': loadTs(resolve(here, '..', 'utils', 'workstation-playbooks.ts')),
    './local-agent-channels-parts': { createMockProviders: () => [] },
  });
  const deps = {
    state: { sessions: {}, configState: { gitWriteEnabled: true } },
    listeners: {
      agent: new Set(), status: new Set(), log: new Set(), history: new Set(), config: new Set(),
    },
    emitAgent: () => {}, emitStatus: () => {}, now: 0, iso: () => '',
    clone: (value) => value, toSummary: () => ({}),
  };
  const channels = mock.createLocalAgentChannels(deps);
  const defaultList = await channels.listWorkspaceFiles();
  eq(paths(defaultList.data), [
    'apps/executor-desktop/src/renderer/App.tsx',
    'apps/executor-desktop/src/renderer/styles/globals.css',
    'apps/executor-desktop/src/renderer/pages/LocalWorkbench.tsx',
  ], 'dev-mock 默认保持原 3 条');
  eq(paths((await channels.listWorkspaceFiles({ showHidden: false })).data), paths(defaultList.data), '显式 false 与默认一致');
  eq(paths((await channels.listWorkspaceFiles({ showHidden: 'yes' })).data), paths(defaultList.data), '坏值不追加隐藏文件');
  const hiddenList = await channels.listWorkspaceFiles({ showHidden: true });
  eq(paths(hiddenList.data).slice(0, 3), paths(defaultList.data), '开启后原有 3 条不变');
  eq(paths(hiddenList.data).slice(3), ['.env', '.github/config.yml'], '开启后追加隐藏文件夹具');
  eq(mock.mockWorkspaceFileList(true).length, 5, '夹具助手与 handler 同源');
  eq(mock.mockWorkspaceFileList(false).length, 3, '夹具助手默认无隐藏文件');
}

// ⑨ 组件渲染（内存替身）：开关真实出现在 header，默认 off、点击回调、开启后 pressed。
{
  const offTree = renderFileTree({ showHidden: false, onToggleHidden: () => {} });
  const offToggles = findElementByTestId(offTree, 'file-tree-hidden-toggle');
  eq(offToggles.length, 1, 'header 渲染唯一 file-tree-hidden-toggle');
  eq(offToggles[0].props['aria-pressed'], false, '默认 aria-pressed=false');
  ok(offToggles[0].children.some((child) => child && child.children && String(child.children).includes('隐藏文件')), '开关带本地文案');

  let clicked = 0;
  const clickable = renderFileTree({ showHidden: false, onToggleHidden: () => { clicked += 1; } });
  findElementByTestId(clickable, 'file-tree-hidden-toggle')[0].props.onClick();
  eq(clicked, 1, '点击开关调用 onToggleHidden');

  const onTree = renderFileTree({ showHidden: true, onToggleHidden: () => {} });
  eq(findElementByTestId(onTree, 'file-tree-hidden-toggle')[0].props['aria-pressed'], true, '开启 aria-pressed=true');

  const legacyTree = renderFileTree({});
  eq(findElementByTestId(legacyTree, 'file-tree-hidden-toggle').length, 0, '未传 onToggleHidden 的旧调用方不渲染开关');
}

if (priorElectronAPI === undefined) delete globalThis.electronAPI;
else globalThis.electronAPI = priorElectronAPI;
if (priorLocalStorage === undefined) clearLocalStorage();
else setLocalStorage(priorLocalStorage);

console.log(`file-tree-hidden selftest passed (${checks} checks)`);
