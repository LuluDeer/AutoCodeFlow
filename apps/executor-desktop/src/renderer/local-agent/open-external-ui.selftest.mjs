/**
 * R31 文件预览「用系统默认应用打开」UI 自检（纯 Node，内存 React 替身，不依赖浏览器/Electron）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/open-external-ui.selftest.mjs
 *
 * 覆盖：
 *  ① open-external-texts：zh/en 成对、主进程 12 个错误码逐一到可读提示、未知码兜底、locale 切换；
 *  ② 按钮渲染：有桥 + sessionId 文本文件 → 启用；缺 sessionId / 二进制 → 禁用 + title 原因且不调用桥；
 *  ③ 无桥隐藏（不渲染按钮、不调用桥）；
 *  ④ 点击调用参数：openWorkspaceFileExternal({ sessionId, relPath }) 只传这两个字段（path 即 relPath）；
 *  ⑤ busy 禁用 + 同步防连点；成功 role=status 可见反馈；全屏内入口与反馈同样可用；
 *  ⑥ 12 个错误码经 UI 映射为 role=alert；抛异常/未知码回落；切文件丢弃旧回执、清空提示；
 *  ⑦ 源码接线：CodePreviewPane testid / 双入口 / api 接线 / 无伪造 session；InspectorFilesContent 两处传 sessionId。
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
    throw new Error(`open-external-ui selftest: 未注入依赖 ${spec}（来自 ${file}）`);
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
const flush = () => new Promise((done) => setImmediate(done));

// ── 文案模块（locale 可控） ─────────────────────────────────────────────────
let locale = 'zh';
const i18nStub = { resolveRendererLocale: () => locale };
const texts = loadTsModule(resolve(here, 'open-external-texts.ts'), { '../i18n': i18nStub });
const codePreviewTexts = loadTsModule(resolve(here, 'code-preview-texts.ts'), { '../i18n': i18nStub });

// ── 外部打开桥替身（可变，用于无桥 / 成功 / 失败 / 挂起分支） ──────────────
let bridgeAvailable = true;
let externalCalls = [];
let externalHandler = async () => ({ ok: true });
const apiStub = {
  hasOpenWorkspaceFileExternalBridge: () => bridgeAvailable,
  openWorkspaceFileExternal: (input) => {
    externalCalls.push(input);
    return externalHandler(input);
  },
};

// 全屏壳最小替身：只负责把 children 渲染进 open 的 dialog 容器。
function CodePreviewFullscreenStub({ open, children }) {
  return open ? createElement('div', { 'data-testid': 'code-preview-fullscreen' }, children) : null;
}

const paneModule = loadTsModule(resolve(here, 'components', 'CodePreviewPane.tsx'), {
  react: harness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../texts': { lt: (key, ...args) => key + (args.length ? `(${args.join('|')})` : '') },
  '../code-preview-texts': codePreviewTexts,
  '../api': apiStub,
  '../open-external-texts': texts,
  './MarkdownProse': { copyTextToClipboard: async () => true },
  './shared': { formatFileSize: (size) => `${size} B` },
  './CodePreviewFullscreen': { CodePreviewFullscreen: CodePreviewFullscreenStub },
});
const Pane = paneModule.CodePreviewPane;
ok(typeof Pane === 'function', 'CodePreviewPane 可加载');

/** 展开函数组件（CodePreviewOpenExternalNotice / 全屏替身 / 图标替身）。 */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (typeof node.type === 'function') {
    return expand(node.type({ ...node.props, children: node.children }));
  }
  node.children = (node.children ?? []).map(expand);
  return node;
}

function renderPane(props) {
  harness.begin();
  const tree = expand(Pane(props));
  harness.flush();
  return tree;
}

const BASE = {
  path: 'src/demo.ts',
  content: 'const a = 1;\nconst b = 2;',
  size: 64,
  truncated: false,  // mutation-residue-ok: 夹具或默认初值字面量，truncated=false 为合法默认形状
  totalChars: 28,
  sessionId: 'sess-1',
};

