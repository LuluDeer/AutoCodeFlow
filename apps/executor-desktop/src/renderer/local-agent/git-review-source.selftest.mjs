/**
 * R28 切片 B：Git 变更审阅「工作树 / 已暂存」来源切换自检。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/git-review-source.selftest.mjs
 * 纯 Node + 内存 React 替身，不依赖浏览器/Electron；覆盖：
 *  ① 文案 zh/en 成对；
 *  ② 默认 staged 值（含 prop 变化）与来源按钮 aria-pressed；
 *  ③ 非受控切换：点切换即重取 diff、清旧 envelope、loading；
 *  ④ 请求序号竞态：旧来源响应晚到不得覆盖当前来源；
 *  ⑤ 受控切换：只回调 onStagedChange，父级更新 staged 后才重新取 diff；
 *  ⑥ GitStatusPane：onPreviewFile 第二参为 entry.staged，旧单参调用方不受影响；
 *  ⑦ FilesGitPanel：点击状态项把 entry.staged 记入 gitReviewStaged 并传给审阅面板；
 *  ⑧ 无障碍语义：加载 role=status + aria-busy，错误 role=alert，恢复后无旧播报残留。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

let assertions = 0;
function ok(value, message) {
  assertions += 1;
  assert.ok(value, message);
}
function eq(actual, expected, message) {
  assertions += 1;
  assert.equal(actual, expected, message);
}
function deq(actual, expected, message) {
  assertions += 1;
  assert.deepEqual(actual, expected, message);
}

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
    throw new Error(`git-review-source selftest: 未注入依赖 ${spec}（来自 ${file}）`);
  });
  return mod.exports;
}

// ── 内存 React / 最小节点树（与 git-write.selftest 同形）────────────────────
function createElement(type, props, ...children) {
  const normalized = children.flat(Infinity)
    .filter((child) => child !== null && child !== undefined && child !== false && child !== true)
    .map((child) => (
      typeof child === 'object' && child !== null && 'type' in child
        ? child
        : { type: '#text', text: String(child) }
    ));
  return { type, props: props ?? {}, children: normalized };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, out);
    return out;
  }
  out.push(node);
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, out);
  return out;
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  let out = typeof node.text === 'string' ? node.text : '';
  for (const child of node.children ?? []) out += textOf(child);
  return out;
}

/** 展开无 hooks 的函数组件（GitEntryGroup / ui 原语替身），保留被 skip 的探针节点。 */
function expandComponents(node, skip = new Set()) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((child) => expandComponents(child, skip));
  if (typeof node.type === 'function' && !skip.has(node.type)) {
    const rendered = node.type({ ...node.props, children: node.children });
    if (rendered && rendered !== node) return expandComponents(rendered, skip);
  }
  if (Array.isArray(node.children)) {
    node.children = node.children.map((child) => expandComponents(child, skip));
  }
  return node;
}

function sameDeps(a, b) {
  return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length
    && a.every((value, i) => Object.is(value, b[i]));
}

/** 带 useMemo/useCallback 依赖缓存的最小 hooks 替身：单个组件实例独占一套槽。 */
function createHookHarness() {
  const slots = [];
  let cursor = 0;
  let pending = [];
  const effectDeps = [];
  const cleanups = [];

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
    useMemo(fn, deps) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots) || !sameDeps(slots[i]?.deps, deps)) {
        slots[i] = { value: fn(), deps };
      }
      return slots[i].value;
    },
    useCallback(fn, deps) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots) || !sameDeps(slots[i]?.deps, deps)) {
        slots[i] = { value: fn, deps };
      }
      return slots[i].value;
    },
    useEffect(fn, nextDeps) {
      const i = cursor;
      cursor += 1;
      const prev = effectDeps[i];
      const changed = !prev || !Array.isArray(nextDeps)
        || nextDeps.length !== prev.length
        || nextDeps.some((value, j) => !Object.is(value, prev[j]));
      if (changed) {
        effectDeps[i] = nextDeps;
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
      effectDeps.length = 0;
      cleanups.length = 0;
      pending = [];
      cursor = 0;
    },
  };
}

const tick = () => new Promise((done) => setImmediate(done));

