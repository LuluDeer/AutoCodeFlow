/**
 * R31 Git worktree 面板 UI 自检（纯 Node + 内存 React 替身；不渲染真实 DOM / 不连 Electron）。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/git-worktree-ui.selftest.mjs
 *
 * 覆盖：
 *  ① git-worktree-texts：zh/en 键集合相等、非空、占位符一致、locale 切换、
 *    createGitWorktreeTexts(locale) 工厂、与 git-status/git-write 表无撞键；
 *  ② 纯函数：worktree name slug / branch 形状闸（与主进程同口径）、受管路径判定；
 *  ③ GitWorktreePanel 生命周期：挂载即 list → loading（role=status）→ 失败 role=alert +
 *    重试 → 成功列表（path / branch / head、detached / bare 标注、空态）；
 *  ④ 新建：空/非法 slug/非法分支的本地校验（不发调用）、合法 payload、in-flight 不重入、
 *    成功清空输入 + 重新 list + onRefresh + 审计行、失败可见可重试；
 *  ⑤ 移除：只有受管 `.worktrees/<name>` 可移除；第一次点击只出二次确认（不调用），
 *    取消不调用，确认才发 remove；成功重新 list + onRefresh；失败保留确认区并可重试；
 *  ⑥ writesEnabled=false：新建 / 移除按钮与输入 disabled + title 原因，点击不发调用；
 *    undefined 按旧桥兼容视为可写；
 *  ⑦ 源码锚点：导出形态、props、data-testid、静态文案键存在、api/texts 导入路径、
 *    GitStatusPane 挂载锚点（只读断言既有文件，不改它）。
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
    throw new Error(`git-worktree-ui selftest: 未注入依赖 ${spec}（来自 ${file}）`);
  });
  return mod.exports;
}

// ── 内存 React / 最小节点树（与同目录 git-status-i18n.selftest 同形）────────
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

/** 展开无 hooks 的函数组件（ui 原语 / lucide 图标替身），保留带 testid 的宿主节点。 */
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

/** 带 useState/useRef/useEffect 依赖缓存的最小 hooks 替身（单个组件实例独占一套槽）。 */
function createHookHarness() {
  const slots = [];
  const effectDeps = [];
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
    useMemo(fn, deps) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots) || !sameDeps(slots[i]?.deps, deps)) slots[i] = { value: fn(), deps };
      return slots[i].value;
    },
    useCallback(fn, deps) {
      const i = cursor;
      cursor += 1;
      if (!(i in slots) || !sameDeps(slots[i]?.deps, deps)) slots[i] = { value: fn, deps };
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
    unmount() {
      for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
      cleanups.length = 0;
      effectDeps.length = 0;
      slots.length = 0;
      pending = [];
      cursor = 0;
    },
    reset() {
      cleanups.length = 0;
      effectDeps.length = 0;
      slots.length = 0;
      pending = [];
      cursor = 0;
    },
  };
}

const tick = () => new Promise((done) => setImmediate(done));

