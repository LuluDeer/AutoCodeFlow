/**
 * 工作台面板宽度拖动持久化自检（R31 性能审计 P1）
 *
 * 覆盖 LocalWorkbenchShell 的 useWorkbenchPaneWidths：
 *  - 拖动期（pointerDrag）每帧只 setState，不调用 localStorage.setItem；
 *  - 松手后只 flush 一次最终宽度（含 ResizableHandle 同步补发的本帧尾差）；
 *  - 拖到一半停手（无 mouseup）超过 200ms 去抖窗口才落盘最后一次；
 *  - 键盘 nudge（无 pointer down）仍即时写盘，且会取消拖动期遗留的待写值；
 *  - 复位（onResetRail/Inspector/Terminal）即时写盘并取消待写值；
 *  - 存储键名/格式保持 `acf-wb-rail-width`、`acf-wb-terminal-height`、
 *    `acf-wb-dock-width:<kind>` 不变；
 *  - 卸载时 flush 尚未落盘的宽度，避免拖完立刻关窗丢宽度。
 *
 * 验收边界：单测/内存替身（AGENTS.md §4.4 级别 2），不证明真实 Electron 拖动帧率。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rendererDir = resolve(import.meta.dirname);
const shellPath = resolve(rendererDir, 'pages', 'LocalWorkbenchShell.tsx');
const ts = (await import('typescript')).default;

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok - ${name}`);
}

function loadTsModule(filePath, deps = {}, jsx = false) {
  const output = ts.transpileModule(readFileSync(filePath, 'utf8'), {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.React : ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', output)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`pane-resize-persist.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

const shellSrc = readFileSync(shellPath, 'utf8');

// ── 最小 React hooks 运行器：能重渲染、按 deps 运行/清理 effect ──────────────
function createHookHarness() {
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];
  let mounted = true;

  const react = {
    __esModule: true,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (next) => {
        slots[i] = typeof next === 'function' ? next(slots[i]) : next;
      }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useCallback(fn) {
      cursor += 1;
      return fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = slots[i];
      const depsChanged = !prev
        || !deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (!depsChanged) return;
      pendingEffects.push({ i, fn, deps: deps ?? null });
    },
  };
  react.default = react;

  function render(fn) {
    cursor = 0;
    pendingEffects = [];
    const value = fn();
    const effects = pendingEffects;
    pendingEffects = [];
    for (const { i, fn: effect, deps } of effects) {
      const prev = slots[i];
      if (prev && typeof prev.cleanup === 'function') prev.cleanup();
      const cleanup = effect();
      slots[i] = { deps: deps ?? [], cleanup };
    }
    return value;
  }

  function unmount() {
    if (!mounted) return;
    mounted = false;
    for (const slot of slots) {
      if (slot && typeof slot.cleanup === 'function') slot.cleanup();
    }
  }

  return { react, render, unmount };
}

function createFakeWindow(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const writes = [];
  const listeners = new Map();
  const fakeWindow = {
    localStorage: {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        writes.push([key, String(value)]);
        store.set(key, String(value));
      },
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    fakeWindow,
    store,
    writes,
    dispatch(type, event = {}) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const shellDeps = (react, extra = {}) => {
  const dockLayout = loadTsModule(resolve(rendererDir, 'local-agent', 'state', 'dock-layout.ts'));
  return {
    react,
    '../local-agent/api': { filterSessionsByStatus: (list) => list, sendMessage: async () => ({}) },
    '../local-agent/view-model': {
      relaunchRequest: () => null,
      usageTotalTokensOf: () => null,
    },
    '../local-agent/components/shared': {
      t: (key) => key,
      useDialogFocus: () => ({ onKeyDown() {} }),
    },
    '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => ({}) },
    '../local-agent/side-pane-full-view/useFullView': {
      useFullViewState: () => ({ active: false }),
    },
    '../local-agent/state/workbenchSidePane': { isElectronRenderer: () => false },
    '../local-agent/state/dock-layout': dockLayout,
    '../local-agent/conversation/width-auto-collapse': loadTsModule(
      resolve(rendererDir, 'local-agent', 'conversation', 'width-auto-collapse.ts'),
    ),
    '../local-agent/conversation/conversation-find-request': {
      requestConversationFind: () => {},
    },
    '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
    '../local-agent/texts': { lt: (key) => key },
    '../local-agent/error-copy': { railLoadErrorKeyOf: () => null },
    '../components/WorkspaceLayoutPresetBar': {
      __esModule: true,
      default: () => null,
      WorkspaceLayoutPresetBar: () => null,
      WORKSPACE_LAYOUT_PRESET_EVENT: 'acf:apply-workspace-layout-preset',
      buildWorkspaceLayoutSnapshot: (id) => ({
        presetId: id, sidebarCollapsed: false, railWidth: 256, inspectorOpen: true,
        drawer: 'inspector', inspectorTab: 'overview', inspectorWidth: 360,
        inspectorSubView: null, terminalOpen: false, terminalHeight: 220,
      }),
      inferWorkspaceLayoutPreset: () => null,
      loadWorkspaceLayoutPreset: () => null,
      saveWorkspaceLayoutPreset: () => true,
      clearWorkspaceLayoutPreset: () => true,
    },
    ...extra,
  };
};

function withWindow(fake, fn) {
  const previous = globalThis.window;
  globalThis.window = fake;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.window = previous;
    });
}

// ── 1. 源码接线：无 setState updater 副作用、无每帧写盘 ─────────────────────
await check('源码接线：LocalWorkbenchShell 拖动路径不再在 setState updater 里写 localStorage', () => {
  assert.ok(!/setRailWidth\s*\(\s*\(/.test(shellSrc), 'rail 仍存在带副作用的 setState updater');
  assert.ok(!/setTerminalHeight\s*\(\s*\(/.test(shellSrc), 'terminal 仍存在带副作用的 setState updater');
  assert.ok(shellSrc.includes('createPaneWidthPersister'), '缺面板宽度去抖器');
  assert.ok(shellSrc.includes('PANE_WIDTH_PERSIST_DEBOUNCE_MS'), '缺去抖窗口常量');
  assert.ok(shellSrc.includes("window.addEventListener('mouseup', endDrag)"), '缺 mouseup 结束拖动');
  assert.ok(shellSrc.includes("window.addEventListener('blur', endDragNow)"), '缺 blur 结束拖动');
  const railAt = shellSrc.indexOf('const onResizeRail = useCallback');
  const railEnd = shellSrc.indexOf('const onResetRail = useCallback', railAt);
  const railBody = shellSrc.slice(railAt, railEnd);
  assert.ok(railBody.includes('panePersisterRef.current?.schedule(RAIL_WIDTH_STORAGE_KEY, write)'), 'rail 拖动期未走去抖');
  assert.ok(railBody.includes('panePersisterRef.current?.cancel(RAIL_WIDTH_STORAGE_KEY)'), 'rail 键盘路径未取消待写值');
  const terminalAt = shellSrc.indexOf('const onResizeTerminal = useCallback');
  const terminalEnd = shellSrc.indexOf('const onResetTerminal = useCallback', terminalAt);
  const terminalBody = shellSrc.slice(terminalAt, terminalEnd);
  assert.ok(terminalBody.includes('panePersisterRef.current?.schedule(TERMINAL_HEIGHT_STORAGE_KEY, write)'), 'terminal 拖动期未走去抖');
  assert.ok(terminalBody.includes('panePersisterRef.current?.cancel(TERMINAL_HEIGHT_STORAGE_KEY)'), 'terminal 键盘路径未取消待写值');
  const inspectorAt = shellSrc.indexOf('const onResizeInspector = useCallback');
  const inspectorEnd = shellSrc.indexOf('const setInspectorWidth = useCallback', inspectorAt);
  const inspectorBody = shellSrc.slice(inspectorAt, inspectorEnd);
  assert.ok(inspectorBody.includes('panePersisterRef.current?.schedule(preset.storageKey, write)'), 'inspector 拖动期未走去抖');
  assert.ok(inspectorBody.includes('panePersisterRef.current?.cancel(preset.storageKey)'), 'inspector 键盘路径未取消待写值');
  // 键名保持既有契约
  assert.ok(shellSrc.includes("'acf-wb-rail-width'"), 'rail 键名变化');
  assert.ok(shellSrc.includes("'acf-wb-terminal-height'"), 'terminal 键名变化');
  assert.ok(shellSrc.includes('writeStoredDockWidth('), 'inspector 仍走 dock-layout 写盘（acf-wb-dock-width:<kind>）');
});

// ── 2. 去抖器纯行为 ─────────────────────────────────────────────────────────
await check('createPaneWidthPersister：同 key 只保留最后一次、flush 一次写出、cancel 丢弃', async () => {
  const mod = loadTsModule(shellPath, shellDeps({ __esModule: true }));
  const writes = [];
  const persister = mod.createPaneWidthPersister(25);
  persister.schedule('k1', () => writes.push('k1:260'));
  persister.schedule('k1', () => writes.push('k1:280'));
  persister.schedule('k2', () => writes.push('k2:300'));
  assert.deepEqual(writes, [], '去抖窗口内不得写盘');
  persister.flush();
  assert.deepEqual(writes, ['k1:280', 'k2:300'], 'flush 写出每个 key 的最终值一次');
  await sleep(40);
  assert.deepEqual(writes, ['k1:280', 'k2:300'], 'flush 后旧计时器不得再写');
  persister.schedule('k1', () => writes.push('k1:999'));
  persister.cancel('k1');
  await sleep(40);
  assert.deepEqual(writes, ['k1:280', 'k2:300'], 'cancel 丢弃待写值');
});

// ── 3. useWorkbenchPaneWidths：拖动 10 帧不写盘、松手 flush 一次 ────────────
await check('useWorkbenchPaneWidths：rail 拖动 10 帧 0 次写盘，松手只 flush 最终值一次', async () => {
  const fake = createFakeWindow();
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('overview'));
    let api = render();
    assert.equal(api.railWidth, 256, '默认 rail 宽度 256');

    fake.dispatch('mousedown');
    for (let i = 0; i < 10; i += 1) {
      api.onResizeRail(4);
      api = render();
    }
    assert.equal(api.railWidth, 296, '10 帧后内存状态已推进');
    assert.equal(fake.writes.length, 0, '拖动 10 帧期间不得写 localStorage');
    assert.equal(fake.store.has('acf-wb-rail-width'), false, '拖动期存储仍为空');

    fake.dispatch('mouseup');
    // ResizableHandle 在同一个 mouseup 分发里同步补发本帧尾差（window listener 顺序在后）。
    api.onResizeRail(4);
    api = render();
    assert.equal(api.railWidth, 300, '尾差被同步提交');
    await sleep(10);
    assert.equal(fake.writes.length, 1, '松手后只写一次');
    assert.deepEqual(fake.writes[0], ['acf-wb-rail-width', '300'], '键名与最终值正确');
    assert.equal(fake.store.get('acf-wb-rail-width'), '300');
    await sleep(260);
    assert.equal(fake.writes.length, 1, '去抖计时器已被 flush 取消，不再重复写');

    // 键盘 nudge：无 pointer down → 立即写盘
    api.onResizeRail(12);
    api = render();
    assert.equal(api.railWidth, 312);
    assert.equal(fake.writes.length, 2, '键盘 nudge 立即写盘');
    assert.deepEqual(fake.writes[1], ['acf-wb-rail-width', '312']);
    hooks.unmount();
  });
});

await check('useWorkbenchPaneWidths：拖到一半停手（无 mouseup）200ms 后只落盘最后一次', async () => {
  const fake = createFakeWindow();
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('overview'));
    let api = render();
    fake.dispatch('mousedown');
    for (let i = 0; i < 10; i += 1) {
      api.onResizeRail(3);
      api = render();
    }
    assert.equal(fake.writes.length, 0, '停手前不写盘');
    await sleep(260);
    assert.equal(fake.writes.length, 1, '去抖窗口后只写一次');
    assert.deepEqual(fake.writes[0], ['acf-wb-rail-width', String(256 + 30)], '写最后一次的值');
    fake.dispatch('mouseup');
    await sleep(10);
    assert.equal(fake.writes.length, 1, 'mouseup 时无待写值，不重复写');
    hooks.unmount();
  });
});

await check('useWorkbenchPaneWidths：inspector 拖动走 acf-wb-dock-width:<kind>，键盘立即写盘', async () => {
  const fake = createFakeWindow({ 'acf-wb-dock-width:files': '420' });
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('files'));
    let api = render();
    assert.equal(api.inspectorWidth, 420, '读取 files tab 既有 key');
    fake.dispatch('mousedown');
    for (let i = 0; i < 10; i += 1) {
      api.onResizeInspector(-2);
      api = render();
    }
    assert.equal(api.inspectorWidth, 440);
    assert.equal(fake.writes.length, 0, 'inspector 拖动 10 帧期间不写盘');
    fake.dispatch('mouseup');
    api.onResizeInspector(-2); // ResizableHandle 尾差
    api = render();
    assert.equal(api.inspectorWidth, 442);
    await sleep(10);
    assert.equal(fake.writes.length, 1, 'inspector 松手只写一次');
    assert.deepEqual(fake.writes[0], ['acf-wb-dock-width:files', '442']);

    // 键盘路径：立即写盘到同一个 per-tab key（inspector delta 为正 = 变窄）
    api.onResizeInspector(12);
    api = render();
    assert.equal(api.inspectorWidth, 430);
    assert.equal(fake.writes.length, 2, 'inspector 键盘 nudge 立即写盘');
    assert.deepEqual(fake.writes[1], ['acf-wb-dock-width:files', '430']);

    // 复位：立即写默认宽度并取消待写值
    api.onResetInspector();
    api = render();
    assert.equal(api.inspectorWidth, 420, '复位回 files 默认宽 420');
    assert.deepEqual(fake.writes[2], ['acf-wb-dock-width:files', '420'], '复位即时写盘');
    hooks.unmount();
  });
});

await check('useWorkbenchPaneWidths：terminal 拖动不写盘，松手 flush 最终高度；键盘立即写盘', async () => {
  const fake = createFakeWindow();
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('overview'));
    let api = render();
    assert.equal(api.terminalHeight, 220, '默认 terminal 高度 220');
    fake.dispatch('mousedown');
    for (let i = 0; i < 10; i += 1) {
      api.onResizeTerminal(-10); // 向上拖 = 高度 +10
      api = render();
    }
    assert.equal(api.terminalHeight, 320);
    assert.equal(fake.writes.length, 0, 'terminal 拖动 10 帧期间不写盘');
    fake.dispatch('mouseup');
    await sleep(10);
    assert.equal(fake.writes.length, 1, 'terminal 松手只写一次');
    assert.deepEqual(fake.writes[0], ['acf-wb-terminal-height', '320']);

    api.onResizeTerminal(-12);
    api = render();
    assert.equal(api.terminalHeight, 332);
    assert.equal(fake.writes.length, 2, 'terminal 键盘 nudge 立即写盘');
    assert.deepEqual(fake.writes[1], ['acf-wb-terminal-height', '332']);

    api.onResetTerminal();
    api = render();
    assert.equal(api.terminalHeight, 220);
    assert.deepEqual(fake.writes[2], ['acf-wb-terminal-height', '220'], 'terminal 复位即时写盘');
    hooks.unmount();
  });
});

await check('useWorkbenchPaneWidths：键盘 nudge 取消拖动期遗留的待写值，避免旧值回写', async () => {
  const fake = createFakeWindow();
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('overview'));
    let api = render();
    fake.dispatch('mousedown');
    api.onResizeRail(10);
    api = render();
    assert.equal(fake.writes.length, 0);
    fake.dispatch('mouseup');
    // mouseup 的「结束拖动」排在当前事件分发之后（让 ResizableHandle 尾差仍走拖动路径）；
    // 等它落地后再模拟键盘 nudge（真实按键发生在后续任务）。
    await sleep(0);
    api.onResizeRail(12);
    api = render();
    assert.equal(api.railWidth, 278);
    assert.equal(fake.writes.length, 2, 'mouseup flush 旧值 + 键盘路径立即写盘');
    assert.deepEqual(fake.writes[1], ['acf-wb-rail-width', '278'], '写的是键盘后的最新值');
    await sleep(260);
    assert.equal(fake.writes.length, 2, '已取消的拖动待写值不得回写旧值');
    assert.equal(fake.store.get('acf-wb-rail-width'), '278');
    hooks.unmount();
  });
});

await check('useWorkbenchPaneWidths：卸载时 flush 尚未落盘的最终宽度', async () => {
  const fake = createFakeWindow();
  await withWindow(fake.fakeWindow, async () => {
    const hooks = createHookHarness();
    const mod = loadTsModule(shellPath, shellDeps(hooks.react));
    const render = () => hooks.render(() => mod.useWorkbenchPaneWidths('overview'));
    let api = render();
    fake.dispatch('mousedown');
    api.onResizeRail(20);
    api = render();
    assert.equal(fake.writes.length, 0, '拖动期不写盘');
    hooks.unmount();
    assert.equal(fake.writes.length, 1, '卸载时 flush 一次');
    assert.deepEqual(fake.writes[0], ['acf-wb-rail-width', '276'], '写出最终宽度');
  });
});

console.log(
  `pane-resize-persist.selftest: ${checks} checks passed `
  + '(drag debounce, mouseup flush, keyboard immediate write, reset, unmount flush, storage keys)',
);
