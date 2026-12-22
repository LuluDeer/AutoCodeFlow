/**
 * R29 文件预览「另存为」自检（纯 Node，内存 React 替身，不依赖浏览器/Electron）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/code-preview-saveas.selftest.mjs
 *
 * 覆盖：
 *  ① code-preview-texts：zh/en 成对、占位符一致、另存为成功/失败/超限/缺桥文案；
 *  ② 显示条件：未截断文本显示；truncated / binary 不显示且不调用导出桥；
 *  ③ 全屏模式保留另存为入口，成功提示在全屏内可见（docked 同时卸载）；
 *  ④ 桥契约：点击调用 window.electronAPI.exportTextFile({ content, suggestedFilename })，
 *     正文原样（不截断）、建议文件名取 basename（含 Windows 分隔符）、保存中防重复；
 *  ⑤ 分支：取消静默、成功提示（path 缺失回退建议名）、失败/超限/抛异常/缺桥均可见 alert；
 *     切换文件清空提示并丢弃旧请求结果；
 *  ⑥ 源码接线：testid、门禁 `!binary && !truncated`、docked+全屏双入口、无新增 IPC。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks += 1; };
const eq = (actual, expected, msg) => { assert.equal(actual, expected, msg); checks += 1; };
const deepEq = (actual, expected, msg) => { assert.deepEqual(actual, expected, msg); checks += 1; };

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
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
    throw new Error(`code-preview-saveas selftest: 未注入依赖 ${spec}（来自 ${file}）`);
  });
  return mod.exports;
}

// ── 最小节点树 ───────────────────────────────────────────────────────────────
function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children: children.flat(Infinity) };
}

function walk(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (node === null || node === undefined || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children ?? []) walk(child, out);
  return out;
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}

// ── 内存 React：hook 槽位 + effect cleanup，支持 setState 后重渲染 ──────────
function createHookHarness() {
  const slots = [];
  const deps = [];
  const cleanups = [];
  let cursor = 0;
  let pending = [];

  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol('Fragment'),
    useState(initial) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (next) => {
        slots[i] = typeof next === 'function' ? next(slots[i]) : next;
      }];
    },
    useRef(initial) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo(fn) { cursor += 1; return fn(); },
    useCallback(fn) { cursor += 1; return fn; },
    useEffect(fn, nextDeps) {
      const i = cursor;
      cursor += 1;
      const prev = deps[i];
      const changed = !prev || !Array.isArray(nextDeps)
        || nextDeps.length !== prev.length
        || nextDeps.some((value, j) => !Object.is(value, prev[j]));
      if (changed) {
        deps[i] = nextDeps;
        pending.push({ i, fn });
      }
    },
  };
  react.default = react;

  return {
    react,
    begin() { cursor = 0; pending = []; },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        if (typeof cleanups[i] === 'function') cleanups[i]();
        const cleanup = fn();
        cleanups[i] = typeof cleanup === 'function' ? cleanup : null;
      }
    },
    reset() {
      slots.length = 0;
      deps.length = 0;
      cleanups.length = 0;
      pending = [];
      cursor = 0;
    },
  };
}

const harness = createHookHarness();

// ── 最小 DOM：activeElement / focus / querySelector / body.style.overflow ──
const FOCUSABLE_SELECTOR = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
let activeElement = null;
const focused = [];
const body = { style: { overflow: 'auto' } };
const savedDocument = globalThis.document;
const savedWindow = globalThis.window;
let timerId = 0;
const timers = new Map();

// 导出桥替身：测试内按需替换 exportHandler / 临时删除 electronAPI（缺桥）。
let exportCalls = [];
let exportHandler = async () => ({ ok: false, canceled: true });
const electronAPI = {
  exportTextFile(input) {
    exportCalls.push(input);
    return exportHandler(input);
  },
};
const windowMock = {
  setTimeout(fn) { timerId += 1; timers.set(timerId, fn); return timerId; },
  clearTimeout(id) { timers.delete(id); },
  electronAPI,
};

globalThis.document = {
  get activeElement() { return activeElement; },
  body,
};
globalThis.window = windowMock;

function isFocusableNode(node) {
  const props = node.props ?? {};
  if (props.hidden === true) return false;
  if (node.type === 'button' && !props.disabled) return true;
  if (props.href !== undefined) return true;
  if (props.tabIndex !== undefined && props.tabIndex !== -1) return true;
  return false;
}

function queryAll(container, selector) {
  const all = walk(container).filter((node) => node !== container);
  const text = String(selector).trim();
  if (text === FOCUSABLE_SELECTOR) return all.filter(isFocusableNode);
  const attr = /^\[([\w-]+)="([^"]*)"\]$/.exec(text);
  if (attr) return all.filter((node) => String(node.props?.[attr[1]] ?? '') === attr[2]);
  throw new Error(`code-preview-saveas selftest: 未支持的 querySelector ${text}`);
}

function augmentTree(root) {
  for (const node of walk(root)) {
    node.isConnected = true;
    node.hasAttribute = (name) => {
      if (name === 'disabled') return node.props?.disabled === true || node.props?.disabled === '';
      if (name === 'hidden') return node.props?.hidden === true;
      return false;
    };
    node.focus = () => {
      activeElement = node;
      focused.push(node);
    };
    node.querySelector = (selector) => queryAll(node, selector)[0] ?? null;
    node.querySelectorAll = (selector) => queryAll(node, selector);
    if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node;
  }
  return root;
}

/** 展开函数组件（CodePreviewPane 的返回里包含 CodePreviewFullscreen / 图标替身）。 */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (typeof node.type === 'function') {
    return expand(node.type({ ...node.props, children: node.children }));
  }
  node.children = (node.children ?? []).map(expand);
  return node;
}