// ── ① 文案：zh/en 成对、占位符一致、可切 locale、与邻表无撞键 ───────────────
const locale = { value: 'zh' };
const i18nStub = { getRendererLocale: () => locale.value };
const worktreeTexts = loadTsModule(resolve(here, 'git-worktree-texts.ts'), { '../i18n': i18nStub });
{
  const zhKeys = Object.keys(worktreeTexts.ZH).sort();
  const enKeys = Object.keys(worktreeTexts.EN).sort();
  deq(enKeys, zhKeys, 'git-worktree-texts：zh/en 键集合必须完全一致');
  ok(zhKeys.length >= 35, '覆盖标题/加载/错误/重试/列表/新建/移除/校验等文案');
  const placeholders = (value) => [...String(value).matchAll(/\{(\d+)\}/g)]
    .map((match) => match[1]).sort().join(',');
  const cjk = /[\u4e00-\u9fff]/;
  for (const key of zhKeys) {
    ok(String(worktreeTexts.ZH[key]).trim().length > 0, `${key} zh 非空`);
    ok(String(worktreeTexts.EN[key]).trim().length > 0, `${key} en 非空`);
    eq(placeholders(worktreeTexts.EN[key]), placeholders(worktreeTexts.ZH[key]), `${key} 占位符成对`);
    ok(cjk.test(String(worktreeTexts.ZH[key])), `${key} zh 为中文文案`);
  }

  const statusTexts = loadTsModule(resolve(here, 'git-status-texts.ts'), { '../i18n': i18nStub });
  const writeTexts = loadTsModule(resolve(here, 'git-write-texts.ts'), { '../i18n': i18nStub });
  const neighborKeys = new Set([
    ...Object.keys(statusTexts.ZH),
    ...Object.keys(writeTexts.ZH),
    ...Object.keys(statusTexts.EN),
    ...Object.keys(writeTexts.EN),
  ]);
  deq(zhKeys.filter((key) => neighborKeys.has(key)), [], 'git-worktree-texts 不得与状态/写侧表撞键');

  eq(worktreeTexts.createGitWorktreeTexts('zh')('worktreeCount', 3), '3 个 worktree');
  eq(worktreeTexts.createGitWorktreeTexts('en')('worktreeCount', 1), '1 worktree(s)');
  eq(worktreeTexts.createGitWorktreeTexts('zh')('worktreeCreateError', 'boom'), '新建失败：boom');
  eq(worktreeTexts.createGitWorktreeTexts('en')('worktreeCreateError', 'boom'), 'Create failed: boom');
  eq(worktreeTexts.createGitWorktreeTexts('zh')('worktreeCount'), ' 个 worktree', '缺参留空');

  eq(worktreeTexts.tGitWorktree('worktreeTitle'), 'Git 工作树');
  locale.value = 'en';
  eq(worktreeTexts.tGitWorktree('worktreeTitle'), 'Git worktrees');
  eq(worktreeTexts.tGitWorktree('worktreeAuditStep', 'step-1'), 'Audit step: step-1');
  locale.value = 'zh';
  eq(worktreeTexts.tGitWorktree('worktreeAuditStep', 'step-1'), '审计步骤：step-1');
}

// ── ② 纯函数：slug / branch 形状闸、受管路径判定 ───────────────────────────
const harness = createHookHarness();
const apiCalls = [];
let apiRespond = () => Promise.reject(new Error('unexpected gitWorktree call'));
function gitWorktreeMock(input) {
  apiCalls.push(input);
  return apiRespond(input);
}

const panelModule = loadTsModule(resolve(here, 'components', 'GitWorktreePanel.tsx'), {
  react: harness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../refs-api': { gitWorktree: gitWorktreeMock },
  '../git-worktree-texts': worktreeTexts,
});
const GitWorktreePanel = panelModule.GitWorktreePanel;
eq(typeof GitWorktreePanel, 'function', '导出 GitWorktreePanel 函数组件');
eq(panelModule.default, GitWorktreePanel, 'default 导出与具名导出同一组件');

const {
  validateGitWorktreeName,
  validateGitWorktreeBranch,
  managedWorktreeName,
  GIT_WORKTREE_NAME_MAX,
  GIT_WORKTREE_BRANCH_MAX,
} = panelModule;