// ── 模块装配：真实 GitChangeReviewPane + 真实文案/解析 ───────────────────────
const locale = { value: 'zh' };
const reviewTexts = loadTsModule(resolve(here, 'components', 'git-change-review-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale.value },
});
const diff = loadTsModule(resolve(here, 'git-diff.ts'));
const paneHarness = createHookHarness();
const GitChangeReviewPane = loadTsModule(resolve(here, 'components', 'GitChangeReviewPane.tsx'), {
  react: paneHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../git-diff': diff,
  '../git-hunk-parser': { parseGitDiffHunks: () => ({ hunkByHeaderLine: new Map(), hunks: [] }) },
  './GitHunkActionBar': { GitHunkActionBar: () => null },
  './git-change-review-texts': reviewTexts,
}).default;

const originalBridge = globalThis.electronAPI;

/** 每次返回 { calls, bridge }：calls[i].input 是发往主进程的 diff 请求，resolvePromise 控制响应时序。 */
function installPendingBridge() {
  const calls = [];
  globalThis.electronAPI = {
    getWorkspaceGitDiff: (input) => new Promise((resolvePromise) => {
      calls.push({ input, resolvePromise });
    }),
  };
  return calls;
}

function diffEnvelope(path, marker) {
  return {
    ok: true,
    data: { path, diff: `@@ -1 +1 @@\n-old-${marker}\n+new-${marker}\n` },
  };
}

/** 渲染 + 提交 effect + 再渲染一次，让 effect 里 setState 的结果进入可断言树。 */
function renderReview(props) {
  paneHarness.begin();
  GitChangeReviewPane(props);
  paneHarness.flush();
  paneHarness.begin();
  const tree = GitChangeReviewPane(props);
  paneHarness.flush();
  return tree;
}

function sourceButtons(tree) {
  return {
    worktree: byTestId(tree, 'git-change-review-source-worktree')[0],
    staged: byTestId(tree, 'git-change-review-source-staged')[0],
  };
}

const statusFixture = {
  isGitRepo: true,
  branch: 'main',
  dirtyCount: 3,
  entries: [
    { path: 'src/staged.ts', status: 'M', staged: true },
    { path: 'src/worktree.ts', status: 'M', staged: false },
    { path: 'src/new.ts', status: '?', staged: false },
  ],
};

// ── ① 文案 zh/en 成对 ──────────────────────────────────────────────────────
{
  const zh = {
    label: reviewTexts.tGitDiff('sourceLabel'),
    worktree: reviewTexts.tGitDiff('sourceWorktree'),
    staged: reviewTexts.tGitDiff('sourceStaged'),
  };
  locale.value = 'en';
  const en = {
    label: reviewTexts.tGitDiff('sourceLabel'),
    worktree: reviewTexts.tGitDiff('sourceWorktree'),
    staged: reviewTexts.tGitDiff('sourceStaged'),
  };
  locale.value = 'zh';
  eq(zh.label, '差异来源', 'zh 来源组 aria-label');
  eq(zh.worktree, '工作树', 'zh 工作树按钮');
  eq(zh.staged, '已暂存', 'zh 已暂存按钮');
  eq(en.label, 'Diff source', 'en 来源组 aria-label');
  eq(en.worktree, 'Working tree', 'en 工作树按钮');
  eq(en.staged, 'Staged', 'en 已暂存按钮');
  for (const [key, value] of Object.entries({ ...zh, ...en })) {
    ok(typeof value === 'string' && value.trim().length > 0, `文案 ${key} 非空`);
  }
}

