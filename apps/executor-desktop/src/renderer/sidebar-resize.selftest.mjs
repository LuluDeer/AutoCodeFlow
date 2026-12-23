/**
 * 侧栏拖动性能自检（R30 lane 5，性能）
 *
 * 覆盖：ResizableHandle 拖动期 rAF 合并（每帧最多一次 onResize）、mouseup 同步
 * flush 尾差再 onResizeEnd、键盘路径同步 nudge；App 侧 localStorage 写入移出
 * setState updater、拖动去抖/结束落盘、键盘/按钮即时写盘；nav 夹取与存储契约不变；
 * 执行器侧栏 + 工作台会话栏仍接到同一个 App 处理器。
 *
 * 验收边界：单测/内存替身（AGENTS.md §4.4 级别 2），不证明真实 Electron 拖动帧率。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rendererDir = resolve(import.meta.dirname);
const repoRoot = resolve(rendererDir, '../../../..');
const navPath = resolve(rendererDir, 'components', 'shell', 'nav.ts');
const appPath = resolve(rendererDir, 'App.tsx');
const handlePath = resolve(repoRoot, 'packages', 'workbench-ui', 'src', 'components', 'ResizableHandle.tsx');
const appPartsPath = resolve(rendererDir, 'app-window-parts.tsx');
const workbenchRenderPath = resolve(rendererDir, 'pages', 'LocalWorkbenchRender.tsx');

const ts = (await import('typescript')).default;
const navSrc = readFileSync(navPath, 'utf8');
const appSrc = readFileSync(appPath, 'utf8');
const handleSrc = readFileSync(handlePath, 'utf8');

function loadTsFile(filePath, deps = {}, jsx = false) {
  const output = ts.transpileModule(readFileSync(filePath, 'utf8'), {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', output)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`sidebar-resize.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok - ${name}`);
}

// ── 源码接线 ───────────────────────────────────────────────────────────────
await check('源码接线：ResizableHandle 用 rAF 合并拖动位移，拖动路径只 flush 一次 onResize', () => {
  assert.ok(handleSrc.includes('requestAnimationFrame('), '缺 rAF 调度');
  assert.ok(handleSrc.includes('cancelAnimationFrame('), '缺 rAF 取消');
  assert.ok(handleSrc.includes('pendingDelta += delta'), '缺帧内位移累加');
  assert.equal(
    (handleSrc.match(/onResizeRef\.current\(/g) ?? []).length,
    1,
    '拖动路径应只有 flush 一处调用 onResize',
  );
});

await check('源码接线：finishDrag 先取消挂起帧、再 flush 尾差、最后 onResizeEnd', () => {
  const finishStart = handleSrc.indexOf('const finishDrag = () => {');
  assert.ok(finishStart > 0, '缺 finishDrag');
  const finishBody = handleSrc.slice(finishStart, handleSrc.indexOf('cleanupDragRef.current = () =>', finishStart));
  const cancelAt = finishBody.indexOf('cancelPendingFrame();');
  const flushAt = finishBody.indexOf('flushPendingResize();');
  const endAt = finishBody.indexOf('onResizeEndRef.current?.();');
  assert.ok(cancelAt >= 0, 'finishDrag 需取消挂起帧');
  assert.ok(flushAt > cancelAt, 'flush 需在取消帧之后');
  assert.ok(endAt > flushAt, 'onResizeEnd 需在 flush 之后');
  assert.ok(handleSrc.includes('pendingDelta = 0;'), 'cleanup 需清空帧内位移');
});

await check('源码接线：App 拖动期交给去抖器，setState 无 updater 副作用', () => {
  assert.ok(appSrc.includes('createSidebarWidthPersister'), 'App 未接去抖器');
  assert.ok(!/setSidebarWidth\s*\(\s*\(/.test(appSrc), 'App 仍存在 setState updater');
  const changeAt = appSrc.indexOf('function changeSidebarWidth');
  const resizeAt = appSrc.indexOf('function resizeSidebarWidth');
  const resetAt = appSrc.indexOf('function resetSidebarWidth');
  assert.ok(changeAt > 0 && resizeAt > changeAt && resetAt > resizeAt, '侧栏宽度处理函数顺序异常');
  const changeBody = appSrc.slice(changeAt, resizeAt);
  const resizeBody = appSrc.slice(resizeAt, resetAt);
  assert.ok(changeBody.includes('persistSidebarWidthNow(clamped)'), '按钮/重置路径需即时写盘');
  assert.ok(!changeBody.includes('writeStoredSidebarWidth('), '按钮路径应经持久化入口写盘');
  assert.ok(resizeBody.includes('sidebarPersisterRef.current?.schedule(next)'), '拖动期需去抖落盘');
  assert.ok(resizeBody.includes('persistSidebarWidthNow(next)'), '键盘路径需即时写盘');
  assert.ok(!resizeBody.includes('writeStoredSidebarWidth('), 'resizeSidebarWidth 不得直接写盘');
  assert.ok(appSrc.includes("window.addEventListener('mousedown', onMouseDown, true)"), '缺拖动开始捕获');
  assert.ok(appSrc.includes("window.addEventListener('mouseup', finishSidebarDrag, true)"), '缺拖动结束捕获');
  assert.ok(appSrc.includes('sidebarPersisterRef.current?.flush()'), '缺拖动结束 flush');
});

await check('源码接线：执行器侧栏与工作台会话栏仍共用 App 的宽度处理', () => {
  const appPartsSrc = readFileSync(appPartsPath, 'utf8');
  const workbenchRenderSrc = readFileSync(workbenchRenderPath, 'utf8');
  assert.ok(appPartsSrc.includes('onResize={onResizeSidebarWidth}'), '执行器侧栏分隔条断线');
  assert.ok(workbenchRenderSrc.includes('onSidebarWidthResize(delta)'), '工作台会话栏分隔条断线');
  assert.ok(workbenchRenderSrc.includes('shell.panes.onResizeRail(delta)'), '独立渲染回退路径保留');
});

// ── R31 性能审计 P1：LocalWorkbenchShell 三处面板宽度拖动不再每帧写盘 ──────
await check('源码接线：LocalWorkbenchShell 三处 resize 走 200ms 去抖 + mouseup flush，键盘即时写盘', () => {
  const shellPath = resolve(rendererDir, 'pages', 'LocalWorkbenchShell.tsx');
  const shellSrc = readFileSync(shellPath, 'utf8');
  assert.ok(shellSrc.includes('createPaneWidthPersister'), '缺面板宽度去抖器');
  assert.ok(shellSrc.includes('PANE_WIDTH_PERSIST_DEBOUNCE_MS = 200'), '去抖窗口应为 200ms');
  assert.ok(!/setRailWidth\s*\(\s*\(/.test(shellSrc), 'rail 仍存在带副作用的 setState updater');
  assert.ok(!/setTerminalHeight\s*\(\s*\(/.test(shellSrc), 'terminal 仍存在带副作用的 setState updater');
  const railAt = shellSrc.indexOf('const onResizeRail = useCallback');
  const railBody = shellSrc.slice(railAt, shellSrc.indexOf('const onResetRail = useCallback', railAt));
  assert.ok(railBody.includes('panePersisterRef.current?.schedule(RAIL_WIDTH_STORAGE_KEY, write)'), 'rail 拖动期未走去抖');
  assert.ok(railBody.includes('panePersisterRef.current?.cancel(RAIL_WIDTH_STORAGE_KEY)'), 'rail 键盘路径未取消待写值');
  const terminalAt = shellSrc.indexOf('const onResizeTerminal = useCallback');
  const terminalBody = shellSrc.slice(terminalAt, shellSrc.indexOf('const onResetTerminal = useCallback', terminalAt));
  assert.ok(terminalBody.includes('panePersisterRef.current?.schedule(TERMINAL_HEIGHT_STORAGE_KEY, write)'), 'terminal 拖动期未走去抖');
  const inspectorAt = shellSrc.indexOf('const onResizeInspector = useCallback');
  const inspectorBody = shellSrc.slice(inspectorAt, shellSrc.indexOf('const setInspectorWidth = useCallback', inspectorAt));
  assert.ok(inspectorBody.includes('panePersisterRef.current?.schedule(preset.storageKey, write)'), 'inspector 拖动期未走去抖');
  assert.ok(shellSrc.includes("window.addEventListener('mouseup', endDrag)"), '缺 mouseup 结束拖动');
  assert.ok(shellSrc.includes("window.addEventListener('blur', endDragNow)"), '缺 blur 结束拖动');
  assert.ok(shellSrc.includes('panePersisterRef.current?.flush()'), '缺拖动结束 flush');
  // 存储键名/格式不变
  assert.ok(shellSrc.includes("'acf-wb-rail-width'"), 'rail 键名变化');
  assert.ok(shellSrc.includes("'acf-wb-terminal-height'"), 'terminal 键名变化');
  assert.ok(shellSrc.includes('writeStoredDockWidth('), 'inspector 仍走 dock-layout 写盘');
});

// ── nav.ts：夹取 / 存储契约不变 ────────────────────────────────────────────
const lucideStub = new Proxy({}, { get: () => function Icon() { return null; } });
const nav = loadTsFile(navPath, {
  'lucide-react': lucideStub,
  '../../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
});

await check('nav：宽度夹取 220–340 与四舍五入保持不变', () => {
  assert.equal(nav.SIDEBAR_WIDTH, 256);
  assert.equal(nav.SIDEBAR_WIDTH_MIN, 220);
  assert.equal(nav.SIDEBAR_WIDTH_MAX, 340);
  assert.equal(nav.clampSidebarWidth(100), 220);
  assert.equal(nav.clampSidebarWidth(999), 340);
  assert.equal(nav.clampSidebarWidth(256.4), 256);
  assert.equal(nav.clampSidebarWidth(256.5), 257);
  assert.equal(nav.clampSidebarWidth(300), 300);
});

await check('nav：拖动最终宽度仍写同一个 localStorage 键且可回读', () => {
  const previousWindow = globalThis.window;
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
    },
  };
  try {
    nav.writeStoredSidebarWidth(266);
    assert.equal(store.get(nav.SIDEBAR_WIDTH_STORAGE_KEY), '266');
    assert.equal(nav.readStoredSidebarWidth(), 266);
    nav.writeStoredSidebarWidth(999);
    assert.equal(store.get(nav.SIDEBAR_WIDTH_STORAGE_KEY), '340', '越界写入仍夹取');
    store.set(nav.SIDEBAR_WIDTH_STORAGE_KEY, 'oops');
    assert.equal(nav.readStoredSidebarWidth(), 256, '坏值回落默认宽度');
  } finally {
    globalThis.window = previousWindow;
  }
});

// ── App 持久化去抖器：拖动期不写、结束 flush、键盘即时 ─────────────────────
await check('去抖持久化：拖动期不写盘，鼠标抬起 flush 只写最终值一次', async () => {
  const writes = [];
  const persister = nav.createSidebarWidthPersister((value) => writes.push(value), 25);
  persister.schedule(266);
  persister.schedule(280);
  assert.deepEqual(writes, [], '去抖窗口内不得写盘');
  persister.flush();
  assert.deepEqual(writes, [280], '拖动结束只写最终宽度一次');
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(writes, [280], 'flush 后旧计时器不得再写');
});

await check('去抖持久化：停住超过窗口才落盘最后一次，cancel 可丢弃', async () => {
  const writes = [];
  const persister = nav.createSidebarWidthPersister((value) => writes.push(value), 15);
  persister.schedule(270);
  persister.schedule(290);
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual(writes, [290], '去抖窗口后只写最后一次');
  persister.schedule(300);
  persister.cancel();
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(writes, [290], 'cancel 丢弃待写值');
  persister.flush();
  assert.deepEqual(writes, [290], '无待写值时 flush 为空操作');
});

// ── ResizableHandle 真组件：最小 React hooks 替身 ──────────────────────────
function createHandleHarness() {
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const frames = new Map();
  let frameSeq = 0;
  const slots = [];
  let cursor = 0;
  const effectCleanups = [];

  const reactRuntime = {
    __esModule: true,
    useState(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next;
      }];
    },
    useRef(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(fn) {
      cursor += 1;
      return fn;
    },
    useEffect(fn) {
      cursor += 1;
      effectCleanups.push(fn());
    },
  };
  reactRuntime.default = reactRuntime;
  const jsxRuntime = {
    __esModule: true,
    Fragment: Symbol('ResizableHandle.Fragment'),
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
  };
  const handleModule = loadTsFile(handlePath, {
    react: reactRuntime,
    'react/jsx-runtime': jsxRuntime,
  }, true);

  const calls = [];
  const events = [];
  cursor = 0;
  const element = handleModule.ResizableHandle({
    step: 10,
    largeStep: 40,
    onResize: (delta) => {
      calls.push(delta);
      events.push(`resize:${delta}`);
    },
    onResizeStart: () => events.push('start'),
    onResizeEnd: () => events.push('end'),
  });

  const enqueueFrame = (callback) => {
    frameSeq += 1;
    frames.set(frameSeq, callback);
    return frameSeq;
  };
  const flushFrame = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(0);
  };
  const fire = (type, event = {}) => {
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
  };

  return {
    element,
    calls,
    events,
    frames,
    effectCleanups,
    fakeWindow,
    enqueueFrame,
    cancelFrame: (id) => frames.delete(id),
    flushFrame,
    mouseDown(clientX = 100, clientY = 0) {
      element.props.onMouseDown({ button: 0, clientX, clientY, preventDefault() {} });
    },
    mouseMove(clientX, clientY = 0) {
      fire('mousemove', { clientX, clientY });
    },
    mouseUp() {
      fire('mouseup', {});
    },
    key(key, shiftKey = false) {
      element.props.onKeyDown({ key, shiftKey, preventDefault() {} });
    },
    cleanup() {
      for (const cleanup of effectCleanups) if (typeof cleanup === 'function') cleanup();
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function installDom(harness) {
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  globalThis.window = harness.fakeWindow;
  globalThis.document = { body: { style: {} } };
  globalThis.requestAnimationFrame = harness.enqueueFrame;
  globalThis.cancelAnimationFrame = harness.cancelFrame;
  return () => {
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.requestAnimationFrame = previous.requestAnimationFrame;
    globalThis.cancelAnimationFrame = previous.cancelAnimationFrame;
  };
}

await check('ResizableHandle：同一帧多次 mousemove 合并为一次 onResize', () => {
  const harness = createHandleHarness();
  const restore = installDom(harness);
  try {
    harness.mouseDown(100);
    assert.deepEqual(harness.events, ['start'], 'mousedown 立即通知开始');
    harness.mouseMove(103);
    harness.mouseMove(108);
    harness.mouseMove(110);
    assert.deepEqual(harness.calls, [], '帧结束前不提交 onResize');
    assert.equal(harness.frames.size, 1, '同一帧只登记一个 rAF');
    harness.flushFrame();
    assert.deepEqual(harness.calls, [10], '三次 mousemove 合并成一次 +10');
    harness.mouseMove(115);
    harness.mouseMove(120);
    harness.flushFrame();
    assert.deepEqual(harness.calls, [10, 10], '下一帧再次最多一次 onResize');
  } finally {
    restore();
  }
});

await check('ResizableHandle：mouseup 同步 flush 尾差，先 onResize 再 onResizeEnd', () => {
  const harness = createHandleHarness();
  const restore = installDom(harness);
  try {
    harness.mouseDown(100);
    harness.mouseMove(110);
    harness.flushFrame();
    harness.mouseMove(120);
    harness.mouseMove(125);
    assert.deepEqual(harness.calls, [10], '帧未结束不提交后续位移');
    harness.mouseUp();
    assert.deepEqual(harness.calls, [10, 15], 'mouseup 同步提交本帧尾差');
    assert.deepEqual(harness.events.slice(-2), ['resize:15', 'end'], '先 flush 再 onResizeEnd');
    assert.equal(harness.frames.size, 0, '拖动结束取消挂起帧');
    assert.equal(harness.listenerCount('mousemove'), 0);
    assert.equal(harness.listenerCount('mouseup'), 0);
  } finally {
    restore();
  }
});

await check('ResizableHandle：键盘 nudge 同步 onResize，不经过 rAF', () => {
  const harness = createHandleHarness();
  const restore = installDom(harness);
  try {
    harness.key('ArrowRight');
    assert.deepEqual(harness.calls, [10], 'ArrowRight 同步 +step');
    assert.equal(harness.frames.size, 0, '键盘不调度 rAF');
    harness.key('ArrowLeft', true);
    assert.deepEqual(harness.calls, [10, -40], 'Shift+ArrowLeft 同步 -largeStep');
    harness.key('Home');
    assert.deepEqual(harness.calls, [10, -40], '无 onReset 时 Home 不触发 resize');
  } finally {
    restore();
  }
});

await check('ResizableHandle：清理/卸载取消挂起帧并移除监听，不遗留 onResize', () => {
  const harness = createHandleHarness();
  const restore = installDom(harness);
  try {
    harness.mouseDown(200);
    harness.mouseMove(220);
    assert.equal(harness.frames.size, 1);
    harness.cleanup();
    assert.equal(harness.frames.size, 0, '卸载取消挂起帧');
    assert.deepEqual(harness.calls, [], '未提交的拖动位移丢弃');
    assert.equal(harness.listenerCount('mousemove'), 0);
    assert.equal(harness.listenerCount('mouseup'), 0);
  } finally {
    restore();
  }
});

console.log(
  `sidebar-resize.selftest: ${checks} checks passed `
  + '(rAF coalescing, drag-end flush, updater purity, keyboard immediate write, source wiring)',
);

// R31 性能审计 P1：面板宽度（rail / inspector / terminal）拖动持久化自检。
await import('./pane-resize-persist.selftest.mjs');