try {
  // ── ① 文案：zh/en 成对、12 个错误码映射、占位符一致、locale 切换 ────────
  {
    const zhKeys = Object.keys(texts.ZH).sort();
    const enKeys = Object.keys(texts.EN).sort();
    deepEq(enKeys, zhKeys, 'open-external-texts：zh/en 键集合必须完全一致');
    ok(zhKeys.length >= 19, '文案表含按钮/成功/禁用原因/12 个错误码');
    for (const key of zhKeys) {
      ok(String(texts.ZH[key]).trim().length > 0, `${key} zh 非空`);
      ok(String(texts.EN[key]).trim().length > 0, `${key} en 非空`);
    }
    const placeholders = (value) => (String(value).match(/\{\d+\}/g) ?? []).sort();
    for (const key of zhKeys) {
      deepEq(placeholders(texts.ZH[key]), placeholders(texts.EN[key]), `${key} zh/en 占位符一致`);
    }
    eq(texts.tOpenExternal('openExternal.action'), '用系统默认应用打开', 'zh 按钮文案');
    eq(texts.tOpenExternal('openExternal.success'), '已用系统默认应用打开', 'zh 成功反馈');
    eq(texts.tOpenExternal('openExternal.missingSession'), '缺少会话信息，无法用系统默认应用打开', 'zh 缺 session 禁用原因');
    eq(texts.tOpenExternal('openExternal.binary'), '二进制文件不支持用系统默认应用打开', 'zh 二进制禁用原因');
    eq(texts.tOpenExternal('openExternal.unavailable'), '当前环境不支持用系统默认应用打开', 'zh 缺桥原因');

    const errorCodes = [
      ['invalid_input', 'openExternal.error.invalidInput'],
      ['invalid_session', 'openExternal.error.invalidSession'],
      ['invalid_workspace', 'openExternal.error.invalidWorkspace'],
      ['invalid_relative_path', 'openExternal.error.invalidRelativePath'],
      ['workspace_missing', 'openExternal.error.workspaceMissing'],
      ['file_not_found', 'openExternal.error.fileNotFound'],
      ['symlink_not_allowed', 'openExternal.error.symlinkNotAllowed'],
      ['outside_workspace', 'openExternal.error.outsideWorkspace'],
      ['directory_not_allowed', 'openExternal.error.directoryNotAllowed'],
      ['not_a_regular_file', 'openExternal.error.notRegularFile'],
      ['executable_not_allowed', 'openExternal.error.executableNotAllowed'],
      ['open_failed', 'openExternal.error.openFailed'],
    ];
    for (const [code, key] of errorCodes) {
      const zh = texts.openExternalErrorText(code);
      eq(zh, texts.ZH[key], `${code} → zh 文案`);
      ok(zh.trim().length > 0 && !zh.includes(code) && !zh.includes('_'), `${code} 映射为可读中文而非原始码`);
    }
    eq(new Set(errorCodes.map(([code]) => texts.openExternalErrorText(code))).size, 12, '12 个错误码各有独立可读提示');
    eq(texts.openExternalErrorText('some_future_code'), texts.ZH['openExternal.error.unknown'], '未知错误码回落通用失败文案');
    eq(texts.openExternalErrorText(undefined), texts.ZH['openExternal.error.unknown'], '缺省错误码回落通用失败文案');
    eq(texts.openExternalErrorText('open_external_failed'), texts.ZH['openExternal.error.openFailed'], 'api 包装层失败码可读');
    eq(texts.openExternalErrorText('open_external_bridge_unavailable'), texts.ZH['openExternal.unavailable'], 'api 缺桥码可读');

    locale = 'en';
    eq(texts.tOpenExternal('openExternal.action'), 'Open with default app', 'en 按钮文案');
    eq(texts.tOpenExternal('openExternal.success'), 'Opened with the default app', 'en 成功反馈');
    for (const [code, key] of errorCodes) {
      eq(texts.openExternalErrorText(code), texts.EN[key], `${code} → en 文案`);
      ok(!texts.openExternalErrorText(code).includes('_'), `${code} en 提示无原始码`);
    }
    locale = 'zh';
  }

  // ── ② 按钮渲染 / 启用态 / 禁用态（缺 sessionId、二进制） ────────────────
  {
    harness.reset();
    locale = 'zh';
    bridgeAvailable = true;
    externalCalls = [];
    externalHandler = async () => ({ ok: true });

    let tree = renderPane(BASE);
    let btn = byTestId(tree, 'wb-preview-open-external')[0];
    ok(Boolean(btn), '有桥 + sessionId 时渲染「用系统默认应用打开」按钮');
    eq(btn.type, 'button', '外部打开入口是原生 button');
    eq(btn.props['aria-label'], '用系统默认应用打开', '按钮 aria-label（zh）');
    eq(btn.props.title, '用系统默认应用打开', '按钮 title（zh）');
    ok(textOf(btn).includes('用系统默认应用打开'), '按钮可见文案（zh）');
    eq(Boolean(btn.props.disabled), false, '文本文件默认可用');
    eq(btn.props['aria-busy'], false, '默认 aria-busy=false');

    harness.reset();
    tree = renderPane({ ...BASE, sessionId: undefined });
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    ok(Boolean(btn), '缺 sessionId 仍渲染按钮（禁用并说明）');
    eq(btn.props.disabled, true, '缺 sessionId 时禁用');
    eq(btn.props.title, '缺少会话信息，无法用系统默认应用打开', '缺 sessionId 的 title 说明原因');
    btn.props.onClick();
    await flush();
    eq(externalCalls.length, 0, '缺 sessionId 时点击不调用外部打开桥');

    harness.reset();
    tree = renderPane({ ...BASE, sessionId: '   ' });
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    eq(btn.props.disabled, true, '空白 sessionId 同样禁用');
    btn.props.onClick();
    await flush();
    eq(externalCalls.length, 0, '空白 sessionId 不调用桥');

    harness.reset();
    tree = renderPane({ ...BASE, content: '', size: 209, binary: true });
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    ok(Boolean(btn), '二进制文件渲染禁用按钮（说明不可打开）');
    eq(btn.props.disabled, true, '二进制文件禁用外部打开');
    eq(btn.props.title, '二进制文件不支持用系统默认应用打开', '二进制禁用 title 说明原因');
    btn.props.onClick();
    await flush();
    eq(externalCalls.length, 0, '二进制文件点击不调用外部打开桥');
  }

  // ── ③ 无桥：隐藏按钮，不调用桥 ─────────────────────────────────────────
  {
    harness.reset();
    bridgeAvailable = false;
    externalCalls = [];
    const tree = renderPane(BASE);
    eq(byTestId(tree, 'wb-preview-open-external').length, 0, '无桥时隐藏「用系统默认应用打开」按钮');
    eq(byTestId(tree, 'wb-preview-open-external-notice').length, 0, '无桥时无外部打开反馈条');
    eq(byTestId(tree, 'code-preview-save-as').length, 1, '无桥不影响既有另存为按钮');
    eq(externalCalls.length, 0, '无桥时不调用桥');
    bridgeAvailable = true;
  }

  // ── ④ 点击参数 / busy 禁用 / 同步防连点 / 成功反馈 ─────────────────────
  {
    harness.reset();
    bridgeAvailable = true;
    externalCalls = [];
    let resolveExternal = null;
    externalHandler = () => new Promise((done) => { resolveExternal = done; });

    let tree = renderPane(BASE);
    let btn = byTestId(tree, 'wb-preview-open-external')[0];
    btn.props.onClick();
    eq(externalCalls.length, 1, '点击调用 openWorkspaceFileExternal 一次');
    deepEq(externalCalls[0], { sessionId: 'sess-1', relPath: 'src/demo.ts' }, '调用参数：sessionId + relPath(path) 原样');
    deepEq(Object.keys(externalCalls[0]).sort(), ['relPath', 'sessionId'], '只传桥契约的两个字段（不自报 workspaceRoot）');

    // 同一渲染闭包内再次点击：ref 同步守卫，必须挡住。
    btn.props.onClick();
    eq(externalCalls.length, 1, '请求在途时旧闭包再次点击不重复调用');

    tree = renderPane(BASE);
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    eq(btn.props.disabled, true, 'busy 时按钮禁用');
    eq(btn.props['aria-busy'], true, 'busy 时 aria-busy=true');
    ok(textOf(btn).includes('正在打开…'), 'busy 时可见文案切换为「正在打开…」');
    btn.props.onClick();
    eq(externalCalls.length, 1, 'busy 时按钮点击被忽略（防连点）');

    resolveExternal({ ok: true });
    await flush();
    tree = renderPane(BASE);
    const notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    ok(Boolean(notice), '成功后可见反馈');
    eq(notice.props.role, 'status', '成功反馈 role=status');
    eq(textOf(notice), '已用系统默认应用打开', '成功反馈文案（zh）');
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    eq(btn.props.disabled, false, '完成后按钮恢复可点击');
    eq(btn.props['aria-busy'], false, '完成后 aria-busy=false');
  }

  // ── ⑤ 12 个主进程错误码 → role=alert；抛异常 / 未知码兜底 ───────────────
  {
    harness.reset();
    const errorCodes = [
      ['invalid_input', 'openExternal.error.invalidInput'],
      ['invalid_session', 'openExternal.error.invalidSession'],
      ['invalid_workspace', 'openExternal.error.invalidWorkspace'],
      ['invalid_relative_path', 'openExternal.error.invalidRelativePath'],
      ['workspace_missing', 'openExternal.error.workspaceMissing'],
      ['file_not_found', 'openExternal.error.fileNotFound'],
      ['symlink_not_allowed', 'openExternal.error.symlinkNotAllowed'],
      ['outside_workspace', 'openExternal.error.outsideWorkspace'],
      ['directory_not_allowed', 'openExternal.error.directoryNotAllowed'],
      ['not_a_regular_file', 'openExternal.error.notRegularFile'],
      ['executable_not_allowed', 'openExternal.error.executableNotAllowed'],
      ['open_failed', 'openExternal.error.openFailed'],
    ];
    for (const [code, key] of errorCodes) {
      externalHandler = async () => ({ ok: false, error: code });
      let tree = renderPane(BASE);
      const btn = byTestId(tree, 'wb-preview-open-external')[0];
      ok(Boolean(btn) && btn.props.disabled === false, `${code}: 失败后按钮恢复可点击`);
      btn.props.onClick();
      await flush();
      tree = renderPane(BASE);
      const notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
      ok(Boolean(notice), `${code}: 失败反馈可见`);
      eq(notice.props.role, 'alert', `${code}: 失败反馈 role=alert`);
      eq(textOf(notice), texts.ZH[key], `${code}: 错误码映射为可读中文`);
      ok(!textOf(notice).includes(code), `${code}: 不直接显示原始错误码`);
    }

    externalHandler = async () => { throw new Error('boom'); };
    let tree = renderPane(BASE);
    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    await flush();
    tree = renderPane(BASE);
    let notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    ok(Boolean(notice), '桥抛异常时失败反馈可见');
    eq(notice.props.role, 'alert', '桥抛异常 role=alert');
    eq(textOf(notice), texts.ZH['openExternal.error.openFailed'], '桥抛异常回落打开失败文案');

    externalHandler = async () => ({ ok: false, error: 'some_future_code' });
    tree = renderPane(BASE);
    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    await flush();
    tree = renderPane(BASE);
    notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    eq(textOf(notice), texts.ZH['openExternal.error.unknown'], '未知错误码回落通用失败文案');
    eq(notice.props.role, 'alert', '未知错误码 role=alert');

    externalHandler = async () => ({ ok: false });
    tree = renderPane(BASE);
    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    await flush();
    tree = renderPane(BASE);
    notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    eq(textOf(notice), texts.ZH['openExternal.error.unknown'], '缺省 error 回落通用失败文案');
  }

  // ── ⑥ 全屏：入口保留，点击参数与反馈一致 ────────────────────────────────
  {
    harness.reset();
    locale = 'zh';
    externalCalls = [];
    externalHandler = async () => ({ ok: true });
    let tree = renderPane(BASE);
    const toggle = byTestId(tree, 'code-preview-fullscreen-toggle')[0];
    ok(Boolean(toggle), '全屏入口存在');
    toggle.props.onClick();
    tree = renderPane(BASE);
    ok(Boolean(byTestId(tree, 'code-preview-fullscreen')[0]), '全屏打开');
    eq(byTestId(tree, 'code-preview-pane').length, 0, '全屏时 docked 预览卸载');
    eq(byTestId(tree, 'wb-preview-open-external').length, 1, '全屏保留外部打开入口且页面唯一');

    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    eq(externalCalls.length, 1, '全屏点击调用外部打开桥');
    deepEq(externalCalls[0], { sessionId: 'sess-1', relPath: 'src/demo.ts' }, '全屏调用参数一致');
    await flush();
    tree = renderPane(BASE);
    const notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    ok(Boolean(notice), '全屏内成功反馈可见');
    eq(notice.props.role, 'status', '全屏成功反馈 role=status');
    eq(textOf(notice), '已用系统默认应用打开', '全屏成功反馈文案一致');
  }

  // ── ⑦ 英文 locale：按钮 / 禁用原因 / 错误提示走 en 表 ───────────────────
  {
    harness.reset();
    locale = 'en';
    externalCalls = [];
    externalHandler = async () => ({ ok: false, error: 'file_not_found' });
    let tree = renderPane(BASE);
    let btn = byTestId(tree, 'wb-preview-open-external')[0];
    eq(btn.props['aria-label'], 'Open with default app', 'en 按钮 aria-label');
    eq(btn.props.title, 'Open with default app', 'en 按钮 title');
    ok(textOf(btn).includes('Open with default app'), 'en 按钮可见文案');
    btn.props.onClick();
    await flush();
    tree = renderPane(BASE);
    let notice = byTestId(tree, 'wb-preview-open-external-notice')[0];
    eq(notice.props.role, 'alert', 'en 失败反馈 role=alert');
    eq(textOf(notice), texts.EN['openExternal.error.fileNotFound'], 'en 错误码映射文案');

    harness.reset();
    tree = renderPane({ ...BASE, sessionId: undefined });
    btn = byTestId(tree, 'wb-preview-open-external')[0];
    eq(btn.props.title, 'Missing session information; cannot open with the default app', 'en 缺 session title 原因');
    locale = 'zh';
  }

  // ── ⑧ 切文件 / 切会话：清空提示并丢弃旧请求回执 ─────────────────────────
  {
    harness.reset();
    locale = 'zh';
    externalCalls = [];
    let resolveOld = null;
    externalHandler = () => new Promise((done) => { resolveOld = done; });
    let tree = renderPane({ ...BASE, path: 'src/a.ts' });
    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    eq(externalCalls.length, 1, '旧文件请求已发出');
    tree = renderPane({ ...BASE, path: 'src/b.ts' });
    tree = renderPane({ ...BASE, path: 'src/b.ts' });
    eq(byTestId(tree, 'wb-preview-open-external-notice').length, 0, '切换文件后无旧提示');
    eq(byTestId(tree, 'wb-preview-open-external')[0].props.disabled, false, '切换文件后按钮不卡在 busy');
    resolveOld({ ok: true });
    await flush();
    tree = renderPane({ ...BASE, path: 'src/b.ts' });
    eq(byTestId(tree, 'wb-preview-open-external-notice').length, 0, '旧文件回执不污染新文件');

    // 切会话同理：旧会话回执丢弃。
    let resolveSessionOld = null;
    externalHandler = () => new Promise((done) => { resolveSessionOld = done; });
    tree = renderPane({ ...BASE, sessionId: 'sess-old' });
    byTestId(tree, 'wb-preview-open-external')[0].props.onClick();
    tree = renderPane({ ...BASE, sessionId: 'sess-new' });
    tree = renderPane({ ...BASE, sessionId: 'sess-new' });
    eq(byTestId(tree, 'wb-preview-open-external-notice').length, 0, '切换会话后无旧提示');
    resolveSessionOld({ ok: false, error: 'file_not_found' });
    await flush();
    tree = renderPane({ ...BASE, sessionId: 'sess-new' });
    eq(byTestId(tree, 'wb-preview-open-external-notice').length, 0, '旧会话失败回执不污染新会话');
  }

  // ── ⑨ 源码接线锚点 ───────────────────────────────────────────────────────
  {
    const paneSrc = readFileSync(resolve(here, 'components', 'CodePreviewPane.tsx'), 'utf8');
    const filesSrc = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
    const textsSrc = readFileSync(resolve(here, 'open-external-texts.ts'), 'utf8');

    ok(paneSrc.includes('data-testid="wb-preview-open-external"'), 'CodePreviewPane 按钮 testid 接线');
    ok(paneSrc.includes('data-testid="wb-preview-open-external-notice"'), 'CodePreviewPane 反馈条 testid 接线');
    ok(paneSrc.includes("import * as api from '../api';"), 'CodePreviewPane 引入既有 api 封装');
    ok(paneSrc.includes('api.hasOpenWorkspaceFileExternalBridge()'), '用 hasOpenWorkspaceFileExternalBridge 判定桥可用');
    ok(paneSrc.includes('api.openWorkspaceFileExternal({ sessionId: sid, relPath: path })'), '点击经 api.openWorkspaceFileExternal 调用');
    ok(paneSrc.includes('sessionId?: string;'), 'CodePreviewPaneProps 新增可选 sessionId');
    ok(paneSrc.includes("from '../open-external-texts'"), '文案走独立 open-external-texts 表');
    eq((paneSrc.match(/\{openExternalButton\}/g) ?? []).length, 2, 'docked 与全屏两处都挂载外部打开按钮');
    eq((paneSrc.match(/\{openExternalNoticeBar\}/g) ?? []).length, 2, 'docked 与全屏两处都渲染外部打开反馈');
    ok(paneSrc.includes('disabled={opening || disabledReason !== null}'), '按钮禁用态绑定 busy / 禁用原因');
    ok(paneSrc.includes('if (binary || openingRef.current || !sid || !path) return;'), '处理器守卫：binary / busy / 缺 sessionId / 空 path');
    ok(!paneSrc.includes('ipcRenderer') && !paneSrc.includes('ipcMain'), '渲染层未直接使用 IPC 原语');
    ok(!paneSrc.includes('localStorage') && !paneSrc.includes('sessionStorage'), '未从本地存储伪造 sessionId');
    ok(!paneSrc.includes('workspaceRoot'), '未向主进程自报 workspaceRoot');

    for (const code of [
      'invalid_input', 'invalid_session', 'invalid_workspace', 'invalid_relative_path',
      'workspace_missing', 'file_not_found', 'symlink_not_allowed', 'outside_workspace',
      'directory_not_allowed', 'not_a_regular_file', 'executable_not_allowed', 'open_failed',
    ]) {
      ok(textsSrc.includes(`${code}:`), `文案表含主进程错误码 ${code}`);
    }
    ok(textsSrc.includes("'openExternal.error.unknown'"), '文案表含未知错误码兜底');
    ok(textsSrc.includes("'openExternal.unavailable'"), '文案表含缺桥文案');

    // InspectorFilesContent 最小接线：两处 CodePreviewPane 都拿到 sessionId。
    let index = 0;
    let paneUses = 0;
    while ((index = filesSrc.indexOf('<CodePreviewPane', index)) !== -1) {
      const chunk = filesSrc.slice(index, index + 500);
      ok(chunk.includes('sessionId='), `InspectorFilesContent 第 ${paneUses + 1} 处 CodePreviewPane 传 sessionId`);
      paneUses += 1;
      index += '<CodePreviewPane'.length;
    }
    eq(paneUses, 2, 'InspectorFilesContent 恰有两处 CodePreviewPane');
    ok(filesSrc.includes('sessionId={sessionId}'), 'FilesTreePanel 内部把 sessionId 透传给 CodePreviewPane');
    ok(/interface FilesTreePanelProps \{[\s\S]*?sessionId: string;/.test(filesSrc), 'FilesTreePanelProps 增加 sessionId: string');
    const treeCallIndex = filesSrc.indexOf('<FilesTreePanel');
    ok(treeCallIndex >= 0 && filesSrc.slice(treeCallIndex, treeCallIndex + 200).includes('sessionId={activeSession.id}'), 'FilesContent 向 FilesTreePanel 传 activeSession.id');
    ok(filesSrc.includes('sessionId={activeSession.id}'), 'FilesGitPanel 的 CodePreviewPane 传 activeSession.id');
    ok(filesSrc.includes('setInspectorChangedFullListDemand(fileFilter === \'changed\')'), '保留既有 R31 改动（全量需求登记）');
    ok(filesSrc.includes('data-testid="file-tree-error"'), '保留既有 file-tree-error 改动');

    const apiSrc = readFileSync(resolve(here, 'api.ts'), 'utf8');
    ok(apiSrc.includes('hasOpenWorkspaceFileExternalBridge'), '既有桥导出 hasOpenWorkspaceFileExternalBridge');
    ok(apiSrc.includes('openWorkspaceFileExternal'), '既有桥导出 openWorkspaceFileExternal');
  }

  console.log(`R31 文件预览「用系统默认应用打开」UI 自检: ${checks} 断言通过`);
} finally {
  locale = 'zh';
  harness.reset();
}