{
  eq(GIT_WORKTREE_NAME_MAX, 64, 'name 最长 64，与主进程一致');
  eq(GIT_WORKTREE_BRANCH_MAX, 200, 'branch 最长 200，与主进程一致');
  for (const [raw, expected] of [
    ['feat-x', 'feat-x'],
    ['  r31_wt.v2  ', 'r31_wt.v2'],
    ['A1', 'A1'],
    ['a', 'a'],
    ['console', 'console'],
    ['com10', 'com10'],
    ['x'.repeat(64), 'x'.repeat(64)],
    ['con-sole', 'con-sole'],
  ]) {
    deq(validateGitWorktreeName(raw), { ok: true, value: expected }, `合法 name ${JSON.stringify(raw)}`);
  }
  for (const [raw, reason] of [
    ['', 'empty'], ['   ', 'empty'], [null, 'empty'], [undefined, 'empty'],
    ['x'.repeat(65), 'too_long'],
    ['..', 'invalid'], ['a..b', 'invalid'], ['.hidden', 'invalid'], ['trail.', 'invalid'],
    ['-lead', 'invalid'], ['trail-', 'invalid'], ['a b', 'invalid'], ['a:b', 'invalid'],
    ['a/b', 'invalid'], ['a\\b', 'invalid'], ['../evil', 'invalid'],
    ['con', 'reserved'], ['CON', 'reserved'], ['com1', 'reserved'], ['prn', 'reserved'],
    ['aux.worktree', 'reserved'], ['lpt9', 'reserved'],
  ]) {
    const actual = validateGitWorktreeName(raw);
    eq(actual.ok, false, `非法 name 拒绝 ${JSON.stringify(raw)}`);
    eq(actual.reason, reason, `非法 name 原因 ${JSON.stringify(raw)}`);
  }

  for (const raw of ['main', '  feat/login  ', 'r31_branch.v2', 'a/b/c']) {
    const actual = validateGitWorktreeBranch(raw);
    eq(actual.ok, true, `合法 branch ${JSON.stringify(raw)}`);
    eq(actual.value, raw.trim(), 'branch 应 trim');
  }
  for (const raw of ['', '   ', null, 'bad name', '-lead', 'refs/heads/x', 'a//b', 'a/../b', 'a:b', 'x'.repeat(201)]) {
    eq(validateGitWorktreeBranch(raw).ok, false, `非法 branch 拒绝 ${JSON.stringify(raw)}`);
  }

  eq(managedWorktreeName('.worktrees/feat-x'), 'feat-x', '受管路径取 name');
  eq(managedWorktreeName('.worktrees/r31_wt.v2'), 'r31_wt.v2', '受管路径允许 . _ -');
  eq(managedWorktreeName('<workspace>'), null, '工作区根不可移除');
  eq(managedWorktreeName('<path>'), null, '外部路径不可移除');
  eq(managedWorktreeName('.worktrees/../evil'), null, '.. 不可移除');
  eq(managedWorktreeName('.worktrees/a/b'), null, '嵌套路径不可移除');
  eq(managedWorktreeName('.worktrees/con'), null, '保留名不可移除');
  eq(managedWorktreeName('feat-x'), null, '非 .worktrees 前缀不可移除');
}

// ── ③ 渲染夹具 ───────────────────────────────────────────────────────────────
function draw(props, flush = true) {
  harness.begin();
  const tree = expandComponents(GitWorktreePanel(props));
  if (flush) harness.flush();
  return tree;
}

function removerFor(tree, managedName) {
  return byTestId(tree, 'wb-worktree-remove')
    .find((node) => node.props['data-worktree-name'] === managedName);
}

const listFixture = [
  { path: '.worktrees/feat-ui', branch: 'feat/ui', head: 'abc1234abc1234', bare: false, detached: false },
  { path: '<workspace>', branch: 'main', head: 'def5678def5678', bare: false, detached: false },
  { path: '<path>', branch: '', head: '0badc0de0badc0de', bare: true, detached: true },
];
const listResult = { action: 'list', worktrees: listFixture, summary: '3 worktrees' };
const createResult = {
  action: 'create',
  name: 'feat-ui',
  path: '.worktrees/feat-ui',
  branch: 'feat/ui',
  summary: '已新建 worktree feat-ui',
  auditStepId: 'step-42',
  auditOk: true,
};
const removeResult = {
  action: 'remove',
  name: 'feat-ui',
  path: '.worktrees/feat-ui',
  branch: 'feat/ui',
  summary: '已移除 worktree feat-ui',
  auditStepId: 'step-43',
  auditOk: false,
};

const errors = [];
let refreshCount = 0;
const props = {
  sessionId: 'sess-wt',
  onError: (msg) => errors.push(msg),
  onRefresh: () => { refreshCount += 1; },
};

// ── ③ loading → 失败 role=alert → 重试 → 列表 ────────────────────────────────
harness.reset();
apiCalls.length = 0;
apiRespond = async () => { throw new Error('IPC 超时：无法读取 worktree'); };
let tree = draw(props, false);
let loadingNodes = byTestId(tree, 'wb-worktree-loading');
eq(loadingNodes.length, 1, '首次渲染显示 wb-worktree-loading');
eq(loadingNodes[0].props.role, 'status', 'loading 必须 role=status');
ok(textOf(loadingNodes[0]).includes('正在读取 Git worktree'), 'loading 有可读文案');
eq(apiCalls.length, 0, '挂载 effect 之前不调用 list');
harness.flush();
eq(apiCalls.length, 1, '挂载后调用一次 gitWorktree list');
deq(apiCalls[0], { sessionId: 'sess-wt', action: 'list' }, 'list 只发 sessionId + action');

