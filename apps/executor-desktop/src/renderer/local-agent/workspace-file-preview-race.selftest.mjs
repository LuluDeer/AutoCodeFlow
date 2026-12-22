/**
 * R33 工作区文件预览竞态自检（裸 Node，无 DOM）。
 *
 * 覆盖审计 audit-ux-i18n #5：快速预览 A→B 时 A 的迟到响应不能覆盖 B；
 * 会话切换 / 清空选择同样要作废在途预览；错误也只由最新一次预览写入。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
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
    throw new Error(`workspace preview race selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function makeRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  let pending = [];
  const changed = (prev, next) => !prev || !Array.isArray(next)
    || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
    useSyncExternalStore(subscribe, getSnapshot) { cursor += 1; return getSnapshot(); },
  };
  return {
    hooks,
    render(fn) { cursor = 0; return fn(); },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
    unmount() {
      for (const off of cleanups.values()) if (typeof off === 'function') off();
      cleanups.clear();
    },
  };
}

let runner = null;
const reactStub = {
  __esModule: true,
  default: React,
  createElement: React.createElement,
  Fragment: React.Fragment,
  useState: (...args) => runner.hooks.useState(...args),
  useRef: (...args) => runner.hooks.useRef(...args),
  useMemo: (...args) => runner.hooks.useMemo(...args),
  useCallback: (...args) => runner.hooks.useCallback(...args),
  useEffect: (...args) => runner.hooks.useEffect(...args),
  useSyncExternalStore: (...args) => runner.hooks.useSyncExternalStore(...args),
};

const readCalls = [];
let readHandler = async () => ({ path: '', content: '', size: 0 });
const api = {
  hasWorkspaceFileBridge: () => true,
  hasWorkspaceDirBridge: () => false,
  hasWorkspaceFileReadBridge: () => true,
  isPlatformConnected: async () => true,
  subscribeLocalAgentEvent: () => () => {},
  listWorkspaceDir: async () => ({ ok: true, entries: [] }),
  readWorkspaceFile: (input) => { readCalls.push(input); return readHandler(input); },
};
const viewModel = {
  CTX_FILE_MAX_CHARS: 200_000,
  clearInjectedFiles() {},
  getInjectedContextSnapshot: () => ({ files: [], chars: 0 }),
  normalizeWorkspaceFiles: (input) => (Array.isArray(input?.files) ? input.files : []),
  removeInjectedFile() {},
  resetInjectedContext() {},
  setInjectedFile() {},
  subscribeInjectedContext: () => () => {},
  truncateInjectedContent: (text) => ({ content: text, chars: text.length, truncated: false }), // mutation-residue-ok: 预览竞态夹具只喂短文本，非截断是这个替身的正常语义
};
const hookModule = loadTs(resolve(here, 'components', 'useWorkspaceFileContext.ts'), {
  react: reactStub,
  '../../ipc-error': { ipcErrorMessage: (err) => String(err?.message ?? err) },
  '../api': api,
  '../texts': { lt: (key) => key },
  '../types': {},
  './shared': {
    looksBinaryText: (text) => text.includes('\u0000'),
    clipPreviewText: (text, max) => ({
      content: text.slice(0, max),
      truncated: text.length > max,
      totalChars: text.length,
    }),
  },
  '../refresh-on-focus': {
    REFRESH_ON_FOCUS_MIN_GAP_MS: 8000,
    createRefreshGate: () => ({}),
    tryBeginRefresh: () => true,
    finishRefresh() {},
    isRefreshableView: () => false,
  },
  '../view-model': viewModel,
  '../workspace-lazy-tree': {
    LazyWorkspaceTreeModel: class {},
    clearActiveLazyTreeHost() {},
    setActiveLazyTreeHost() {},
  },
});

globalThis.electronAPI = { listWorkspaceFiles: async () => ({ ok: true, data: [] }) };

function mount(sessionId = 'sess-A') {
  const current = makeRunner();
  runner = current;
  const render = (next = sessionId) => current.render(() => hookModule.useWorkspaceFileContext(true, next));
  let view = render(sessionId);
  current.flush();
  return { runner: current, render, flush: () => current.flush(), view };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

// ① 快速 A→B：B 先返回后，A 的迟到正文不得覆盖 B。
{
  readCalls.length = 0;
  const pending = new Map();
  readHandler = ({ path }) => {
    const entry = deferred();
    pending.set(path, entry);
    return entry.promise;
  };
  const mounted = mount('sess-A');
  await tick();
  let view = mounted.render();

  const previewA = view.previewFile('src/a.ts');
  const previewB = view.previewFile('src/b.ts');
  eq(readCalls.map((call) => call.path), ['src/a.ts', 'src/b.ts'], '两次预览各发一次读取');
  pending.get('src/b.ts').resolve({ path: 'src/b.ts', content: 'B body', size: 6 });
  await previewB; await tick();
  view = mounted.render();
  eq(view.filePreview?.path, 'src/b.ts', 'B 的预览先落地');
  eq(view.filePreview?.content, 'B body', 'B 正文正确');

  pending.get('src/a.ts').resolve({ path: 'src/a.ts', content: 'A body', size: 6 });
  await previewA; await tick();
  view = mounted.render();
  eq(view.filePreview?.path, 'src/b.ts', 'A 的迟到响应不覆盖 B 的文件名');
  eq(view.filePreview?.content, 'B body', 'A 的迟到正文不覆盖 B');
  eq(view.previewError, null, '正常竞态不产生错误');
}

// ② A 迟到失败：不能把 B 的预览替换成错误。
{
  const pending = new Map();
  readHandler = ({ path }) => {
    const entry = deferred();
    pending.set(path, entry);
    return entry.promise;
  };
  const mounted = mount('sess-A');
  await tick();
  let view = mounted.render();
  const previewA = view.previewFile('src/a.ts');
  const previewB = view.previewFile('src/b.ts');
  pending.get('src/b.ts').resolve({ path: 'src/b.ts', content: 'B body', size: 6 });
  await previewB; await tick();
  pending.get('src/a.ts').reject(new Error('A failed late'));
  await previewA; await tick();
  view = mounted.render();
  eq(view.filePreview?.path, 'src/b.ts', 'B 预览仍在');
  eq(view.previewError, null, 'A 的迟到错误不写进当前预览');
}

// ③ 会话切换：A 会话的在途预览不得写进 B 会话。
{
  const pending = new Map();
  readHandler = ({ path, sessionId }) => {
    const entry = deferred();
    pending.set(`${sessionId}:${path}`, entry);
    return entry.promise;
  };
  const mounted = mount('sess-A');
  await tick();
  let view = mounted.render();
  const previewA = view.previewFile('src/a.ts');
  const managerB = mounted.render('sess-B');
  mounted.flush();
  view = mounted.render('sess-B');
  eq(view.filePreview, null, '切到 B 会话后预览清空');
  pending.get('sess-A:src/a.ts').resolve({ path: 'src/a.ts', content: 'A body', size: 6 });
  await previewA; await tick();
  view = mounted.render('sess-B');
  eq(view.filePreview, null, 'A 会话的迟到预览不写进 B 会话');
  ok(managerB !== null, '切换会话渲染不崩');
}

// ④ 清空选择：作废在途预览，迟到响应不得回填。
{
  const pending = new Map();
  readHandler = ({ path }) => {
    const entry = deferred();
    pending.set(path, entry);
    return entry.promise;
  };
  const mounted = mount('sess-A');
  await tick();
  let view = mounted.render();
  const previewA = view.previewFile('src/a.ts');
  view.clearSelection();
  view = mounted.render();
  eq(view.filePreview, null, '清空选择立即清空预览');
  pending.get('src/a.ts').resolve({ path: 'src/a.ts', content: 'A body', size: 6 });
  await previewA; await tick();
  view = mounted.render();
  eq(view.filePreview, null, '清空选择后迟到预览不得回填');
  eq(view.previewError, null, '清空选择后迟到成功不产生错误');
}

delete globalThis.electronAPI;
console.log(`WORKSPACE FILE PREVIEW RACE SELFTEST: ${checks} checks passed`);