// ── 文案表（locale 可控） ────────────────────────────────────────────────────
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'code-preview-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => locale },
});

// ── 真实 shared.useDialogFocus（与 code-preview-fullscreen.selftest 同口径） ─
const noop = () => null;
const shared = loadTsModule(resolve(here, 'components', 'shared.tsx'), {
  react: harness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
  '../view-model': { formatClock: () => '', statusTone: () => 'neutral' },
  '../types': {},
  './ApprovalScopeControl': { __esModule: true, default: noop },
  '../texts': { lt: (key, ...args) => key + (args.length ? `(${args.join('|')})` : '') },
  './shared-step-row': {
    ConclusionCopyButton: noop, ToolOutputCopyButton: noop, StepRow: noop,
    looksBinaryText: () => false, clipPreviewText: (value) => value,
    formatFileSize: (size) => `${size} B`,
  },
  './shared-rewind': {
    RevertControl: noop, rewindCheckpoints: () => [], rewindRequestOf: () => null,
    RewindCheckpointList: noop, RewindScopePicker: noop, StepActionMenu: noop,
    RewindFeedback: noop, setWorkbenchPortal: () => {},
  },
});

const fullscreenModule = loadTsModule(resolve(here, 'components', 'CodePreviewFullscreen.tsx'), {
  react: harness.react,
  'react-dom': { createPortal: (node) => node },
  './shared': shared,
  '../code-preview-texts': texts,
});

const paneModule = loadTsModule(resolve(here, 'components', 'CodePreviewPane.tsx'), {
  react: harness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../texts': { lt: (key, ...args) => key + (args.length ? `(${args.join('|')})` : '') },
  '../code-preview-texts': texts,
  './MarkdownProse': { copyTextToClipboard: async () => true },
  './shared': shared,
  './CodePreviewFullscreen': fullscreenModule,
  '../api': {
    hasOpenWorkspaceFileExternalBridge: () => false,
    openWorkspaceFileExternal: async () => ({ ok: false, error: 'open_external_bridge_unavailable' }),
  },
  '../open-external-texts': { tOpenExternal: (key) => key, openExternalErrorText: (code) => String(code ?? '') },
});
const Pane = paneModule.CodePreviewPane;
ok(typeof Pane === 'function', 'CodePreviewPane 可加载');

function renderPane(props) {
  harness.begin();
  const tree = expand(Pane(props));
  augmentTree(tree);
  harness.flush();
  return tree;
}

const flush = () => new Promise((done) => setImmediate(done));