// ── ② 默认 staged 值 + prop 变化 + aria-pressed ─────────────────────────────
{
  paneHarness.reset();
  let calls = installPendingBridge();
  let tree = renderReview({ sessionId: 's1', path: 'src/a.ts' });
  eq(calls.length, 1, '未传 staged 默认发一次请求');
  eq(calls[0].input.sessionId, 's1');
  eq(calls[0].input.path, 'src/a.ts');
  eq(calls[0].input.staged, false, '未传 staged 默认 false（布尔）');
  eq(typeof calls[0].input.staged, 'boolean', 'staged 必须是布尔值');
  eq(sourceButtons(tree).worktree.props['aria-pressed'], true, '默认选中工作树');
  eq(sourceButtons(tree).staged.props['aria-pressed'], false, '默认不选已暂存');
  eq(byTestId(tree, 'git-change-review-staged').length, 0, '工作树不显示已暂存徽标');
  eq(byTestId(tree, 'git-change-review-loading').length, 1, '请求在途显示 loading');
  calls[0].resolvePromise(diffEnvelope('src/a.ts', 'worktree-default'));
  await tick();
  tree = renderReview({ sessionId: 's1', path: 'src/a.ts' });
  eq(calls.length, 1, 'deps 未变不重复请求');
  eq(byTestId(tree, 'git-change-review-body').length, 1, '默认工作树 diff 可展示');
  ok(textOf(tree).includes('worktree-default'), '展示默认工作树内容');

  // 旧调用方只传 staged prop（非受控）时，prop 变化即新默认值并重新取 diff。
  tree = renderReview({ sessionId: 's1', path: 'src/a.ts', staged: true });
  eq(calls.length, 2, 'staged prop 变化必须重新请求');
  eq(calls[1].input.staged, true, 'staged prop=true 时 bridge 收到 true');
  eq(sourceButtons(tree).worktree.props['aria-pressed'], false, 'staged=true 选中已暂存');
  eq(sourceButtons(tree).staged.props['aria-pressed'], true, 'staged=true 已暂存 aria-pressed');
  eq(byTestId(tree, 'git-change-review-staged').length, 1, 'staged=true 保留旧徽标 testid');
  eq(byTestId(tree, 'git-change-review-loading').length, 1, 'prop 变化清旧 envelope 并 loading');
  eq(byTestId(tree, 'git-change-review-body').length, 0, 'prop 变化后旧正文不再展示');
  eq(textOf(tree).includes('worktree-default'), false, 'prop 变化后旧 diff 文本已清空');
  calls[1].resolvePromise(diffEnvelope('src/a.ts', 'staged-prop'));
  await tick();
  tree = renderReview({ sessionId: 's1', path: 'src/a.ts', staged: true });
  ok(textOf(tree).includes('staged-prop'), 'staged prop 的 diff 展示');
}

// ── ③ 非受控切换：本地 state 生效，点切换即重取 diff ─────────────────────────
{
  paneHarness.reset();
  const calls = installPendingBridge();
  const props = { sessionId: 's1', path: 'src/switch.ts' };
  let tree = renderReview(props);
  calls[0].resolvePromise(diffEnvelope('src/switch.ts', 'worktree-switch'));
  await tick();
  tree = renderReview(props);
  ok(textOf(tree).includes('worktree-switch'), '初始工作树 diff 展示');

  sourceButtons(tree).staged.props.onClick();
  tree = renderReview(props);
  eq(calls.length, 2, '非受控点击已暂存立即重新请求');
  eq(calls[1].input.staged, true, '非受控切换后 bridge 收到 staged=true');
  eq(calls[1].input.path, 'src/switch.ts', '切换来源不改变 path');
  eq(sourceButtons(tree).staged.props['aria-pressed'], true, '非受控切换后已暂存按钮选中');
  eq(sourceButtons(tree).worktree.props['aria-pressed'], false, '非受控切换后工作树按钮取消');
  eq(byTestId(tree, 'git-change-review-loading').length, 1, '切换后 loading');
  eq(byTestId(tree, 'git-change-review-body').length, 0, '切换后旧 envelope 清空');
  eq(textOf(tree).includes('worktree-switch'), false, '切换后旧 diff 不再渲染');

  calls[1].resolvePromise(diffEnvelope('src/switch.ts', 'staged-switch'));
  await tick();
  tree = renderReview(props);
  ok(textOf(tree).includes('staged-switch'), '已暂存 diff 展示');
  eq(byTestId(tree, 'git-change-review-loading').length, 0, '响应后 loading 结束');

  sourceButtons(tree).staged.props.onClick();
  tree = renderReview(props);
  eq(calls.length, 2, '点击当前已选来源不重复请求');

  sourceButtons(tree).worktree.props.onClick();
  tree = renderReview(props);
  eq(calls.length, 3, '切回工作树重新请求');
  eq(calls[2].input.staged, false, '切回工作树 bridge 收到 false');
  calls[2].resolvePromise(diffEnvelope('src/switch.ts', 'worktree-back'));
  await tick();
  tree = renderReview(props);
  ok(textOf(tree).includes('worktree-back'), '切回工作树后展示新 diff');
  eq(textOf(tree).includes('staged-switch'), false, '旧来源 diff 被替换');
}