await tick();
tree = draw(props);
eq(byTestId(tree, 'wb-worktree-loading').length, 0, '失败后不再显示 loading');
const errorNode = byTestId(tree, 'wb-worktree-error')[0];
ok(errorNode, '失败渲染 wb-worktree-error');
eq(errorNode.props.role, 'alert', '失败态 role=alert');
ok(textOf(errorNode).includes('IPC 超时：无法读取 worktree'), '失败文案可读');
eq(byTestId(tree, 'wb-worktree-retry').length, 1, '失败态带 wb-worktree-retry 重试按钮');
eq(byTestId(tree, 'wb-worktree-list').length, 0, '失败时不渲染列表');
eq(errors.length, 1, 'list 失败回调 onError 一次');
ok(errors[0].includes('IPC 超时：无法读取 worktree'), 'onError 收到可读消息');

apiRespond = async (input) => {
  if (input.action === 'list') return listResult;
  throw new Error(`unexpected action ${input.action}`);
};
byTestId(tree, 'wb-worktree-retry')[0].props.onClick();
tree = draw(props, false);
eq(byTestId(tree, 'wb-worktree-loading').length, 1, '点重试立即回到 loading');
await tick();
tree = draw(props);
eq(apiCalls.length, 2, '重试再发一次 list');
deq(apiCalls[1], { sessionId: 'sess-wt', action: 'list' }, '重试 payload 不带多余字段');
eq(byTestId(tree, 'wb-worktree-error').length, 0, '重试成功清除错误态');
eq(byTestId(tree, 'wb-worktree-list').length, 1, '重试成功渲染列表');

// ── ④ 列表渲染：path / branch / head + detached / bare 标注 ────────────────
{
  const rows = byTestId(tree, 'wb-worktree-row');
  eq(rows.length, 3, '每个 worktree 一行');
  eq(textOf(byTestId(tree, 'wb-worktree-count')[0]), '3 个 worktree');

  eq(textOf(byTestId(rows[0], 'wb-worktree-row-path')[0]), '.worktrees/feat-ui');
  eq(textOf(byTestId(rows[0], 'wb-worktree-row-branch')[0]), 'feat/ui');
  eq(textOf(byTestId(rows[0], 'wb-worktree-row-head')[0]), 'abc1234abc1234', 'head 原样展示');
  eq(byTestId(rows[0], 'wb-worktree-badge-detached').length, 0, '普通项没有 detached 标注');
  eq(byTestId(rows[0], 'wb-worktree-badge-bare').length, 0, '普通项没有 bare 标注');

  eq(textOf(byTestId(rows[1], 'wb-worktree-row-path')[0]), '<workspace>', '主工作区路径已脱敏原样展示');
  eq(textOf(byTestId(rows[1], 'wb-worktree-row-branch')[0]), 'main');

  eq(textOf(byTestId(rows[2], 'wb-worktree-row-path')[0]), '<path>');
  eq(textOf(byTestId(rows[2], 'wb-worktree-row-branch')[0]), '无分支');
  eq(byTestId(rows[2], 'wb-worktree-badge-detached').length, 1, 'detached 标注');
  eq(byTestId(rows[2], 'wb-worktree-badge-bare').length, 1, 'bare 标注');
  ok(textOf(rows[2]).includes('分离 HEAD') && textOf(rows[2]).includes('裸仓库'), 'detached / bare 文案可见');

  const managedButton = removerFor(tree, 'feat-ui');
  ok(managedButton, '受管项有移除按钮');
  eq(managedButton.props.disabled, false, '受管项移除按钮可用');
  ok(String(managedButton.props.title).includes('移除 worktree feat-ui'), '移除按钮 title 指向具体 name');
  const unmanagedButton = removerFor(tree, '');
  ok(unmanagedButton, '非受管项也有 disabled 的移除按钮（说明原因）');
  eq(unmanagedButton.props.disabled, true, '非受管项移除按钮 disabled');
  ok(String(unmanagedButton.props.title).includes('.worktrees'), '非受管项 title 说明受管限制');
}