try {
  // ── ① 文案：zh/en 成对、占位符一致、locale 切换 ──────────────────────────
  {
    const zhKeys = Object.keys(texts.ZH).sort();
    const enKeys = Object.keys(texts.EN).sort();
    deepEq(enKeys, zhKeys, 'code-preview-texts：zh/en 键集合必须完全一致');
    const saveKeys = [
      'codePreview.saveAs',
      'codePreview.saveAsLabel',
      'codePreview.saveAsSuccess',
      'codePreview.saveAsFailed',
      'codePreview.saveAsTooLarge',
      'codePreview.saveAsUnavailable',
    ];
    for (const key of saveKeys) {
      ok(zhKeys.includes(key), `zh 表包含 ${key}`);
      ok(enKeys.includes(key), `en 表包含 ${key}`);
      ok(String(texts.ZH[key]).trim().length > 0, `${key} zh 非空`);
      ok(String(texts.EN[key]).trim().length > 0, `${key} en 非空`);
    }
    const placeholders = (value) => (String(value).match(/\{\d+\}/g) ?? []).sort();
    deepEq(
      placeholders(texts.ZH['codePreview.saveAsSuccess']),
      placeholders(texts.EN['codePreview.saveAsSuccess']),
      '另存为成功文案 zh/en 占位符一致',
    );
    eq(texts.tCodePreview('codePreview.saveAs'), '另存为', 'zh 另存为按钮文案');
    eq(texts.tCodePreview('codePreview.saveAsLabel'), '另存为', 'zh 另存为按钮可见文案');
    eq(texts.tCodePreview('codePreview.saveAsSuccess', '/tmp/demo.ts'), '已另存为 /tmp/demo.ts', 'zh 成功提示带路径');
    eq(texts.tCodePreview('codePreview.saveAsFailed'), '另存为失败', 'zh 失败提示');
    eq(texts.tCodePreview('codePreview.saveAsTooLarge'), '内容超过 5 MB，无法另存为', 'zh 超限提示');
    eq(texts.tCodePreview('codePreview.saveAsUnavailable'), '当前环境不支持另存为', 'zh 缺桥提示');
    locale = 'en';
    eq(texts.tCodePreview('codePreview.saveAs'), 'Save as', 'en 另存为按钮文案');
    eq(texts.tCodePreview('codePreview.saveAsLabel'), 'Save as', 'en 另存为按钮可见文案');
    eq(texts.tCodePreview('codePreview.saveAsSuccess', '/tmp/demo.ts'), 'Saved as /tmp/demo.ts', 'en 成功提示带路径');
    eq(texts.tCodePreview('codePreview.saveAsFailed'), 'Save failed', 'en 失败提示');
    eq(texts.tCodePreview('codePreview.saveAsTooLarge'), 'Content exceeds 5 MB and cannot be saved', 'en 超限提示');
    eq(texts.tCodePreview('codePreview.saveAsUnavailable'), 'Save as is unavailable in this environment', 'en 缺桥提示');
    locale = 'zh';
  }

  // ── ② 显示条件：未截断文本显示；truncated / binary 不显示 ─────────────────
  {
    harness.reset();
    activeElement = null;
    focused.length = 0;
    body.style.overflow = 'auto';
    exportCalls = [];
    exportHandler = async () => ({ ok: false, canceled: true });
    const content = 'const a = 1;\nconst b = 2;';
    const base = { path: 'src/demo.ts', content, size: 64, truncated: false, totalChars: content.length };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状

    let tree = renderPane(base);
    const btn = byTestId(tree, 'code-preview-save-as')[0];
    ok(Boolean(btn), '未截断文本显示另存为按钮');
    eq(btn.type, 'button', '另存为是原生 button');
    eq(btn.props['aria-label'], '另存为', '另存为按钮 aria-label（zh）');
    eq(btn.props.title, '另存为', '另存为按钮 title（zh）');
    ok(textOf(btn).includes('另存为'), '另存为按钮可见文案（zh）');
    eq(Boolean(btn.props.disabled), false, '默认可用');
    eq(btn.props['aria-busy'], false, '默认 aria-busy=false');

    tree = renderPane({ ...base, truncated: true, totalChars: 5000 });  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
    eq(byTestId(tree, 'code-preview-save-as').length, 0, 'truncated 不显示另存为按钮');
    eq(byTestId(tree, 'code-preview-copy').length, 1, 'truncated 仍可复制（未破坏既有行为）');
    eq(byTestId(tree, 'wb-file-preview-truncated').length, 1, 'truncated 提示条仍在');

    tree = renderPane({
      path: 'assets/logo.bin', content: '', size: 209, binary: true,
      truncated: false, totalChars: 209,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    });
    eq(byTestId(tree, 'code-preview-save-as').length, 0, 'binary 不显示另存为按钮');
    eq(byTestId(tree, 'code-preview-copy').length, 0, 'binary 仍不显示复制按钮');
    eq(exportCalls.length, 0, 'truncated/binary 场景不调用导出桥');
  }

  // ── ③ 全屏保留入口 + 全屏内成功提示 ─────────────────────────────────────
  {
    harness.reset();
    activeElement = null;
    focused.length = 0;
    body.style.overflow = 'auto';
    exportCalls = [];
    exportHandler = async () => ({ ok: false, canceled: true });
    const content = 'const a = 1;';
    const props = { path: 'src/demo.ts', content, size: 64, truncated: false, totalChars: content.length };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状

    let tree = renderPane(props);
    const toggle = byTestId(tree, 'code-preview-fullscreen-toggle')[0];
    ok(Boolean(toggle), '全屏入口保留');
    toggle.props.onClick();
    tree = renderPane(props);
    const fs = byTestId(tree, 'code-preview-fullscreen')[0];
    ok(Boolean(fs), '全屏打开');
    eq(byTestId(tree, 'code-preview-pane').length, 0, '全屏时 docked 预览卸载');
    eq(byTestId(tree, 'code-preview-save-as').length, 1, '全屏保留另存为入口且页面唯一');
    eq(byTestId(fs, 'code-preview-save-as').length, 1, '另存为入口位于全屏层内');
    eq(byTestId(fs, 'code-preview-copy').length, 1, '全屏复制保留');
    eq(byTestId(fs, 'code-preview-wrap-toggle').length, 1, '全屏软换行保留');
    eq(byTestId(fs, 'code-preview-fullscreen-exit').length, 1, '全屏退出保留');

    exportHandler = async () => ({ ok: true, path: '/tmp/from-fullscreen.ts' });
    byTestId(fs, 'code-preview-save-as')[0].props.onClick();
    eq(exportCalls.length, 1, '全屏点击另存为调用导出桥');
    deepEq(exportCalls[0], { content, suggestedFilename: 'demo.ts' }, '全屏另存为参数与 docked 一致');
    await flush();
    tree = renderPane(props);
    const fsNow = byTestId(tree, 'code-preview-fullscreen')[0];
    const notice = byTestId(fsNow, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), '全屏内成功提示可见');
    eq(notice.props.role, 'status', '全屏成功提示 role=status');
    eq(textOf(notice), '已另存为 /tmp/from-fullscreen.ts', '全屏成功提示带真实路径');
  }

  // ── ④ 桥调用参数 / 保存中防重复 / 成功提示（docked） ─────────────────────
  {
    harness.reset();
    activeElement = null;
    body.style.overflow = 'auto';
    exportCalls = [];
    let resolveExport = null;
    exportHandler = () => new Promise((done) => { resolveExport = done; });
    const content = 'line 1\nline 2\n';
    const props = {
      path: 'C:\\repo\\src\\demo.ts', content, size: 64, truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
      totalChars: content.length,
    };

    let tree = renderPane(props);
    const btn = byTestId(tree, 'code-preview-save-as')[0];
    btn.props.onClick();
    eq(exportCalls.length, 1, '点击调用 exportTextFile 一次');
    deepEq(exportCalls[0], { content, suggestedFilename: 'demo.ts' }, '传 content + basename 建议文件名（Windows 路径）');
    eq(Object.keys(exportCalls[0]).sort().join(','), 'content,suggestedFilename', '只传桥契约的两个字段');
    eq(exportCalls[0].content, content, '正文原样传入（不截断）');

    tree = renderPane(props);
    const busy = byTestId(tree, 'code-preview-save-as')[0];
    eq(busy.props.disabled, true, '保存中按钮禁用');
    eq(busy.props['aria-busy'], true, '保存中 aria-busy=true');
    busy.props.onClick();
    eq(exportCalls.length, 1, '保存中重复点击不重复调用');

    resolveExport({ ok: true, path: '/tmp/saved/demo.ts' });
    await flush();
    tree = renderPane(props);
    const notice = byTestId(tree, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), '成功提示可见');
    eq(notice.props.role, 'status', '成功提示 role=status');
    eq(textOf(notice), '已另存为 /tmp/saved/demo.ts', '成功提示带真实路径');
    eq(byTestId(tree, 'code-preview-save-as')[0].props.disabled, false, '完成后按钮恢复可点击');
    eq(byTestId(tree, 'code-preview-save-as')[0].props['aria-busy'], false, '完成后 aria-busy=false');
  }

  // ── ⑤ 取消 / 失败 / 超限 / reject / 缺桥 / 成功无 path 回退 ───────────────
  {
    harness.reset();
    activeElement = null;
    body.style.overflow = 'auto';
    const content = '# todo\n';
    const props = { path: 'notes/todo.md', content, size: 10, truncated: false, totalChars: content.length };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状

    exportCalls = [];
    exportHandler = async () => ({ ok: false, canceled: true });
    let tree = renderPane(props);
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    await flush();
    tree = renderPane(props);
    eq(exportCalls.length, 1, '取消也走了一次桥');
    eq(byTestId(tree, 'code-preview-save-as-notice').length, 0, '取消不显示成功/失败提示');
    eq(walk(tree).filter((n) => n.props?.role === 'alert').length, 0, '取消不渲染 alert');
    eq(byTestId(tree, 'code-preview-save-as')[0].props.disabled, false, '取消后按钮恢复可点击');

    exportHandler = async () => ({ ok: false, error: 'EACCES: permission denied' });
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    await flush();
    tree = renderPane(props);
    let notice = byTestId(tree, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), '失败提示可见');
    eq(notice.props.role, 'alert', '失败提示 role=alert');
    eq(textOf(notice), '另存为失败', '失败提示文案（zh）');

    exportHandler = async () => ({ ok: false, tooLarge: true, error: 'tooLarge' });
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    await flush();
    tree = renderPane(props);
    notice = byTestId(tree, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), '超限提示可见');
    eq(notice.props.role, 'alert', '超限提示 role=alert');
    eq(textOf(notice), '内容超过 5 MB，无法另存为', '超限专用提示文案');

    exportHandler = async () => { throw new Error('boom'); };
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    await flush();
    tree = renderPane(props);
    notice = byTestId(tree, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), 'reject 时失败提示可见');
    eq(notice.props.role, 'alert', 'reject 失败提示 role=alert');
    eq(textOf(notice), '另存为失败', 'reject 回落到失败文案');

    exportHandler = async () => ({ ok: true });
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    await flush();
    tree = renderPane(props);
    notice = byTestId(tree, 'code-preview-save-as-notice')[0];
    ok(Boolean(notice), '成功但无 path 时仍提示可见');
    eq(textOf(notice), '已另存为 todo.md', '成功但无 path 回退到建议文件名');

    delete windowMock.electronAPI;
    try {
      tree = renderPane({ ...props, path: 'notes/other.md' });
      tree = renderPane({ ...props, path: 'notes/other.md' });
      const btn = byTestId(tree, 'code-preview-save-as')[0];
      ok(Boolean(btn), '缺桥仍显示按钮（点击给出可见失败）');
      btn.props.onClick();
      await flush();
      tree = renderPane({ ...props, path: 'notes/other.md' });
      notice = byTestId(tree, 'code-preview-save-as-notice')[0];
      ok(Boolean(notice), '缺桥失败提示可见');
      eq(notice.props.role, 'alert', '缺桥失败提示 role=alert');
      eq(textOf(notice), '当前环境不支持另存为', '缺桥专用提示文案');
    } finally {
      windowMock.electronAPI = electronAPI;
    }
  }

  // ── ⑥ 切换文件：清空提示并丢弃旧请求结果 ─────────────────────────────────
  {
    harness.reset();
    activeElement = null;
    body.style.overflow = 'auto';
    exportCalls = [];
    let resolveOld = null;
    exportHandler = () => new Promise((done) => { resolveOld = done; });
    let tree = renderPane({ path: 'src/a.ts', content: 'A', size: 1, truncated: false });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    byTestId(tree, 'code-preview-save-as')[0].props.onClick();
    tree = renderPane({ path: 'src/b.ts', content: 'B', size: 1, truncated: false });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    tree = renderPane({ path: 'src/b.ts', content: 'B', size: 1, truncated: false });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    eq(byTestId(tree, 'code-preview-save-as-notice').length, 0, '切换文件后清空旧提示');
    resolveOld({ ok: true, path: '/tmp/a.ts' });
    await flush();
    tree = renderPane({ path: 'src/b.ts', content: 'B', size: 1, truncated: false });  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    eq(byTestId(tree, 'code-preview-save-as-notice').length, 0, '旧文件的保存结果不污染新文件');
    eq(byTestId(tree, 'code-preview-save-as')[0].props.disabled, false, '切文件后按钮不卡在保存中');
    eq(exportCalls.length, 1, '旧请求只调用一次桥');
  }

  // ── ⑦ 英文渲染：按钮与成功提示走 en 表 ───────────────────────────────────
  {
    harness.reset();
    activeElement = null;
    body.style.overflow = 'auto';
    exportCalls = [];
    exportHandler = async () => ({ ok: true, path: '/tmp/saved.ts' });
    locale = 'en';
    const props = { path: 'src/en.ts', content: 'export {};', size: 10, truncated: false };  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    let tree = renderPane(props);
    const btn = byTestId(tree, 'code-preview-save-as')[0];
    eq(btn.props['aria-label'], 'Save as', 'en 另存为按钮 aria-label');
    ok(textOf(btn).includes('Save as'), 'en 另存为按钮可见文案');
    btn.props.onClick();
    await flush();
    tree = renderPane(props);
    eq(textOf(byTestId(tree, 'code-preview-save-as-notice')[0]), 'Saved as /tmp/saved.ts', 'en 成功提示');
    locale = 'zh';
  }

  // ── ⑧ 源码接线 ───────────────────────────────────────────────────────────
  {
    const paneSrc = readFileSync(resolve(here, 'components', 'CodePreviewPane.tsx'), 'utf8');
    const textSrc = readFileSync(resolve(here, 'code-preview-texts.ts'), 'utf8');
    ok(paneSrc.includes('data-testid="code-preview-save-as"'), '另存为按钮 testid 接线');
    ok(paneSrc.includes('window.electronAPI?.exportTextFile'), '经既有 window.electronAPI.exportTextFile 桥导出');
    ok(paneSrc.includes('exportTextFile({ content, suggestedFilename })'), '桥调用传 content + suggestedFilename');
    ok(paneSrc.includes('suggestedFilename = suggestedSaveFilename(path)'), '建议文件名取 path basename');
    ok(paneSrc.includes('const saveAsButton = !binary && !truncated ? ('), '按钮门禁：非二进制且未截断');
    ok(paneSrc.includes('if (binary || truncated || saving) return;'), '处理器同口径守卫 + 保存中防重');
    ok(paneSrc.includes('result?.canceled'), '取消分支静默');
    ok(paneSrc.includes("tCodePreview('codePreview.saveAsSuccess'"), '成功文案走 zh/en 表');
    ok(paneSrc.includes("tCodePreview('codePreview.saveAsFailed'"), '失败文案走 zh/en 表');
    ok(paneSrc.includes("tCodePreview('codePreview.saveAsTooLarge'"), '超限文案走 zh/en 表');
    ok(paneSrc.includes("tCodePreview('codePreview.saveAsUnavailable'"), '缺桥文案走 zh/en 表');
    ok(paneSrc.includes('data-testid="code-preview-save-as-notice"'), '保存反馈提示 testid 接线');
    eq((paneSrc.match(/\{saveAsButton\}/g) ?? []).length, 2, 'docked 与全屏均挂载另存为按钮');
    eq((paneSrc.match(/\{saveNoticeBar\}/g) ?? []).length, 2, 'docked 与全屏均渲染保存提示');
    ok(!paneSrc.includes('ipcRenderer') && !paneSrc.includes('ipcMain'), '渲染层未直接使用 IPC 原语');
    ok(!paneSrc.includes('.invoke('), '未新增/直调 IPC 通道');
    for (const key of [
      'codePreview.saveAs', 'codePreview.saveAsLabel', 'codePreview.saveAsSuccess',
      'codePreview.saveAsFailed', 'codePreview.saveAsTooLarge', 'codePreview.saveAsUnavailable',
    ]) {
      ok(textSrc.includes(`'${key}'`), `文案表包含 ${key}`);
    }

    const dtsSrc = readFileSync(resolve(here, '..', 'electron-api.d.ts'), 'utf8');
    ok(
      dtsSrc.includes('exportTextFile?: (input: { content: string; suggestedFilename: string }) => Promise<ExportTextResult>;'),
      '沿用既有 exportTextFile 类型契约（content + suggestedFilename）',
    );
    const preloadSrc = readFileSync(resolve(here, '..', '..', 'preload', 'index.ts'), 'utf8');
    ok(preloadSrc.includes("ipcRenderer.invoke('file:export-text'"), '沿用既有 file:export-text 通道（未新增 IPC）');
  }

  console.log(`R29 文件预览另存为自检: ${checks} 断言通过`);
} finally {
  locale = 'zh';
  harness.reset();
  if (savedDocument === undefined) delete globalThis.document; else globalThis.document = savedDocument;
  if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow;
}
