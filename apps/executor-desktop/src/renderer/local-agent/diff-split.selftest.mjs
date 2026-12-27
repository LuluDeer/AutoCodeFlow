/**
 * R22 Diff 并排（split）视图自检（无浏览器依赖）。
 * 覆盖：纯行模型（配对/不等长/context/多 hunk/仅 add 或 del/空输入/不改入参）、
 *       两侧文本切片与 findMarks 偏移、localStorage 读写与坏值回落、zh/en 文案、
 *       组件接线与渲染（切换、aria-pressed、持久化、find 高亮/计数/跳转不回归）。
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
    throw new Error(`diff-split selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── ① 纯行模型 ─────────────────────────────────────────────────────────────
const split = loadTsModule(resolve(here, 'diff-split.ts'));
const {
  DIFF_VIEW_STORAGE_KEY,
  buildDiffSplitRows,
  normalizeDiffViewMode,
  readStoredDiffViewMode,
  sliceDiffSplitText,
  writeStoredDiffViewMode,
} = split;
const L = (kind, text) => ({ kind, text });

for (const input of [[], null, undefined, 'oops', 42]) {
  eq(buildDiffSplitRows(input), [], `空/坏输入 ${JSON.stringify(input)} → []`);
}

{
  const rows = buildDiffSplitRows([L('context', ' same')]);
  eq(rows.length, 1, 'context-only 只有一行');
  eq(rows[0].kind, 'pair', 'context 是并排行');
  eq(rows[0].left, { lineIndex: 0, kind: 'context', text: ' same' }, 'context 左侧保留原 lineIndex');
  eq(rows[0].right, { lineIndex: 0, kind: 'context', text: ' same' }, 'context 右侧同行同文本');
  ok(rows[0].left !== rows[0].right, '左右 cell 是独立对象（渲染节点不会共享引用）');
}

{
  const rows = buildDiffSplitRows([
    L('hunk', '@@ -1,2 +1,2 @@'),
    L('del', '-old1'),
    L('del', '-old2'),
    L('add', '+new1'),
    L('add', '+new2'),
    L('context', ' tail'),
  ]);
  eq(rows.map((r) => r.kind), ['hunk', 'pair', 'pair', 'pair'], 'hunk 标题 + 2 配对行 + context 行');
  eq(rows[0].lineIndex, 0, 'hunk 标题指向原行 0');
  eq([rows[1].left.lineIndex, rows[1].right.lineIndex], [1, 3], '第一对：del 1 / add 3');
  eq([rows[2].left.lineIndex, rows[2].right.lineIndex], [2, 4], '第二对：del 2 / add 4');
  eq([rows[1].left.kind, rows[1].right.kind], ['del', 'add'], '左旧右新');
  eq([rows[3].left.kind, rows[3].right.kind], ['context', 'context'], 'context 两侧同行');
}

{
  const moreDel = buildDiffSplitRows([L('del', '-a'), L('del', '-b'), L('del', '-c'), L('add', '+x')]);
  eq(moreDel.length, 3, 'del 多于 add → 3 行');
  eq(moreDel.map((r) => [r.left?.text ?? null, r.right?.text ?? null]), [
    ['-a', '+x'], ['-b', null], ['-c', null],
  ], 'del 多出的行右侧补空');
  const moreAdd = buildDiffSplitRows([L('del', '-a'), L('add', '+x'), L('add', '+y'), L('add', '+z')]);
  eq(moreAdd.map((r) => [r.left?.text ?? null, r.right?.text ?? null]), [
    ['-a', '+x'], [null, '+y'], [null, '+z'],
  ], 'add 多出的行左侧补空');
}

{
  eq(buildDiffSplitRows([L('add', '+a'), L('add', '+b')]).map((r) => [r.left, r.right.text]), [
    [null, '+a'], [null, '+b'],
  ], '只有 add：全在右侧');
  eq(buildDiffSplitRows([L('del', '-a'), L('del', '-b')]).map((r) => [r.left.text, r.right]), [
    ['-a', null], ['-b', null],
  ], '只有 del：全在左侧');
}

{
  const rows = buildDiffSplitRows([
    L('hunk', '@@ -1 +1 @@'),
    L('del', '-old'),
    L('hunk', '@@ -9 +9 @@'),
    L('add', '+new'),
  ]);
  eq(rows.map((r) => r.kind), ['hunk', 'pair', 'hunk', 'pair'], '两个 hunk 不合并');
  eq([rows[1].left?.text ?? null, rows[1].right?.text ?? null], ['-old', null], 'hunk1 的 del 不与 hunk2 的 add 配对');
  eq([rows[3].left?.text ?? null, rows[3].right?.text ?? null], [null, '+new'], 'hunk2 的 add 单独占右侧');

  const metaBreak = buildDiffSplitRows([L('del', '-a'), L('meta', 'diff --git x y'), L('add', '+b')]);
  eq(metaBreak.map((r) => r.kind), ['pair', 'meta', 'pair'], 'meta 也跨列截断配对');
  const contextBreak = buildDiffSplitRows([L('del', '-a'), L('context', ' c'), L('add', '+b')]);
  eq([contextBreak[0].right, contextBreak[2].left], [null, null], 'context 也截断配对');
  eq(buildDiffSplitRows([L('weird', 'x')])[0].kind, 'meta', '未知 kind 防御为跨列标题');
}

{
  const input = Object.freeze([Object.freeze(L('del', '-a')), Object.freeze(L('add', '+b'))]);
  const snapshot = JSON.stringify(input);
  const rows = buildDiffSplitRows(input);
  eq(JSON.stringify(input), snapshot, 'buildDiffSplitRows 不修改入参');
  ok(rows[0].left !== input[0] && rows[0].right !== input[1], '返回对象不与入参共享引用');
  rows[0].left.lineIndex = 99;
  eq(input[0].text, '-a', '修改返回值不反向污染入参');
}

// ── ② 两侧文本切片与高亮偏移 ───────────────────────────────────────────────
{
  const del = sliceDiffSplitText('del', '-const alpha = 1;', [{ start: 7, end: 12, index: 0 }]);
  eq(del.text, 'const alpha = 1;', 'del 去掉 - 前缀');
  eq(del.marks, [{ start: 6, end: 11, index: 0 }], 'del mark 偏移左移 1');
  const add = sliceDiffSplitText('add', '+Alpha()', [{ start: 1, end: 6, index: 3 }]);
  eq(add.text, 'Alpha()', 'add 去掉 + 前缀');
  eq(add.marks, [{ start: 0, end: 5, index: 3 }], 'add mark 左移且 index 保留');
  const ctx = sliceDiffSplitText('context', ' unchanged alpha alpha', [
    { start: 11, end: 16, index: 1 }, { start: 17, end: 22, index: 2 },
  ]);
  eq(ctx.text, 'unchanged alpha alpha', 'context 去掉 1 个格式空格');
  eq(ctx.marks, [{ start: 10, end: 15, index: 1 }, { start: 16, end: 21, index: 2 }], 'context 双命中都左移');

  const overlap = sliceDiffSplitText('del', '-const', [{ start: 0, end: 6, index: 0 }]);
  eq(overlap, { text: '-const', marks: [{ start: 0, end: 6, index: 0 }] }, '命中跨前缀时保留原文与原 marks（高亮不丢）');
  eq(sliceDiffSplitText('context', 'plain', [{ start: 1, end: 3, index: 0 }]).text, 'plain', '无前缀原样');
  eq(sliceDiffSplitText('add', '', null), { text: '', marks: [] }, '空文本安全');
  eq(sliceDiffSplitText('add', '+abc', [{ start: 2, end: 99, index: 0 }]).marks, [{ start: 1, end: 3, index: 0 }], '越界 mark 被裁到展示长度');
  eq(sliceDiffSplitText('add', '-abc', [{ start: 1, end: 3, index: 0 }]).text, '-abc', '前缀与 kind 不符时不误切');
  const marks = [{ start: 7, end: 12, index: 0 }];
  sliceDiffSplitText('del', '-const alpha = 1;', marks);
  eq(marks, [{ start: 7, end: 12, index: 0 }], 'sliceDiffSplitText 不修改传入 marks');
  eq(sliceDiffSplitText('del', '-abc', null).marks, [], '坏 marks 安全为空');
}

// ── ③ localStorage 持久化 ──────────────────────────────────────────────────
function memoryStorage(initial = {}, options = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      if (options.failRead) throw new Error('read failed');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (options.failWrite) throw new Error('write failed');
      data.set(key, String(value));
    },
  };
}
{
  eq(DIFF_VIEW_STORAGE_KEY, 'localwb.diff.view.v1', '持久化键固定');
  eq(normalizeDiffViewMode('split'), 'split', "只认 'split'");
  for (const bad of ['unified', 'SPLIT', ' split ', '', null, undefined, 1, {}, true]) {
    eq(normalizeDiffViewMode(bad), 'unified', `坏值 ${JSON.stringify(bad)} → unified`);
  }
  eq(readStoredDiffViewMode(memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'split' })), 'split', '读 split');
  eq(readStoredDiffViewMode(memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'unified' })), 'unified', '读 unified');
  eq(readStoredDiffViewMode(memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'garbage' })), 'unified', '坏值回落 unified');
  eq(readStoredDiffViewMode(memoryStorage({}, { failRead: true })), 'unified', '读异常回落 unified');
  eq(readStoredDiffViewMode(null), 'unified', '无 storage 回落 unified');
  eq(readStoredDiffViewMode({}), 'unified', 'storage 无 getItem 回落 unified');
  const writable = memoryStorage();
  writeStoredDiffViewMode(writable, 'split');
  eq(writable.getItem(DIFF_VIEW_STORAGE_KEY), 'split', "写 'split' 落盘");
  writeStoredDiffViewMode(writable, 'unified');
  eq(writable.getItem(DIFF_VIEW_STORAGE_KEY), 'unified', "写 'unified' 落盘");
  writeStoredDiffViewMode(writable, 'garbage');
  eq(writable.getItem(DIFF_VIEW_STORAGE_KEY), 'unified', '坏值写入按 unified 归一');
  checkNoThrow(() => writeStoredDiffViewMode(memoryStorage({}, { failWrite: true }), 'split'), '写异常不抛');
  checkNoThrow(() => writeStoredDiffViewMode(null, 'split'), '无 storage 写不抛');
}
function checkNoThrow(fn, msg) {
  checks += 1;
  assert.doesNotThrow(fn, msg);
}

// ── ④ 文案 zh/en 成对 ──────────────────────────────────────────────────────
let locale = 'zh';
const splitTexts = loadTsModule(resolve(here, 'diff-split-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
// R29：DiffPreviewPane 读侧文案依赖，按真实模块补注入。
const previewTexts = loadTsModule(resolve(here, 'diff-preview-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
eq(Object.keys(splitTexts.DIFF_SPLIT_TEXTS_EN).sort(), Object.keys(splitTexts.DIFF_SPLIT_TEXTS_ZH).sort(), 'zh/en 键集合一致');
eq(splitTexts.diffSplitT('diffView.split'), '并排', 'zh 并排');
eq(splitTexts.diffSplitT('diffView.unified'), '统一', 'zh 统一');
eq(previewTexts.tDiffPreview('diffPreview.modifiedCount', 2), '共修改 2 个文件', 'zh 文件数插值');
eq(previewTexts.tDiffPreview('diffPreview.collapseAll'), '全部折叠', 'zh 全部折叠');
eq(previewTexts.tDiffPreview('diffPreview.expandAll'), '全部展开', 'zh 全部展开');
locale = 'en';
eq(splitTexts.diffSplitT('diffView.split'), 'Split', 'en Split');
eq(splitTexts.diffSplitT('diffView.label'), 'Diff view', 'en label');
eq(previewTexts.tDiffPreview('diffPreview.modifiedCount', 2), 'Files changed: 2', 'en 文件数插值');
eq(previewTexts.tDiffPreview('diffPreview.expandAll'), 'Expand all', 'en 全部展开');
locale = 'zh';

// ── ⑤ 最小 React hooks 替身 ────────────────────────────────────────────────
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
let focusLog = [];
let scrollCalls = [];
function nextSlot() {
  const slotScope = activeScope;
  const index = slotScope.cursor;
  slotScope.cursor += 1;
  return { scope: slotScope, index };
}
const ReactStub = {
  __esModule: true,
  createElement,
  Fragment: Symbol('diff-split.Fragment'),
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
    const value = fn();
    scope.slots[index] = { value, deps };
    return value;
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
function matchesSelector(node, selector) {
  const attrs = [...String(selector).matchAll(/\[([\w-]+)="([^"]*)"\]/g)];
  return attrs.length > 0 && attrs.every((m) => String(node.props?.[m[1]] ?? '') === m[2]);
}
function attachDom(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) attachDom(child);
    return;
  }
  if (typeof node.type === 'string') {
    node.focus = () => { activeElement = node; focusLog.push(node); };
    node.select = () => {};
    node.contains = (other) => walk(node).includes(other);
    node.querySelector = (selector) => walk(node).find((child) => typeof child.type === 'string' && matchesSelector(child, selector)) ?? null;
    node.scrollIntoView = (options) => { scrollCalls.push({ node, options }); };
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
  focusLog = [];
  scrollCalls = [];
}
let storage = null;
const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
globalThis.document = { body: null, get activeElement() { return activeElement; } };
globalThis.window = {
  matchMedia: () => ({ matches: false }),
  get localStorage() { return storage; },
};

const findHelper = loadTsModule(resolve(here, 'diff-find.ts'));
const findTexts = loadTsModule(resolve(here, 'diff-find-texts.ts'), {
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
  './MarkdownProse': { copyTextToClipboard: async () => true },
}).DiffPreviewPane;
function paint(props) {
  renderComponent(Pane, props);
  flushEffects();
  const tree = renderComponent(Pane, props);
  flushEffects();
  return tree;
}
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

const baseEntries = [
  { path: 'src/alpha.ts', diff: '@@ -1,3 +1,3 @@\n-const alpha = 1;\n+const ALPHA = 2;\n unchanged alpha alpha\n' },
  { path: 'src/b.ts', diff: 'diff --git a/src/b.ts b/src/b.ts\n+Alpha()\n' },
];
const baseProps = { entries: baseEntries };

// ── ⑥ 组件渲染：默认 unified / 切换到 split / 持久化 ───────────────────────
resetHarness();
storage = memoryStorage();
let tree = paint(baseProps);
eq(byTestId(tree, 'diff-view-toggle').length, 1, '工具栏有 diff-view-toggle');
eq(byTestId(tree, 'diff-view-unified')[0].props['aria-pressed'], true, '默认 unified 按下');
eq(byTestId(tree, 'diff-view-split')[0].props['aria-pressed'], false, '默认 split 未按下');
eq(byTestId(tree, 'diff-split-view').length, 0, '默认不渲染并排视图');
ok(textOf(tree).includes('-const alpha = 1;'), 'unified 仍原样展示 - 前缀行');
eq(byTestId(tree, 'diff-file-card').length, 2, 'unified diff-file-card 保留');
eq(byTestId(tree, 'diff-file-toggle').length, 2, 'unified diff-file-toggle 保留');
eq(byTestId(tree, 'diff-file-copy').length, 2, 'unified diff-file-copy 保留');
eq(byTestId(tree, 'diff-toggle-all').length, 1, 'unified diff-toggle-all 保留');
ok(textOf(byTestId(tree, 'diff-preview-summary')[0]).includes('共修改 2 个文件'), 'zh 汇总显示共修改 2 个文件');
eq(textOf(byTestId(tree, 'diff-toggle-all')[0]), '全部折叠', 'zh 全部折叠按钮');
eq(byTestId(tree, 'diff-file-copy')[0].props['aria-label'], '复制 Diff', 'zh 复制按钮 aria-label');

byTestId(tree, 'diff-view-split')[0].props.onClick();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 2, '切换后两个文件卡片都渲染并排视图');
eq(byTestId(tree, 'diff-view-split')[0].props['aria-pressed'], true, 'split 按下');
eq(byTestId(tree, 'diff-view-unified')[0].props['aria-pressed'], false, 'unified 未按下');
eq(storage?.getItem(DIFF_VIEW_STORAGE_KEY), 'split', "切换写入 'split'");
eq(byTestId(tree, 'diff-split-header').length, 2, 'hunk/meta 各一条跨列标题');
eq(textOf(byTestId(tree, 'diff-split-header')[0]), '@@ -1,3 +1,3 @@', 'hunk 标题文本保留');
eq(byTestId(tree, 'diff-split-row').length, 5, '两张卡片共 5 个并排行');
const leftCells = byTestId(tree, 'diff-split-left');
const rightCells = byTestId(tree, 'diff-split-right');
eq(textOf(leftCells[0]), 'const alpha = 1;', '左侧 del 去掉 - 前缀');
eq(textOf(rightCells[0]), 'const ALPHA = 2;', '右侧 add 去掉 + 前缀');
eq([leftCells[0].props['data-kind'], rightCells[0].props['data-kind']], ['del', 'add'], '左右侧 data-kind 标明增删');
eq(textOf(leftCells[1]), textOf(rightCells[1]), 'context 两侧同行同文本');
eq(leftCells[3].props['data-empty'], 'true', '只有 add 时左侧补空');
eq(textOf(rightCells[3]), 'Alpha()', '只有 add 时右侧有内容');
eq(byTestId(tree, 'diff-file-card').length, 2, 'split 下文件卡片仍保留');
eq(byTestId(tree, 'diff-file-copy').length, 2, 'split 下复制按钮仍保留');

byTestId(tree, 'diff-view-unified')[0].props.onClick();
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 0, '切回 unified 移除并排 DOM');
eq(storage?.getItem(DIFF_VIEW_STORAGE_KEY), 'unified', "切回写入 'unified'");
ok(textOf(tree).includes('-const alpha = 1;'), '切回 unified 文本语义不回归');

// 刷新保持 / 坏值回落 / 读异常
resetHarness();
storage = memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'split' });
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 2, '刷新后从 localStorage 恢复 split');
resetHarness();
storage = memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'garbage' });
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 0, '坏值回落 unified');
eq(byTestId(tree, 'diff-view-unified')[0].props['aria-pressed'], true, '坏值时 unified 按下');
resetHarness();
storage = memoryStorage({}, { failRead: true, failWrite: true });
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 0, '读异常回落 unified');
checkNoThrow(() => byTestId(tree, 'diff-view-split')[0].props.onClick(), '写异常不阻断点击');
tree = paint(baseProps);
eq(byTestId(tree, 'diff-split-view').length, 2, '写异常时本次会话仍按内存 state 生效');

// ── ⑦ split 下 find 高亮 / 计数 / 跳转不回归 ──────────────────────────────
resetHarness();
storage = memoryStorage({ [DIFF_VIEW_STORAGE_KEY]: 'split' });
const trigger = { id: 'trigger', focus() { activeElement = trigger; } };
activeElement = trigger;
tree = paint(baseProps);
const paneNode = byTestId(tree, 'diff-preview-pane')[0];
paneNode.props.onKeyDown(event({ key: 'f', ctrlKey: true, target: paneNode }));
tree = paint(baseProps);
eq(byTestId(tree, 'diff-find-bar').length, 1, 'split 下 Ctrl+F 打开查找条');
byTestId(tree, 'diff-find-input')[0].props.onChange({ target: { value: 'alpha' } });
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-find-count')[0]), '1/5', 'split 下计数与 unified 同为 1/5');
const marks = byTestId(tree, 'diff-find-hit');
eq(marks.length, 7, 'split 下 context 两侧各高亮一次（共 7 个 mark 节点）');
ok(marks.every((m) => textOf(m).toLowerCase() === 'alpha'), 'split 高亮片段按原文本切片正确');
eq(marks.filter((m) => m.props['data-current'] === 'true').length, 1, '首个命中只有左侧一个 current');
eq(textOf(marks.find((m) => m.props['data-current'] === 'true')), 'alpha', '首个 current 文本正确');
scrollCalls.length = 0;
byTestId(tree, 'diff-find-next')[0].props.onClick();
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-find-count')[0]), '2/5', 'split 下一条到 2/5');
byTestId(tree, 'diff-find-next')[0].props.onClick();
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-find-count')[0]), '3/5', 'split 下一条到 3/5');
eq(byTestId(tree, 'diff-find-hit').filter((m) => m.props['data-current'] === 'true').length, 2, 'context 命中两侧同步 current');
ok(scrollCalls.length > 0, 'split 下跳转把 current mark 滚入视野');
byTestId(tree, 'diff-find-next')[0].props.onClick();
byTestId(tree, 'diff-view-unified')[0].props.onClick();
tree = paint(baseProps);
eq(textOf(byTestId(tree, 'diff-find-count')[0]), '4/5', '切换视图时 find 计数不丢');
eq(byTestId(tree, 'diff-find-hit').length, 5, '切回 unified 的 mark 数恢复为 5');

// ── ⑧ 源码接线断言 ────────────────────────────────────────────────────────
const paneSrc = readFileSync(resolve(here, 'components', 'DiffPreviewPane.tsx'), 'utf8');
for (const id of [
  'diff-view-toggle', 'diff-view-unified', 'diff-view-split',
  'diff-split-view', 'diff-split-row', 'diff-split-header',
]) {
  ok(paneSrc.includes(`data-testid="${id}"`), `DiffPreviewPane 必须渲染 ${id}`);
}
ok(paneSrc.includes("side === 'left' ? 'diff-split-left' : 'diff-split-right'"), '左右列 testid 来自 sideTestId');
ok(paneSrc.includes('data-testid={sideTestId}'), '左右列渲染 data-testid={sideTestId}');
for (const id of [
  'diff-preview-pane', 'diff-preview-empty', 'diff-preview-summary', 'diff-total-added',
  'diff-total-removed', 'diff-toggle-all', 'diff-file-card', 'diff-file-toggle', 'diff-file-copy',
  'diff-find-bar', 'diff-find-input', 'diff-find-count', 'diff-find-prev', 'diff-find-next', 'diff-find-close',
]) {
  ok(paneSrc.includes(`data-testid="${id}"`), `既有 testid 必须保留：${id}`);
}
ok(paneSrc.includes("from '../diff-split'"), '接线纯行模型模块');
ok(paneSrc.includes("from '../diff-split-texts'"), '接线 zh/en 文案模块');
ok(paneSrc.includes("from '../diff-preview-texts'"), '接线 Diff 读侧文案模块');
ok(
  paneSrc.includes("aria-label={copied ? tDiffPreview('diffPreview.copied') : tDiffPreview('diffPreview.copy')}"),
  '复制按钮 aria-label 含已复制状态语义',
);
ok(paneSrc.includes('buildDiffSplitRows(lines)'), '并排行来自纯函数');
ok(paneSrc.includes('sliceDiffSplitText(cell.kind, cell.text, findMarks?.get(cell.lineIndex))'), '两侧按原 lineIndex 取 findMarks 并安全切片');
ok(paneSrc.includes('readStoredDiffViewMode(resolveDiffViewStorage())'), '初始态读 localStorage');
ok(paneSrc.includes('writeStoredDiffViewMode(resolveDiffViewStorage(), next)'), '切换写 localStorage');
ok(paneSrc.includes('aria-pressed={viewMode === \'split\'}'), 'split 按钮 aria-pressed 接线');
ok(paneSrc.includes("viewMode === 'split' ? ("), '只在 split 模式替换行渲染');
ok(paneSrc.includes('renderDiffLineText(line.text, findMarks?.get(idx), findActiveIndex)'), 'unified 行渲染不回归');
ok(paneSrc.includes('function parseDiffLines(diff: string): ParsedDiffLine[]'), 'parseDiffLines 原样保留');
const splitSrc = readFileSync(resolve(here, 'diff-split.ts'), 'utf8');
ok(!/^\s*import\s/m.test(splitSrc), 'diff-split.ts 是无依赖纯 helper');
ok(splitSrc.includes("'localwb.diff.view.v1'"), '纯 helper 持有持久化键');
const findSelftestSrc = readFileSync(resolve(here, 'diff-find.selftest.mjs'), 'utf8');
ok(findSelftestSrc.includes("'../diff-split': split"), 'diff-find selftest 注入新依赖');
ok(findSelftestSrc.includes("'../diff-split-texts': splitTexts"), 'diff-find selftest 注入新文案依赖');
ok(findSelftestSrc.includes("'../diff-preview-texts': previewTexts"), 'diff-find selftest 注入读侧文案依赖');

if (originalDocument === undefined) delete globalThis.document;
else globalThis.document = originalDocument;
if (originalWindow === undefined) delete globalThis.window;
else globalThis.window = originalWindow;

console.log(`R22 diff-split 自检: 纯函数/切片/持久化/文案/组件渲染与接线 ${checks} 条断言全部通过`);