// ── ④ 请求序号竞态：旧来源晚到的响应不得写回 ────────────────────────────────
{
  paneHarness.reset();
  const calls = installPendingBridge();
  const props = { sessionId: 's1', path: 'src/race.ts' };
  let tree = renderReview(props);
  eq(calls.length, 1, '竞态场景首个请求');
  sourceButtons(tree).staged.props.onClick();
  tree = renderReview(props);
  eq(calls.length, 2, '竞态场景第二个请求');
  sourceButtons(tree).worktree.props.onClick();
  tree = renderReview(props);
  eq(calls.length, 3, '竞态场景第三个请求');
  deq(calls.map((c) => c.input.staged), [false, true, false], '三个请求依次携带当前来源');
  eq(calls.every((c) => c.input.path === 'src/race.ts'), true, '竞态期间 path 不变');

  calls[1].resolvePromise(diffEnvelope('src/race.ts', 'stale-staged'));
  await tick();
  tree = renderReview(props);
  eq(byTestId(tree, 'git-change-review-loading').length, 1, '过期已暂存响应不结束 loading');
  eq(byTestId(tree, 'git-change-review-body').length, 0, '过期已暂存响应不写回正文');
  eq(textOf(tree).includes('stale-staged'), false, '过期已暂存内容不出现');

  calls[0].resolvePromise(diffEnvelope('src/race.ts', 'stale-worktree'));
  await tick();
  tree = renderReview(props);
  eq(byTestId(tree, 'git-change-review-loading').length, 1, '更早的工作树响应仍被忽略');
  eq(textOf(tree).includes('stale-worktree'), false, '更早的工作树内容不出现');

  calls[2].resolvePromise(diffEnvelope('src/race.ts', 'fresh-worktree'));
  await tick();
  tree = renderReview(props);
  eq(byTestId(tree, 'git-change-review-loading').length, 0, '当前请求响应结束 loading');
  ok(textOf(tree).includes('fresh-worktree'), '只展示当前序号请求的 diff');
  eq(textOf(tree).includes('stale-'), false, '任何过期响应都不得覆盖当前正文');
  eq(calls.length, 3, '过期响应不触发新请求');
}

// ── ⑤ 受控路径：只回调 onStagedChange，父级更新 staged 才重新取 diff ─────────
{
  paneHarness.reset();
  const calls = installPendingBridge();
  const changes = [];
  const base = {
    sessionId: 's1',
    path: 'src/controlled.ts',
    staged: false,
    onStagedChange: (value) => { changes.push(value); },
  };
  let tree = renderReview(base);
  eq(calls.length, 1, '受控初始请求一次');
  eq(calls[0].input.staged, false, '受控初始 staged=false');

  sourceButtons(tree).staged.props.onClick();
  tree = renderReview(base);
  deq(changes, [true], '受控点击只回调 onStagedChange(true)');
  eq(calls.length, 1, '父级未更新 staged prop 前不得自行重新请求');
  eq(sourceButtons(tree).staged.props['aria-pressed'], false, '父级未更新前选中态仍由 prop 决定');
  eq(sourceButtons(tree).worktree.props['aria-pressed'], true, '父级未更新前工作树仍选中');

  tree = renderReview({ ...base, staged: true });
  eq(calls.length, 2, '父级更新 staged prop 后重新请求');
  eq(calls[1].input.staged, true, '受控父级更新后 bridge 收到 true');
  eq(sourceButtons(tree).staged.props['aria-pressed'], true, '受控父级更新后已暂存选中');
  deq(changes, [true], '父级更新 prop 不额外触发回调');
  calls[1].resolvePromise(diffEnvelope('src/controlled.ts', 'controlled-staged'));
  await tick();
  tree = renderReview({ ...base, staged: true });
  ok(textOf(tree).includes('controlled-staged'), '受控已暂存 diff 展示');

  sourceButtons(tree).worktree.props.onClick();
  tree = renderReview({ ...base, staged: true });
  deq(changes, [true, false], '受控点击工作树回调 false');
  eq(calls.length, 2, '受控回调未更新 prop 前仍不请求');
  tree = renderReview(base);
  eq(calls.length, 3, '父级把 staged 改回 false 后重新请求');
  eq(calls[2].input.staged, false, '受控切回工作树 bridge 收到 false');
  sourceButtons(tree).worktree.props.onClick();
  tree = renderReview(base);
  deq(changes, [true, false], '点击当前来源不触发 onStagedChange');
  eq(calls.length, 3, '点击当前来源不重新请求');
}