// ── ⑤ 新建：空 / 非法 name / 非法 branch 校验 → 合法 payload → 刷新回调 ─────
{
  const beforeCreate = apiCalls.length;
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  tree = draw(props);
  ok(byTestId(tree, 'wb-worktree-name-error').length === 1, '空 name 显示校验错误');
  eq(textOf(byTestId(tree, 'wb-worktree-name-error')[0]), '名称不能为空');
  ok(byTestId(tree, 'wb-worktree-branch-error').length === 1, '空 branch 显示校验错误');
  eq(textOf(byTestId(tree, 'wb-worktree-branch-error')[0]), '分支名不能为空');
  eq(apiCalls.length, beforeCreate, '空表单不发 create');

  byTestId(tree, 'wb-worktree-name-input')[0].props.onChange({ target: { value: '..' } });
  byTestId(tree, 'wb-worktree-branch-input')[0].props.onChange({ target: { value: 'feat/x' } });
  tree = draw(props);
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-name-error').length, 1, '非法 slug 显示错误');
  ok(textOf(byTestId(tree, 'wb-worktree-name-error')[0]).includes('名称仅允许'), '非法 slug 原因可读');
  eq(byTestId(tree, 'wb-worktree-branch-error').length, 0, '合法 branch 不报错');
  eq(apiCalls.length, beforeCreate, '非法 slug 不发 create');

  byTestId(tree, 'wb-worktree-name-input')[0].props.onChange({ target: { value: 'feat-ui' } });
  byTestId(tree, 'wb-worktree-branch-input')[0].props.onChange({ target: { value: 'bad branch' } });
  tree = draw(props);
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-name-error').length, 0, '合法 name 不报错');
  eq(byTestId(tree, 'wb-worktree-branch-error').length, 1, '非法 branch 显示错误');
  eq(apiCalls.length, beforeCreate, '非法 branch 不发 create');

  byTestId(tree, 'wb-worktree-branch-input')[0].props.onChange({ target: { value: 'feat/ui' } });
  tree = draw(props);
  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'create') return createResult;
    throw new Error(`unexpected action ${input.action}`);
  };
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  eq(apiCalls.length, beforeCreate + 1, '合法表单发一次 create');
  deq(
    apiCalls[apiCalls.length - 1],
    { sessionId: 'sess-wt', action: 'create', name: 'feat-ui', branch: 'feat/ui' },
    'create payload 为 trim 后的 name + branch（无 root/多余字段）',
  );
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-create-button')[0].props.disabled, true, '创建中禁用新建按钮');
  ok(textOf(byTestId(tree, 'wb-worktree-create-button')[0]).includes('正在新建'), '创建中显示进行中文案');
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  eq(apiCalls.length, beforeCreate + 1, 'in-flight 双击不重复发 create');
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-create-error').length, 0, '成功无错误');
  ok(textOf(byTestId(tree, 'wb-worktree-notice')[0]).includes('已新建 worktree feat-ui'), '成功展示主进程 summary');
  ok(textOf(byTestId(tree, 'wb-worktree-notice-audit')[0]).includes('审计步骤：step-42'), '成功展示真实审计步骤');
  eq(byTestId(tree, 'wb-worktree-name-input')[0].props.value, '', '成功后清空 name 输入');
  eq(byTestId(tree, 'wb-worktree-branch-input')[0].props.value, '', '成功后清空 branch 输入');
  eq(refreshCount, 1, '新建成功调用 onRefresh 一次');
  eq(apiCalls[apiCalls.length - 1].action, 'list', '新建成功后重新 list');
  eq(apiCalls.filter((call) => call.action === 'create').length, 1, '只发一次 create');
}

// 新建失败：错误可见且输入保留，可再次点击重试
{
  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'create') throw new Error('分支已存在：feat/ui');
    throw new Error(`unexpected action ${input.action}`);
  };
  byTestId(tree, 'wb-worktree-name-input')[0].props.onChange({ target: { value: 'feat-ui' } });
  byTestId(tree, 'wb-worktree-branch-input')[0].props.onChange({ target: { value: 'feat/ui' } });
  tree = draw(props);
  const errorCountBefore = errors.length;
  const refreshBefore = refreshCount;
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-create-error').length, 1, 'create 失败显示 wb-worktree-create-error');
  ok(textOf(byTestId(tree, 'wb-worktree-create-error')[0]).includes('分支已存在：feat/ui'), 'create 失败原因可读');
  eq(errors.length, errorCountBefore + 1, 'create 失败回调 onError');
  eq(refreshCount, refreshBefore, 'create 失败不调用 onRefresh');
  eq(byTestId(tree, 'wb-worktree-name-input')[0].props.value, 'feat-ui', '失败保留 name 输入便于重试');

  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'create') return createResult;
    throw new Error(`unexpected action ${input.action}`);
  };
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-create-error').length, 0, '重试成功后清掉 create 错误');
  eq(refreshCount, refreshBefore + 1, '重试成功调用 onRefresh');
  eq(byTestId(tree, 'wb-worktree-name-input')[0].props.value, '', '重试成功清空输入');
}

