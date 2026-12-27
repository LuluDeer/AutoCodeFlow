/**
 * R29 Git 状态面板读侧 i18n / 错误态自检（纯 Node + 内存 React 替身）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/git-status-i18n.selftest.mjs
 * 覆盖：
 *  ① git-status-texts：zh/en 键集合、占位符、locale 切换、与 git-write-texts 无撞键；
 *  ② GitStatusPane 旧行为：null/真非仓库空态、loading、状态徽章、分组与干净态；
 *  ③ GitStatusPane 错误态：role=alert 可读错误、不误报非仓库、重试按钮、错误优先与兜底；
 *  ④ InspectorFilesContent 接线：rejection → error prop → 重试成功清错误；桥缺失保持旧空态；
 *  ⑤ 源码锚点：读侧无中文硬编码（注释除外）、无原生色板 class、文案键引用存在。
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
    throw new Error(`git-status-i18n selftest: 未注入依赖 ${spec}（来自 ${file}）`);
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

const PALETTE_CLASS_RE = /\b(?:amber|emerald|rose|sky|red|green|blue|yellow|orange|purple|pink|indigo|teal|cyan|lime|fuchsia|violet|slate|gray|zinc|neutral|stone)-\d{2,3}\b/;
const CJK_RE = /[\u4e00-\u9fff]/;

// ── ① 文案：zh/en 成对、占位符一致、可切 locale、与写侧表无撞键 ──────────────
const locale = { value: 'zh' };
const statusTexts = loadTsModule(resolve(here, 'git-status-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale.value },
});
const writeTexts = loadTsModule(resolve(here, 'git-write-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale.value },
});
{
  const zhKeys = Object.keys(statusTexts.ZH).sort();
  const enKeys = Object.keys(statusTexts.EN).sort();
  deq(enKeys, zhKeys, 'git-status-texts：zh/en 键集合必须完全一致');
  ok(zhKeys.length >= 20, '覆盖状态徽章 / 分组 / 空态 / 错误态 / 重试等文案');
  const placeholders = (value) => [...String(value).matchAll(/\{(\d+)\}/g)]
    .map((m) => m[1]).sort().join(',');
  for (const key of zhKeys) {
    ok(String(statusTexts.ZH[key]).trim().length > 0, `${key} zh 非空`);
    ok(String(statusTexts.EN[key]).trim().length > 0, `${key} en 非空`);
    eq(placeholders(statusTexts.EN[key]), placeholders(statusTexts.ZH[key]), `${key} 占位符成对`);
    ok(CJK_RE.test(String(statusTexts.ZH[key])), `${key} zh 为中文文案`);
  }
  const writeKeys = new Set([...Object.keys(writeTexts.ZH), ...Object.keys(writeTexts.EN)]);
  const collisions = zhKeys.filter((key) => writeKeys.has(key));
  deq(collisions, [], 'git-status-texts 与 git-write-texts 不得撞键（check:i18n 全局唯一）');

  eq(statusTexts.tGitStatus('statusModified'), '已修改');
  eq(statusTexts.tGitStatus('statusAdded'), '新增');
  eq(statusTexts.tGitStatus('statusDeleted'), '已删除');
  eq(statusTexts.tGitStatus('statusUntracked'), '未跟踪');
  eq(statusTexts.tGitStatus('aheadTitle', 2), '领先上游 2 个提交');
  eq(statusTexts.tGitStatus('dirtyCountLabel', 3), '3 项变更');
  eq(statusTexts.tGitStatus('retryButton'), '重试');

  locale.value = 'en';
  eq(statusTexts.tGitStatus('statusModified'), 'Modified');
  eq(statusTexts.tGitStatus('statusUntracked'), 'Untracked');
  eq(statusTexts.tGitStatus('aheadTitle', 2), '2 commit(s) ahead of upstream');
  eq(statusTexts.tGitStatus('dirtyCountLabel', 3), '3 change(s)');
  eq(statusTexts.tGitStatus('retryButton'), 'Retry');
  ok(/not a Git repository/i.test(statusTexts.tGitStatus('nonRepoTitle')), '英文非仓库标题可读');
  ok(/Failed to load Git status/i.test(statusTexts.tGitStatus('loadErrorTitle')), '英文错误标题可读');
  locale.value = 'zh';
}

// ── GitStatusPane 模块装配（真实文案表 + 真实组件）───────────────────────────
const paneHarness = createHookHarness();
function GitWriteDialogMarker() { return null; }
const contextMenuModule = loadTsModule(resolve(here, 'components', 'git-review-context-menu.tsx'), {
  react: paneHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
});
const revealCalls = [];
let revealResult = { ok: true };
const paneModule = loadTsModule(resolve(here, 'components', 'GitStatusPane.tsx'), {
  react: paneHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../git-write-texts': writeTexts,
  '../git-status-texts': statusTexts,
  './GitWriteDialog': { __esModule: true, default: GitWriteDialogMarker },
    './GitWorktreePanel': { GitWorktreePanel: () => null },
  '../api': {
    revealWorkspacePath: async (input) => {
      revealCalls.push(input);
      return revealResult;
    },
  },
  './git-review-context-menu': contextMenuModule,
});
const GitStatusPane = paneModule.GitStatusPane;

function renderPane(props) {
  paneHarness.begin();
  const tree = expandComponents(GitStatusPane(props), new Set([GitWriteDialogMarker]));
  paneHarness.flush();
  return tree;
}

const statusFixture = {
  isGitRepo: true,
  branch: 'develop',
  branches: ['develop', 'main'],
  remotes: ['origin'],
  upstream: 'origin/main',
  dirtyCount: 6,
  ahead: 2,
  behind: 1,
  entries: [
    { path: 'src/a.ts', status: 'M', staged: true },
    { path: 'src/b.ts', status: 'A', staged: false },
    { path: 'src/c.ts', status: 'D', staged: false },
    { path: 'src/d.ts', status: 'R', staged: true },
    { path: 'src/e.ts', status: 'C', staged: false },
    { path: 'src/f.ts', status: '?', staged: false },
  ],
};

// ── ② GitStatusPane 旧行为 + 读侧 i18n + 语义 token ─────────────────────────
{
  paneHarness.reset();
  const empty = renderPane({ status: null });
  eq(byTestId(empty, 'git-status-non-repo').length, 1, 'null 且无 error 保持旧非仓库空态');
  eq(byTestId(empty, 'git-status-error').length, 0, '无 error 不渲染错误态');
  ok(textOf(empty).includes('当前工作区不是 Git 仓库'), '非仓库标题走 zh 文案');
  ok(textOf(empty).includes('仅在本地 Git 仓库中展示分支与文件变更（只读）'), '非仓库说明走 zh 文案');

  paneHarness.reset();
  const notRepo = renderPane({ status: { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] } });
  eq(byTestId(notRepo, 'git-status-non-repo').length, 1, 'isGitRepo=false 仍走旧空态');
  eq(byTestId(notRepo, 'git-status-error').length, 0, '真非仓库不显示错误态');

  paneHarness.reset();
  const loading = renderPane({ status: null, loading: true });
  eq(byTestId(loading, 'git-status-loading').length, 1, 'loading 且无 status 显示加载态');
  eq(byTestId(loading, 'git-status-non-repo').length, 0, '加载中不误显示非仓库');
  ok(textOf(loading).includes('正在读取 Git 状态…'), '加载文案走 i18n');
}

{
  paneHarness.reset();
  const tree = renderPane({ status: statusFixture, onRefresh: () => {} });
  eq(byTestId(tree, 'git-status-pane').length, 1, '正常状态渲染主面板');
  eq(byTestId(tree, 'git-status-entry').length, 6, '六类状态条目全部渲染');
  eq(byTestId(tree, 'git-status-staged-group').length, 1, '已暂存分组存在');
  eq(byTestId(tree, 'git-status-unstaged-group').length, 1, '未暂存分组存在');
  ok(textOf(byTestId(tree, 'git-status-staged-group')[0]).includes('已暂存'), '已暂存分组标题 i18n');
  ok(textOf(byTestId(tree, 'git-status-unstaged-group')[0]).includes('未暂存变更'), '未暂存分组标题 i18n');

  const entries = byTestId(tree, 'git-status-entry');
  const titleOfPath = (path) => entries.find((node) => node.props['data-path'] === path).props.title;
  eq(titleOfPath('src/a.ts'), '已修改 · src/a.ts', 'M 徽章标签');
  eq(titleOfPath('src/b.ts'), '新增 · src/b.ts', 'A 徽章标签');
  eq(titleOfPath('src/c.ts'), '已删除 · src/c.ts', 'D 徽章标签');
  eq(titleOfPath('src/d.ts'), '重命名 · src/d.ts', 'R 徽章标签');
  eq(titleOfPath('src/e.ts'), '复制 · src/e.ts', 'C 徽章标签');
  eq(titleOfPath('src/f.ts'), '未跟踪 · src/f.ts', '? 徽章标签');

  for (const entry of entries) {
    const badge = entry.children[0];
    eq(badge.props['aria-label'], entry.props.title.split(' · ')[0], '徽章 aria-label 与标签一致');
    const cls = String(badge.props.className);
    ok(!PALETTE_CLASS_RE.test(cls), `状态徽章不使用原生色板 class：${cls}`);
    ok(/bg-(?:info-soft|subtle)/.test(cls), `状态徽章使用语义 token：${cls}`);
  }
  for (const node of walk(tree)) {
    if (typeof node.props?.className === 'string') {
      ok(!PALETTE_CLASS_RE.test(node.props.className), `面板不使用原生色板 class：${node.props.className}`);
    }
  }

  eq(textOf(byTestId(tree, 'git-status-dirty-count')[0]), '6 项变更', 'dirty count 文案 i18n');
  ok(walk(tree).some((node) => node.props?.title === '领先上游 2 个提交'), 'ahead title i18n');
  ok(walk(tree).some((node) => node.props?.title === '落后上游 1 个提交'), 'behind title i18n');
  const refresh = byTestId(tree, 'git-status-refresh')[0];
  eq(refresh.props['aria-label'], '刷新 Git 状态', '刷新按钮 aria-label i18n');
  eq(refresh.props.title, '刷新 Git 状态', '刷新按钮 title i18n');

  paneHarness.reset();
  const clean = renderPane({
    status: { ...statusFixture, dirtyCount: 0, ahead: 0, behind: 0, entries: [] },
  });
  eq(byTestId(clean, 'git-status-clean').length, 1, '无变更显示干净态');
  ok(textOf(clean).includes('工作区干净'), '干净态标题 i18n');
  ok(textOf(clean).includes('当前分支暂无未提交的文件变更'), '干净态说明 i18n');
  eq(textOf(byTestId(clean, 'git-status-dirty-count')[0]), '干净', '干净徽章 i18n');
}

{
  locale.value = 'en';
  paneHarness.reset();
  const tree = renderPane({ status: statusFixture, onRefresh: () => {} });
  const entries = byTestId(tree, 'git-status-entry');
  ok(entries.some((node) => node.props.title === 'Modified · src/a.ts'), 'en M 标签');
  ok(entries.some((node) => node.props.title === 'Added · src/b.ts'), 'en A 标签');
  ok(entries.some((node) => node.props.title === 'Deleted · src/c.ts'), 'en D 标签');
  ok(entries.some((node) => node.props.title === 'Renamed · src/d.ts'), 'en R 标签');
  ok(entries.some((node) => node.props.title === 'Copied · src/e.ts'), 'en C 标签');
  ok(entries.some((node) => node.props.title === 'Untracked · src/f.ts'), 'en ? 标签');
  eq(textOf(byTestId(tree, 'git-status-dirty-count')[0]), '6 change(s)', 'en dirty count');
  ok(textOf(tree).includes('Staged'), 'en 已暂存分组');
  ok(textOf(tree).includes('Unstaged changes'), 'en 未暂存分组');
  eq(byTestId(tree, 'git-status-refresh')[0].props['aria-label'], 'Refresh Git status', 'en 刷新 aria');
  ok(walk(tree).some((node) => node.props?.title === '2 commit(s) ahead of upstream'), 'en ahead title');
  ok(walk(tree).some((node) => node.props?.title === '1 commit(s) behind upstream'), 'en behind title');

  paneHarness.reset();
  ok(textOf(renderPane({ status: null })).includes('This workspace is not a Git repository'), 'en 非仓库标题');
  paneHarness.reset();
  ok(textOf(renderPane({ status: null, loading: true })).includes('Loading Git status…'), 'en 加载文案');
  paneHarness.reset();
  const enClean = renderPane({ status: { ...statusFixture, dirtyCount: 0, entries: [] } });
  ok(textOf(enClean).includes('Working tree is clean'), 'en 干净态');
  eq(textOf(byTestId(enClean, 'git-status-dirty-count')[0]), 'Clean', 'en 干净徽章');
  locale.value = 'zh';
}

// ── ③ GitStatusPane 错误态：可读错误 + 重试 + 不误报非仓库 ────────────────────
{
  paneHarness.reset();
  let retries = 0;
  const tree = renderPane({
    status: null,
    error: new Error('读取 Git 状态失败：EACCES'),
    onRetry: () => { retries += 1; },
  });
  eq(byTestId(tree, 'git-status-error').length, 1, 'error 渲染错误态');
  eq(byTestId(tree, 'git-status-non-repo').length, 0, '请求失败不得显示非仓库空态');
  eq(byTestId(tree, 'git-status-pane').length, 0, '错误态不显示主面板');
  const alerts = walk(tree).filter((node) => node.props?.role === 'alert');
  eq(alerts.length, 1, '错误态有且仅有一个 role=alert');
  const alertText = textOf(alerts[0]);
  ok(alertText.includes('读取 Git 状态失败'), '可读错误标题');
  ok(alertText.includes('读取 Git 状态失败：EACCES'), '错误 message 原样可读');
  ok(!alertText.includes('不是 Git 仓库'), '错误态不误报非仓库');
  const retry = byTestId(tree, 'git-status-retry')[0];
  ok(retry, '错误态有重试按钮');
  eq(textOf(retry), '重试', '重试按钮文案 i18n');
  eq(retry.props.disabled, false, '有 onRetry 时重试按钮可用');
  retry.props.onClick();
  eq(retries, 1, '点击重试调用 onRetry');
}

{
  paneHarness.reset();
  const noHandler = renderPane({ status: null, error: '网络中断' });
  eq(byTestId(noHandler, 'git-status-retry')[0].props.disabled, true, '无 onRetry 时重试按钮禁用');
  ok(textOf(byTestId(noHandler, 'git-status-error-alert')[0]).includes('网络中断'), '字符串错误可读');

  paneHarness.reset();
  const overStatus = renderPane({ status: statusFixture, loading: true, error: '刷新失败' });
  eq(byTestId(overStatus, 'git-status-error').length, 1, 'error 优先于旧 status 与 loading');
  eq(byTestId(overStatus, 'git-status-pane').length, 0, 'error 态不展示旧数据');
  eq(byTestId(overStatus, 'git-status-loading').length, 0, 'error 态不显示 loading');
  eq(byTestId(overStatus, 'git-status-non-repo').length, 0, 'error 态不显示非仓库');
  ok(textOf(byTestId(overStatus, 'git-status-error-alert')[0]).includes('刷新失败'), '错误消息来自 error');

  paneHarness.reset();
  const fallback = renderPane({ status: null, error: {} });
  ok(textOf(byTestId(fallback, 'git-status-error-alert')[0]).includes('未知错误，请重试'), '空错误回退本地化兜底');

  paneHarness.reset();
  const envelope = renderPane({ status: null, error: { error: 'envelope 失败' } });
  ok(textOf(byTestId(envelope, 'git-status-error-alert')[0]).includes('envelope 失败'), 'envelope.error 可读');

  eq(paneModule.formatGitStatusError(new Error(' boom ')), 'boom');
  eq(paneModule.formatGitStatusError(' plain '), 'plain');
  eq(paneModule.formatGitStatusError({ message: ' object msg ' }), 'object msg');
  eq(paneModule.formatGitStatusError(null), '未知错误，请重试');

  locale.value = 'en';
  paneHarness.reset();
  const enError = renderPane({ status: null, error: 'boom' });
  const enAlert = textOf(walk(enError).find((node) => node.props?.role === 'alert'));
  ok(enAlert.includes('Failed to load Git status'), 'en 错误标题');
  ok(enAlert.includes('boom'), 'en 错误 message 保留');
  eq(textOf(byTestId(enError, 'git-status-retry')[0]), 'Retry', 'en 重试按钮');
  paneHarness.reset();
  ok(textOf(byTestId(renderPane({ status: null, error: {} }), 'git-status-error-alert')[0])
    .includes('Unknown error, please try again'), 'en 兜底文案');
  locale.value = 'zh';
}

// ── ④ InspectorFilesContent 接线：rejection → error → 重试成功清错误；桥缺失兼容 ──
{
  const wiringHarness = createHookHarness();
  function GitStatusPaneProbe() { return null; }
  const requests = [];
  const apiStub = {
    getWorkspaceGitStatus: () => new Promise((resolvePromise, rejectPromise) => {
      requests.push({ resolve: resolvePromise, reject: rejectPromise });
    }),
    gitWrite: async () => ({}),
  };
  function loadInspectorFiles(api) {
    return loadTsModule(resolve(here, 'components', 'InspectorFilesContent.tsx'), {
      react: wiringHarness.react,
      'lucide-react': createLucideStub(createElement),
      '../../ui': createUiStub(createElement),
      '../view-model': {
        changedPathsOf: () => [],
        completionCountsOf: () => ({ changedFiles: 0, artifacts: 0 }),
        hasChange: () => false,
      },
      '../types': {},
      '../api': api,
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
      './GitChangeReviewPane': { __esModule: true, default: () => null },
      './BinaryPreviewPane': { BinaryPreviewPane: () => null, isBinaryPreviewablePath: () => false },
      './CodePreviewPane': { CodePreviewPane: () => null },
      './DiffPreviewPane': { DiffPreviewPane: () => null },
      './GitStatusPane': { GitStatusPane: GitStatusPaneProbe },
      './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
    });
  }
  let inspectorFiles = loadInspectorFiles(apiStub);
  const sessionProps = {
    activeSession: { id: 'sess-1', workspaceRoot: '/workspace', steps: [] },
    workspaceFiles: [],
    selectedPaths: [],
    filesError: null,
    filesLoading: false,
    filePreview: null,
    previewError: null,
    onToggleFile: () => {},
    onPreviewFile: () => {},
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
    // R29 集成：共享 runner 里前序 selftest 可能留下不完整的 window/document 桩；
    // 按独立运行环境（无 window/document）渲染，避免 InspectorFilesContent 的轮询 effect 抛错。
    const savedWindow = globalThis.window;
    const savedDocument = globalThis.document;
    delete globalThis.window;
    delete globalThis.document;
    try {
      wiringHarness.begin();
      const tree = expandComponents(inspectorFiles.FilesContent(sessionProps), new Set([GitStatusPaneProbe]));
      wiringHarness.flush();
      return tree;
    } finally {
      if (savedWindow !== undefined) globalThis.window = savedWindow;
      if (savedDocument !== undefined) globalThis.document = savedDocument;
    }
  }
  const findPane = (tree) => walk(tree).find((node) => node.type === GitStatusPaneProbe);

  wiringHarness.reset();
  let tree = renderFiles();
  eq(requests.length, 1, '首屏 tree 子视图也发起 Git 状态读取');
  byTestId(tree, 'inspector-files-view-git')[0].props.onClick();
  tree = renderFiles();
  eq(requests.length, 2, '切到 git 子视图发起当前请求');
  let pane = findPane(tree);
  ok(pane, 'git 子视图渲染 GitStatusPane');
  eq(pane.props.error, null, '请求中无错误');
  eq(pane.props.loading, true, '请求中 loading=true');
  eq(typeof pane.props.onRetry, 'function', '传 onRetry 接线');

  requests[1].reject(new Error('IPC 超时：无法读取 Git 状态'));
  await tick();
  tree = renderFiles();
  pane = findPane(tree);
  eq(pane.props.error instanceof Error, true, 'rejection 进入 error 状态');
  eq(pane.props.error.message, 'IPC 超时：无法读取 Git 状态', 'error 保留可读 message');
  eq(pane.props.status, null, '失败后不伪造 status');
  eq(pane.props.loading, false, '失败后 loading 归零');

  // 用探针收到的真实 props 渲染 GitStatusPane：错误态不得误报非仓库
  paneHarness.reset();
  let rendered = renderPane({
    status: pane.props.status,
    error: pane.props.error,
    onRetry: pane.props.onRetry,
  });
  eq(byTestId(rendered, 'git-status-error').length, 1, '失败接线后 GitStatusPane 渲染错误态');
  eq(byTestId(rendered, 'git-status-non-repo').length, 0, '失败接线后不误报非仓库');
  ok(textOf(walk(rendered).find((node) => node.props?.role === 'alert'))
    .includes('IPC 超时：无法读取 Git 状态'), '失败接线后错误可读');

  // 点击错误态重试 → loadGitStatus → 新请求 → 成功后清错误
  const retryButton = byTestId(rendered, 'git-status-retry')[0];
  retryButton.props.onClick();
  eq(requests.length, 3, '重试按钮触发新的状态请求');
  tree = renderFiles();
  pane = findPane(tree);
  eq(pane.props.loading, true, '重试中 loading=true');
  eq(pane.props.error, null, '重试开始时清旧错误');
  requests[2].resolve(statusFixture);
  await tick();
  tree = renderFiles();
  pane = findPane(tree);
  eq(pane.props.error, null, '重试成功清错误');
  eq(pane.props.status?.isGitRepo, true, '重试成功写回状态');
  eq(pane.props.status?.entries?.length, 6, '重试成功写回全部条目');
  eq(pane.props.loading, false, '重试成功 loading=false');

  // 过期请求（首屏 tree 那次）迟到不得覆盖成功状态
  requests[0].resolve({ isGitRepo: false, branch: '', dirtyCount: 0, entries: [] });
  await tick();
  tree = renderFiles();
  pane = findPane(tree);
  eq(pane.props.status?.isGitRepo, true, '过期响应不覆盖成功状态');
  eq(pane.props.error, null, '过期响应不写回错误');

  // 桥缺失：保持旧空态（status=isGitRepo:false，无 error），不误显示错误
  inspectorFiles = loadInspectorFiles({ gitWrite: async () => ({}) });
  wiringHarness.reset();
  tree = renderFiles();
  byTestId(tree, 'inspector-files-view-git')[0].props.onClick();
  tree = renderFiles();
  pane = findPane(tree);
  ok(pane, '桥缺失仍渲染 GitStatusPane');
  eq(pane.props.status?.isGitRepo, false, '桥缺失保持旧空态');
  eq(pane.props.error, null, '桥缺失不进入错误态');
  eq(pane.props.loading, false, '桥缺失不残留 loading');
  eq(requests.length, 3, '桥缺失不发起新请求');

  paneHarness.reset();
  const noBridgeRendered = renderPane({
    status: pane.props.status,
    error: pane.props.error,
    onRetry: pane.props.onRetry,
  });
  eq(byTestId(noBridgeRendered, 'git-status-non-repo').length, 1, '桥缺失仍显示旧非仓库空态');
  eq(byTestId(noBridgeRendered, 'git-status-error').length, 0, '桥缺失不显示错误态');
}

// ── ⑤ Git 审阅文件行右键菜单：复制相对路径 / 在文件管理器中显示 ──────────────
function makeContextEvent(trigger, x = 120.4, y = 220.6) {
  const event = {
    prevented: 0,
    stopped: 0,
    clientX: x,
    clientY: y,
    currentTarget: {
      querySelector: (selector) => (String(selector).includes('git-status-entry') ? trigger : null),
    },
  };
  event.preventDefault = () => { event.prevented += 1; };
  event.stopPropagation = () => { event.stopped += 1; };
  return event;
}

function findEntry(tree, path) {
  return byTestId(tree, 'git-status-entry').find((node) => node.props['data-path'] === path);
}

{
  const contextSrc = readFileSync(resolve(here, 'components', 'git-review-context-menu.tsx'), 'utf8');
  eq(await contextMenuModule.copyGitReviewPath('src/a.ts', {
    electronAPI: { writeClipboardText: async (text) => ({ ok: text === 'src/a.ts' }) },
  }), 'copied', '复制相对路径走 writeClipboardText 桥');
  eq(await contextMenuModule.copyGitReviewPath('src/a.ts', {}), 'bridge_unavailable', '缺剪贴板桥显式失败');
  eq(await contextMenuModule.copyGitReviewPath('src/a.ts', {
    electronAPI: { writeClipboardText: async () => ({ ok: false }) },
  }), 'failed', '桥返回 ok:false 失败');
  eq(await contextMenuModule.copyGitReviewPath('src/a.ts', {
    electronAPI: { writeClipboardText: async () => { throw new Error('bridge down'); } },
  }), 'failed', '桥抛错失败');
  eq(await contextMenuModule.copyGitReviewPath('', {
    electronAPI: { writeClipboardText: async () => true },
  }), 'failed', '空路径不写剪贴板');
  eq(contextMenuModule.gitReviewRevealBlockedReason({ path: 'a.ts', status: 'M', sessionId: 's' }), null, '普通项可显示');
  eq(contextMenuModule.gitReviewRevealBlockedReason({ path: 'a.ts', status: 'D', sessionId: 's' }), 'deleted', '删除项禁用');
  eq(contextMenuModule.gitReviewRevealBlockedReason({ path: 'a.ts', status: 'M', sessionId: '' }), 'no_session', '缺 sessionId 禁用');
  eq(contextMenuModule.gitReviewRevealBlockedReason({ path: '  ', status: 'M', sessionId: 's' }), 'no_path', '缺路径禁用');
  ok(contextSrc.includes('role="menu"') && contextSrc.includes('role="menuitem"'), '菜单 role=menu/menuitem');
  ok(contextSrc.includes('DropdownMenu') && contextSrc.includes('DropdownMenuItem'), '复用 ui DropdownMenu（方向键/Enter 键盘操作）');
  ok(contextSrc.includes('onEscapeKeyDown') && contextSrc.includes('onCloseAutoFocus'), 'Esc 关闭并接管回焦');
  ok(contextSrc.includes('onOpenChange'), '点外关闭走 onOpenChange');
  ok(contextSrc.includes('writeClipboardText'), '剪贴板接线 writeClipboardText');
  ok(contextSrc.includes('disabled={revealBlocked}') && contextSrc.includes('title={revealBlocked'), '禁用项带 title 说明');
  ok(!CJK_RE.test(contextSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')), '菜单源码无中文硬编码');
}

{
  const savedWindow = globalThis.window;
  const savedRevealResult = revealResult;
  try {
    paneHarness.reset();
    revealCalls.length = 0;
    revealResult = { ok: true };
    const clipboardCalls = [];
    globalThis.window = {
      electronAPI: {
        writeClipboardText: async (text) => { clipboardCalls.push(text); return { ok: true }; },
      },
    };
    const previewCalls = [];
    const baseProps = {
      status: statusFixture,
      sessionId: 'sess-1',
      onPreviewFile: (path) => previewCalls.push(path),
    };
    let tree = renderPane(baseProps);
    let triggerFocus = 0;
    const trigger = { focus() { triggerFocus += 1; } };
    const entry = findEntry(tree, 'src/a.ts');
    ok(entry, '存在 src/a.ts 文件行');
    eq(typeof entry.props.onContextMenu, 'function', '文件行接线 onContextMenu');
    const event = makeContextEvent(trigger);
    entry.props.onContextMenu(event);
    eq(event.prevented, 1, '右键 preventDefault');
    eq(event.stopped, 1, '右键 stopPropagation 不冒泡');
    eq(previewCalls.length, 0, '右键不触发预览');
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 1, '右键打开菜单');
    eq(previewCalls.length, 0, '打开菜单仍不触发预览');
    const menu = byTestId(tree, 'git-review-context')[0];
    eq(menu.props.role, 'menu', '菜单 role=menu');
    eq(menu.props['aria-label'], '文件操作', '菜单 aria-label i18n');
    eq(typeof menu.props.onEscapeKeyDown, 'function', 'Esc 关闭接线');
    eq(typeof menu.props.onCloseAutoFocus, 'function', '关闭回焦接线');
    const copyItem = byTestId(tree, 'git-review-context-copy-path')[0];
    const revealItem = byTestId(tree, 'git-review-context-reveal')[0];
    eq(copyItem.props.role, 'menuitem', '复制项 role=menuitem');
    eq(revealItem.props.role, 'menuitem', '显示项 role=menuitem');
    eq(textOf(copyItem), '复制相对路径', '复制项中文文案');
    eq(textOf(revealItem), '在文件管理器中显示', '显示项中文文案');
    eq(revealItem.props.disabled, false, 'sessionId 已知时显示项启用');

    copyItem.props.onSelect();
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 0, '选择复制后菜单关闭');
    ok(triggerFocus >= 1, '关闭后回焦触发元素');
    await tick();
    tree = renderPane(baseProps);
    deq(clipboardCalls, ['src/a.ts'], '复制的是相对路径');
    const okFeedback = byTestId(tree, 'git-review-context-feedback')[0];
    ok(okFeedback, '复制成功反馈可见');
    eq(okFeedback.props.role, 'status', '成功反馈 role=status');
    ok(textOf(okFeedback).includes('已复制相对路径：src/a.ts'), '成功反馈文案可见');

    triggerFocus = 0;
    tree = renderPane(baseProps);
    findEntry(tree, 'src/b.ts').props.onContextMenu(makeContextEvent(trigger));
    tree = renderPane(baseProps);
    byTestId(tree, 'git-review-context-reveal')[0].props.onSelect();
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 0, '选择显示后菜单关闭');
    ok(triggerFocus >= 1, '显示关闭后回焦');
    await tick();
    tree = renderPane(baseProps);
    deq(revealCalls, [{ sessionId: 'sess-1', relPath: 'src/b.ts' }], 'revealWorkspacePath 只传 sessionId + relPath');
    const revealFeedback = byTestId(tree, 'git-review-context-feedback')[0];
    ok(revealFeedback && revealFeedback.props.role === 'status', '显示成功反馈可见');
    ok(textOf(revealFeedback).includes('src/b.ts'), '显示成功反馈含路径');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
    revealResult = savedRevealResult;
  }
}

{
  const savedWindow = globalThis.window;
  const savedRevealResult = revealResult;
  try {
    paneHarness.reset();
    revealCalls.length = 0;
    revealResult = { ok: true };
    globalThis.window = {};
    const baseProps = { status: statusFixture, sessionId: 'sess-1' };
    const trigger = { focus() {} };
    let tree = renderPane(baseProps);
    findEntry(tree, 'src/a.ts').props.onContextMenu(makeContextEvent(trigger));
    tree = renderPane(baseProps);
    byTestId(tree, 'git-review-context-copy-path')[0].props.onSelect();
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 0, '缺桥复制后仍关闭菜单');
    await tick();
    tree = renderPane(baseProps);
    const missing = byTestId(tree, 'git-review-context-feedback')[0];
    ok(missing, '缺桥失败反馈可见');
    eq(missing.props.role, 'alert', '缺桥失败 role=alert');
    ok(textOf(missing).includes('剪贴板桥不可用'), '缺桥失败说明原因');

    globalThis.window = { electronAPI: { writeClipboardText: async () => ({ ok: false }) } };
    tree = renderPane(baseProps);
    findEntry(tree, 'src/a.ts').props.onContextMenu(makeContextEvent(trigger));
    tree = renderPane(baseProps);
    byTestId(tree, 'git-review-context-copy-path')[0].props.onSelect();
    await tick();
    tree = renderPane(baseProps);
    const failed = byTestId(tree, 'git-review-context-feedback')[0];
    eq(failed.props.role, 'alert', '桥失败 role=alert');
    ok(textOf(failed).includes('复制相对路径失败'), '桥失败反馈');

    revealResult = { ok: false, error: 'outside_workspace' };
    tree = renderPane(baseProps);
    findEntry(tree, 'src/a.ts').props.onContextMenu(makeContextEvent(trigger));
    tree = renderPane(baseProps);
    byTestId(tree, 'git-review-context-reveal')[0].props.onSelect();
    await tick();
    tree = renderPane(baseProps);
    const revealFailed = byTestId(tree, 'git-review-context-feedback')[0];
    eq(revealFailed.props.role, 'alert', '显示失败 role=alert');
    ok(textOf(revealFailed).includes('outside_workspace'), '显示失败带稳定错误码');

    revealCalls.length = 0;
    revealResult = { ok: true };
    let escFocus = 0;
    const escTrigger = { focus() { escFocus += 1; } };
    tree = renderPane(baseProps);
    findEntry(tree, 'src/c.ts').props.onContextMenu(makeContextEvent(escTrigger));
    tree = renderPane(baseProps);
    const deletedReveal = byTestId(tree, 'git-review-context-reveal')[0];
    eq(deletedReveal.props.disabled, true, '删除项禁用显示');
    ok(String(deletedReveal.props.title).includes('文件已删除'), '删除项 title 说明原因');
    deletedReveal.props.onSelect();
    await tick();
    tree = renderPane(baseProps);
    eq(revealCalls.length, 0, '删除项 onSelect 不触发 reveal');
    eq(byTestId(tree, 'git-review-context').length, 1, '禁用项选择不关闭菜单');
    byTestId(tree, 'git-review-context')[0].props.onEscapeKeyDown();
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 0, 'Esc 关闭菜单');
    ok(escFocus >= 1, 'Esc 关闭后回焦触发元素');

    let outsideFocus = 0;
    const outsideTrigger = { focus() { outsideFocus += 1; } };
    tree = renderPane(baseProps);
    findEntry(tree, 'src/a.ts').props.onContextMenu(makeContextEvent(outsideTrigger));
    tree = renderPane(baseProps);
    const rootMenu = walk(tree).find((node) => node.props?.open === true
      && typeof node.props?.onOpenChange === 'function');
    ok(rootMenu, '菜单根节点接线 onOpenChange');
    rootMenu.props.onOpenChange(false);
    tree = renderPane(baseProps);
    eq(byTestId(tree, 'git-review-context').length, 0, '点外关闭菜单');
    ok(outsideFocus >= 1, '点外关闭后回焦触发元素');

    paneHarness.reset();
    revealCalls.length = 0;
    tree = renderPane({ status: statusFixture });
    findEntry(tree, 'src/a.ts').props.onContextMenu(makeContextEvent(trigger));
    tree = renderPane({ status: statusFixture });
    const noSessionReveal = byTestId(tree, 'git-review-context-reveal')[0];
    eq(noSessionReveal.props.disabled, true, '缺 sessionId 禁用显示');
    ok(String(noSessionReveal.props.title).includes('缺少会话信息'), '缺 sessionId 的 title 说明原因');
    noSessionReveal.props.onSelect();
    await tick();
    eq(revealCalls.length, 0, '缺 sessionId 不调用 revealWorkspacePath');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
    revealResult = savedRevealResult;
  }
}

// ── ⑥ 源码锚点：无中文硬编码、无原生色板、文案键引用齐全 ─────────────────────
{
  const paneSrc = readFileSync(resolve(here, 'components', 'GitStatusPane.tsx'), 'utf8');
  const statusSrc = readFileSync(resolve(here, 'git-status-texts.ts'), 'utf8');
  const inspectorSrc = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  const paneCode = paneSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!CJK_RE.test(paneCode), 'GitStatusPane 读侧不再有硬编码中文（注释除外）');
  ok(!PALETTE_CLASS_RE.test(paneSrc), 'GitStatusPane 无原生色板 class');
  ok(paneSrc.includes("from '../git-status-texts'"), 'GitStatusPane 使用独立状态文案表');
  ok(paneSrc.includes('role="alert"'), '错误态 role=alert');
  ok(paneSrc.includes('data-testid="git-status-error"'), '错误态 testid');
  ok(paneSrc.includes('data-testid="git-status-retry"'), '重试按钮 testid');
  ok(statusSrc.includes('ZH') && statusSrc.includes('EN'), '文案表含 ZH/EN');
  const contextSrc = readFileSync(resolve(here, 'components', 'git-review-context-menu.tsx'), 'utf8');
  ok(paneSrc.includes('onContextMenu'), 'GitStatusPane 文件行接线 onContextMenu');
  ok(paneSrc.includes('revealWorkspacePath'), 'GitStatusPane 接入 revealWorkspacePath');
  ok(paneSrc.includes('useGitReviewContextMenu') && paneSrc.includes('reviewContext.menu'), 'GitStatusPane 渲染右键菜单');
  ok(paneSrc.includes('onOpenContextMenu={reviewContext.open}'), '文件行右键打开菜单接线');
  ok(contextSrc.includes('relPath: path') && contextSrc.includes('sessionId: sid'), 'reveal 只传 sessionId + relPath');
  ok(contextSrc.includes('copyGitReviewPath') && contextSrc.includes('gitReviewClipboardEnv'), '复制走 writeClipboardText 桥 helper');
  ok(contextSrc.includes('<GitReviewContextMenu'), 'hook 渲染 GitReviewContextMenu');
  ok(contextSrc.includes('gitReviewRevealBlockedReason'), '删除/缺会话/缺路径禁用原因接线');

  const usedKeys = [...paneSrc.matchAll(/tGitStatus\(\s*'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
  ok(usedKeys.length >= 20, 'tGitStatus 静态引用数量');
  for (const key of new Set(usedKeys)) {
    ok(Object.prototype.hasOwnProperty.call(statusTexts.ZH, key), `tGitStatus 引用存在 zh：${key}`);
    ok(Object.prototype.hasOwnProperty.call(statusTexts.EN, key), `tGitStatus 引用存在 en：${key}`);
  }
  for (const key of Object.keys(statusTexts.ZH)) {
    ok(usedKeys.includes(key), `文案键均被 GitStatusPane 使用：${key}`);
  }

  ok(inspectorSrc.includes('.catch((error: unknown) =>'), 'loadGitStatus 挂 catch');
  ok(inspectorSrc.includes('error={gitError}'), 'InspectorFilesContent 传 error 给 GitStatusPane');
  ok(inspectorSrc.includes('onRetry={onRefreshGit}'), 'InspectorFilesContent 传 onRetry 给 GitStatusPane');
  ok(inspectorSrc.includes('setGitError(null)'), '成功/重试清错误');
  ok(inspectorSrc.includes('typeof api.getWorkspaceGitStatus !== \'function\''), '桥缺失分支保留');
}

console.log(`git-status-i18n selftest: ${assertions} assertions passed（texts / pane / error / retry / wiring）`);