// ── ⑥ GitStatusPane：第二参传 entry.staged，旧单参调用方兼容 ─────────────────
{
  const statusHarness = createHookHarness();
  const GitStatusPane = loadTsModule(resolve(here, 'components', 'GitStatusPane.tsx'), {
    react: statusHarness.react,
    'lucide-react': createLucideStub(createElement),
    '../../ui': createUiStub(createElement),
    '../git-write-texts': { tGitWrite: (key) => key },
    '../git-status-texts': { tGitStatus: (key) => key },
    './GitWriteDialog': { __esModule: true, default: function GitWriteDialogStub() { return null; } },
    './GitWorktreePanel': { GitWorktreePanel: () => null },
    '../api': { revealWorkspacePath: async () => ({ ok: true }) },
    './git-review-context-menu': loadTsModule(resolve(here, 'components', 'git-review-context-menu.tsx'), {
      react: statusHarness.react,
      'lucide-react': createLucideStub(createElement),
      '../../ui': createUiStub(createElement),
    }),
  }).GitStatusPane;

  function renderStatus(props) {
    statusHarness.begin();
    const tree = GitStatusPane(props);
    const expanded = expandComponents(tree);
    statusHarness.flush();
    return expanded;
  }

  statusHarness.reset();
  const previewCalls = [];
  const tree = renderStatus({
    status: statusFixture,
    onPreviewFile: (path, staged) => previewCalls.push([path, staged]),
  });
  const entries = byTestId(tree, 'git-status-entry');
  eq(entries.length, 3, '三条 Git 状态项');
  const entryByPath = new Map(entries.map((node) => [node.props['data-path'], node]));
  entryByPath.get('src/staged.ts').props.onClick();
  entryByPath.get('src/worktree.ts').props.onClick();
  entryByPath.get('src/new.ts').props.onClick();
  deq(previewCalls, [
    ['src/staged.ts', true],
    ['src/worktree.ts', false],
    ['src/new.ts', false],
  ], 'onPreviewFile 第二参逐项传 entry.staged');

  statusHarness.reset();
  const oldCalls = [];
  const oldTree = renderStatus({
    status: statusFixture,
    onPreviewFile: (path) => oldCalls.push(path),
  });
  byTestId(oldTree, 'git-status-entry')[0].props.onClick();
  deq(oldCalls, ['src/staged.ts'], '旧调用方只接收 path 仍工作');
}