// ── ⑥ 移除：二次确认 → 取消不调用 → 确认调用 → 成功刷新 / 失败可重试 ────────
{
  const removeBefore = apiCalls.filter((call) => call.action === 'remove').length;
  const refreshBefore = refreshCount;
  removerFor(tree, 'feat-ui').props.onClick();
  tree = draw(props);
  const confirm = byTestId(tree, 'wb-worktree-remove-confirm')[0];
  ok(confirm, '点击移除先展示二次确认');
  ok(textOf(confirm).includes('确认移除 worktree「feat-ui」？'), '确认文案包含 name');
  eq(apiCalls.filter((call) => call.action === 'remove').length, removeBefore, '确认前不得调用 remove');

  byTestId(tree, 'wb-worktree-remove-cancel')[0].props.onClick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 0, '取消关闭确认区');
  eq(apiCalls.filter((call) => call.action === 'remove').length, removeBefore, '取消不调用 remove');

  removerFor(tree, 'feat-ui').props.onClick();
  tree = draw(props);
  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'remove') return removeResult;
    throw new Error(`unexpected action ${input.action}`);
  };
  byTestId(tree, 'wb-worktree-remove-confirm-button')[0].props.onClick();
  const removeCall = apiCalls[apiCalls.length - 1];
  deq(
    removeCall,
    { sessionId: 'sess-wt', action: 'remove', name: 'feat-ui', path: '.worktrees/feat-ui' },
    '确认后 remove payload 为 sessionId + action + name + path',
  );
  eq(Object.keys(removeCall).sort().join(','), 'action,name,path,sessionId', 'remove 不带 branch / force 等多余字段');
  tree = draw(props);
  ok(textOf(byTestId(tree, 'wb-worktree-remove-confirm-button')[0]).includes('正在移除'), '移除中显示进行中文案');
  eq(byTestId(tree, 'wb-worktree-remove-retry').length, 0, '尚未失败不显示重试');
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 0, '移除成功关闭确认区');
  ok(textOf(byTestId(tree, 'wb-worktree-notice')[0]).includes('已移除 worktree feat-ui'), '移除成功展示 summary');
  ok(textOf(byTestId(tree, 'wb-worktree-notice-audit')[0]).includes('审计未完成（步骤：step-43）'), 'auditOk=false 如实展示');
  eq(refreshCount, refreshBefore + 1, '移除成功调用 onRefresh 一次');
  eq(apiCalls[apiCalls.length - 1].action, 'list', '移除成功后重新 list');

  // 失败保留确认区 + 可见错误 + 重试入口
  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'remove') throw new Error('worktree 有未提交更改');
    throw new Error(`unexpected action ${input.action}`);
  };
  removerFor(tree, 'feat-ui').props.onClick();
  tree = draw(props);
  const errorCountBefore = errors.length;
  byTestId(tree, 'wb-worktree-remove-confirm-button')[0].props.onClick();
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-remove-error').length, 1, 'remove 失败显示 wb-worktree-remove-error');
  ok(textOf(byTestId(tree, 'wb-worktree-remove-error')[0]).includes('worktree 有未提交更改'), 'remove 失败原因可读');
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 1, 'remove 失败后确认区保留');
  eq(byTestId(tree, 'wb-worktree-remove-retry').length, 1, 'remove 失败后可重试');
  eq(errors.length, errorCountBefore + 1, 'remove 失败回调 onError');
  eq(refreshCount, refreshBefore + 1, 'remove 失败不调用 onRefresh');

  apiRespond = async (input) => {
    if (input.action === 'list') return listResult;
    if (input.action === 'remove') return removeResult;
    throw new Error(`unexpected action ${input.action}`);
  };
  byTestId(tree, 'wb-worktree-remove-retry')[0].props.onClick();
  await tick();
  await tick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-remove-error').length, 0, '重试成功清掉 remove 错误');
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 0, '重试成功关闭确认区');
  eq(refreshCount, refreshBefore + 2, '重试成功再调用 onRefresh 一次');

  // 非受管项即使绕过 disabled 触发 onClick 也不得进入确认 / 发 remove
  const unmanagedButton = byTestId(tree, 'wb-worktree-remove').find((node) => node.props.disabled === true);
  ok(unmanagedButton, '非受管项按钮 disabled');
  const removeCallCount = apiCalls.filter((call) => call.action === 'remove').length;
  unmanagedButton.props.onClick();
  tree = draw(props);
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 0, '非受管项不进入确认');
  eq(apiCalls.filter((call) => call.action === 'remove').length, removeCallCount, '非受管项不发 remove');
}

