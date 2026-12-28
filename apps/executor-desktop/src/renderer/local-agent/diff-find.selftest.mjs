/**
 * R14 Diff 内查找自检（无浏览器依赖）。
 * 覆盖：helper 大小写/字面/特殊字符/空与坏输入/多命中/回环/无命中、
 *       文案 zh/en 成对、DiffPreviewPane 组件键盘（Ctrl/Cmd+F、Enter、Esc）、
 *       mark 高亮与 当前/总数、Esc 归还焦点与关闭清空、既有 testid 保留、接线断言。
 * 组件由最小 React hooks 替身驱动（非真实 DOM/浏览器）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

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
    throw new Error(`diff-find selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── ① 纯 helper ────────────────────────────────────────────────────────────
const helper = loadTsModule(resolve(here, 'diff-find.ts'));
const { normalizeDiffFindQuery, collectDiffFindMatches, nextDiffFindIndex } = helper;

assert.equal(normalizeDiffFindQuery('  Alpha  '), 'alpha', 'trim + 小写');
assert.equal(normalizeDiffFindQuery('A.*B'), 'a.*b', '特殊字符原样保留，不转正则');
for (const bad of ['', '   ', '\t\n', null, undefined, 42, {}, []]) {
  assert.equal(normalizeDiffFindQuery(bad), '', `空/坏 query ${JSON.stringify(bad)} 归一为 ''`);
}

const lines = [
  '-const Alpha = 1; // alpha ALPHA',
  '+literal a.*b and (x) [y] $1 \\d',
  null,
  undefined,
  123,
  { text: '对象行 alpha' },
  { kind: 'context', text: 'alpha' },
  { nope: true },
  '',
];
const hits = collectDiffFindMatches(lines, 'alpha');
assert.equal(hits.length, 5, '多命中：逐行累计，坏行安全跳过');
assert.deepEqual(
  hits.map((m) => m.lineIndex),
  [0, 0, 0, 5, 6],
  '命中只来自有文本的行，且按行序排列',
);
for (const hit of hits) {
  const raw = lines[hit.lineIndex];
  const lineText = typeof raw === 'string' ? raw : raw.text;
  assert.equal(lineText.slice(hit.start, hit.end).toLowerCase(), 'alpha', '命中切片大小写不敏感等于 query');
  assert.ok(hit.end > hit.start, 'end 必须大于 start');
}
assert.deepEqual(hits[0], { lineIndex: 0, start: 7, end: 12 }, '首个命中下标指向原行原文（含大小写）');
assert.equal(lines[0].slice(hits[0].start, hits[0].end), 'Alpha', '原文切片保持原大小写');
assert.equal(lines[0].slice(hits[1].start, hits[1].end), 'alpha');
assert.equal(lines[0].slice(hits[2].start, hits[2].end), 'ALPHA');

// 大小写不敏感：query 大写也能命中原文小写。
assert.equal(collectDiffFindMatches(['Alpha alpha ALPHA'], 'AlPhA').length, 3, 'query 大小写不敏感');
// 正则元字符按字面：'.' 不是通配符、'a+' 不是量词、'a.*b' 只匹配字面串。
assert.deepEqual(collectDiffFindMatches(['abc'], '.').map((m) => [m.start, m.end]), [], '点号不是通配符');
assert.equal(collectDiffFindMatches(['a.b'], '.').length, 1, '点号只匹配字面点');
assert.equal(collectDiffFindMatches(['aaa'], 'a+').length, 0, 'a+ 不作为正则量词');
assert.equal(collectDiffFindMatches(['a+ b a+'], 'a+').length, 2, 'a+ 按字面匹配');
assert.equal(collectDiffFindMatches(['axxb', 'a.*b'], 'a.*b').length, 1, 'a.*b 只匹配字面串');
assert.equal(collectDiffFindMatches(['a.*b'], 'a.*b')[0].lineIndex, 0);
assert.equal(collectDiffFindMatches(lines, '(').length, 1, '左括号按字面匹配不抛错');
assert.equal(collectDiffFindMatches(lines, '$1').length, 1, '$1 按字面匹配');
assert.equal(collectDiffFindMatches(lines, '\\d').length, 1, '反斜杠序列按字面匹配');
assert.equal(collectDiffFindMatches(['[abc]'], '[').length, 1, '未闭合字符类字面匹配不抛错');
assert.equal(collectDiffFindMatches(['改动 Alpha 改动'], '改动').length, 2, '中文按字面匹配');
assert.equal(collectDiffFindMatches(['改动 Alpha 改动'], ' 改动 ').length, 2, 'query 两侧空白被 trim');
// 同一行多次命中、不重叠、从左到右。
assert.deepEqual(
  collectDiffFindMatches(['aaaa'], 'aa'),
  [{ lineIndex: 0, start: 0, end: 2 }, { lineIndex: 0, start: 2, end: 4 }],
  '同一行多次命中且不重叠',
);
assert.equal(collectDiffFindMatches(['foo foo foo'], 'foo').length, 3, '同一行 3 次命中');
// 空查询 / 坏输入安全。
for (const query of ['', '   ', '\t\n', null, undefined, 42, {}]) {
  assert.deepEqual(collectDiffFindMatches(['alpha'], query), [], `空/坏 query ${JSON.stringify(query)} 无命中`);
}
for (const badLines of [null, undefined, 42, 'alpha', {}]) {
  assert.deepEqual(collectDiffFindMatches(badLines, 'a'), [], '坏 lines 安全返回空');
}
assert.deepEqual(collectDiffFindMatches(['no-such-term-xyz'], 'needle'), [], '无命中返回空数组');
assert.deepEqual(collectDiffFindMatches([{ text: 42 }, { nope: true }, null], 'a'), [], '非文本行跳过');

// 回环游标。
assert.equal(nextDiffFindIndex(0, 1, 5), 1, '下一条');
assert.equal(nextDiffFindIndex(4, 1, 5), 0, '最后一条下一条回环到第一条');
assert.equal(nextDiffFindIndex(0, -1, 5), 4, '第一条上一条回环到最后一条');
assert.equal(nextDiffFindIndex(2, -1, 5), 1, '上一条');
assert.equal(nextDiffFindIndex(0, 1, 1), 0, '单项回环仍为 0');
assert.equal(nextDiffFindIndex(7, 0, 5), 2, '越界索引归一');
assert.equal(nextDiffFindIndex(-1, 1, 5), 0, '负索引 +1 归一');
assert.equal(nextDiffFindIndex(0, 1, 0), -1, '无命中返回 -1');
assert.equal(nextDiffFindIndex(0, 1, -3), -1, '负 total 返回 -1');
assert.equal(nextDiffFindIndex(0, 1, Number.NaN), -1, 'NaN total 返回 -1');
assert.equal(nextDiffFindIndex(0, 1, Number.POSITIVE_INFINITY), -1, 'Infinity total 返回 -1');
assert.equal(nextDiffFindIndex(Number.NaN, Number.NaN, 5), 0, '非有限 current/delta 按 0 处理');

// ── ② 文案 zh/en 成对 ─────────────────────────────────────────────────────
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'diff-find-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
// R22 切片 D：DiffPreviewPane 新增并排视图依赖，按真实模块补注入（不改本文件既有断言）。
const split = loadTsModule(resolve(here, 'diff-split.ts'));
const splitTexts = loadTsModule(resolve(here, 'diff-split-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
// R29：DiffPreviewPane 读侧文案依赖，按真实模块补注入。
const previewTexts = loadTsModule(resolve(here, 'diff-preview-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
assert.deepEqual(
  Object.keys(texts.DIFF_FIND_TEXTS_EN).sort(),
  Object.keys(texts.DIFF_FIND_TEXTS_ZH).sort(),
  'zh/en 文案键集合一致',
);
assert.equal(texts.diffFindT('diffFind.count', 1, 3), '1/3', 'zh 计数格式 当前/总数');
assert.equal(texts.diffFindT('diffFind.count', 0, 0), '0/0', '空查询显示 0/0');
assert.equal(texts.diffFindT('diffFind.label'), '在 Diff 中查找');
assert.equal(texts.diffFindT('diffFind.prev'), '上一处匹配');
locale = 'en';
assert.equal(texts.diffFindT('diffFind.label'), 'Find in diff');
assert.equal(texts.diffFindT('diffFind.count', 2, 4), '2/4');
assert.equal(texts.diffFindT('diffFind.next'), 'Next match');
locale = 'zh';

// R29：DiffPreviewPane 读侧文案 zh/en 成对、{count} 占位符一致。
assert.deepEqual(
  Object.keys(previewTexts.DIFF_PREVIEW_TEXTS_EN).sort(),
  Object.keys(previewTexts.DIFF_PREVIEW_TEXTS_ZH).sort(),
  'diff-preview zh/en 文案键集合一致',
);
for (const table of [previewTexts.DIFF_PREVIEW_TEXTS_ZH, previewTexts.DIFF_PREVIEW_TEXTS_EN]) {
  assert.ok(String(table['diffPreview.modifiedCount']).includes('{count}'), '文件数占位符 {count} 两侧一致');
}
assert.equal(previewTexts.tDiffPreview('diffPreview.modifiedCount', 3), '共修改 3 个文件', 'zh 文件数插值');
assert.equal(previewTexts.tDiffPreview('diffPreview.collapseAll'), '全部折叠', 'zh 全部折叠');
assert.equal(previewTexts.tDiffPreview('diffPreview.expandAll'), '全部展开', 'zh 全部展开');
assert.equal(previewTexts.tDiffPreview('diffPreview.copy'), '复制 Diff', 'zh 复制按钮文案');
assert.equal(previewTexts.tDiffPreview('diffPreview.copied'), '已复制 Diff', 'zh 已复制状态文案');
locale = 'en';
assert.equal(previewTexts.tDiffPreview('diffPreview.modifiedCount', 3), 'Files changed: 3', 'en 文件数插值');
assert.equal(previewTexts.tDiffPreview('diffPreview.copy'), 'Copy diff', 'en 复制按钮文案');
assert.equal(previewTexts.tDiffPreview('diffPreview.copied'), 'Diff copied', 'en 已复制状态文案');
locale = 'zh';

// ── ③ 组件最小 React hooks 替身 ───────────────────────────────────────────
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true),
  };
}

function sameDeps(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
}

let scopes = new Map();
let activeScope = null;
let pendingEffects = [];
let activeElement = null;
let focusLog = [];
let selectedLog = [];
let scrollCalls = [];

function nextSlot() {
  const scope = activeScope;
  const index = scope.cursor;
  scope.cursor += 1;
  return { scope, index };
}

const ReactStub = {
  __esModule: true,
  createElement,
  Fragment: Symbol('diff-find.Fragment'),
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
    const previousScope = activeScope;
    activeScope = scope;
    let out;
    try {
      out = node.type(props);
    } finally {
      activeScope = previousScope;
    }
    return expand(out, `${path}#${typeof node.type === 'function' ? node.type.name : 'fn'}`);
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
  if (attrs.length === 0) return false;
  return attrs.every((m) => String(node.props?.[m[1]] ?? '') === m[2]);
}

function attachDom(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) attachDom(child);
    return;
  }
  if (typeof node.type === 'string') {
    node.focus = () => {
      activeElement = node;
      focusLog.push(node);
    };
    node.select = () => { selectedLog.push(node); };
    node.contains = (other) => walk(node).includes(other);
    node.querySelector = (selector) => walk(node).find((child) => child.type === 'string' && matchesSelector(child, selector)) ?? null;
    node.scrollIntoView = (options) => { scrollCalls.push({ node, options }); };
  }
  if (node.props && node.props.ref && typeof node.props.ref === 'object') {
    node.props.ref.current = node;
  }
  for (const child of node.children ?? []) attachDom(child);
}

function renderComponent(Comp, props) {
  pendingEffects = [];
  let rootScope = scopes.get('root');
  if (!rootScope) {
    rootScope = { slots: [], cursor: 0 };
    scopes.set('root', rootScope);
  }
  rootScope.cursor = 0;
  const previousScope = activeScope;
  activeScope = rootScope;
  let out;
  try {
    out = Comp(props);
  } finally {
    activeScope = previousScope;
  }
  const tree = expand(out, 'root');
  attachDom(tree);
  return tree;
}

function flushEffects() {
  const list = pendingEffects.splice(0);
  for (const { scope, index, fn, deps } of list) {
    const prev = scope.slots[index];
    if (prev && Array.isArray(deps) && sameDeps(prev.deps, deps)) continue;
    const cleanup = fn();
    scope.slots[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
  }
}

function resetHarness() {
  scopes = new Map();
  pendingEffects = [];
  activeElement = null;
  focusLog = [];
  selectedLog = [];
  scrollCalls = [];
}

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
globalThis.document = { get activeElement() { return activeElement; } };
globalThis.window = { matchMedia: () => ({ matches: false }) };

const Pane = loadTsModule(resolve(here, 'components', 'DiffPreviewPane.tsx'), {
  react: ReactStub,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../diff-find': helper,
  '../diff-find-texts': texts,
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
  {
    path: 'src/alpha.ts',
    diff: '@@ -1,3 +1,3 @@\n-const alpha = 1;\n+const ALPHA = 2;\n unchanged alpha alpha\n',
  },
  {
    path: 'src/b.ts',
    diff: 'diff --git a/src/b.ts b/src/b.ts\n+Alpha()\n',
  },
];
const baseProps = { entries: baseEntries };

// ── ④ 初始态：无查找条、无 mark，既有 testid 保留 ─────────────────────────
resetHarness();
let tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-preview-pane').length, 1, '既有 diff-preview-pane');
assert.equal(byTestId(tree, 'diff-preview-summary').length, 1, '既有 diff-preview-summary');
assert.equal(byTestId(tree, 'diff-total-added').length, 1, '既有 diff-total-added');
assert.equal(byTestId(tree, 'diff-total-removed').length, 1, '既有 diff-total-removed');
assert.equal(byTestId(tree, 'diff-file-card').length, 2, '既有 diff-file-card');
assert.equal(byTestId(tree, 'diff-file-toggle').length, 2, '既有 diff-file-toggle');
assert.equal(byTestId(tree, 'diff-file-copy').length, 2, '既有 diff-file-copy');
assert.equal(byTestId(tree, 'diff-file-copy')[0].props['aria-label'], '复制 Diff', '复制按钮带 zh aria-label');
assert.equal(byTestId(tree, 'diff-find-bar').length, 0, '默认不显示查找条');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '默认不渲染 mark');
assert.ok(textOf(tree).includes('-const alpha = 1;'), '默认原样展示 diff 行文本');
assert.ok(textOf(tree).includes('+const ALPHA = 2;'));
assert.ok(textOf(tree).includes(' unchanged alpha alpha'));
assert.ok(textOf(tree).includes('+Alpha()'));

// 空态保持既有行为。
const emptyTree = paint({ entries: [] });
assert.equal(byTestId(emptyTree, 'diff-preview-empty').length, 1, '空态 diff-preview-empty 保留');
assert.equal(byTestId(emptyTree, 'diff-preview-pane').length, 0, '空态不渲染主面板');

// ── ⑤ Ctrl+F 打开、输入即时高亮、当前/总数 ───────────────────────────────
resetHarness();
tree = paint(baseProps);
const trigger = { id: 'trigger' };
trigger.focus = () => { activeElement = trigger; };
activeElement = trigger;
const paneNode = byTestId(tree, 'diff-preview-pane')[0];
const ctrlF = event({ key: 'f', ctrlKey: true, target: paneNode });
paneNode.props.onKeyDown(ctrlF);
assert.equal(ctrlF.record.prevented, 1, 'Ctrl+F preventDefault');
assert.equal(ctrlF.record.stopped, 1, 'Ctrl+F 不冒泡');
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 1, 'Ctrl+F 打开 diff-find-bar');
for (const id of ['diff-find-input', 'diff-find-count', 'diff-find-prev', 'diff-find-next', 'diff-find-close']) {
  assert.equal(byTestId(tree, id).length, 1, `查找条渲染 ${id}`);
}
let inputNode = byTestId(tree, 'diff-find-input')[0];
assert.equal(inputNode.type, 'input', 'diff-find-input 是 input');
assert.equal(inputNode.props.value, '', '初始查询为空');
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '空查询显示 0/0');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '空查询不渲染 mark');
assert.equal(byTestId(tree, 'diff-find-prev')[0].props.disabled, true, '无命中时上一条禁用');
assert.equal(byTestId(tree, 'diff-find-next')[0].props.disabled, true, '无命中时下一条禁用');
assert.equal(activeElement?.props?.['data-testid'], 'diff-find-input', '打开后焦点进入查找输入框');
assert.ok(selectedLog.some((n) => n.props?.['data-testid'] === 'diff-find-input'), '打开后选中输入框文本');

// 输入即时高亮（不提交、不回车）。
inputNode.props.onChange({ target: { value: 'alpha' } });
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '1/5', '输入 alpha 即时显示 1/5');
let marks = byTestId(tree, 'diff-find-hit');
assert.equal(marks.length, 5, '共渲染 5 个 mark');
assert.ok(marks.every((m) => m.type === 'mark'), '命中用 <mark>');
assert.deepEqual(marks.map((m) => textOf(m)), ['alpha', 'ALPHA', 'alpha', 'alpha', 'Alpha'], 'mark 文本为原行原文片段（不改大小写）');
assert.equal(marks.filter((m) => m.props['data-current'] === 'true').length, 1, '仅当前命中带 data-current');
assert.equal(textOf(marks.find((m) => m.props['data-current'] === 'true')), 'alpha', '当前命中为首个 alpha');
assert.ok(textOf(tree).includes('-const alpha = 1;'), '高亮后行文本语义不变（拼接还原原文）');
assert.ok(textOf(tree).includes('+const ALPHA = 2;'));
assert.ok(textOf(tree).includes(' unchanged alpha alpha'));
assert.ok(textOf(tree).includes('+Alpha()'));
assert.equal(byTestId(tree, 'diff-find-prev')[0].props.disabled, false, '有命中时上一条可用');
assert.equal(byTestId(tree, 'diff-find-next')[0].props.disabled, false, '有命中时下一条可用');

// 下一条 / 上一条回环。
const clickNext = () => {
  byTestId(tree, 'diff-find-next')[0].props.onClick();
  tree = paint(baseProps);
};
const clickPrev = () => {
  byTestId(tree, 'diff-find-prev')[0].props.onClick();
  tree = paint(baseProps);
};
clickNext();
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '2/5', '下一条到 2/5');
assert.equal(textOf(byTestId(tree, 'diff-find-hit').find((m) => m.props['data-current'] === 'true')), 'ALPHA', '当前命中切到第二个');
clickNext();
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '3/5', '下一条到 3/5');
clickNext();
clickNext();
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '5/5', '下一条到 5/5');
clickNext();
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '1/5', '5/5 下一条回环到 1/5');
clickPrev();
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '5/5', '1/5 上一条回环到 5/5');
assert.equal(textOf(byTestId(tree, 'diff-find-hit').find((m) => m.props['data-current'] === 'true')), 'Alpha', '当前命中为最后一个（src/b.ts）');

// 输入框内 Enter / Shift+Enter。
inputNode = byTestId(tree, 'diff-find-input')[0];
let barNode = byTestId(tree, 'diff-find-bar')[0];
const enter = event({ key: 'Enter', target: inputNode });
barNode.props.onKeyDown(enter);
assert.equal(enter.record.prevented, 1, 'Enter preventDefault');
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '1/5', 'Enter 下一条回环到 1/5');
inputNode = byTestId(tree, 'diff-find-input')[0];
barNode = byTestId(tree, 'diff-find-bar')[0];
barNode.props.onKeyDown(event({ key: 'Enter', shiftKey: true, target: inputNode }));
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '5/5', 'Shift+Enter 上一条回环到 5/5');

// 无命中：0/0、无 mark、按钮禁用。
inputNode = byTestId(tree, 'diff-find-input')[0];
inputNode.props.onChange({ target: { value: 'zzz-no-such' } });
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '无命中显示 0/0');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '无命中不渲染 mark');
assert.equal(byTestId(tree, 'diff-find-prev')[0].props.disabled, true, '无命中上一条禁用');
assert.equal(byTestId(tree, 'diff-find-next')[0].props.disabled, true, '无命中下一条禁用');
byTestId(tree, 'diff-find-next')[0].props.onClick();
byTestId(tree, 'diff-find-prev')[0].props.onClick();
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '无命中点击上下条不越界');

// 特殊字符输入：不抛错、按字面。
inputNode = byTestId(tree, 'diff-find-input')[0];
inputNode.props.onChange({ target: { value: '[' } });
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '特殊字符 [ 不抛错、无命中 0/0');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '特殊字符无命中无 mark');
inputNode = byTestId(tree, 'diff-find-input')[0];
inputNode.props.onChange({ target: { value: 'alpha' } });
tree = paint(baseProps);
inputNode = byTestId(tree, 'diff-find-input')[0];
inputNode.props.onChange({ target: { value: '' } });
tree = paint(baseProps);
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '清空查询回到 0/0');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '清空查询移除 mark');

// ── ⑥ Esc 关闭：清空高亮/计数、查询、归还触发前焦点 ──────────────────────
inputNode = byTestId(tree, 'diff-find-input')[0];
inputNode.props.onChange({ target: { value: 'alpha' } });
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-hit').length, 5, '关闭前有高亮');
barNode = byTestId(tree, 'diff-find-bar')[0];
const esc = event({ key: 'Escape', target: byTestId(tree, 'diff-find-input')[0] });
barNode.props.onKeyDown(esc);
assert.equal(esc.record.prevented, 1, 'Esc preventDefault');
assert.equal(esc.record.stopped, 1, 'Esc 不冒泡');
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 0, 'Esc 关闭查找条');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '关闭后清除高亮');
assert.equal(byTestId(tree, 'diff-find-count').length, 0, '关闭后不渲染计数');
assert.equal(activeElement, trigger, 'Esc 关闭后焦点归还触发前元素');
assert.ok(textOf(tree).includes('-const alpha = 1;'), '关闭后原始行文本仍在');

// 再次打开：查询与计数已清空；Cmd+F 也可打开。
const paneAgain = byTestId(tree, 'diff-preview-pane')[0];
activeElement = paneAgain;
const metaF = event({ key: 'f', metaKey: true, target: paneAgain });
paneAgain.props.onKeyDown(metaF);
assert.equal(metaF.record.prevented, 1, 'Cmd+F preventDefault');
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 1, 'Cmd+F 打开查找条');
assert.equal(byTestId(tree, 'diff-find-input')[0].props.value, '', '重新打开查询为空');
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '0/0', '重新打开计数为 0/0');
assert.equal(byTestId(tree, 'diff-find-hit').length, 0, '重新打开无 mark');

// 关闭按钮同样归还焦点（触发前是面板）。
activeElement = paneAgain;
byTestId(tree, 'diff-find-close')[0].props.onClick();
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 0, '关闭按钮关闭查找条');
assert.equal(activeElement, paneAgain, '关闭按钮归还焦点');

// Esc 在面板层也能关闭（焦点不在输入框时）。
activeElement = trigger;
byTestId(tree, 'diff-preview-pane')[0].props.onKeyDown(event({ key: 'f', ctrlKey: true }));
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 1, '再次 Ctrl+F 打开');
const paneForEsc = byTestId(tree, 'diff-preview-pane')[0];
const paneEsc = event({ key: 'Escape' });
paneForEsc.props.onKeyDown(paneEsc);
assert.equal(paneEsc.record.prevented, 1, '面板层 Esc preventDefault');
tree = paint(baseProps);
assert.equal(byTestId(tree, 'diff-find-bar').length, 0, '面板层 Esc 关闭查找条');
assert.equal(activeElement, trigger, '面板层 Esc 归还焦点');

// 折叠的卡片遇到命中自动展开，确保当前 mark 可见。
resetHarness();
const manyEntries = Array.from({ length: 7 }, (_, i) => ({
  path: `src/f${i}.ts`,
  diff: `+needle-${i} only${i === 5 ? ' UNIQUE_TOKEN' : ''}`,
}));
tree = paint({ entries: manyEntries });
assert.equal(byTestId(tree, 'diff-file-card').length, 7, '7 个文件卡片');
assert.equal(byTestId(tree, 'diff-file-toggle').filter((b) => b.props['aria-expanded'] === true).length, 3, '>6 文件默认展开 3 个');
byTestId(tree, 'diff-preview-pane')[0].props.onKeyDown(event({ key: 'f', ctrlKey: true }));
tree = paint({ entries: manyEntries });
byTestId(tree, 'diff-find-input')[0].props.onChange({ target: { value: 'unique_token' } });
tree = paint({ entries: manyEntries });
assert.equal(textOf(byTestId(tree, 'diff-find-count')[0]), '1/1', '折叠文件里的命中计入总数');
assert.equal(byTestId(tree, 'diff-find-hit').length, 1, '命中所在折叠卡片自动展开后渲染 mark');
assert.equal(textOf(byTestId(tree, 'diff-find-hit')[0]), 'UNIQUE_TOKEN', '自动展开后命中文本正确');
assert.equal(
  byTestId(tree, 'diff-file-card').find((card) => card.props['data-path'] === 'src/f5.ts') !== undefined,
  true,
  '第 6 个文件卡片存在',
);
const f5Toggle = byTestId(tree, 'diff-file-card')
  .find((card) => card.props['data-path'] === 'src/f5.ts');
assert.ok(textOf(f5Toggle).includes('src/f5.ts'), '命中文件卡片为 src/f5.ts');

// ── ⑦ 源码接线断言 ────────────────────────────────────────────────────────
const paneSrc = readFileSync(resolve(here, 'components', 'DiffPreviewPane.tsx'), 'utf8');
for (const id of [
  'diff-find-bar', 'diff-find-input', 'diff-find-count',
  'diff-find-prev', 'diff-find-next', 'diff-find-close',
]) {
  assert.ok(paneSrc.includes(`data-testid="${id}"`), `DiffPreviewPane 必须渲染 ${id}`);
}
assert.match(paneSrc, /<mark[\s\S]*?data-testid="diff-find-hit"/, '命中节点是 mark 元素');
assert.ok(paneSrc.includes('data-current='), '当前命中带 data-current');
assert.ok(paneSrc.includes('collectDiffFindMatches'), '消费纯 helper collectDiffFindMatches');
assert.ok(paneSrc.includes('normalizeDiffFindQuery'), '消费 normalizeDiffFindQuery');
assert.ok(paneSrc.includes('nextDiffFindIndex'), '回环走纯 helper nextDiffFindIndex');
assert.ok(paneSrc.includes('onKeyDown={find.onPaneKeyDown}'), '快捷键绑在 pane 上，不是全局');
assert.ok(paneSrc.includes('event.ctrlKey || event.metaKey'), 'Ctrl/Cmd+F 修饰键判断');
assert.ok(paneSrc.includes("key === 'f'"), 'F 键判断');
assert.ok(!paneSrc.includes('document.addEventListener'), '不得用 document 全局快捷键');
assert.ok(!paneSrc.includes("window.addEventListener('keydown'"), '不得用 window 全局快捷键');
assert.ok(paneSrc.includes('returnFocusRef'), '记录触发前焦点元素');
assert.ok(paneSrc.includes('function closeFind') && paneSrc.includes('target.focus()'), 'Esc/关闭归还焦点');
assert.ok(paneSrc.includes('setOpen(false)') && paneSrc.includes("setQuery('')"), '关闭清空查询与高亮');
assert.ok(paneSrc.includes('prefers-reduced-motion: reduce'), '读取 reduced-motion');
assert.ok(paneSrc.includes('scrollIntoView'), '当前命中滚动入视野');
assert.ok(paneSrc.includes('inputRef') && paneSrc.includes('input.focus()'), '打开后聚焦查找输入框');
assert.ok(!paneSrc.includes('electronAPI') && !paneSrc.includes('ipcRenderer'), '不新增 IPC');
assert.ok(paneSrc.includes('function parseDiffLines(diff: string): ParsedDiffLine[]'), 'parseDiffLines 原始解析仍在');
assert.ok(paneSrc.includes('renderDiffLineText(line.text, findMarks?.get(idx), findActiveIndex)'), '行渲染只通过显示层切片插入 mark，不改 line.text');
for (const id of [
  'diff-preview-pane', 'diff-preview-empty', 'diff-preview-summary', 'diff-total-added',
  'diff-total-removed', 'diff-toggle-all', 'diff-file-card', 'diff-file-toggle', 'diff-file-copy',
]) {
  assert.ok(paneSrc.includes(`data-testid="${id}"`), `既有 testid 必须保留：${id}`);
}
assert.ok(paneSrc.includes("from '../diff-preview-texts'"), 'DiffPreviewPane 接线 diff-preview-texts');
assert.ok(
  paneSrc.includes("aria-label={copied ? tDiffPreview('diffPreview.copied') : tDiffPreview('diffPreview.copy')}"),
  '复制按钮 aria-label 含已复制状态语义',
);
assert.ok(!paneSrc.includes('暂无文件变更'), '默认 emptyText 不再硬编码中文');

const helperSrc = readFileSync(resolve(here, 'diff-find.ts'), 'utf8');
assert.ok(!/^\s*import\s/m.test(helperSrc), 'diff-find.ts 是无依赖纯 helper');
assert.ok(!/new\s+RegExp|\.match\(|\.replace\(/.test(helperSrc), 'helper 不用正则做查询（只用 indexOf 字面匹配）');

const entrySrc = readFileSync(resolve(here, 'local-agent.selftest.mjs'), 'utf8');
assert.ok(entrySrc.includes("await import('./diff-find.selftest.mjs')"), 'local-agent.selftest.mjs 已接入 diff-find 自检');

if (originalDocument === undefined) delete globalThis.document;
else globalThis.document = originalDocument;
if (originalWindow === undefined) delete globalThis.window;
else globalThis.window = originalWindow;

console.log('R14 diff-find 自检: helper/文案/组件键盘与高亮计数/Esc 归焦/接线 断言全部通过');
