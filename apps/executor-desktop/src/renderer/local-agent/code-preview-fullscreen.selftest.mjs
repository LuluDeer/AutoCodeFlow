/**
 * R28 文件预览全屏自检（纯 Node，内存 React 替身，不依赖浏览器/Electron）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/code-preview-fullscreen.selftest.mjs
 *
 * 覆盖：
 *  ① code-preview-texts：zh/en 键集合成对、locale 切换、全屏/按钮文案；
 *  ② CodePreviewPane + CodePreviewFullscreen + shared.useDialogFocus 真执行：
 *     全屏开关状态、覆盖视口 dialog、行号/内容/语言/大小/软换行/复制/定位/截断传递、
 *     二进制提示传递、Esc 关闭并回焦触发按钮、Tab 焦点环、body 滚动锁与恢复、
 *     Esc stopPropagation 不触发 docked 关闭；
 *  ③ 源码接线：testid、全屏层、焦点 hook、滚动锁、既有文案键未改。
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
    throw new Error(`code-preview-fullscreen selftest: 未注入依赖 ${spec}（来自 ${file}）`);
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
globalThis.document = {
  get activeElement() { return activeElement; },
  body,
};
globalThis.window = {
  setTimeout(fn) { timerId += 1; timers.set(timerId, fn); return timerId; },
  clearTimeout(id) { timers.delete(id); },
};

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
  throw new Error(`code-preview-fullscreen selftest: 未支持的 querySelector ${text}`);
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

// ── 真实 shared.useDialogFocus（与 git-write.selftest 同口径的依赖注入） ────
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
ok(typeof shared.useDialogFocus === 'function', '复用项目 shared.useDialogFocus');

const fullscreenModule = loadTsModule(resolve(here, 'components', 'CodePreviewFullscreen.tsx'), {
  react: harness.react,
  'react-dom': { createPortal: (node) => node },
  './shared': shared,
  '../code-preview-texts': texts,
});
ok(typeof fullscreenModule.CodePreviewFullscreen === 'function', 'CodePreviewFullscreen 可加载');

let clipboardText = null;
let clipboardOk = true;
const paneModule = loadTsModule(resolve(here, 'components', 'CodePreviewPane.tsx'), {
  react: harness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../texts': { lt: (key, ...args) => key + (args.length ? `(${args.join('|')})` : '') },
  '../code-preview-texts': texts,
  './MarkdownProse': {
    copyTextToClipboard: async (value) => { clipboardText = value; return clipboardOk; },
  },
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

function keyEvent(patch = {}) {
  const record = { prevented: 0, stopped: 0 };
  const event = {
    key: 'Escape',
    shiftKey: false,
    currentTarget: null,
    preventDefault() { record.prevented += 1; event.defaultPrevented = true; },
    stopPropagation() { record.stopped += 1; },
    ...patch,
  };
  return { event, record };
}

try {
  // ── ① 文案：zh/en 成对、locale 切换 ──────────────────────────────────────
  {
    const zhKeys = Object.keys(texts.ZH).sort();
    const enKeys = Object.keys(texts.EN).sort();
    deepEq(enKeys, zhKeys, 'code-preview-texts：zh/en 键集合必须完全一致');
    ok(zhKeys.length >= 12, '全屏/软换行/复制/定位/关闭文案齐备');
    for (const key of zhKeys) {
      ok(String(texts.ZH[key]).trim().length > 0, `${key} zh 非空`);
      ok(String(texts.EN[key]).trim().length > 0, `${key} en 非空`);
    }
    eq(texts.tCodePreview('codePreview.fullscreen.enter'), '全屏查看', 'zh 全屏按钮文案');
    eq(texts.tCodePreview('codePreview.fullscreen.exit'), '退出全屏', 'zh 退出全屏文案');
    eq(texts.tCodePreview('codePreview.fullscreen.label'), '文件预览（全屏）', 'zh 全屏层 aria-label');
    eq(texts.tCodePreview('codePreview.copy'), '复制代码', 'zh 复制按钮 title');
    locale = 'en';
    eq(texts.tCodePreview('codePreview.fullscreen.enter'), 'View fullscreen', 'en 全屏按钮文案');
    eq(texts.tCodePreview('codePreview.fullscreen.exit'), 'Exit fullscreen', 'en 退出全屏文案');
    eq(texts.tCodePreview('codePreview.fullscreen.label'), 'File preview (fullscreen)', 'en 全屏层 aria-label');
    eq(texts.tCodePreview('codePreview.revealDisabled'), 'Opening local folders is unavailable in this environment', 'en 定位禁用文案');
    locale = 'zh';
  }

  // ── ② 文本预览：开关、内容、软换行、复制、定位、截断、焦点环、Esc、滚动锁 ──
  {
    harness.reset();
    activeElement = null;
    focused.length = 0;
    body.style.overflow = 'auto';
    clipboardText = null;
    clipboardOk = true;
    let revealCalls = 0;
    let dockedCloseCalls = 0;
    const content = 'const a = 1;\nconst b = 2;\nconst c = 3;';
    const props = {
      path: 'src/demo.ts', content, size: 64, truncated: true, totalChars: 5000,  // mutation-residue-ok: 夹具显式标注截断状态，字面量是断言形状而非派生值
      onReveal: () => { revealCalls += 1; },
      revealReady: true,
      onClose: () => { dockedCloseCalls += 1; },
    };

    let tree = renderPane(props);
    eq(byTestId(tree, 'code-preview-pane').length, 1, '初始渲染 docked 预览');
    eq(byTestId(tree, 'code-preview-fullscreen').length, 0, '初始不渲染全屏层');
    const toggle = byTestId(tree, 'code-preview-fullscreen-toggle')[0];
    ok(Boolean(toggle), 'CodePreviewPane 新增全屏按钮 data-testid=code-preview-fullscreen-toggle');
    eq(toggle.props['aria-label'], '全屏查看', '全屏按钮 aria-label（zh）');
    eq(toggle.props.title, '全屏查看', '全屏按钮 title（zh）');
    eq(toggle.props['aria-haspopup'], 'dialog', '全屏按钮声明 dialog 语义');
    eq(toggle.props['aria-expanded'], false, '全屏按钮 aria-expanded=false');
    const dockedWrap = byTestId(tree, 'code-preview-wrap-toggle')[0];
    eq(dockedWrap.props['aria-label'], '开启软换行', '软换行按钮带 aria-label');
    eq(dockedWrap.props.title, '开启软换行', '软换行按钮带 title');
    eq(dockedWrap.props['aria-pressed'], false, '软换行默认关闭');
    eq(byTestId(tree, 'code-preview-copy')[0].props['aria-label'], '复制代码', '复制按钮带 aria-label');
    eq(byTestId(tree, 'code-preview-reveal')[0].props['aria-label'], '在文件夹中显示', '定位按钮带 aria-label');
    eq(byTestId(tree, 'code-preview-close')[0].props['aria-label'], '关闭预览', '关闭按钮带 aria-label');

    toggle.props.onClick();
    tree = renderPane(props);
    const fs = byTestId(tree, 'code-preview-fullscreen')[0];
    ok(Boolean(fs), '点击全屏按钮打开 code-preview-fullscreen');
    eq(fs.props.role, 'dialog', '全屏层 role=dialog');
    eq(fs.props['aria-modal'], 'true', '全屏层 aria-modal=true');
    eq(fs.props['aria-label'], '文件预览（全屏）', '全屏层 aria-label（zh）');
    ok(String(fs.props.className).includes('fixed inset-0'), '全屏层 fixed inset-0 覆盖视口');
    eq(body.style.overflow, 'hidden', '打开全屏时锁 body 滚动');
    eq(byTestId(tree, 'code-preview-pane').length, 0, '全屏打开时 docked 预览卸载（避免重复 testid）');
    eq(byTestId(tree, 'code-preview-copy').length, 1, '全屏打开后 code-preview-copy 页面唯一');
    eq(byTestId(tree, 'code-preview-path').length, 1, '全屏打开后 code-preview-path 页面唯一');
    eq(byTestId(tree, 'wb-file-preview-truncated').length, 1, '全屏打开后截断提示 testid 页面唯一');
    eq(activeElement, byTestId(fs, 'code-preview-fullscreen-exit')[0], '打开后焦点进入全屏层退出按钮');

    eq(textOf(byTestId(fs, 'code-preview-path')[0]), 'src/demo.ts', '全屏保留路径');
    eq(textOf(byTestId(fs, 'code-preview-lang')[0]), 'TS', '全屏保留语言胶囊');
    eq(textOf(byTestId(fs, 'code-preview-size')[0]), '64 B', '全屏保留文件大小');
    const fsPre = walk(fs).find((node) => node.type === 'pre');
    ok(Boolean(fsPre), '全屏保留 <pre> 正文');
    eq(textOf(fsPre), content, '全屏正文与原有内容一致');
    const lineNumbers = walk(fs).find((node) => node.props?.['aria-hidden'] === 'true' && String(node.props?.className).includes('w-11'));
    ok(Boolean(lineNumbers), '全屏保留行号列');
    eq(textOf(lineNumbers), '123', '全屏行号与正文行数一致');
    ok(String(fsPre.props.className).includes('whitespace-pre'), '全屏默认不软换行');
    eq(byTestId(fs, 'wb-file-preview-truncated').length, 1, '全屏保留截断提示');
    eq(
      textOf(byTestId(fs, 'wb-file-preview-truncated')[0]),
      'localWb2.files.previewTruncated(5,000)',
      '全屏截断提示沿用既有文案键与千分位总数',
    );

    const fsWrap = byTestId(fs, 'code-preview-wrap-toggle')[0];
    fsWrap.props.onClick();
    tree = renderPane(props);
    let fsNow = byTestId(tree, 'code-preview-fullscreen')[0];
    let fsPreNow = walk(fsNow).find((node) => node.type === 'pre');
    ok(String(fsPreNow.props.className).includes('whitespace-pre-wrap break-words'), '全屏软换行可切换');
    eq(byTestId(fsNow, 'code-preview-wrap-toggle')[0].props['aria-pressed'], true, '全屏软换行 aria-pressed=true');

    const fsCopy = byTestId(fsNow, 'code-preview-copy')[0];
    ok(Boolean(fsCopy), '全屏保留复制按钮');
    fsCopy.props.onClick();
    await new Promise((done) => setImmediate(done));
    eq(clipboardText, content, '全屏复制写入完整正文');
    tree = renderPane(props);
    fsNow = byTestId(tree, 'code-preview-fullscreen')[0];
    ok(textOf(byTestId(fsNow, 'code-preview-copy')[0]).includes('已复制'), '全屏复制反馈保留');
    ok(timers.size >= 1, '复制后设置 1.5s 反馈计时器');

    const fsReveal = byTestId(fsNow, 'code-preview-reveal')[0];
    fsReveal.props.onClick();
    eq(revealCalls, 1, '全屏定位按钮调用 onReveal');

    const focusables = walk(fsNow).filter(isFocusableNode);
    const firstFocusable = focusables[0];
    const lastFocusable = focusables[focusables.length - 1];
    ok(firstFocusable && lastFocusable, '全屏层存在可聚焦控件');
    eq(lastFocusable, byTestId(fsNow, 'code-preview-fullscreen-exit')[0], '最后一个可聚焦控件是退出全屏按钮');
    lastFocusable.focus();
    eq(activeElement, lastFocusable, '焦点位于最后一个可聚焦控件');
    const tabEvent = keyEvent({ key: 'Tab' });
    fsNow.props.onKeyDown(tabEvent.event);
    eq(tabEvent.record.prevented, 1, 'Tab 在末尾被拦截（简单 focus trap）');
    eq(activeElement, firstFocusable, 'Tab 从末尾回到第一个可聚焦控件');
    const shiftTabEvent = keyEvent({ key: 'Tab', shiftKey: true });
    fsNow.props.onKeyDown(shiftTabEvent.event);
    eq(shiftTabEvent.record.prevented, 1, 'Shift+Tab 在开头被拦截');
    eq(activeElement, lastFocusable, 'Shift+Tab 从开头回到最后一个可聚焦控件');

    const esc = keyEvent({ key: 'Escape', currentTarget: fsNow });
    fsNow.props.onKeyDown(esc.event);
    eq(esc.record.prevented, 1, 'Esc 关闭全屏前 preventDefault');
    eq(esc.record.stopped, 1, 'Esc stopPropagation，不触发 docked Inspector 的 Esc 逻辑');
    eq(dockedCloseCalls, 0, 'Esc 只关闭全屏，不触发 docked 关闭回调');
    tree = renderPane(props);
    eq(byTestId(tree, 'code-preview-fullscreen').length, 0, 'Esc 后全屏层关闭');
    eq(activeElement, byTestId(tree, 'code-preview-fullscreen-toggle')[0], 'Esc 关闭后焦点回到触发按钮');
    eq(body.style.overflow, 'auto', '关闭全屏后恢复 body 滚动');
  }

  // ── ③ 二进制预览：提示与大小传递、无正文、退出按钮也回焦 ──────────────────
  {
    harness.reset();
    activeElement = null;
    body.style.overflow = 'auto';
    const binaryProps = {
      path: 'assets/logo.bin', content: '', size: 209, binary: true,
      truncated: false, totalChars: 209, revealReady: true, onReveal: () => {},  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
    };
    let tree = renderPane(binaryProps);
    eq(byTestId(tree, 'code-preview-wrap-toggle').length, 0, '二进制预览不显示软换行按钮');
    eq(byTestId(tree, 'code-preview-copy').length, 0, '二进制预览不显示复制按钮');
    const toggle = byTestId(tree, 'code-preview-fullscreen-toggle')[0];
    ok(Boolean(toggle), '二进制预览同样提供全屏入口');
    toggle.props.onClick();
    tree = renderPane(binaryProps);
    const fs = byTestId(tree, 'code-preview-fullscreen')[0];
    ok(Boolean(fs), '二进制预览可打开全屏层');
    eq(byTestId(tree, 'wb-file-preview-binary').length, 1, '全屏打开后 wb-file-preview-binary 页面唯一（docked 已卸载）');
    eq(byTestId(tree, 'wb-file-preview-size').length, 1, '全屏打开后二进制大小 testid 页面唯一');
    eq(textOf(byTestId(fs, 'wb-file-preview-binary')[0]), 'localWb2.files.binary', '全屏保留二进制提示文案');
    eq(textOf(byTestId(fs, 'wb-file-preview-size')[0]), 'localWb2.files.binarySize(209 B)', '全屏保留二进制文件大小');
    eq(walk(fs).filter((node) => node.type === 'pre').length, 0, '全屏二进制不渲染 <pre> 乱码');
    eq(byTestId(fs, 'wb-file-preview-truncated').length, 0, '二进制不显示截断提示');
    eq(byTestId(fs, 'code-preview-wrap-toggle').length, 0, '全屏二进制不显示软换行按钮');
    eq(byTestId(fs, 'code-preview-copy').length, 0, '全屏二进制不显示复制按钮');
    eq(body.style.overflow, 'hidden', '二进制全屏同样锁 body 滚动');

    const exit = byTestId(fs, 'code-preview-fullscreen-exit')[0];
    ok(Boolean(exit), '全屏层提供退出按钮');
    exit.props.onClick();
    tree = renderPane(binaryProps);
    eq(byTestId(tree, 'code-preview-fullscreen').length, 0, '点击退出按钮关闭全屏层');
    eq(activeElement, byTestId(tree, 'code-preview-fullscreen-toggle')[0], '退出按钮关闭后回焦触发按钮');
    eq(body.style.overflow, 'auto', '退出按钮关闭后恢复 body 滚动');
  }

  // ── ④ 源码接线 ───────────────────────────────────────────────────────────
  {
    const paneSrc = readFileSync(resolve(here, 'components', 'CodePreviewPane.tsx'), 'utf8');
    const fsSrc = readFileSync(resolve(here, 'components', 'CodePreviewFullscreen.tsx'), 'utf8');
    const sharedSrc = readFileSync(resolve(here, 'components', 'shared.tsx'), 'utf8');
    ok(paneSrc.includes("from './CodePreviewFullscreen'"), 'CodePreviewPane 静态引入全屏层');
    ok(paneSrc.includes('data-testid="code-preview-fullscreen-toggle"'), '全屏触发按钮 testid 接线');
    ok(paneSrc.includes('aria-haspopup="dialog"'), '全屏触发按钮声明 dialog');
    ok(paneSrc.includes('aria-expanded={fullscreen}'), '全屏触发按钮暴露展开状态');
    ok(paneSrc.includes('<CodePreviewFullscreen'), 'CodePreviewPane 渲染全屏层');
    ok(paneSrc.includes('fullscreen ? null : ('), '全屏打开时卸载 docked 预览（testid 保持唯一）');
    ok(paneSrc.includes('ref={fullscreenTriggerRef}'), '触发按钮 ref 交给全屏层回焦');
    ok(paneSrc.includes("tCodePreview('codePreview.fullscreen.enter')"), '全屏按钮文案走 zh/en 表');
    ok(paneSrc.includes('whitespace-pre-wrap break-words'), '软换行样式保留');
    ok(paneSrc.includes("lt('localWb2.files.binary')"), '二进制提示沿用既有文案键');
    ok(paneSrc.includes("lt('localWb2.files.previewTruncated'"), '截断提示沿用既有文案键');

    ok(fsSrc.includes('data-testid="code-preview-fullscreen"'), '全屏层 testid 接线');
    ok(fsSrc.includes("import { createPortal } from 'react-dom'"), '全屏层使用 react-dom createPortal');
    ok(fsSrc.includes('document.body'), '全屏层 portal 到 document.body（脱离 docked 裁剪/层叠）');
    ok(fsSrc.includes('role="dialog"'), '全屏层 role=dialog');
    ok(fsSrc.includes('aria-modal="true"'), '全屏层 aria-modal=true');
    ok(fsSrc.includes('useDialogFocus'), '全屏层复用 shared.useDialogFocus');
    ok(fsSrc.includes('returnFocusRef'), '全屏层回焦触发按钮');
    ok(fsSrc.includes("body.style.overflow = 'hidden'"), '全屏层打开时锁 body 滚动');
    ok(fsSrc.includes('body.style.overflow = previousOverflow'), '全屏层关闭时恢复 body 滚动');
    ok(fsSrc.includes("initialFocusSelector: '[data-testid=\"code-preview-fullscreen-exit\"]'"), '打开后焦点进入退出按钮');

    ok(sharedSrc.includes("if (event.key === 'Escape')"), 'shared.useDialogFocus 处理 Esc');
    ok(sharedSrc.includes('event.stopPropagation()'), 'shared.useDialogFocus Esc 阻止冒泡');
    ok(sharedSrc.includes('back?.isConnected'), 'shared.useDialogFocus 回焦仍连接的原触发元素');
  }

  console.log(`R28 文件预览全屏自检: ${checks} 断言通过`);
} finally {
  harness.reset();
  if (savedDocument === undefined) delete globalThis.document; else globalThis.document = savedDocument;
  if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow;
}
