/**
 * R29 Diff 审阅器读侧 i18n 自检（无浏览器依赖）。
 * 覆盖：diff-preview-texts zh/en 成对、{count} 占位符、关键文案与复制按钮 aria-label
 *       （含已复制状态与回退）、默认 emptyText 与调用方 emptyText 边界、
 *       en 下既有 find/split 行为不回归、源码接线断言。
 * 组件由最小 React hooks 替身驱动（非真实 DOM/浏览器）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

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
    throw new Error(`diff-preview-i18n selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── ① 文案表：zh/en 成对 + {count} 占位符 ─────────────────────────────────
let locale = 'zh';
const previewTexts = loadTsModule(resolve(here, 'diff-preview-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const ZH = previewTexts.DIFF_PREVIEW_TEXTS_ZH;
const EN = previewTexts.DIFF_PREVIEW_TEXTS_EN;
eq(Object.keys(EN).sort(), Object.keys(ZH).sort(), 'zh/en 键集合一致');
ok(Object.keys(ZH).length >= 10, '文案键不少于 10 个');
for (const key of Object.keys(ZH)) {
  ok(typeof ZH[key] === 'string' && ZH[key].length > 0, `zh ${key} 非空字符串`);
  ok(typeof EN[key] === 'string' && EN[key].length > 0, `en ${key} 非空字符串`);
  ok(ZH[key] !== EN[key], `${key} 两侧文案不同`);
}
for (const [name, table] of [['zh', ZH], ['en', EN]]) {
  const placeholders = [...String(table['diffPreview.modifiedCount']).matchAll(/\{[A-Za-z][A-Za-z0-9_]*\}/g)]
    .map((m) => m[0]);
  eq(placeholders, ['{count}'], `${name} modifiedCount 占位符集合只有 {count}`);
}
eq(previewTexts.tDiffPreview('diffPreview.modifiedCount', 3), '共修改 3 个文件', 'zh {count} 插值');
eq(previewTexts.tDiffPreview('diffPreview.modifiedCount', 0), '共修改 0 个文件', 'zh 0 文件插值');
eq(previewTexts.tDiffPreview('diffPreview.binary'), '二进制', 'zh 二进制徽标');
eq(previewTexts.tDiffPreview('diffPreview.binaryUnavailable'), '二进制文件已变更，无法按文本行展示差异。', 'zh 二进制提示');
eq(previewTexts.tDiffPreview('diffPreview.noTextDiff'), '暂无可展示的文本差异。', 'zh 空 diff 提示');
eq(previewTexts.tDiffPreview('diffPreview.copy'), '复制 Diff', 'zh 复制按钮');
eq(previewTexts.tDiffPreview('diffPreview.copied'), '已复制 Diff', 'zh 已复制状态（title + aria）');
eq(previewTexts.tDiffPreview('diffPreview.copiedShort'), '已复制', 'zh 已复制短文案');
eq(previewTexts.tDiffPreview('diffPreview.empty'), '暂无文件变更', 'zh 默认空态');
eq(previewTexts.tDiffPreview('diffPreview.collapseAll'), '全部折叠', 'zh 全部折叠');
eq(previewTexts.tDiffPreview('diffPreview.expandAll'), '全部展开', 'zh 全部展开');
locale = 'en';
eq(previewTexts.tDiffPreview('diffPreview.modifiedCount', 3), 'Files changed: 3', 'en {count} 插值');
ok(!previewTexts.tDiffPreview('diffPreview.modifiedCount', 3).includes('{count}'), '插值后不留占位符');
eq(previewTexts.tDiffPreview('diffPreview.binary'), 'Binary', 'en 二进制徽标');
eq(previewTexts.tDiffPreview('diffPreview.binaryUnavailable'), 'Binary file changed; text diff is not available.', 'en 二进制提示');
eq(previewTexts.tDiffPreview('diffPreview.noTextDiff'), 'No text diff to show.', 'en 空 diff 提示');
eq(previewTexts.tDiffPreview('diffPreview.copy'), 'Copy diff', 'en 复制按钮');
eq(previewTexts.tDiffPreview('diffPreview.copied'), 'Diff copied', 'en 已复制状态（title + aria）');
eq(previewTexts.tDiffPreview('diffPreview.copiedShort'), 'Copied', 'en 已复制短文案');
eq(previewTexts.tDiffPreview('diffPreview.empty'), 'No file changes', 'en 默认空态');
eq(previewTexts.tDiffPreview('diffPreview.collapseAll'), 'Collapse all', 'en 全部折叠');
eq(previewTexts.tDiffPreview('diffPreview.expandAll'), 'Expand all', 'en 全部展开');
eq(previewTexts.tDiffPreview('unknown.key'), 'unknown.key', '缺键回退键名');
locale = 'zh';

// ── ② 最小 React hooks 替身 ────────────────────────────────────────────────
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true),
  };
}
function sameDeps(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
}
let scopes = new Map();
let activeScope = null;
let pendingEffects = [];
let activeElement = null;
let timers = [];
let clipboardCalls = [];
let clipboardOk = true;
let storage = null;
function nextSlot() {
  const slotScope = activeScope;
  const index = slotScope.cursor;
  slotScope.cursor += 1;
  return { scope: slotScope, index };
}
const ReactStub = {
  __esModule: true,
  createElement,
  Fragment: Symbol('diff-preview-i18n.Fragment'),
  useState(initial) {
    const { scope, index } = nextSlot();
    if (!(index in scope.slots)) scope.slots[index] = typeof initial === 'function' ? initial() : initial;
    return [scope.slots[index], (next) => {
      scope.slots[index] = typeof next === 'function' ? next(scope.slots[index]) : next;
    }];
  },
  useRef(initial) {
    const { scope, index } = nextSlot();
    if (!(index in scope.slots)) scope.slots[index] = { current: initial };
    return scope.slots[index];
  },
  useMemo(fn, deps) {
    const { scope, index } = nextSlot();
    const prev = scope.slots[index];
    if (prev && Array.isArray(deps) && sameDeps(prev.deps, deps)) return prev.value;
    scope.slots[index] = { value: fn(), deps };
    return scope.slots[index].value;
  },
  useEffect(fn, deps) {
    const { scope, index } = nextSlot();
    pendingEffects.push({ scope, index, fn, deps });
  },
};
ReactStub.default = ReactStub;

function expand(node, path) {
  if (node === null || node === undefined || typeof node === 'boolean') return null;
  if (Array.isArray(node)) return node.map((child, i) => expand(child, `${path}.${i}`));
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node.type === 'function') {
    let scope = scopes.get(path);
    if (!scope) {
      scope = { slots: [], cursor: 0 };
      scopes.set(path, scope);
    }
    scope.cursor = 0;
    const childProp = node.children.length === 0
      ? undefined
      : node.children.length === 1 ? node.children[0] : node.children;
    const props = { ...node.props, ...(childProp !== undefined ? { children: childProp } : {}) };
    const previous = activeScope;
    activeScope = scope;
    let out;
    try {
      out = node.type(props);
    } finally {
      activeScope = previous;
    }
    return expand(out, `${path}#${node.type.name || 'fn'}`);
  }
  return {
    type: node.type,
    props: node.props,
    children: node.children.map((child, i) => expand(child, `${path}.${i}`)),
  };
}
function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, out);
    return out;
  }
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
  let out = '';
  for (const child of node.children ?? []) out += textOf(child);
  return out;
}
function attachDom(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) attachDom(child);
    return;
  }
  if (typeof node.type === 'string') {
    node.focus = () => { activeElement = node; };
    node.select = () => {};
  }
  if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node;
  for (const child of node.children ?? []) attachDom(child);
}
function flushEffects() {
  const list = pendingEffects.splice(0);
  for (const { scope, index, fn, deps } of list) {
    const prev = scope.slots[index];
    if (prev && Array.isArray(deps) && sameDeps(prev.deps, deps)) continue;
    fn();
    scope.slots[index] = { deps };
  }
}
function resetHarness() {
  scopes = new Map();
  pendingEffects = [];
  activeElement = null;
  timers = [];
  clipboardCalls = [];
  clipboardOk = true;
  storage = null;
}
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
  };
}
function event(extra = {}) {
  const record = { prevented: 0, stopped: 0 };
  return {
    record,
    key: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    nativeEvent: {},
    preventDefault() { record.prevented += 1; },
    stopPropagation() { record.stopped += 1; },
    ...extra,
  };
}

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
globalThis.document = { body: null, get activeElement() { return activeElement; } };
globalThis.window = {
  matchMedia: () => ({ matches: false }),
  get localStorage() { return storage; },
  setTimeout(fn, ms) { timers.push({ fn, ms, cancelled: false }); return timers.length; },
  clearTimeout(id) { if (timers[id - 1]) timers[id - 1].cancelled = true; },
};

const findHelper = loadTsModule(resolve(here, 'diff-find.ts'));
const findTexts = loadTsModule(resolve(here, 'diff-find-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const split = loadTsModule(resolve(here, 'diff-split.ts'));
const splitTexts = loadTsModule(resolve(here, 'diff-split-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const Pane = loadTsModule(resolve(here, 'components', 'DiffPreviewPane.tsx'), {
  react: ReactStub,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../diff-find': findHelper,
  '../diff-find-texts': findTexts,
  '../diff-split': split,
  '../diff-split-texts': splitTexts,
  '../diff-preview-texts': previewTexts,
  '../git-hunk-parser': { parseGitDiffHunks: () => ({ hunkByHeaderLine: new Map(), hunks: [] }) },
  './GitHunkActionBar': { GitHunkActionBar: () => null },
  './MarkdownProse': {
    copyTextToClipboard: async (text) => {
      clipboardCalls.push(text);
      return clipboardOk;
    },
  },
}).DiffPreviewPane;

function renderComponent(Comp, props) {
  let rootScope = scopes.get('root');
  if (!rootScope) {
    rootScope = { slots: [], cursor: 0 };
    scopes.set('root', rootScope);
  }
  rootScope.cursor = 0;
  const previous = activeScope;
  activeScope = rootScope;
  let out;
  try {
    out = Comp(props);
  } finally {
    activeScope = previous;
  }
  const tree = expand(out, 'root');
  attachDom(tree);
  return tree;
}
function paint(props) {
  renderComponent(Pane, props);
  flushEffects();
  const tree = renderComponent(Pane, props);
  flushEffects();
  return tree;
}

const alpha = { path: 'src/alpha.ts', diff: '@@ -1,2 +1,2 @@\n-const alpha = 1;\n+const ALPHA = 2;\n' };
const beta = { path: 'src/beta.ts', diff: '@@ -1 +1 @@\n-old\n+new\n' };
const baseProps = { entries: [alpha, beta] };
const stateProps = {
  entries: [
    { path: 'assets/logo.png', diff: '', binary: true },
    { path: 'src/empty.ts', diff: '' },
  ],
};

// ── ③ zh 读侧文案与 aria ───────────────────────────────────────────────────
resetHarness();
let tree = paint(baseProps);
ok(textOf(byTestId(tree, 'diff-preview-summary')[0]).includes('共修改 2 个文件'), 'zh 汇总文案走 i18n');
eq(textOf(byTestId(tree, 'diff-toggle-all')[0]), '全部折叠', 'zh 全部折叠按钮走 i18n');
let copyBtn = byTestId(tree, 'diff-file-copy')[0];
eq(copyBtn.props['aria-label'], '复制 Diff', 'zh 复制按钮有 aria-label');
eq(copyBtn.props.title, '复制 Diff', 'zh 复制按钮 title 同文案');
byTestId(tree, 'diff-toggle-all')[0].props.onClick();
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-toggle-all')[0]), '全部展开', 'zh 全部展开按钮走 i18n');
byTestId(tree, 'diff-toggle-all')[0].props.onClick();
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-toggle-all')[0]), '全部折叠', '再次折叠回到 zh 全部折叠');

resetHarness();
tree = paint(stateProps);
ok(textOf(tree).includes('二进制'), 'zh 二进制徽标走 i18n');
ok(textOf(tree).includes('二进制文件已变更，无法按文本行展示差异。'), 'zh 二进制提示走 i18n');
ok(textOf(tree).includes('暂无可展示的文本差异。'), 'zh 空 diff 提示走 i18n');
eq(byTestId(tree, 'diff-file-copy').length, 0, '二进制/空 diff 仍不渲染复制按钮');

resetHarness();
tree = paint({ entries: [] });
eq(byTestId(tree, 'diff-preview-empty').length, 1, 'testid diff-preview-empty 保留');
ok(textOf(tree).includes('暂无文件变更'), '默认 emptyText 走 zh i18n');
resetHarness();
tree = paint({ entries: [], emptyText: '调用方自定义空态' });
ok(textOf(tree).includes('调用方自定义空态'), '调用方传入 emptyText 保持原样');
ok(!textOf(tree).includes('暂无文件变更'), '调用方 emptyText 不被内部默认值覆盖');

// ── ④ 复制按钮 aria：已复制状态语义，点击行为不变 ──────────────────────────
resetHarness();
tree = paint(baseProps);
copyBtn = byTestId(tree, 'diff-file-copy')[0];
const click = event();
clipboardCalls = [];
timers = [];
copyBtn.props.onClick(click);
await Promise.resolve();
await Promise.resolve();
eq(click.record.stopped, 1, '复制按钮仍阻止冒泡');
eq(clipboardCalls, [alpha.diff], '复制按钮仍复制对应 diff 文本');
tree = paint(baseProps);
copyBtn = byTestId(tree, 'diff-file-copy')[0];
eq(copyBtn.props['aria-label'], '已复制 Diff', 'zh 已复制状态 aria-label');
eq(copyBtn.props.title, '已复制 Diff', 'zh 已复制状态 title');
eq(textOf(copyBtn), '已复制', 'zh 已复制短文案可见');
eq(timers.length, 1, '成功后启动 1500ms 回退计时器');
timers[0].fn();
tree = paint(baseProps);
copyBtn = byTestId(tree, 'diff-file-copy')[0];
eq(copyBtn.props['aria-label'], '复制 Diff', '计时器结束后 aria-label 回到复制态');

resetHarness();
tree = paint(baseProps);
clipboardOk = false;
copyBtn = byTestId(tree, 'diff-file-copy')[0];
copyBtn.props.onClick(event());
await Promise.resolve();
await Promise.resolve();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-file-copy')[0].props['aria-label'], '复制 Diff', '复制失败不进入已复制状态');
eq(timers.length, 0, '复制失败不启动回退计时器');

// ── ⑤ en 读侧文案 + 既有 find/split 不回归 ─────────────────────────────────
locale = 'en';
resetHarness();
tree = paint(baseProps);
ok(textOf(byTestId(tree, 'diff-preview-summary')[0]).includes('Files changed: 2'), 'en 汇总文案走 i18n');
eq(textOf(byTestId(tree, 'diff-toggle-all')[0]), 'Collapse all', 'en 全部折叠按钮走 i18n');
copyBtn = byTestId(tree, 'diff-file-copy')[0];
eq(copyBtn.props['aria-label'], 'Copy diff', 'en 复制按钮 aria-label');
eq(copyBtn.props.title, 'Copy diff', 'en 复制按钮 title');
copyBtn.props.onClick(event());
await Promise.resolve();
await Promise.resolve();
tree = paint(baseProps);
copyBtn = byTestId(tree, 'diff-file-copy')[0];
eq(copyBtn.props['aria-label'], 'Diff copied', 'en 已复制状态 aria-label');
eq(textOf(copyBtn), 'Copied', 'en 已复制短文案可见');
timers[0].fn();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-file-copy')[0].props['aria-label'], 'Copy diff', 'en 计时器后回到复制态');

resetHarness();
tree = paint(stateProps);
ok(textOf(tree).includes('Binary'), 'en 二进制徽标走 i18n');
ok(textOf(tree).includes('Binary file changed; text diff is not available.'), 'en 二进制提示走 i18n');
ok(textOf(tree).includes('No text diff to show.'), 'en 空 diff 提示走 i18n');
resetHarness();
tree = paint({ entries: [] });
ok(textOf(tree).includes('No file changes'), '默认 emptyText 走 en i18n');
resetHarness();
tree = paint({ entries: [], emptyText: 'CUSTOM EMPTY' });
ok(textOf(tree).includes('CUSTOM EMPTY'), 'en 下调用方 emptyText 仍保持原样');
ok(!textOf(tree).includes('No file changes'), 'en 下调用方 emptyText 不被默认值覆盖');

resetHarness();
storage = memoryStorage();
tree = paint(baseProps);
const paneNode = byTestId(tree, 'diff-preview-pane')[0];
const ctrlF = event({ key: 'f', ctrlKey: true, target: paneNode });
paneNode.props.onKeyDown(ctrlF);
eq(ctrlF.record.prevented, 1, 'en 下 Ctrl+F 仍 preventDefault');
tree = paint(baseProps);
eq(byTestId(tree, 'diff-find-bar').length, 1, 'en 下查找条仍打开');
byTestId(tree, 'diff-find-input')[0].props.onChange({ target: { value: 'alpha' } });
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-find-count')[0]), '1/2', 'en 下 find 计数不随语言变化');
eq(byTestId(tree, 'diff-find-hit').length, 2, 'en 下高亮命中数不回归');
byTestId(tree, 'diff-view-split')[0].props.onClick();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 2, 'en 下并排视图不回归');
eq(storage.getItem('localwb.diff.view.v1'), 'split', 'en 下视图模式仍持久化');
byTestId(tree, 'diff-view-unified')[0].props.onClick();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 0, 'en 下切回统一视图不回归');
locale = 'zh';

// ── ⑥ 源码接线断言 ────────────────────────────────────────────────────────
const paneSrc = readFileSync(resolve(here, 'components', 'DiffPreviewPane.tsx'), 'utf8');
ok(paneSrc.includes("from '../diff-preview-texts'"), 'DiffPreviewPane 接线 diff-preview-texts');
for (const token of [
  "tDiffPreview('diffPreview.binary')",
  "tDiffPreview('diffPreview.binaryUnavailable')",
  "tDiffPreview('diffPreview.noTextDiff')",
  "tDiffPreview('diffPreview.copy')",
  "tDiffPreview('diffPreview.copied')",
  "tDiffPreview('diffPreview.copiedShort')",
  "tDiffPreview('diffPreview.empty')",
  "tDiffPreview('diffPreview.modifiedCount', entries.length)",
  "tDiffPreview('diffPreview.collapseAll')",
  "tDiffPreview('diffPreview.expandAll')",
]) {
  ok(paneSrc.includes(token), `读侧文案接线：${token}`);
}
ok(
  paneSrc.includes("aria-label={copied ? tDiffPreview('diffPreview.copied') : tDiffPreview('diffPreview.copy')}"),
  '复制按钮 aria-label 随已复制状态切换',
);
ok(!paneSrc.includes('electronAPI') && !paneSrc.includes('ipcRenderer'), '未新增 IPC');
const paneCode = paneSrc
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
for (const raw of ['共修改 {entries.length} 个文件', '全部折叠', '全部展开', '复制 Diff', '已复制 Diff', '暂无文件变更']) {
  ok(!paneCode.includes(raw), `pane 源码不再硬编码中文：${raw}`);
}
for (const name of ['diff-find.selftest.mjs', 'diff-split.selftest.mjs']) {
  const src = readFileSync(resolve(here, name), 'utf8');
  ok(src.includes("'../diff-preview-texts': previewTexts"), `${name} 已注入新依赖`);
}

if (originalDocument === undefined) delete globalThis.document;
else globalThis.document = originalDocument;
if (originalWindow === undefined) delete globalThis.window;
else globalThis.window = originalWindow;

console.log(`R29 diff-preview-i18n 自检: 文案/占位符/aria/空态/双语渲染/接线 ${checks} 条断言全部通过`);