// ── ⑦ writesEnabled=false：保留 DOM 但禁用并给 title；undefined 按可写兼容 ──
{
  const disabledProps = { ...props, writesEnabled: false };
  tree = draw(disabledProps);
  const disabledNotice = byTestId(tree, 'wb-worktree-writes-disabled')[0];
  ok(disabledNotice, 'writesEnabled=false 显示 wb-worktree-writes-disabled');
  eq(disabledNotice.props.role, 'status');
  ok(textOf(disabledNotice).includes('Git 写操作已在设置中关闭'), '禁用说明可读');
  const disabledTitle = worktreeTexts.tGitWorktree('worktreeWritesDisabledTitle');

  const createButton = byTestId(tree, 'wb-worktree-create-button')[0];
  eq(createButton.props.disabled, true, 'writesEnabled=false 新建按钮 disabled');
  eq(createButton.props.title, disabledTitle, '新建按钮 title 说明原因');
  eq(byTestId(tree, 'wb-worktree-name-input')[0].props.disabled, true, 'writesEnabled=false name 输入 disabled');
  eq(byTestId(tree, 'wb-worktree-branch-input')[0].props.disabled, true, 'writesEnabled=false branch 输入 disabled');
  const removeButtons = byTestId(tree, 'wb-worktree-remove');
  ok(removeButtons.length === 3, '保留所有移除入口 DOM');
  ok(removeButtons.every((node) => node.props.disabled === true), 'writesEnabled=false 所有移除按钮 disabled');
  ok(removeButtons.every((node) => node.props.title === disabledTitle), '所有移除按钮 title 说明原因');

  const callsBefore = apiCalls.length;
  byTestId(tree, 'wb-worktree-name-input')[0].props.onChange({ target: { value: 'new-wt' } });
  byTestId(tree, 'wb-worktree-branch-input')[0].props.onChange({ target: { value: 'feat/new' } });
  tree = draw(disabledProps);
  byTestId(tree, 'wb-worktree-create-button')[0].props.onClick();
  eq(apiCalls.length, callsBefore, 'writesEnabled=false 点击新建不发调用');
  tree = draw(disabledProps);
  removerFor(tree, 'feat-ui').props.onClick();
  tree = draw(disabledProps);
  eq(byTestId(tree, 'wb-worktree-remove-confirm').length, 0, 'writesEnabled=false 点击移除不进入确认');
  eq(apiCalls.length, callsBefore, 'writesEnabled=false 不发 remove');

  tree = draw({ ...props, writesEnabled: true });
  eq(byTestId(tree, 'wb-worktree-writes-disabled').length, 0, '重新开启后不显示禁用说明');
  eq(byTestId(tree, 'wb-worktree-create-button')[0].props.disabled, false, '重新开启后新建按钮可用');
  eq(removerFor(tree, 'feat-ui').props.disabled, false, '重新开启后受管项移除按钮可用');
}

// ── 空 sessionId：不发 IPC、错误可读 ─────────────────────────────────────────
{
  harness.reset();
  apiCalls.length = 0;
  const emptyProps = { sessionId: '   ', onError: (msg) => errors.push(msg) };
  draw(emptyProps);
  const emptyTree = draw(emptyProps);
  eq(apiCalls.length, 0, '空 sessionId 不发 gitWorktree 调用');
  eq(byTestId(emptyTree, 'wb-worktree-error').length, 1, '空 sessionId 显示错误态');
  ok(textOf(byTestId(emptyTree, 'wb-worktree-error')[0]).includes('当前会话未就绪'), '空 sessionId 错误可读');
  eq(byTestId(emptyTree, 'wb-worktree-retry').length, 1, '空 sessionId 仍可重试');
}