// ── ⑦ FilesGitPanel：entry.staged 记入 gitReviewStaged 并传给审阅面板 ────────
{
  const filesHarness = createHookHarness();
  function GitStatusPaneProbe() { return null; }
  function GitChangeReviewPaneProbe() { return null; }
  const apiStub = { getWorkspaceGitStatus: async () => statusFixture };
  const inspectorFiles = loadTsModule(resolve(here, 'components', 'InspectorFilesContent.tsx'), {
    react: filesHarness.react,
    'lucide-react': createLucideStub(createElement),
    '../../ui': createUiStub(createElement),
    '../view-model': {
      changedPathsOf: () => [],
      completionCountsOf: () => ({ changedFiles: 0, artifacts: 0 }),
      hasChange: () => false,
    },
    '../types': {},
    '../api': apiStub,
    '../texts': { lt: (key) => key },
    '../texts-result': { tResult: (key) => key },
    '../texts-context': { tCtx: (key) => key, ctxNumber: String, ctxCost: String },
    '../texts-revert': { tRevert: (key) => key },
    '../refresh-on-focus': {
      createRefreshGate: () => ({}),
      finishRefresh: () => {},
      isRefreshableSubview: () => true,
      markRefresh: () => {},
      REFRESH_ON_FOCUS_MIN_GAP_MS: 100,
      REFRESH_VISIBLE_POLL_INTERVAL_MS: 30_000,
      tryBeginRefresh: () => true,
    },
    './GitChangeReviewPane': { __esModule: true, default: GitChangeReviewPaneProbe },
    './BinaryPreviewPane': { BinaryPreviewPane: () => null, isBinaryPreviewablePath: () => false },
    './CodePreviewPane': { CodePreviewPane: () => null },
    './DiffPreviewPane': { DiffPreviewPane: () => null },
    './GitStatusPane': { GitStatusPane: GitStatusPaneProbe },
    './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
  });

  const previewCalls = [];
  const sessionProps = {
    activeSession: { id: 'sess-1', workspaceRoot: '/workspace', steps: [] },
    workspaceFiles: [],
    selectedPaths: [],
    filesError: null,
    filesLoading: false,
    filePreview: null,
    previewError: null,
    onToggleFile: () => {},
    onPreviewFile: (path) => previewCalls.push(path),
    onRefreshFiles: () => {},
    onReveal: () => {},
    revealReady: false,
    fileFilter: 'all',
    onFileFilterChange: () => {},
    exportFeedback: null,
    revealFeedback: null,
    onExportMarkdown: () => {},
    injectedFiles: 0,
    injectedChars: 0,
  };
  function renderFiles() {
    // R28 集成：共享 runner 里前序 selftest 可能留下不完整的 window/document 桩；
    // InspectorFilesContent 的可见轮询 effect 只在二者均存在时启用。这里按独立运行
    // 时的环境（无 window/document）渲染，避免继承别人的半截桩。
    const savedWindow = globalThis.window;
    const savedDocument = globalThis.document;
    delete globalThis.window;
    delete globalThis.document;
    try {
      filesHarness.begin();
      const tree = expandComponents(
        inspectorFiles.FilesContent(sessionProps),
        new Set([GitStatusPaneProbe, GitChangeReviewPaneProbe]),
      );
      filesHarness.flush();
      return tree;
    } finally {
      if (savedWindow !== undefined) globalThis.window = savedWindow;
      if (savedDocument !== undefined) globalThis.document = savedDocument;
    }
  }
  const findPane = (tree) => walk(tree).find((node) => node.type === GitStatusPaneProbe);
  const findReview = (tree) => walk(tree).find((node) => node.type === GitChangeReviewPaneProbe);

  filesHarness.reset();
  let tree = renderFiles();
  await tick();
  tree = renderFiles();
  byTestId(tree, 'inspector-files-view-git')[0].props.onClick();
  tree = renderFiles();
  await tick();
  tree = renderFiles();
  let pane = findPane(tree);
  ok(pane, 'Git 子视图渲染 GitStatusPane');
  eq(pane.props.status?.entries?.length, 3, 'GitStatusPane 收到状态条目');
  eq(typeof pane.props.onPreviewFile, 'function', 'GitStatusPane 收到 onPreviewFile');
  eq(findReview(tree), undefined, '未点状态项时不渲染审阅面板');

  pane.props.onPreviewFile('src/staged.ts', true);
  tree = renderFiles();
  let review = findReview(tree);
  ok(review, '点击状态项后渲染 GitChangeReviewPane');
  eq(review.props.path, 'src/staged.ts', '审阅面板收到路径');
  eq(review.props.staged, true, '点击 staged 条目：gitReviewStaged=true 传给审阅面板');
  eq(typeof review.props.onStagedChange, 'function', '受控：传 onStagedChange');
  eq(review.props.sessionId, 'sess-1', '审阅面板收到会话 id');
  eq(typeof review.props.onClose, 'function', '审阅面板收到 onClose');
  deq(previewCalls, ['src/staged.ts'], '原 onPreviewFile 仍只收到 path');

  review.props.onStagedChange(false);
  tree = renderFiles();
  review = findReview(tree);
  eq(review.props.staged, false, '受控来源切换：父级把 staged 更新为 false');
  eq(review.props.path, 'src/staged.ts', '来源切换不改变 path');

  // 用户切到工作树后，再点另一条已暂存状态项：必须重置为该条目的 staged=true。
  pane = findPane(tree);
  pane.props.onPreviewFile('src/other-staged.ts', true);
  tree = renderFiles();
  review = findReview(tree);
  eq(review.props.path, 'src/other-staged.ts', '切换文件更新 path');
  eq(review.props.staged, true, '切换文件重置为该条目的 entry.staged=true');

  // 再点未暂存条目：staged 必须重置为 false。
  pane = findPane(tree);
  pane.props.onPreviewFile('src/worktree.ts', false);
  tree = renderFiles();
  review = findReview(tree);
  eq(review.props.path, 'src/worktree.ts', '切换未暂存文件更新 path');
  eq(review.props.staged, false, '切换文件重置为该条目的 entry.staged=false');

  // 同一 path 从工作树切到已暂存条目：仍按 entry.staged 重置为 true。
  pane = findPane(tree);
  pane.props.onPreviewFile('src/worktree.ts', true);
  tree = renderFiles();
  review = findReview(tree);
  eq(review.props.staged, true, '同一 path 的已暂存条目仍重置 staged=true');

  review.props.onClose();
  tree = renderFiles();
  eq(findReview(tree), undefined, 'onClose 关闭审阅面板');
  eq(findPane(tree).props.status?.entries?.length, 3, '关闭后状态列表仍在');

  // 关闭后再点未暂存条目：重新打开，staged 仍取该条目的值。
  findPane(tree).props.onPreviewFile('src/new.ts', false);
  tree = renderFiles();
  review = findReview(tree);
  eq(review.props.path, 'src/new.ts', '关闭后重新打开审阅面板');
  eq(review.props.staged, false, '关闭后按新条目 entry.staged 重置');
}