// ── ⑧ 源码锚点（只读）────────────────────────────────────────────────────────
{
  const panelSource = readFileSync(resolve(here, 'components', 'GitWorktreePanel.tsx'), 'utf8');
  const textsSource = readFileSync(resolve(here, 'git-worktree-texts.ts'), 'utf8');
  const refsApiSource = readFileSync(resolve(here, 'refs-api.ts'), 'utf8');
  const paneSource = readFileSync(resolve(here, 'components', 'GitStatusPane.tsx'), 'utf8');
  const filesSource = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');

  ok(refsApiSource.includes('export async function gitWorktree(input: GitWorktreeInput)'), 'refs-api.ts 导出 gitWorktree');
  ok(panelSource.includes("from '../refs-api'"), '组件从 ../refs-api 导入 gitWorktree');
  ok(panelSource.includes("from '../git-worktree-texts'"), '组件使用独立文案表');
  ok(!panelSource.includes('window.electronAPI'), '组件不直连 window.electronAPI，经 api 包装');
  ok(panelSource.includes('export interface GitWorktreePanelProps'), '导出 props 接口');
  ok(/sessionId\s*:\s*string/.test(panelSource), 'props.sessionId: string');
  ok(/writesEnabled\s*\?:\s*boolean/.test(panelSource), 'props.writesEnabled?: boolean');
  ok(/onRefresh\s*\?:\s*\(\)\s*=>\s*void/.test(panelSource), 'props.onRefresh?: () => void');
  ok(/onError\s*\?:\s*\(msg\s*:\s*string\)\s*=>\s*void/.test(panelSource), 'props.onError?: (msg: string) => void');

  for (const testId of [
    'wb-worktree-loading', 'wb-worktree-error', 'wb-worktree-retry', 'wb-worktree-list',
    'wb-worktree-row', 'wb-worktree-row-path', 'wb-worktree-row-branch', 'wb-worktree-row-head',
    'wb-worktree-badge-detached', 'wb-worktree-badge-bare', 'wb-worktree-remove',
    'wb-worktree-remove-confirm', 'wb-worktree-remove-confirm-button', 'wb-worktree-remove-retry',
    'wb-worktree-create', 'wb-worktree-name-input', 'wb-worktree-branch-input',
    'wb-worktree-create-button', 'wb-worktree-create-error', 'wb-worktree-remove-error',
  ]) {
    ok(panelSource.includes(`data-testid="${testId}"`), `组件含 data-testid=${testId}`);
  }

  ok(/data-testid="wb-worktree-loading"[\s\S]{0,80}role="status"/.test(panelSource)
    || /role="status"[\s\S]{0,120}data-testid="wb-worktree-loading"/.test(panelSource), 'loading 节点 role=status');
  ok(panelSource.includes('role="alert"'), '错误节点 role=alert');

  const referencedKeys = new Set();
  for (const match of panelSource.matchAll(/tGitWorktree\('([A-Za-z0-9_]+)'/g)) referencedKeys.add(match[1]);
  ok(referencedKeys.size >= 25, '组件引用独立文案键');
  for (const key of referencedKeys) {
    ok(Object.prototype.hasOwnProperty.call(worktreeTexts.ZH, key), `静态文案键 ${key} 存在于 ZH`);
    ok(Object.prototype.hasOwnProperty.call(worktreeTexts.EN, key), `静态文案键 ${key} 存在于 EN`);
  }
  for (const key of ['worktreeNameErrorEmpty', 'worktreeNameErrorTooLong', 'worktreeNameErrorInvalid', 'worktreeNameErrorReserved']) {
    ok(textsSource.includes(key), `name 错误原因 ${key} 有文案`);
  }

  ok(paneSource.includes('data-testid="git-status-pane"'), 'GitStatusPane 根节点锚点存在');
  ok(paneSource.includes('{reviewContext.menu}'), 'GitStatusPane 可挂载点（{reviewContext.menu} 之后）存在');
  ok(paneSource.includes('writesEnabled?: boolean'), 'GitStatusPane 的 status 类型带 writesEnabled');
  ok(/sessionId\?:\s*string/.test(paneSource), 'GitStatusPane 已有 sessionId prop 可直接传');
  ok(/onRefresh\?:\s*\(\)\s*=>\s*void/.test(paneSource), 'GitStatusPane 已有 onRefresh prop 可直接传');
  ok(filesSource.includes('<GitStatusPane'), 'InspectorFilesContent 渲染 GitStatusPane');
  ok(filesSource.includes('sessionId={activeSession.id}'), '父级给 GitStatusPane 传 sessionId');
  ok(filesSource.includes('onRefresh={onRefreshGit}'), '父级给 GitStatusPane 传 onRefresh');
}

console.log(`git-worktree-ui.selftest: OK（${assertions} assertions）`);