// ── ⑧ 无障碍语义：加载 role=status + aria-busy；错误 role=alert；恢复后不残留 ──
{
  const byRole = (tree, role) => walk(tree).filter((node) => node.props?.role === role);
  const busyNodes = (tree) => walk(tree).filter((node) => node.props?.['aria-busy'] !== undefined);
  paneHarness.reset();
  const calls = installPendingBridge();
  const props = { sessionId: 's1', path: 'src/a11y.ts' };
  let tree = renderReview(props);

  let loading = byTestId(tree, 'git-change-review-loading');
  eq(loading.length, 1, '加载态容器存在且 testid 保留');
  eq(loading[0].props.role, 'status', '加载容器 role=status');
  eq(loading[0].props['aria-busy'], 'true', '加载容器 aria-busy=true');
  eq(byRole(tree, 'alert').length, 0, '加载态不出现 alert');
  eq(byRole(tree, 'status').length, 1, '加载态只有一个 status 播报节点');
  ok(textOf(loading[0]).includes(reviewTexts.tGitDiff('loading')), 'status 节点含加载文案');

  calls[0].resolvePromise({ ok: false, error: 'denied' });
  await tick();
  tree = renderReview(props);
  const alerts = byRole(tree, 'alert');
  eq(alerts.length, 1, '错误态有且仅有一个 role=alert');
  eq(alerts[0].props['data-testid'], 'git-change-review-error', '错误容器保留既有 testid');
  ok(textOf(alerts[0]).includes('denied'), 'alert 文本含可读错误');
  eq(byTestId(tree, 'git-change-review-loading').length, 0, '错误态不再保留 loading 容器');
  eq(byRole(tree, 'status').length, 0, '错误态不残留 status');
  eq(busyNodes(tree).length, 0, '错误态不残留 aria-busy');

  // 错误后刷新：旧 alert 立刻移除、进入新的 status；成功后两类播报节点全部消失。
  byTestId(tree, 'git-change-review-refresh')[0].props.onClick();
  tree = renderReview(props);
  eq(calls.length, 2, '错误后刷新重新请求');
  eq(byRole(tree, 'alert').length, 0, '重试 loading 时旧 alert 已移除');
  eq(byRole(tree, 'status').length, 1, '重试 loading 只有一个 status 节点');
  eq(byRole(tree, 'status')[0].props['aria-busy'], 'true', '重试加载仍 aria-busy=true');
  calls[1].resolvePromise(diffEnvelope('src/a11y.ts', 'recovered'));
  await tick();
  tree = renderReview(props);
  ok(textOf(tree).includes('recovered'), '成功后展示 diff 正文');
  eq(byTestId(tree, 'git-change-review-body').length, 1, '成功后保留既有正文 testid');
  eq(byRole(tree, 'status').length, 0, '成功后不残留 status 旧播报');
  eq(byRole(tree, 'alert').length, 0, '成功后不残留 alert 旧播报');
  eq(busyNodes(tree).length, 0, '成功后不残留 aria-busy');
}

if (originalBridge === undefined) delete globalThis.electronAPI;
else globalThis.electronAPI = originalBridge;

console.log(`git-review-source selftest: 8 组 / ${assertions} 断言通过`);
