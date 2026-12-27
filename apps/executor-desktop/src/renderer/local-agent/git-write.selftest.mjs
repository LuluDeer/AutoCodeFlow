/**
 * R9/R10 Git 写操作 UI + DEV mock 自检（纯 Node，内存 React 替身，不依赖浏览器/Electron）。
 * ALLOW: R10 push 自检与 R9 用例共用单一 runner，拆文件会割裂同一内存 React 替身夹具；拆分属独立重构任务。
 *
 * 入口：node apps/executor-desktop/src/renderer/local-agent/git-write.selftest.mjs
 *
 * 覆盖：
 *  ① git-write-texts：zh/en 键集合、占位符、locale 切换；
 *  ② GitWriteDialog：stage/unstage/commit/push/switchBranch 的摘要/精确路径/确认门槛、
 *    200 字（trim）边界、push 必须逐字输入小写 push、Esc 取消、焦点进入主控件与归还、
 *    错误保留、busy 禁用；
 *  ③ GitStatusPane：无新 props（旧 DOM 不变）/ 仅单边 props 不出按钮 / 双 props 出按钮、
 *    打开弹窗、确认调用 onGitWrite、busy、成功关闭 + onWritten + 审计摘要、失败保留；
 *    R10：push 入口 / upstream 展示 / 无上游 disabled / push 成功反馈与失败保留；
 *    R12：分支胶囊 → picker → switchBranch 确认弹窗 / 非法分支 / 成功反馈与失败保留；
 *    R13：无 upstream 时 remote/branch 显式选择 / 有 upstream 改目标 / 只选一项禁用 /
 *    显式 payload / 无 upstream 仍可 push 的反馈与失败保留；
 *  ④ DEV mock：per-session getWorkspaceGitStatus 与 gitWrite 共享状态迁移
 *    stage / unstage / commit / push / switchBranch、upstream 展示、push ahead→0 与多余字段拒绝、
 *    remotes 白名单、显式 remote+branch 的 target/审计、短 hash 摘要、
 *    缺 session / 非 git / 参数错误语义。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

function compileTs(file) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadTsModule(file, deps = {}) {
  const js = compileTs(file);
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`git-write selftest: 未注入依赖 ${spec}（来自 ${file}）`);
  });
  return mod.exports;
}

// ── 内存 React / 最小节点树 ────────────────────────────────────────────────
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

let activeElement = null;
const focused = [];

function isFocusableNode(node) {
  const props = node.props ?? {};
  if (props.hidden === true) return false;
  // createUiStub 的 Button / Textarea / Input 是函数组件替身（真实渲染后是原生控件）。
  const typeName = typeof node.type === 'function' ? node.type.name : node.type;
  if ((node.type === 'button' || typeName === 'Button') && !props.disabled) return true;
  if (props.href !== undefined) return true;
  if ((node.type === 'input' || typeName === 'Input') && !props.disabled && props.type !== 'hidden') return true;
  if (node.type === 'select' && !props.disabled) return true;
  if ((node.type === 'textarea' || typeName === 'Textarea') && !props.disabled) return true;
  if (props.tabIndex !== undefined && props.tabIndex !== -1) return true;
  return false;
}

function queryAllIn(node, selector) {
  const all = walk(node).filter((child) => child !== node);
  const text = String(selector).trim();
  if (text === FOCUSABLE_SELECTOR) {
    return all.filter((child) => child.isConnected && isFocusableNode(child));
  }
  const attr = /^\[([\w-]+)="([^"]*)"\]$/.exec(text);
  if (attr) return all.filter((child) => String(child.props?.[attr[1]] ?? '') === attr[2]);
  throw new Error(`git-write selftest: 未支持的 querySelector ${text}`);
}

const FOCUSABLE_SELECTOR = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function augmentTree(root) {
  for (const node of walk(root)) {
    if (!node || typeof node !== 'object') continue;
    node.isConnected = true;
    node.hasAttribute = (name) => {
      if (name === 'disabled') return node.props?.disabled === true || node.props?.disabled === '';
      if (name === 'hidden') return node.props?.hidden === true;
      return false;
    };
    node.contains = (child) => child === node || walk(node).includes(child);
    node.focus = () => {
      activeElement = node;
      focused.push(node);
    };
    node.querySelector = (selector) => queryAllIn(node, selector)[0] ?? null;
    node.querySelectorAll = (selector) => queryAllIn(node, selector);
    if (node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = node;
  }
  return root;
}

/**
 * 展开无 hooks 的函数组件（如本地 GitEntryGroup 与 createUiStub 的 Button/Textarea），
 * 让 testid / focus 语义与真实 DOM 对齐；需要 hook 槽的组件（GitWriteDialog）不展开。
 */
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

function createHookHarness() {
  const slots = [];
  let cursor = 0;
  let pending = [];
  const deps = [];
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
    unmount() {
      for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
      cleanups.length = 0;
      deps.length = 0;
      slots.length = 0;
      pending = [];
      cursor = 0;
    },
    reset() {
      cleanups.length = 0;
      deps.length = 0;
      slots.length = 0;
      pending = [];
      cursor = 0;
    },
  };
}

function makeTrigger(label) {
  const trigger = { label, isConnected: true };
  trigger.focus = () => {
    activeElement = trigger;
    focused.push(trigger);
  };
  return trigger;
}

const originalDocument = globalThis.document;
const savedWindow = globalThis.window;
globalThis.document = {
  get activeElement() { return activeElement; },
};

// ── ① 文案：zh/en 成对、占位符一致、可切 locale ────────────────────────────
let locale = 'zh';
const writeTexts = loadTsModule(resolve(here, 'git-write-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const statusTexts = loadTsModule(resolve(here, 'git-status-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
{
  const zhKeys = Object.keys(writeTexts.ZH).sort();
  const enKeys = Object.keys(writeTexts.EN).sort();
  assert.deepEqual(enKeys, zhKeys, 'git-write-texts：zh/en 键集合必须完全一致');
  assert.ok(zhKeys.length >= 30, '覆盖按钮/标题/摘要/错误/计数等文案');
  const placeholders = (value) => [...String(value).matchAll(/\{(\d+)\}/g)]
    .map((m) => m[1]).sort().join(',');
  for (const key of zhKeys) {
    assert.ok(String(writeTexts.ZH[key]).trim().length > 0, `${key} zh 非空`);
    assert.ok(String(writeTexts.EN[key]).trim().length > 0, `${key} en 非空`);
    assert.equal(placeholders(writeTexts.EN[key]), placeholders(writeTexts.ZH[key]), `${key} 占位符成对`);
  }
  assert.equal(writeTexts.tGitWrite('stageButton'), '暂存');
  assert.equal(writeTexts.tGitWrite('stageSummary', 2), '将暂存 2 个文件：');
  locale = 'en';
  assert.equal(writeTexts.tGitWrite('stageButton'), 'Stage');
  assert.equal(writeTexts.tGitWrite('writeErrorPrefix', 'boom'), 'Operation failed: boom');
  locale = 'zh';
  assert.equal(writeTexts.tGitWrite('writeErrorPrefix', 'boom'), '操作失败：boom');
  assert.equal(writeTexts.tGitWrite('pushButton'), '推送');
  assert.equal(writeTexts.tGitWrite('pushSummary', 'origin/main'), '将推送到 origin/main');
  assert.equal(writeTexts.tGitWrite('pushConfirmAria', 'origin/main'), '输入小写 push 以确认推送到 origin/main');
  assert.equal(writeTexts.tGitWrite('pushChangeTarget'), '改目标');
  assert.equal(writeTexts.tGitWrite('pushRemoteLabel'), '远程仓库');
  assert.equal(writeTexts.tGitWrite('pushBranchLabel'), '本地分支');
  assert.equal(writeTexts.tGitWrite('pushSelectTargetTitle'), '未配置上游分支，可选择远程与本地分支推送');
  assert.equal(writeTexts.tGitWrite('switchBranchButton'), '切换分支');
  assert.equal(writeTexts.tGitWrite('switchBranchSummary', 'r12-feature'), '将切换到本地分支 r12-feature');
  assert.equal(writeTexts.tGitWrite('successSwitchBranch', 'r12-feature'), '已切换到 r12-feature');
  locale = 'en';
  assert.equal(writeTexts.tGitWrite('pushButton'), 'Push');
  assert.equal(writeTexts.tGitWrite('pushSummary', 'origin/main'), 'Push to origin/main');
  assert.match(writeTexts.tGitWrite('pushConfirmAria', 'origin/main'), /lowercase push/);
  assert.equal(writeTexts.tGitWrite('pushChangeTarget'), 'Change target');
  assert.equal(writeTexts.tGitWrite('pushRemoteLabel'), 'Remote');
  assert.equal(writeTexts.tGitWrite('pushBranchLabel'), 'Local branch');
  assert.match(writeTexts.tGitWrite('pushSelectTargetTitle'), /No upstream configured/);
  assert.equal(writeTexts.tGitWrite('switchBranchButton'), 'Switch branch');
  assert.equal(writeTexts.tGitWrite('switchBranchSummary', 'r12-feature'), 'Switch to local branch r12-feature');
  assert.equal(writeTexts.tGitWrite('successSwitchBranch', 'r12-feature'), 'Switched to r12-feature');
  locale = 'zh';
}

// ── ② GitWriteDialog：加载真实 useDialogFocus（shared.tsx） ─────────────────
const dialogHarness = createHookHarness();
const uiStub = createUiStub(createElement);
const noopFn = () => null;
const shared = loadTsModule(resolve(here, 'components', 'shared.tsx'), {
  react: dialogHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': uiStub,
  '../../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
  '../view-model': { formatClock: () => '', statusTone: () => 'neutral' },
  '../types': {},
  './ApprovalScopeControl': { __esModule: true, default: noopFn },
  '../texts': { lt: (key) => key },
  './shared-step-row': { ConclusionCopyButton: noopFn, ToolOutputCopyButton: noopFn, StepRow: noopFn, looksBinaryText: () => false, clipPreviewText: (value) => value, formatFileSize: () => '' },
  './shared-rewind': { RevertControl: noopFn, rewindCheckpoints: () => [], rewindRequestOf: () => null, RewindCheckpointList: noopFn, RewindScopePicker: noopFn, StepActionMenu: noopFn, RewindFeedback: noopFn, setWorkbenchPortal: () => {} },
});
assert.equal(typeof shared.useDialogFocus, 'function', '复用项目 shared.useDialogFocus');

const dialogModule = loadTsModule(resolve(here, 'components', 'GitWriteDialog.tsx'), {
  react: dialogHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': uiStub,
  '../git-write-texts': writeTexts,
  './shared': shared,
});
const GitWriteDialog = dialogModule.default;
assert.equal(typeof GitWriteDialog, 'function');

function renderDialog(props) {
  dialogHarness.begin();
  const tree = expandComponents(GitWriteDialog(props));
  augmentTree(tree);
  dialogHarness.flush();
  return tree;
}

// ②-1 stage：动作/精确路径列表/焦点落在主控件/需明确点击确认/Esc 取消/归还焦点
{
  dialogHarness.reset();
  activeElement = null;
  focused.length = 0;
  const trigger = makeTrigger('stage-trigger');
  const calls = [];
  const props = {
    sessionId: 'sess-1',
    action: 'stage',
    paths: ['src/utils/format.ts'],
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  const tree = renderDialog(props);
  const dialog = byTestId(tree, 'git-write-dialog')[0];
  assert.ok(dialog, '渲染 git-write-dialog');
  assert.equal(dialog.props.role, 'dialog');
  assert.equal(dialog.props['aria-modal'], 'true');
  assert.ok(dialog.props['aria-label'] && dialog.props['aria-label'].length > 0, 'aria-label 非空');
  assert.equal(dialog.props['data-action'], 'stage');
  assert.equal(byTestId(tree, 'git-write-summary').length, 1);
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /暂存 1 个文件/);
  const paths = byTestId(tree, 'git-write-paths');
  assert.equal(paths.length, 1, 'stage 显示精确路径列表');
  assert.deepEqual(
    walk(paths[0]).filter((n) => n.props?.['data-path']).map((n) => n.props['data-path']),
    ['src/utils/format.ts'],
  );
  assert.equal(byTestId(tree, 'git-write-message').length, 0, 'stage 不渲染提交消息框');
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false);
  assert.equal(byTestId(tree, 'git-write-cancel').length, 1);
  assert.equal(byTestId(tree, 'git-write-error').length, 0);
  assert.equal(activeElement?.props?.['data-testid'], 'git-write-confirm', '焦点进入主控件（确认按钮）');
  assert.equal(calls.length, 0, '打开弹窗不得自动提交，必须用户明确点击');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { sessionId: 'sess-1', action: 'stage', paths: ['src/utils/format.ts'] });
  assert.equal('message' in calls[0], false, 'stage 输入不带 message');

  // Tab 焦点环绕（真实 useDialogFocus）：从最后一个（confirm）回到第一个（cancel）。
  const prevented = [];
  dialog.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() { prevented.push(1); }, stopPropagation() {} });
  assert.equal(prevented.length, 1, 'Tab 在末项必须被拦截');
  assert.equal(activeElement?.props?.['data-testid'], 'git-write-cancel', 'Tab 环绕到第一个可聚焦项');

  // Esc → onCancel
  dialog.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(calls.includes('cancel'), 'Esc 触发取消');
  // 父组件收起弹窗（卸载）后焦点归还触发按钮
  dialogHarness.unmount();
  assert.equal(activeElement, trigger, '取消后焦点归还触发按钮');
  assert.ok(focused.includes(trigger));
}

// ②-2 unstage：多路径精确列表与确认输入
{
  dialogHarness.reset();
  activeElement = null;
  const calls = [];
  const trigger = makeTrigger('unstage-trigger');
  const props = {
    sessionId: 'sess-2',
    action: 'unstage',
    paths: ['src/index.ts', 'src/a b.ts'],
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  const tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-dialog')[0].props['data-action'], 'unstage');
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /取消暂存 2 个文件/);
  assert.deepEqual(
    walk(byTestId(tree, 'git-write-paths')[0]).filter((n) => n.props?.['data-path']).map((n) => n.props['data-path']),
    ['src/index.ts', 'src/a b.ts'],
    '精确路径列表含空格路径，逐条一致',
  );
  assert.equal(byTestId(tree, 'git-write-message').length, 0);
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { sessionId: 'sess-2', action: 'unstage', paths: ['src/index.ts', 'src/a b.ts'] });
  dialogHarness.unmount();
}

// ②-3 commit：消息框主控件、空/空白禁用、201 字禁用、200 字（trim）可用、确认传 trim 后消息
{
  dialogHarness.reset();
  activeElement = null;
  const calls = [];
  const trigger = makeTrigger('commit-trigger');
  const props = {
    sessionId: 'sess-3',
    action: 'commit',
    paths: ['src/index.ts', 'src/a.ts'],
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  let tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-dialog')[0].props['data-action'], 'commit');
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /将提交 2 个已暂存文件/);
  assert.equal(byTestId(tree, 'git-write-paths').length, 0, 'commit 不渲染路径列表');
  assert.equal(byTestId(tree, 'git-write-message').length, 1);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '空消息禁用提交');
  assert.equal(activeElement?.props?.['data-testid'], 'git-write-message', '焦点进入主控件（消息框）');
  assert.equal(calls.length, 0, '空消息点击无效');

  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 0, '禁用态点击不得提交');

  // 纯空白：trim 后为空 → 仍禁用
  byTestId(tree, 'git-write-message')[0].props.onChange({ target: { value: '   \n\t ' } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, 'trim 后为空仍禁用');
  assert.match(textOf(byTestId(tree, 'git-write-message-count')[0]), /^0\/200$/);

  // 201 字 → 禁用并提示
  byTestId(tree, 'git-write-message')[0].props.onChange({ target: { value: 'a'.repeat(201) } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '超过 200 字禁用');
  assert.match(textOf(tree), /不能超过 200 字/);
  assert.match(textOf(byTestId(tree, 'git-write-message-count')[0]), /^201\/200$/);

  // 200 字 + 首尾空白 → trim 后正好 200 → 可用
  const trimmed = 'b'.repeat(200);
  byTestId(tree, 'git-write-message')[0].props.onChange({ target: { value: `  ${trimmed}  ` } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false, 'trim 后 200 字可用');
  assert.match(textOf(byTestId(tree, 'git-write-message-count')[0]), /^200\/200$/);
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { sessionId: 'sess-3', action: 'commit', message: trimmed }, '确认提交发送 trim 后消息');
  assert.equal('paths' in calls[0], false, 'commit 输入不带 paths');
  dialogHarness.unmount();
}

// ②-4 失败保留在弹窗内 + busy 期间按钮禁用 / busy 提示 / 不得取消或重复提交
{
  dialogHarness.reset();
  activeElement = null;
  const trigger = makeTrigger('error-trigger');
  const tree = renderDialog({
    sessionId: 'sess-4',
    action: 'stage',
    paths: ['src/x.ts'],
    error: '工作区只读',
    onCancel: () => { throw new Error('error 态不得被 Esc 取消'); },
    onConfirm: () => { throw new Error('error 态不得确认'); },
    returnFocusRef: { current: trigger },
  });
  assert.equal(byTestId(tree, 'git-write-dialog').length, 1, '失败后弹窗保持打开');
  assert.equal(byTestId(tree, 'git-write-error').length, 1, '显示 git-write-error');
  assert.match(textOf(byTestId(tree, 'git-write-error')[0]), /工作区只读/);
  dialogHarness.unmount();

  dialogHarness.reset();
  activeElement = null;
  let cancelled = 0;
  let confirmed = 0;
  const busyTree = renderDialog({
    sessionId: 'sess-4',
    action: 'stage',
    paths: ['src/x.ts'],
    busy: true,
    error: null,
    onCancel: () => { cancelled += 1; },
    onConfirm: () => { confirmed += 1; },
  });
  const busyDialog = byTestId(busyTree, 'git-write-dialog')[0];
  assert.equal(busyDialog.props['aria-busy'], 'true');
  assert.equal(byTestId(busyTree, 'git-write-confirm')[0].props.disabled, true, 'busy 时确认禁用');
  assert.equal(byTestId(busyTree, 'git-write-cancel')[0].props.disabled, true, 'busy 时取消禁用');
  assert.match(textOf(busyTree), /正在写入/);
  byTestId(busyTree, 'git-write-confirm')[0].props.onClick();
  busyDialog.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(confirmed, 0, 'busy 时点击确认不得重复提交');
  assert.equal(cancelled, 0, 'busy 时 Esc 不得取消');
  dialogHarness.unmount();
}

// ②-5 validateGitWriteMessage 纯函数边界
{
  assert.deepEqual(dialogModule.validateGitWriteMessage('  hi  '), { ok: true, message: 'hi' });
  assert.deepEqual(dialogModule.validateGitWriteMessage('   '), { ok: false, reason: 'empty' });
  assert.deepEqual(dialogModule.validateGitWriteMessage('x'.repeat(201)), { ok: false, reason: 'too_long' });
  assert.deepEqual(dialogModule.validateGitWriteMessage(` ${'x'.repeat(200)} `), { ok: true, message: 'x'.repeat(200) });
  assert.equal(dialogModule.GIT_WRITE_MESSAGE_MAX_LENGTH, 200);
}

// ②-6 push：目标必须展示、必须逐字输入小写 push、错误与 busy 不放行、输入不带多余字段
{
  dialogHarness.reset();
  activeElement = null;
  focused.length = 0;
  const trigger = makeTrigger('push-trigger');
  const calls = [];
  const baseProps = {
    sessionId: 'sess-push',
    action: 'push',
    paths: [],
    target: 'origin/main',
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  let tree = renderDialog(baseProps);
  assert.equal(byTestId(tree, 'git-write-dialog')[0].props['data-action'], 'push');
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /origin\/main/, '摘要必须露出远程目标');
  assert.equal(textOf(byTestId(tree, 'git-write-dialog-push-target')[0]), 'origin/main', '弹窗展示 upstream');
  assert.equal(byTestId(tree, 'git-push-target-change').length, 1, '有 upstream 时提供改目标入口');
  assert.equal(byTestId(tree, 'git-push-remote').length, 0, '默认路径不提前显示远程 selector');
  assert.equal(byTestId(tree, 'git-push-branch').length, 0, '默认路径不提前显示分支 selector');
  const input = byTestId(tree, 'git-write-push-confirm-input')[0];
  assert.ok(input, '渲染 push 确认输入框');
  assert.match(String(input.props['aria-label']), /小写 push/, 'aria-label 使用新文案');
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '空输入禁用确认');
  assert.equal(byTestId(tree, 'git-write-paths').length, 0, 'push 不展示路径列表');
  assert.equal(activeElement?.props?.['data-testid'], 'git-write-push-confirm-input', '焦点进入 push 输入框');

  input.props.onChange({ target: { value: '' } });
  tree = renderDialog(baseProps);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '空串禁用确认');

  byTestId(tree, 'git-write-push-confirm-input')[0].props.onChange({ target: { value: 'PUSH' } });
  tree = renderDialog(baseProps);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '大写 PUSH 不放行');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 0, '错字点击不得确认');

  byTestId(tree, 'git-write-push-confirm-input')[0].props.onChange({ target: { value: ' push ' } });
  tree = renderDialog(baseProps);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '带空白的 push 不放行');

  byTestId(tree, 'git-write-push-confirm-input')[0].props.onChange({ target: { value: 'push' } });
  tree = renderDialog(baseProps);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false, '小写 push 才启用确认');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { sessionId: 'sess-push', action: 'push' }, 'push 只发 sessionId + action');
  assert.equal('paths' in calls[0], false, 'push 不带 paths');
  assert.equal('message' in calls[0], false, 'push 不带 message');

  const pushDialog = byTestId(tree, 'git-write-dialog')[0];
  pushDialog.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(calls.includes('cancel'), 'push 弹窗 Esc 仍可取消');
  dialogHarness.unmount();
  assert.equal(activeElement, trigger, 'push 弹窗取消后归还焦点');

  dialogHarness.reset();
  activeElement = null;
  const errorTree = renderDialog({
    ...baseProps,
    error: '远程拒绝',
    returnFocusRef: undefined,
  });
  assert.equal(byTestId(errorTree, 'git-write-error').length, 1, 'push 错误保留在弹窗内');
  assert.match(textOf(byTestId(errorTree, 'git-write-error')[0]), /远程拒绝/);
  dialogHarness.unmount();

  dialogHarness.reset();
  activeElement = null;
  let pushCancelled = 0;
  let pushConfirmed = 0;
  let busyTree = renderDialog({
    ...baseProps,
    busy: true,
    error: null,
    onCancel: () => { pushCancelled += 1; },
    onConfirm: () => { pushConfirmed += 1; },
    returnFocusRef: undefined,
  });
  byTestId(busyTree, 'git-write-push-confirm-input')[0].props.onChange({ target: { value: 'push' } });
  busyTree = renderDialog({
    ...baseProps,
    busy: true,
    error: null,
    onCancel: () => { pushCancelled += 1; },
    onConfirm: () => { pushConfirmed += 1; },
    returnFocusRef: undefined,
  });
  assert.equal(byTestId(busyTree, 'git-write-confirm')[0].props.disabled, true, '输入正确但 busy 仍禁用');
  assert.equal(byTestId(busyTree, 'git-write-cancel')[0].props.disabled, true, 'busy 禁用取消');
  byTestId(busyTree, 'git-write-dialog')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(pushCancelled, 0, 'busy 时 Esc 不取消');
  assert.equal(pushConfirmed, 0, 'busy 时不确认');
  dialogHarness.unmount();
}

// ②-6b 有 upstream 时「改目标」：默认目标不隐藏，选满 remote/branch 后才发显式 payload
{
  dialogHarness.reset();
  activeElement = null;
  focused.length = 0;
  const trigger = makeTrigger('push-change-trigger');
  const calls = [];
  const props = {
    sessionId: 'sess-push-change',
    action: 'push',
    paths: [],
    target: 'origin/main',
    remotes: ['origin', 'upstream'],
    branches: ['develop', 'main', 'r12-feature'],
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  let tree = renderDialog(props);
  assert.equal(textOf(byTestId(tree, 'git-write-dialog-push-target')[0]), 'origin/main');
  byTestId(tree, 'git-push-target-change')[0].props.onClick();
  tree = renderDialog(props);
  assert.equal(textOf(byTestId(tree, 'git-write-dialog-push-target')[0]), 'origin/main', '改目标后仍显示默认目标');
  assert.equal(byTestId(tree, 'git-write-push-confirm-input').length, 0, '显式路径不要求输入 push');
  assert.deepEqual(
    walk(byTestId(tree, 'git-push-remote')[0]).filter((node) => node.props?.['data-remote']).map((node) => node.props['data-remote']),
    ['origin', 'upstream'],
    '远程只列 status.remotes 真实值',
  );
  assert.deepEqual(
    walk(byTestId(tree, 'git-push-branch')[0]).filter((node) => node.props?.['data-branch']).map((node) => node.props['data-branch']),
    ['develop', 'main', 'r12-feature'],
    '分支只列 status.branches 真实值',
  );
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '未选满时确认禁用');
  byTestId(tree, 'git-push-remote')[0].props.onChange({ target: { value: 'origin' } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '只选远程仍禁用');
  byTestId(tree, 'git-push-branch')[0].props.onChange({ target: { value: 'main' } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false, '两项都选后确认可用');
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /origin\/main/, '摘要显示显式目标');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    sessionId: 'sess-push-change',
    action: 'push',
    remote: 'origin',
    branch: 'main',
  }, '改目标提交显式 remote/branch');
  assert.equal('paths' in calls[0], false, '显式 push 不带 paths');
  assert.equal('message' in calls[0], false, '显式 push 不带 message');
  dialogHarness.unmount();
  assert.equal(activeElement, trigger, '改目标弹窗取消/关闭后归还焦点');
}

// ②-6c 无 upstream：必须成对选择，焦点落在远程选择；失败/busy/Esc 语义不变
{
  dialogHarness.reset();
  activeElement = null;
  focused.length = 0;
  const trigger = makeTrigger('push-explicit-trigger');
  const calls = [];
  const props = {
    sessionId: 'sess-push-explicit',
    action: 'push',
    paths: [],
    target: '',
    remotes: ['origin'],
    branches: ['develop', 'main'],
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  let tree = renderDialog(props);
  assert.equal(textOf(byTestId(tree, 'git-write-dialog-push-target')[0]), '未配置上游分支', '无 upstream 目标如实提示');
  assert.equal(byTestId(tree, 'git-push-target-change').length, 0, '无 upstream 时无需改目标按钮');
  assert.equal(activeElement?.props?.['data-testid'], 'git-push-remote', '显式路径焦点进入远程选择');
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '未选择时确认禁用');
  assert.deepEqual(
    walk(byTestId(tree, 'git-push-remote')[0]).filter((node) => node.props?.['data-remote']).map((node) => node.props['data-remote']),
    ['origin'],
  );
  assert.deepEqual(
    walk(byTestId(tree, 'git-push-branch')[0]).filter((node) => node.props?.['data-branch']).map((node) => node.props['data-branch']),
    ['develop', 'main'],
  );

  // 只选一项不放行（远程 → 分支两个方向都覆盖）
  byTestId(tree, 'git-push-remote')[0].props.onChange({ target: { value: 'origin' } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, true, '只选远程不放行');
  byTestId(tree, 'git-push-branch')[0].props.onChange({ target: { value: 'main' } });
  tree = renderDialog(props);
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false, '远程+分支齐全才放行');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.deepEqual(calls[0], {
    sessionId: 'sess-push-explicit',
    action: 'push',
    remote: 'origin',
    branch: 'main',
  }, '无 upstream 提交显式 payload');

  const pushDialog = byTestId(tree, 'git-write-dialog')[0];
  pushDialog.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(calls.includes('cancel'), '显式 push 弹窗 Esc 仍可取消');
  dialogHarness.unmount();
  assert.equal(activeElement, trigger, '显式 push 取消后归还焦点');

  dialogHarness.reset();
  activeElement = null;
  let explicitCancelled = 0;
  let explicitConfirmed = 0;
  let errorTree = renderDialog({
    ...props,
    remotes: [],
    branches: [],
    error: '远程拒绝',
    returnFocusRef: undefined,
  });
  assert.equal(byTestId(errorTree, 'git-write-error').length, 1, '显式 push 错误保留在弹窗内');
  assert.match(textOf(errorTree), /远程拒绝/);
  assert.match(textOf(byTestId(errorTree, 'git-push-explicit-hint')[0]), /没有可用的远程或本地分支/);
  assert.equal(byTestId(errorTree, 'git-push-remote')[0].props.disabled, true, '无远程候选时 selector disabled');
  assert.equal(byTestId(errorTree, 'git-push-branch')[0].props.disabled, true, '无分支候选时 selector disabled');
  dialogHarness.unmount();

  dialogHarness.reset();
  activeElement = null;
  const busyProps = {
    ...props,
    busy: true,
    error: null,
    onCancel: () => { explicitCancelled += 1; },
    onConfirm: () => { explicitConfirmed += 1; },
    returnFocusRef: undefined,
  };
  let busyTree = renderDialog(busyProps);
  byTestId(busyTree, 'git-push-remote')[0].props.onChange({ target: { value: 'origin' } });
  busyTree = renderDialog(busyProps);
  byTestId(busyTree, 'git-push-branch')[0].props.onChange({ target: { value: 'main' } });
  busyTree = renderDialog(busyProps);
  assert.equal(byTestId(busyTree, 'git-write-confirm')[0].props.disabled, true, '显式目标选满但 busy 仍禁用');
  assert.equal(byTestId(busyTree, 'git-push-remote')[0].props.disabled, true, 'busy 禁用远程选择');
  assert.equal(byTestId(busyTree, 'git-push-branch')[0].props.disabled, true, 'busy 禁用分支选择');
  byTestId(busyTree, 'git-write-dialog')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  byTestId(busyTree, 'git-write-confirm')[0].props.onClick();
  assert.equal(explicitCancelled, 0, 'busy 时 Esc 不取消');
  assert.equal(explicitConfirmed, 0, 'busy 时不确认');
  dialogHarness.unmount();
}

// ②-7 switchBranch：目标展示、只发 sessionId + action + branch、Esc 取消、错误与 busy 不放行
{
  dialogHarness.reset();
  activeElement = null;
  focused.length = 0;
  const trigger = makeTrigger('switch-trigger');
  const calls = [];
  const baseProps = {
    sessionId: 'sess-switch',
    action: 'switchBranch',
    paths: [],
    target: 'r12-feature',
    onCancel: () => calls.push('cancel'),
    onConfirm: (input) => calls.push(input),
    returnFocusRef: { current: trigger },
  };
  let tree = renderDialog(baseProps);
  const dialog = byTestId(tree, 'git-write-dialog')[0];
  assert.equal(dialog.props['data-action'], 'switchBranch');
  assert.match(textOf(byTestId(tree, 'git-write-summary')[0]), /r12-feature/, '摘要露出目标分支');
  assert.equal(textOf(byTestId(tree, 'git-write-branch-target')[0]), 'r12-feature', '弹窗展示目标分支');
  assert.match(textOf(byTestId(tree, 'git-write-branch-hint')[0]), /不会自动 stash/, '明确不自动 stash');
  assert.equal(byTestId(tree, 'git-write-paths').length, 0, 'switchBranch 不展示路径列表');
  assert.equal(byTestId(tree, 'git-write-message').length, 0, 'switchBranch 不展示提交消息框');
  assert.equal(byTestId(tree, 'git-write-push-confirm-input').length, 0, 'switchBranch 不展示 push 确认输入');
  assert.equal(byTestId(tree, 'git-write-confirm')[0].props.disabled, false);
  assert.equal(activeElement?.props?.['data-testid'], 'git-write-confirm', '焦点进入确认按钮');
  assert.equal(calls.length, 0, '打开弹窗不得自动切换');
  byTestId(tree, 'git-write-confirm')[0].props.onClick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { sessionId: 'sess-switch', action: 'switchBranch', branch: 'r12-feature' });
  assert.equal('paths' in calls[0], false, 'switchBranch 不带 paths');
  assert.equal('message' in calls[0], false, 'switchBranch 不带 message');

  dialog.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(calls.includes('cancel'), 'switchBranch 弹窗 Esc 仍可取消');
  dialogHarness.unmount();
  assert.equal(activeElement, trigger, 'switchBranch 取消后归还焦点');

  dialogHarness.reset();
  activeElement = null;
  const errorTree = renderDialog({ ...baseProps, error: '分支已被占用', returnFocusRef: undefined });
  assert.equal(byTestId(errorTree, 'git-write-branch-target').length, 1, '失败后目标仍在');
  assert.match(textOf(byTestId(errorTree, 'git-write-error')[0]), /分支已被占用/, '失败显示主进程错误');
  dialogHarness.unmount();

  dialogHarness.reset();
  activeElement = null;
  let cancelled = 0;
  let confirmed = 0;
  const busyTree = renderDialog({
    ...baseProps,
    busy: true,
    error: null,
    onCancel: () => { cancelled += 1; },
    onConfirm: () => { confirmed += 1; },
    returnFocusRef: undefined,
  });
  assert.equal(byTestId(busyTree, 'git-write-confirm')[0].props.disabled, true, 'busy 禁用确认');
  assert.equal(byTestId(busyTree, 'git-write-cancel')[0].props.disabled, true, 'busy 禁用取消');
  byTestId(busyTree, 'git-write-confirm')[0].props.onClick();
  byTestId(busyTree, 'git-write-dialog')[0].props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(confirmed, 0, 'busy 时不得重复确认');
  assert.equal(cancelled, 0, 'busy 时 Esc 不取消');
  dialogHarness.unmount();
}

// ── ③ GitStatusPane：有/无 props 的按钮出现/不出现 + 写流程 ─────────────────
const paneHarness = createHookHarness();
function GitWriteDialogMarker() { return null; }
const paneModule = loadTsModule(resolve(here, 'components', 'GitStatusPane.tsx'), {
  react: paneHarness.react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../git-write-texts': writeTexts,
  '../git-status-texts': statusTexts,
  './GitWriteDialog': { __esModule: true, default: GitWriteDialogMarker },
    './GitWorktreePanel': { GitWorktreePanel: () => null },
  '../api': { revealWorkspacePath: async () => ({ ok: true }) },
  './git-review-context-menu': loadTsModule(resolve(here, 'components', 'git-review-context-menu.tsx'), {
    react: paneHarness.react,
    'lucide-react': createLucideStub(createElement),
    '../../ui': createUiStub(createElement),
  }),
});
const GitStatusPane = paneModule.GitStatusPane;

const statusFixture = {
  isGitRepo: true,
  branch: 'develop',
  branches: ['develop', 'main', 'r12-feature'],
  remotes: ['origin'],
  upstream: 'origin/main',
  dirtyCount: 3,
  ahead: 2,
  behind: 0,
  entries: [
    { path: 'src/index.ts', status: 'M', staged: true },
    { path: 'src/utils/format.ts', status: 'M', staged: false },
    { path: 'src/components/GitStatusPane.tsx', status: '?', staged: false },
  ],
};

function renderPane(props) {
  paneHarness.begin();
  const tree = expandComponents(GitStatusPane(props), new Set([GitWriteDialogMarker]));
  augmentTree(tree);
  paneHarness.flush();
  return tree;
}

function paneDialog(tree) {
  return walk(tree).find((node) => node.type === GitWriteDialogMarker) ?? null;
}

// ③-1 旧调用（无新 props）：DOM/行为不变，不出现任何写入口
{
  paneHarness.reset();
  activeElement = null;
  const previews = [];
  const tree = renderPane({ status: statusFixture, onPreviewFile: (path) => previews.push(path) });
  assert.equal(byTestId(tree, 'git-status-entry').length, 3, '保留原 git-status-entry');
  assert.equal(byTestId(tree, 'git-write-stage').length, 0, '旧调用无暂存按钮');
  assert.equal(byTestId(tree, 'git-write-unstage').length, 0, '旧调用无取消暂存按钮');
  assert.equal(byTestId(tree, 'git-write-commit').length, 0, '旧调用无提交按钮');
  assert.equal(paneDialog(tree), null, '旧调用不渲染写弹窗');
  assert.equal(byTestId(tree, 'git-status-refresh').length, 0, '无 onRefresh 时仍不渲染刷新');
  // 旧 DOM：li 直接包预览 button，没有额外 flex 包裹层
  const entryItems = walk(tree).filter((node) => node.type === 'li'
    && node.children?.length === 1 && node.children[0].props?.['data-testid'] === 'git-status-entry');
  assert.equal(entryItems.length, 3, '旧调用 li > button 结构完全不变');
  byTestId(tree, 'git-status-entry')[1].props.onClick();
  assert.deepEqual(previews, ['src/utils/format.ts'], '预览点击行为不变');
}

// ③-2 仅单边新 props：不出写入口
{
  paneHarness.reset();
  const onlySession = renderPane({ status: statusFixture, sessionId: 'sess-1' });
  assert.equal(byTestId(onlySession, 'git-write-stage').length, 0, '缺 onGitWrite 不出按钮');
  assert.equal(byTestId(onlySession, 'git-write-unstage').length, 0);
  assert.equal(byTestId(onlySession, 'git-write-commit').length, 0);
  assert.equal(byTestId(onlySession, 'git-write-push').length, 0, '缺 onGitWrite 不出推送按钮');
  assert.equal(paneDialog(onlySession), null);

  paneHarness.reset();
  const onlyBridge = renderPane({ status: statusFixture, onGitWrite: async () => ({}) });
  assert.equal(byTestId(onlyBridge, 'git-write-stage').length, 0, '缺 sessionId 不出按钮');
  assert.equal(byTestId(onlyBridge, 'git-write-unstage').length, 0);
  assert.equal(byTestId(onlyBridge, 'git-write-commit').length, 0);
  assert.equal(byTestId(onlyBridge, 'git-write-push').length, 0, '缺 sessionId 不出推送按钮');
  assert.equal(paneDialog(onlyBridge), null);
}

// ③-3 双 props：逐行按钮、打开弹窗、busy、成功关闭 + onWritten + 审计摘要
{
  paneHarness.reset();
  activeElement = null;
  const writes = [];
  let resolveWrite = null;
  let rejectWrite = null;
  let written = 0;
  const onGitWrite = (input) => new Promise((resolvePromise, rejectPromise) => {
    writes.push(input);
    resolveWrite = resolvePromise;
    rejectWrite = rejectPromise;
  });
  const baseProps = {
    status: statusFixture,
    sessionId: 'sess-1',
    onGitWrite,
    onWritten: () => { written += 1; },
    onPreviewFile: () => {},
  };
  let tree = renderPane(baseProps);
  assert.equal(byTestId(tree, 'git-write-stage').length, 2, '每条未暂存变更行一个「暂存」');
  assert.equal(byTestId(tree, 'git-write-unstage').length, 1, '每条已暂存变更行一个「取消暂存」');
  assert.equal(byTestId(tree, 'git-write-commit').length, 1, '头部一个「提交已暂存」');
  assert.deepEqual(
    byTestId(tree, 'git-write-stage').map((node) => node.props['data-path']),
    ['src/utils/format.ts', 'src/components/GitStatusPane.tsx'],
  );
  assert.equal(byTestId(tree, 'git-write-unstage')[0].props['data-path'], 'src/index.ts');
  assert.equal(byTestId(tree, 'git-write-commit')[0].props.disabled, false);
  assert.equal(byTestId(tree, 'git-status-entry').length, 3, '保留原 git-status-entry');

  // 打开 stage 弹窗
  const stageButton = byTestId(tree, 'git-write-stage')[0];
  stageButton.props.onClick({ currentTarget: stageButton });
  tree = renderPane(baseProps);
  let dialog = paneDialog(tree);
  assert.ok(dialog, '点击暂存后渲染 GitWriteDialog');
  assert.equal(dialog.props.sessionId, 'sess-1');
  assert.equal(dialog.props.action, 'stage');
  assert.deepEqual(dialog.props.paths, ['src/utils/format.ts'], '单文件精确路径');
  assert.equal(dialog.props.busy, false);
  assert.equal(dialog.props.error, null);
  assert.equal(dialog.props.returnFocusRef.current, stageButton, '记录触发按钮用于焦点归还');

  // 用户确认 → 调 onGitWrite，进入 busy
  const pending = dialog.props.onConfirm({ sessionId: 'sess-1', action: 'stage', paths: ['src/utils/format.ts'] });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], { sessionId: 'sess-1', action: 'stage', paths: ['src/utils/format.ts'] });
  tree = renderPane(baseProps);
  dialog = paneDialog(tree);
  assert.equal(dialog.props.busy, true, '写操作期间弹窗 busy');
  assert.ok(byTestId(tree, 'git-write-stage').every((node) => node.props.disabled === true), '写操作期间行内暂存按钮 disabled');
  assert.equal(byTestId(tree, 'git-write-unstage')[0].props.disabled, true);
  assert.equal(byTestId(tree, 'git-write-commit')[0].props.disabled, true);
  // 在途重复确认被忽略
  dialog.props.onConfirm({ sessionId: 'sess-1', action: 'stage', paths: ['src/utils/format.ts'] });
  assert.equal(writes.length, 1, '在途重复确认不得再次调 onGitWrite');

  resolveWrite({
    action: 'stage',
    paths: ['src/utils/format.ts'],
    summary: 'Git 暂存：1 个文件',
    auditStepId: 'audit-7',
    auditOk: true,
  });
  await pending;
  tree = renderPane(baseProps);
  assert.equal(paneDialog(tree), null, '成功后关闭弹窗');
  assert.equal(written, 1, '成功后调用 onWritten（刷新 Git 状态）');
  const feedback = byTestId(tree, 'git-write-feedback');
  assert.equal(feedback.length, 1, '显示成功摘要');
  assert.match(textOf(feedback[0]), /Git 暂存：1 个文件/, '摘要来自返回值 summary');
  assert.match(textOf(feedback[0]), /audit-7/, '审计步骤来自 auditStepId');
  assert.equal(byTestId(tree, 'git-write-stage').every((node) => node.props.disabled === false), true, '成功后按钮恢复');
  assert.equal(byTestId(tree, 'git-write-stage').length, 2);

  // 失败：弹窗保留并显示可读错误，不调用 onWritten
  const stageButton2 = byTestId(tree, 'git-write-stage')[0];
  stageButton2.props.onClick({ currentTarget: stageButton2 });
  tree = renderPane(baseProps);
  dialog = paneDialog(tree);
  const failing = dialog.props.onConfirm({ sessionId: 'sess-1', action: 'stage', paths: ['src/utils/format.ts'] });
  rejectWrite(new Error('工作区只读'));
  await failing;
  tree = renderPane(baseProps);
  dialog = paneDialog(tree);
  assert.ok(dialog, '失败后弹窗不得关闭');
  assert.equal(dialog.props.error, '工作区只读', '错误来自抛出的 Error.message');
  assert.equal(dialog.props.busy, false);
  assert.equal(written, 1, '失败不得调用 onWritten');

  // 取消 → 关闭弹窗
  dialog.props.onCancel();
  tree = renderPane(baseProps);
  assert.equal(paneDialog(tree), null, '取消关闭弹窗');

  // commit：带已暂存路径计数，确认输入 action=commit
  const commitButton = byTestId(tree, 'git-write-commit')[0];
  commitButton.props.onClick({ currentTarget: commitButton });
  tree = renderPane(baseProps);
  dialog = paneDialog(tree);
  assert.equal(dialog.props.action, 'commit');
  assert.deepEqual(dialog.props.paths, ['src/index.ts'], 'commit 携带已暂存路径用于摘要');
  const committing = dialog.props.onConfirm({ sessionId: 'sess-1', action: 'commit', message: 'feat: mock' });
  assert.deepEqual(writes.at(-1), { sessionId: 'sess-1', action: 'commit', message: 'feat: mock' });
  resolveWrite({
    action: 'commit',
    commit: 'abcdef0123456789abcdef0123456789abcdef01',
    summary: 'Git 提交：abcdef0',
    auditStepId: 'audit-8',
    auditOk: true,
  });
  await committing;
  tree = renderPane(baseProps);
  assert.equal(paneDialog(tree), null);
  assert.equal(written, 2);
  assert.match(textOf(byTestId(tree, 'git-write-feedback')[0]), /Git 提交：abcdef0/);

  // unstage：点击已暂存行 → dialog action=unstage，路径精确
  const unstageButton = byTestId(tree, 'git-write-unstage')[0];
  unstageButton.props.onClick({ currentTarget: unstageButton });
  tree = renderPane(baseProps);
  dialog = paneDialog(tree);
  assert.equal(dialog.props.action, 'unstage');
  assert.deepEqual(dialog.props.paths, ['src/index.ts']);
  const unstaging = dialog.props.onConfirm({ sessionId: 'sess-1', action: 'unstage', paths: ['src/index.ts'] });
  assert.deepEqual(writes.at(-1), { sessionId: 'sess-1', action: 'unstage', paths: ['src/index.ts'] });
  resolveWrite({ action: 'unstage', paths: ['src/index.ts'], summary: 'Git 取消暂存：1 个文件', auditStepId: '', auditOk: false });
  await unstaging;
  tree = renderPane(baseProps);
  assert.equal(paneDialog(tree), null);
  assert.equal(written, 3);
  assert.match(textOf(byTestId(tree, 'git-write-feedback')[0]), /审计未完成/, 'auditOk=false 如实提示，不伪造审计 id');
}

// ③-4 无已暂存文件时提交按钮 disabled；无 staging 路径时 commit 确认带空数组仍不崩
{
  paneHarness.reset();
  const noStaged = {
    ...statusFixture,
    entries: statusFixture.entries.filter((entry) => !entry.staged),
    dirtyCount: 2,
  };
  const tree = renderPane({ status: noStaged, sessionId: 'sess-1', onGitWrite: async () => ({}) });
  assert.equal(byTestId(tree, 'git-write-commit').length, 1);
  assert.equal(byTestId(tree, 'git-write-commit')[0].props.disabled, true, '无已暂存文件时提交禁用');
}

// ③-4b 无 upstream：有真实 remote/branch 候选时 push 仍可用并打开显式选择；缺候选才禁用
{
  paneHarness.reset();
  activeElement = null;
  const noUpstream = { ...statusFixture, upstream: undefined };
  const noUpstreamProps = {
    status: noUpstream,
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  };
  const tree = renderPane(noUpstreamProps);
  const push = byTestId(tree, 'git-write-push')[0];
  assert.ok(push, '双 props 时仍显示推送入口');
  assert.equal(push.props.disabled, false, '无 upstream 但有 remotes/branches 时推送按钮可用');
  assert.match(String(push.props.title), /未配置上游分支/, 'title 说明可改目标');
  assert.match(String(push.props['aria-label']), /未配置上游分支/, 'aria-label 说明可改目标');
  assert.equal(byTestId(tree, 'git-write-push-target').length, 0, '无 upstream 不展示目标');
  push.props.onClick({ currentTarget: push });
  const dialog = paneDialog(renderPane(noUpstreamProps));
  assert.ok(dialog, '无 upstream 点击打开显式目标弹窗');
  assert.equal(dialog.props.action, 'push');
  assert.equal(dialog.props.target, '', '无 upstream 不传默认目标');
  assert.deepEqual(dialog.props.remotes, ['origin'], '弹窗收到真实 remotes');
  assert.deepEqual(dialog.props.branches, ['develop', 'main', 'r12-feature'], '弹窗收到真实 branches');
  assert.equal(dialog.props.returnFocusRef.current, push, '焦点归还推送入口');

  paneHarness.reset();
  const noRemotes = renderPane({
    status: { ...noUpstream, remotes: undefined },
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  });
  const noRemotesPush = byTestId(noRemotes, 'git-write-push')[0];
  assert.equal(noRemotesPush.props.disabled, true, '无 remotes 时推送按钮 disabled');
  assert.match(String(noRemotesPush.props.title), /没有可用的远程或本地分支/);
  noRemotesPush.props.onClick({ currentTarget: noRemotesPush });
  assert.equal(paneDialog(renderPane({
    status: { ...noUpstream, remotes: undefined },
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  })), null, '缺候选时点击不得打开弹窗');

  paneHarness.reset();
  const noBranches = renderPane({
    status: { ...noUpstream, branches: undefined },
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  });
  assert.equal(byTestId(noBranches, 'git-write-push')[0].props.disabled, true, '无 branches 时推送按钮 disabled');
}

// ③-4c push 成功反馈与失败保留
{
  paneHarness.reset();
  activeElement = null;
  const writes = [];
  let written = 0;
  let resolvePush = null;
  let rejectPush = null;
  const onGitWrite = (input) => new Promise((resolvePromise, rejectPromise) => {
    writes.push(input);
    resolvePush = resolvePromise;
    rejectPush = rejectPromise;
  });
  const props = {
    status: statusFixture,
    sessionId: 'sess-push',
    onGitWrite,
    onWritten: () => { written += 1; },
  };
  let tree = renderPane(props);
  const pushButton = byTestId(tree, 'git-write-push')[0];
  assert.ok(pushButton);
  assert.equal(pushButton.props.disabled, false, '有 upstream 且双 props 时可点击');
  assert.equal(textOf(byTestId(tree, 'git-write-push-target')[0]), 'origin/main', '头部展示上游目标');
  pushButton.props.onClick({ currentTarget: pushButton });

  tree = renderPane(props);
  let dialog = paneDialog(tree);
  assert.ok(dialog, '点击推送后渲染 GitWriteDialog');
  assert.equal(dialog.props.action, 'push');
  assert.equal(dialog.props.target, 'origin/main', '弹窗拿到 upstream 目标');
  assert.deepEqual(dialog.props.paths, [], 'push 不传路径');

  const pending = dialog.props.onConfirm({ sessionId: 'sess-push', action: 'push' });
  assert.deepEqual(writes.at(-1), { sessionId: 'sess-push', action: 'push' }, 'onGitWrite 只收到 sessionId + action');
  tree = renderPane(props);
  assert.equal(paneDialog(tree).props.busy, true, 'push 期间弹窗 busy');
  resolvePush({
    action: 'push',
    target: 'origin/main',
    summary: 'Git 推送：origin/main',
    auditStepId: 'audit-push',
    auditOk: true,
  });
  await pending;
  tree = renderPane(props);
  assert.equal(paneDialog(tree), null, 'push 成功后关闭弹窗');
  assert.equal(written, 1, 'push 成功后调用 onWritten 刷新状态');
  const feedback = byTestId(tree, 'git-write-feedback')[0];
  assert.ok(feedback, 'push 成功显示反馈条');
  assert.match(textOf(feedback), /Git 推送：origin\/main/, '反馈包含主进程 summary');
  assert.match(textOf(feedback), /目标：origin\/main/, '反馈包含返回 target');
  assert.match(textOf(byTestId(tree, 'git-write-audit')[0]), /audit-push/, '反馈包含审计摘要');

  const pushButton2 = byTestId(tree, 'git-write-push')[0];
  pushButton2.props.onClick({ currentTarget: pushButton2 });
  tree = renderPane(props);
  dialog = paneDialog(tree);
  const failing = dialog.props.onConfirm({ sessionId: 'sess-push', action: 'push' });
  rejectPush(new Error('远程不可达'));
  await failing;
  tree = renderPane(props);
  dialog = paneDialog(tree);
  assert.ok(dialog, 'push 失败后弹窗不得关闭');
  assert.equal(dialog.props.error, '远程不可达', 'push 失败显示脱敏后的主进程错误');
  assert.equal(written, 1, 'push 失败不得调用 onWritten');
}

// ③-4c2 无 upstream 的 pane 流程：显式 payload → 成功反馈 target / 失败保留错误
{
  paneHarness.reset();
  activeElement = null;
  const writes = [];
  let written = 0;
  let resolvePush = null;
  let rejectPush = null;
  const onGitWrite = (input) => new Promise((resolvePromise, rejectPromise) => {
    writes.push(input);
    resolvePush = resolvePromise;
    rejectPush = rejectPromise;
  });
  const props = {
    status: { ...statusFixture, upstream: undefined },
    sessionId: 'sess-push-explicit-pane',
    onGitWrite,
    onWritten: () => { written += 1; },
  };
  let tree = renderPane(props);
  const pushButton = byTestId(tree, 'git-write-push')[0];
  assert.equal(pushButton.props.disabled, false);
  pushButton.props.onClick({ currentTarget: pushButton });
  tree = renderPane(props);
  let dialog = paneDialog(tree);
  assert.ok(dialog, '无 upstream 打开显式目标弹窗');
  assert.equal(dialog.props.target, '');
  assert.deepEqual(dialog.props.remotes, ['origin']);
  assert.deepEqual(dialog.props.branches, ['develop', 'main', 'r12-feature']);

  const explicitInput = { sessionId: 'sess-push-explicit-pane', action: 'push', remote: 'origin', branch: 'main' };
  const pending = dialog.props.onConfirm(explicitInput);
  assert.deepEqual(writes.at(-1), explicitInput, '显式 payload 原样传给 onGitWrite');
  tree = renderPane(props);
  assert.equal(paneDialog(tree).props.busy, true, '显式 push 期间弹窗 busy');
  resolvePush({
    action: 'push',
    target: 'origin/main',
    summary: 'Git 推送：origin/main',
    auditStepId: 'audit-explicit',
    auditOk: true,
  });
  await pending;
  tree = renderPane(props);
  assert.equal(paneDialog(tree), null, '显式 push 成功后关闭弹窗');
  assert.equal(written, 1, '显式 push 成功后刷新状态');
  const feedback = byTestId(tree, 'git-write-feedback')[0];
  assert.match(textOf(feedback), /Git 推送：origin\/main/);
  assert.equal(textOf(byTestId(tree, 'git-write-feedback-target')[0]), '目标：origin/main', '反馈显示返回 target');
  assert.match(textOf(byTestId(tree, 'git-write-audit')[0]), /audit-explicit/);

  const pushButton2 = byTestId(tree, 'git-write-push')[0];
  pushButton2.props.onClick({ currentTarget: pushButton2 });
  tree = renderPane(props);
  dialog = paneDialog(tree);
  const failing = dialog.props.onConfirm(explicitInput);
  rejectPush(new Error('远程拒绝'));
  await failing;
  tree = renderPane(props);
  dialog = paneDialog(tree);
  assert.ok(dialog, '显式 push 失败后弹窗保留');
  assert.equal(dialog.props.error, '远程拒绝', '失败显示主进程脱敏错误');
  assert.equal(written, 1, '失败不得调用 onWritten');
}

// ③-4d 无 branches：切换入口出现但 disabled，点击不展开 picker
{
  paneHarness.reset();
  activeElement = null;
  const noBranches = { ...statusFixture, branches: undefined };
  const tree = renderPane({
    status: noBranches,
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  });
  const switchButton = byTestId(tree, 'git-branch-switch')[0];
  assert.ok(switchButton, '双 props 时保留切换入口');
  assert.equal(switchButton.props.disabled, true, '无 branches 时切换入口 disabled');
  assert.match(String(switchButton.props.title), /没有可切换/, 'title 说明原因');
  assert.match(String(switchButton.props['aria-label']), /没有可切换/, 'aria-label 说明原因');
  assert.equal(byTestId(tree, 'git-branch-picker').length, 0, '无 branches 不渲染 picker');
  switchButton.props.onClick({ currentTarget: switchButton });
  assert.equal(byTestId(renderPane({
    status: noBranches,
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
  }), 'git-branch-picker').length, 0, 'disabled 入口点击不得展开');
}

// ③-4e 分支 picker → switchBranch 确认 → 成功反馈 / 失败保留 / 取消
{
  paneHarness.reset();
  activeElement = null;
  const writes = [];
  let written = 0;
  let resolveSwitch = null;
  let rejectSwitch = null;
  const onGitWrite = (input) => new Promise((resolvePromise, rejectPromise) => {
    writes.push(input);
    resolveSwitch = resolvePromise;
    rejectSwitch = rejectPromise;
  });
  const props = {
    status: statusFixture,
    sessionId: 'sess-switch',
    onGitWrite,
    onWritten: () => { written += 1; },
  };
  let tree = renderPane(props);
  const switchButton = byTestId(tree, 'git-branch-switch')[0];
  assert.ok(switchButton, '头部分支胶囊变为切换入口');
  assert.equal(switchButton.props.disabled, false);
  assert.equal(switchButton.props['aria-expanded'], false);
  assert.equal(textOf(switchButton), 'develop', '保留当前分支展示');
  assert.equal(byTestId(tree, 'git-status-branch').length, 1, '保留 git-status-branch testid');
  assert.equal(byTestId(tree, 'git-branch-picker').length, 0);

  switchButton.props.onClick({ currentTarget: switchButton });
  tree = renderPane(props);
  const picker = byTestId(tree, 'git-branch-picker')[0];
  assert.ok(picker, '点击展开分支列表');
  assert.equal(picker.props.role, 'listbox');
  const options = byTestId(tree, 'git-branch-option');
  assert.deepEqual(options.map((node) => node.props['data-branch']), ['develop', 'main', 'r12-feature'], '只展示 status.branches 中的真实分支');
  assert.equal(options[0].props['aria-current'], 'true', '当前分支标记 aria-current');
  assert.equal(options[0].props.disabled, true, '当前分支不可重复切换');
  assert.equal(options[1].props['aria-current'], undefined, '非当前分支不标记 aria-current');

  options[2].props.onClick({ currentTarget: options[2] });
  tree = renderPane(props);
  assert.equal(byTestId(tree, 'git-branch-picker').length, 0, '选择后收起 picker');
  let dialog = paneDialog(tree);
  assert.ok(dialog, '选择非当前分支打开 switchBranch 弹窗');
  assert.equal(dialog.props.action, 'switchBranch');
  assert.equal(dialog.props.target, 'r12-feature');
  assert.equal(dialog.props.sessionId, 'sess-switch');
  assert.deepEqual(dialog.props.paths, [], 'switchBranch 不传路径');
  assert.equal(dialog.props.returnFocusRef.current, switchButton, '焦点归还分支切换入口');

  const pending = dialog.props.onConfirm({ sessionId: 'sess-switch', action: 'switchBranch', branch: 'r12-feature' });
  assert.deepEqual(writes.at(-1), { sessionId: 'sess-switch', action: 'switchBranch', branch: 'r12-feature' }, 'onGitWrite 收到 branch 字段');
  tree = renderPane(props);
  assert.equal(paneDialog(tree).props.busy, true, '切换期间弹窗 busy');
  assert.equal(byTestId(tree, 'git-branch-switch')[0].props.disabled, true, '切换期间入口 disabled');
  resolveSwitch({
    action: 'switchBranch',
    target: 'r12-feature',
    summary: 'Git 切换分支：r12-feature',
    auditStepId: 'audit-switch',
    auditOk: true,
  });
  await pending;
  tree = renderPane(props);
  assert.equal(paneDialog(tree), null, '成功后关闭弹窗');
  assert.equal(written, 1, '成功后调用 onWritten 刷新状态');
  assert.match(textOf(byTestId(tree, 'git-write-feedback')[0]), /Git 切换分支：r12-feature/);
  assert.equal(textOf(byTestId(tree, 'git-write-feedback-target')[0]), '目标：r12-feature', '反馈显示返回 target');
  assert.match(textOf(byTestId(tree, 'git-write-audit')[0]), /audit-switch/);

  const switchButton2 = byTestId(tree, 'git-branch-switch')[0];
  switchButton2.props.onClick({ currentTarget: switchButton2 });
  tree = renderPane(props);
  byTestId(tree, 'git-branch-option')[1].props.onClick({ currentTarget: byTestId(tree, 'git-branch-option')[1] });
  tree = renderPane(props);
  dialog = paneDialog(tree);
  assert.ok(dialog);
  const failing = dialog.props.onConfirm({ sessionId: 'sess-switch', action: 'switchBranch', branch: 'main' });
  rejectSwitch(new Error('本地分支已被占用'));
  await failing;
  tree = renderPane(props);
  dialog = paneDialog(tree);
  assert.ok(dialog, '失败后弹窗保留');
  assert.equal(dialog.props.error, '本地分支已被占用', '失败显示脱敏错误');
  assert.equal(written, 1, '失败不得调用 onWritten');
  dialog.props.onCancel();
  tree = renderPane(props);
  assert.equal(paneDialog(tree), null, '取消关闭弹窗');
}

// ③-4f R14 写权限：writesEnabled=false 全部写入口禁用并说明原因；undefined 兼容；重新打开恢复
{
  paneHarness.reset();
  activeElement = null;
  const previews = [];
  let refreshed = 0;
  const offStatus = { ...statusFixture, writesEnabled: false };
  const offProps = {
    status: offStatus,
    sessionId: 'sess-1',
    onGitWrite: async () => ({}),
    onPreviewFile: (path) => previews.push(path),
    onRefresh: () => { refreshed += 1; },
  };
  let tree = renderPane(offProps);

  // 写入口仍在 DOM 中但全部 disabled（保留 R9-R13 testid）
  assert.equal(byTestId(tree, 'git-write-stage').length, 2, '禁用态仍保留逐行暂存入口');
  assert.equal(byTestId(tree, 'git-write-unstage').length, 1, '禁用态仍保留逐行取消暂存入口');
  assert.equal(byTestId(tree, 'git-write-commit').length, 1, '禁用态仍保留提交入口');
  assert.equal(byTestId(tree, 'git-write-push').length, 1, '禁用态仍保留推送入口');
  const switchOff = byTestId(tree, 'git-branch-switch');
  assert.equal(switchOff.length, 1, '禁用态仍保留分支切换入口');
  for (const node of [
    ...byTestId(tree, 'git-write-stage'),
    ...byTestId(tree, 'git-write-unstage'),
    ...byTestId(tree, 'git-write-commit'),
    ...byTestId(tree, 'git-write-push'),
    ...switchOff,
  ]) {
    assert.equal(node.props.disabled, true, `writesEnabled=false 时写入口 disabled：${node.props['data-testid']}`);
    assert.match(String(node.props.title ?? ''), /Git 写操作已在设置中关闭/, 'title 说明关闭原因');
    assert.match(String(node.props['aria-label'] ?? ''), /Git 写操作已在设置中关闭/, 'aria-label 说明关闭原因');
  }
  const offNotice = byTestId(tree, 'git-write-disabled');
  assert.equal(offNotice.length, 1, '面板内可见关闭提示 git-write-disabled');
  assert.match(textOf(offNotice[0]), /Git 写操作已在设置中关闭/, '提示文案说明写操作已关闭');
  assert.equal(byTestId(tree, 'git-status-entry').length, 3, '只读文件条目仍展示');

  // 读操作 / 预览 / 刷新不受影响
  byTestId(tree, 'git-status-entry')[1].props.onClick();
  assert.deepEqual(previews, ['src/utils/format.ts'], '关闭写操作不影响文件预览');
  const refreshOff = byTestId(tree, 'git-status-refresh');
  assert.equal(refreshOff.length, 1, '关闭写操作仍保留刷新入口');
  refreshOff[0].props.onClick();
  assert.equal(refreshed, 1, '关闭写操作仍可刷新');

  // 点击禁用入口不得打开确认弹窗
  for (const node of [
    ...byTestId(tree, 'git-write-stage'),
    ...byTestId(tree, 'git-write-unstage'),
    ...byTestId(tree, 'git-write-commit'),
    ...byTestId(tree, 'git-write-push'),
    ...switchOff,
  ]) {
    if (typeof node.props.onClick === 'function') node.props.onClick({ currentTarget: node });
    tree = renderPane(offProps);
    assert.equal(paneDialog(tree), null, '禁用入口点击不得打开写弹窗');
    assert.equal(byTestId(tree, 'git-branch-picker').length, 0, '禁用分支入口点击不得展开 picker');
  }

  // undefined 按旧桥兼容视为可用（不出现关闭提示）
  paneHarness.reset();
  tree = renderPane({ ...offProps, status: statusFixture });
  assert.equal(byTestId(tree, 'git-write-disabled').length, 0, 'writesEnabled 缺省不显示关闭提示');
  assert.equal(byTestId(tree, 'git-write-stage').every((node) => node.props.disabled === false), true, 'undefined 视为可写');
  assert.equal(byTestId(tree, 'git-write-commit')[0].props.disabled, false, 'undefined 视为可提交');
  assert.equal(byTestId(tree, 'git-branch-switch')[0].props.disabled, false, 'undefined 视为可切换分支');
  assert.equal(byTestId(tree, 'git-write-push')[0].props.disabled, false, 'undefined 视为可推送');

  // 设置重新打开后恢复写入口
  paneHarness.reset();
  tree = renderPane({ ...offProps, status: { ...statusFixture, writesEnabled: true } });
  assert.equal(byTestId(tree, 'git-write-disabled').length, 0, '重新打开后关闭提示消失');
  assert.equal(byTestId(tree, 'git-write-stage').every((node) => node.props.disabled === false), true, '重新打开后暂存入口恢复');
  assert.equal(byTestId(tree, 'git-write-unstage')[0].props.disabled, false, '重新打开后取消暂存入口恢复');
  assert.equal(byTestId(tree, 'git-write-commit')[0].props.disabled, false, '重新打开后提交入口恢复');
  assert.equal(byTestId(tree, 'git-write-push')[0].props.disabled, false, '重新打开后推送入口恢复');
  assert.equal(byTestId(tree, 'git-branch-switch')[0].props.disabled, false, '重新打开后分支切换入口恢复');

  // 文案：新增关闭原因/提示 zh/en 成对且非空
  assert.equal(writeTexts.tGitWrite('writeDisabledTitle'), 'Git 写操作已在设置中关闭');
  assert.match(writeTexts.tGitWrite('writeDisabledNotice'), /设置/);
  locale = 'en';
  assert.match(writeTexts.tGitWrite('writeDisabledTitle'), /disabled in settings/i);
  assert.match(writeTexts.tGitWrite('writeDisabledNotice'), /Settings/);
  locale = 'zh';
}

// ③-4g R29 读侧：请求失败有可读错误与重试，不把 null 误报为「不是 Git 仓库」；真非仓库保持旧空态
{
  paneHarness.reset();
  const oldEmpty = renderPane({ status: null });
  assert.equal(byTestId(oldEmpty, 'git-status-non-repo').length, 1, 'null 且无 error 仍是旧非仓库空态');
  assert.equal(byTestId(oldEmpty, 'git-status-error').length, 0, '无 error 不渲染错误态');

  paneHarness.reset();
  let retried = 0;
  const failed = renderPane({
    status: null,
    error: new Error('工作区 Git 状态读取失败'),
    onRetry: () => { retried += 1; },
  });
  assert.equal(byTestId(failed, 'git-status-non-repo').length, 0, '请求失败不得显示非仓库空态');
  assert.equal(byTestId(failed, 'git-status-error').length, 1, '请求失败显示错误态');
  const alert = walk(failed).find((node) => node.props?.role === 'alert');
  assert.ok(alert, '错误态 role=alert');
  assert.match(textOf(alert), /工作区 Git 状态读取失败/, '错误态展示可读错误');
  const retry = byTestId(failed, 'git-status-retry')[0];
  assert.ok(retry, '错误态有重试按钮');
  retry.props.onClick();
  assert.equal(retried, 1, '重试按钮调用 onRetry');

  paneHarness.reset();
  const realEmpty = renderPane({ status: { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] } });
  assert.equal(byTestId(realEmpty, 'git-status-non-repo').length, 1, '真非仓库保持旧空态');
  assert.equal(byTestId(realEmpty, 'git-status-error').length, 0, '真非仓库不显示错误态');

  assert.equal(statusTexts.tGitStatus('statusModified'), '已修改');
  locale = 'en';
  assert.equal(statusTexts.tGitStatus('statusModified'), 'Modified');
  assert.equal(statusTexts.tGitStatus('retryButton'), 'Retry');
  locale = 'zh';
  const paneSrc = readFileSync(resolve(here, 'components', 'GitStatusPane.tsx'), 'utf8');
  assert.ok(!/\b(?:amber|emerald|rose|sky)-\d{2,3}\b/.test(paneSrc), 'GitStatusPane 去掉原生色板 class');
  assert.ok(paneSrc.includes("from '../git-status-texts'"), 'GitStatusPane 接入 tGitStatus');
}

// ③-5 摘要派生纯函数：优先真实 summary / auditStepId，不造假
{
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      { summary: 'Git 暂存：2 个文件', auditStepId: 'step-9', auditOk: true },
      { sessionId: 's', action: 'stage', paths: ['a', 'b'] },
    ),
    { summary: 'Git 暂存：2 个文件', audit: '审计步骤：step-9' },
  );
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      { auditStepId: '', auditOk: false },
      { sessionId: 's', action: 'unstage', paths: ['a'] },
    ),
    { summary: '已取消暂存 1 个文件', audit: '审计未完成' },
  );
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      { commit: '1234567890abcdef1234567890abcdef12345678' },
      { sessionId: 's', action: 'commit', message: 'm' },
    ),
    { summary: '已提交 1234567', audit: null },
  );
  assert.equal(paneModule.formatGitWriteError(new Error('boom')), 'boom');
  assert.equal(paneModule.formatGitWriteError('  plain  '), 'plain');
  assert.equal(paneModule.formatGitWriteError({ error: 'envelope error' }), 'envelope error');
  assert.equal(paneModule.formatGitWriteError(null), '未知错误，请重试');
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      {
        summary: 'Git 推送：origin/main',
        target: 'origin/main',
        auditStepId: 'step-p',
        auditOk: true,
      },
      { sessionId: 's', action: 'push' },
    ),
    { summary: 'Git 推送：origin/main', audit: '审计步骤：step-p', target: 'origin/main' },
  );
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      { target: 'origin/main', auditStepId: '', auditOk: false },
      { sessionId: 's', action: 'push' },
    ),
    { summary: '已推送到 origin/main', audit: '审计未完成', target: 'origin/main' },
    'push 缺 summary 时用真实 target 兜底，不伪造审计 id',
  );
  assert.deepEqual(
    paneModule.summarizeGitWriteResult(
      {
        summary: 'Git 切换分支：main',
        target: 'main',
        auditStepId: 'step-switch',
        auditOk: true,
      },
      { sessionId: 's', action: 'switchBranch', branch: 'main' },
    ),
    { summary: 'Git 切换分支：main', audit: '审计步骤：step-switch', target: 'main' },
  );
}

// ③-6 InspectorFilesContent 真渲染接线：会话 id / onGitWrite / onWritten
{
  const wiringHarness = createHookHarness();
  function GitStatusPaneProbe() { return null; }
  const gitWriteCalls = [];
  let statusCalls = 0;
  const apiStub = {
    getWorkspaceGitStatus: async () => {
      statusCalls += 1;
      return statusFixture;
    },
    gitWrite: async (input) => {
      gitWriteCalls.push(input);
      return { action: input.action, summary: 'Git 暂存：1 个文件', auditStepId: '', auditOk: true };
    },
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
  const inspectorFiles = loadInspectorFiles(apiStub);
  let gitWrittenCalls = 0;
  const sessionProps = {
    activeSession: { id: 'sess-1', workspaceRoot: '/workspace', steps: [] }, workspaceFiles: [], selectedPaths: [],
    filesError: null, filesLoading: false, filePreview: null, previewError: null,
    onToggleFile: () => {}, onPreviewFile: () => {}, onRefreshFiles: () => {}, onReveal: () => {},
    onGitWritten: () => { gitWrittenCalls += 1; },
    revealReady: false, fileFilter: 'all', onFileFilterChange: () => {},
    exportFeedback: null, revealFeedback: null, onExportMarkdown: () => {}, injectedFiles: 0, injectedChars: 0,
  };
  function renderFiles() {
    wiringHarness.begin();
    const tree = expandComponents(inspectorFiles.FilesContent(sessionProps), new Set([GitStatusPaneProbe]));
    augmentTree(tree);
    wiringHarness.flush();
    return tree;
  }
  let tree = renderFiles();
  const gitTab = byTestId(tree, 'inspector-files-view-git')[0];
  assert.ok(gitTab, '文件 Inspector 有 Git 子视图入口');
  gitTab.props.onClick();
  await new Promise((done) => setImmediate(done));
  tree = renderFiles();
  await new Promise((done) => setImmediate(done)); // 等 Git 子视图的 loadGitStatus 单飞闸释放
  const pane = walk(tree).find((node) => node.type === GitStatusPaneProbe);
  assert.ok(pane, 'Git 子视图渲染 GitStatusPane');
  assert.equal(pane.props.sessionId, 'sess-1', '传当前会话 id');
  assert.equal(typeof pane.props.onGitWrite, 'function', '传 onGitWrite 桥');
  assert.equal(typeof pane.props.onWritten, 'function', '传 onWritten 刷新回调');
  const writeInput = { sessionId: 'sess-1', action: 'stage', paths: ['src/index.ts'] };
  await pane.props.onGitWrite(writeInput);
  assert.deepEqual(gitWriteCalls, [writeInput], 'onGitWrite 直接调用 api.gitWrite(input)');
  const beforeRefresh = statusCalls;
  pane.props.onWritten();
  await new Promise((done) => setImmediate(done));
  assert.equal(statusCalls, beforeRefresh + 1, 'onWritten 触发 loadGitStatus 刷新');
  assert.equal(gitWrittenCalls, 1, 'onWritten 同时冒泡 onGitWritten（顶栏分支刷新）');

  // 缺桥：api.gitWrite 不存在时向 GitStatusPane 传 undefined（按钮不出现，不白屏）
  delete apiStub.gitWrite;
  const noBridgeFiles = loadInspectorFiles(apiStub);
  wiringHarness.reset();
  let noBridgeTree = null;
  wiringHarness.begin();
  noBridgeTree = expandComponents(noBridgeFiles.FilesContent(sessionProps), new Set([GitStatusPaneProbe]));
  augmentTree(noBridgeTree);
  wiringHarness.flush();
  // 首屏 tree 子视图不渲染 GitStatusPane；切到 git 后应传 undefined onGitWrite
  byTestId(noBridgeTree, 'inspector-files-view-git')[0].props.onClick();
  wiringHarness.begin();
  noBridgeTree = expandComponents(noBridgeFiles.FilesContent(sessionProps), new Set([GitStatusPaneProbe]));
  augmentTree(noBridgeTree);
  wiringHarness.flush();
  const noBridgePane = walk(noBridgeTree).find((node) => node.type === GitStatusPaneProbe);
  assert.ok(noBridgePane, '缺桥不白屏，仍渲染 GitStatusPane');
  assert.equal(noBridgePane.props.onGitWrite, undefined, '缺桥时 onGitWrite 为 undefined（写入口不出现）');
}

// ── ④ DEV mock：per-session Git 状态 + gitWrite 状态迁移 ────────────────────
function createFsTsLoader() {
  const cache = new Map();
  function resolveFile(fromFile, spec) {
    const base = resolve(dirname(fromFile), spec);
    if (existsSync(`${base}.ts`)) return `${base}.ts`;
    if (existsSync(base) && statSync(base).isFile()) return base;
    if (existsSync(resolve(base, 'index.ts'))) return resolve(base, 'index.ts');
    throw new Error(`git-write selftest: 无法解析 ${spec}（来自 ${fromFile}）`);
  }
  function load(file) {
    const absolute = resolve(file);
    const cached = cache.get(absolute);
    if (cached) return cached.exports;
    const mod = { exports: {} };
    cache.set(absolute, mod);
    const js = compileTs(absolute);
    new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
      if (!spec.startsWith('.')) throw new Error(`git-write selftest: dev-mock 外部依赖 ${spec}`);
      return load(resolveFile(absolute, spec));
    });
    return mod.exports;
  }
  return { load, cache };
}

const fsLoader = createFsTsLoader();
const devMockApi = fsLoader.load(resolve(here, '..', 'dev-mock-api.ts'));
const localAgentChannels = fsLoader.load(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'));

{
  const fakeWindow = {};
  globalThis.window = fakeWindow;
  try {
    devMockApi.installDevMockElectronApi();
    const api = fakeWindow.electronAPI;
    assert.ok(api && typeof api.gitWrite === 'function', 'DEV mock 暴露 gitWrite');
    assert.ok(typeof api.getWorkspaceGitStatus === 'function');

    const sid = 'sess-ui-redesign';
    const other = 'sess-retry-audit';
    localAgentChannels.resetMockGitState();

    // 初始状态：固定 3 条 → 现在按 sessionId 从内存表读取，内容同原固定值
    const initial = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(initial.ok, true);
    assert.equal(initial.data.isGitRepo, true);
    assert.equal(initial.data.branch, 'develop');
    assert.deepEqual(initial.data.branches, ['develop', 'main', 'r12-feature'], 'mock 状态提供本地分支列表');
    assert.deepEqual(initial.data.remotes, ['origin'], 'mock 状态提供真实远程列表');
    assert.equal(initial.data.upstream, 'origin/main', '状态夹具带 upstream');
    assert.equal(initial.data.dirtyCount, 3);
    assert.deepEqual(initial.data.entries, [
      { path: 'src/index.ts', status: 'M', staged: true },
      { path: 'src/utils/format.ts', status: 'M', staged: false },
      { path: 'src/components/GitStatusPane.tsx', status: '?', staged: false },
    ]);

    // 独立 per-session：另一个会话不受本会话写操作影响
    const otherBefore = await api.getWorkspaceGitStatus({ sessionId: other });
    assert.equal(otherBefore.ok, true);
    assert.equal(otherBefore.data.dirtyCount, 3);
    assert.equal(otherBefore.data.branch, 'develop');

    // R14：DEV mock getConfig/saveConfig 支持 gitWriteEnabled（默认 true），
    // 状态返回 writesEnabled；关闭后 gitWrite 全部拒绝且零状态变更；重新开启恢复。
    const cfgDefault = await api.getConfig();
    assert.equal(cfgDefault.gitWriteEnabled, true, 'DEV mock getConfig 默认 gitWriteEnabled=true');
    assert.equal(initial.data.writesEnabled, true, '默认状态返回 writesEnabled=true');
    const disabledSave = await api.saveConfig({ ...cfgDefault, gitWriteEnabled: false });
    assert.equal(disabledSave.ok, true);
    assert.equal((await api.getConfig()).gitWriteEnabled, false, 'saveConfig 支持 gitWriteEnabled=false');
    const disabledStatus = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(disabledStatus.ok, true);
    assert.equal(disabledStatus.data.writesEnabled, false, '关闭后 getWorkspaceGitStatus 返回 writesEnabled=false');
    const gitSnapshotBefore = JSON.stringify(localAgentChannels.getMockGitState(sid));
    for (const input of [
      { sessionId: sid, action: 'stage', paths: ['src/utils/format.ts'] },
      { sessionId: sid, action: 'unstage', paths: ['src/index.ts'] },
      { sessionId: sid, action: 'commit', message: 'blocked' },
      { sessionId: sid, action: 'push' },
      { sessionId: sid, action: 'switchBranch', branch: 'main' },
    ]) {
      const rejected = await api.gitWrite(input);
      assert.equal(rejected.ok, false, `关闭后 ${input.action} 必须被拒绝`);
      assert.equal(rejected.error, 'Git 写操作已在设置中关闭', '关闭后错误文案固定');
    }
    assert.equal(JSON.stringify(localAgentChannels.getMockGitState(sid)), gitSnapshotBefore, '关闭后所有写操作零状态变更');
    await api.saveConfig({ ...(await api.getConfig()), gitWriteEnabled: true });
    assert.equal((await api.getWorkspaceGitStatus({ sessionId: sid })).data.writesEnabled, true, '重新开启后 writesEnabled=true');
    const reopenedStage = await api.gitWrite({ sessionId: sid, action: 'stage', paths: ['src/utils/format.ts'] });
    assert.equal(reopenedStage.ok, true, '重新开启后写操作恢复');
    localAgentChannels.resetMockGitState();
    assert.equal((await api.getWorkspaceGitStatus({ sessionId: sid })).data.writesEnabled, true, 'reset 后权限仍为开启');

    // switchBranch：校验本地分支列表，更新 per-session branch，返回 target/summary/audit（不执行真实 git）
    const switched = await api.gitWrite({ sessionId: sid, action: 'switchBranch', branch: 'r12-feature' });
    assert.equal(switched.ok, true);
    assert.equal(switched.data.action, 'switchBranch');
    assert.equal(switched.data.target, 'r12-feature');
    assert.equal(switched.data.summary, 'Git 切换分支：r12-feature');
    assert.equal(switched.data.auditOk, true);
    assert.ok(switched.data.auditStepId);
    let statusAfterSwitch = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(statusAfterSwitch.data.branch, 'r12-feature', '切换后 per-session branch 更新');
    assert.deepEqual(statusAfterSwitch.data.branches, ['develop', 'main', 'r12-feature']);
    assert.equal(statusAfterSwitch.data.dirtyCount, 3, '切换不改工作树条目');
    const otherAfterSwitch = await api.getWorkspaceGitStatus({ sessionId: other });
    assert.equal(otherAfterSwitch.data.branch, 'develop', '另一会话 branch 不受影响');

    const badBranch = await api.gitWrite({ sessionId: sid, action: 'switchBranch', branch: 'no-such' });
    assert.equal(badBranch.ok, false, '非法分支必须拒绝');
    assert.match(badBranch.error, /不在本地分支列表/);
    statusAfterSwitch = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(statusAfterSwitch.data.branch, 'r12-feature', '非法分支不改变状态');
    const emptyBranch = await api.gitWrite({ sessionId: sid, action: 'switchBranch', branch: '  ' });
    assert.equal(emptyBranch.ok, false);
    assert.match(emptyBranch.error, /目标分支不能为空/);
    const switchExtra = await api.gitWrite({ sessionId: sid, action: 'switchBranch', branch: 'main', paths: [] });
    assert.equal(switchExtra.ok, false, 'switchBranch 不接受 paths 等额外字段');
    assert.match(switchExtra.error, /额外字段/);
    const switchBack = await api.gitWrite({ sessionId: sid, action: 'switchBranch', branch: 'develop' });
    assert.equal(switchBack.ok, true);
    assert.equal((await api.getWorkspaceGitStatus({ sessionId: sid })).data.branch, 'develop');

    // stage：未暂存 → 已暂存
    const stageOne = await api.gitWrite({ sessionId: sid, action: 'stage', paths: ['src/utils/format.ts'] });
    assert.equal(stageOne.ok, true);
    assert.equal(stageOne.data.action, 'stage');
    assert.deepEqual(stageOne.data.paths, ['src/utils/format.ts']);
    assert.equal(stageOne.data.summary, 'Git 暂存：1 个文件');
    assert.equal(stageOne.data.auditOk, true);
    assert.ok(stageOne.data.auditStepId);
    let status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.entries.find((e) => e.path === 'src/utils/format.ts').staged, true, 'stage 后进入已暂存');
    assert.equal(status.data.dirtyCount, 3, 'stage 不改条目总数');
    let otherStatus = await api.getWorkspaceGitStatus({ sessionId: other });
    assert.equal(otherStatus.data.entries.find((e) => e.path === 'src/utils/format.ts').staged, false, '另一个 session 状态不受影响');

    const stageTwo = await api.gitWrite({
      sessionId: sid,
      action: 'stage',
      paths: ['src/components/GitStatusPane.tsx', 'src/utils/format.ts'],
    });
    assert.equal(stageTwo.ok, true);
    assert.equal(stageTwo.data.summary, 'Git 暂存：2 个文件');
    status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.entries.filter((e) => e.staged).length, 3, '全部条目都已暂存');

    // unstage：已暂存 → 未暂存
    const unstage = await api.gitWrite({ sessionId: sid, action: 'unstage', paths: ['src/index.ts'] });
    assert.equal(unstage.ok, true);
    assert.equal(unstage.data.action, 'unstage');
    assert.equal(unstage.data.summary, 'Git 取消暂存：1 个文件');
    status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.entries.find((e) => e.path === 'src/index.ts').staged, false, 'unstage 后回到未暂存');
    assert.equal(status.data.entries.filter((e) => e.staged).length, 2);

    // commit：清空已暂存、生成 40 位 sha / 7 位短 hash 摘要、ahead+1
    const commit = await api.gitWrite({ sessionId: sid, action: 'commit', message: '  feat: mock commit  ' });
    assert.equal(commit.ok, true);
    assert.equal(commit.data.action, 'commit');
    assert.match(commit.data.commit, /^[0-9a-f]{40}$/, 'commit 为 40 位小写 sha');
    assert.equal(commit.data.summary, `Git 提交：${commit.data.commit.slice(0, 7)}`);
    assert.equal(commit.data.auditOk, true);
    assert.ok(commit.data.auditStepId);
    assert.deepEqual(commit.data.paths, ['src/utils/format.ts', 'src/components/GitStatusPane.tsx'], 'commit 返回被提交的已暂存路径');
    status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.entries.filter((e) => e.staged).length, 0, 'commit 清空已暂存');
    assert.deepEqual(status.data.entries.map((e) => e.path), ['src/index.ts'], '只剩未暂存的 index.ts');
    assert.equal(status.data.dirtyCount, 1);
    assert.equal(status.data.ahead, 3, 'commit 后 ahead +1');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.length, 1, '内存表记录 commit 摘要');
    assert.equal(localAgentChannels.getMockGitState(sid).commits[0].message, 'feat: mock commit', 'commit 消息 trim');

    // push：显式 remote+branch 可在无 upstream 时工作，按白名单校验并返回 target
    const pushState = localAgentChannels.getMockGitState(sid);
    const savedUpstream = pushState.upstream;
    pushState.upstream = '';
    assert.deepEqual(
      await api.gitWrite({ sessionId: sid, action: 'push' }),
      { ok: false, error: '未配置上游分支，无法推送' },
      '无 upstream 时默认路径仍报错',
    );
    const explicitPushed = await api.gitWrite({
      sessionId: sid,
      action: 'push',
      remote: 'origin',
      branch: 'main',
    });
    assert.equal(explicitPushed.ok, true, '无 upstream 时显式 remote+branch 可推送');
    assert.equal(explicitPushed.data.action, 'push');
    assert.equal(explicitPushed.data.target, 'origin/main', '显式 push 返回 remote/branch target');
    assert.equal(explicitPushed.data.summary, 'Git 推送：origin/main');
    assert.equal(explicitPushed.data.auditOk, true);
    assert.ok(explicitPushed.data.auditStepId);
    status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.upstream, '', '显式 push 不改写 upstream');
    assert.equal(status.data.ahead, 0, '显式 push 后 ahead 归零');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.length, 2, '显式 push 写入审计记录');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.at(-1).target, 'origin/main');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.at(-1).summary, 'Git 推送：origin/main');

    const onlyRemote = await api.gitWrite({ sessionId: sid, action: 'push', remote: 'origin' });
    assert.deepEqual(onlyRemote, { ok: false, error: 'remote 与 branch 必须同时提供' }, '只给 remote 必须拒绝');
    const onlyBranch = await api.gitWrite({ sessionId: sid, action: 'push', branch: 'main' });
    assert.deepEqual(onlyBranch, { ok: false, error: 'remote 与 branch 必须同时提供' }, '只给 branch 必须拒绝');
    const badRemote = await api.gitWrite({ sessionId: sid, action: 'push', remote: 'upstream', branch: 'main' });
    assert.equal(badRemote.ok, false, '远程必须命中白名单');
    assert.match(badRemote.error, /远程不在可用列表/);
    const badPushBranch = await api.gitWrite({ sessionId: sid, action: 'push', remote: 'origin', branch: 'no-such' });
    assert.equal(badPushBranch.ok, false, '分支必须命中本地列表');
    assert.match(badPushBranch.error, /不在本地分支列表/);
    assert.equal(localAgentChannels.getMockGitState(sid).commits.length, 2, '非法显式 push 不写审计记录');

    pushState.upstream = savedUpstream;
    assert.equal((await api.getWorkspaceGitStatus({ sessionId: sid })).data.upstream, 'origin/main');
    const pushed = await api.gitWrite({ sessionId: sid, action: 'push' });
    assert.equal(pushed.ok, true);
    assert.equal(pushed.data.action, 'push');
    assert.equal(pushed.data.target, 'origin/main', 'push 返回 upstream target');
    assert.equal(pushed.data.summary, 'Git 推送：origin/main');
    assert.equal(pushed.data.auditOk, true);
    assert.ok(pushed.data.auditStepId);
    status = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(status.data.upstream, 'origin/main');
    assert.equal(status.data.ahead, 0, 'push 后 ahead 归零');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.length, 3, 'push 写入 commits 审计记录');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.at(-1).target, 'origin/main');
    assert.equal(localAgentChannels.getMockGitState(sid).commits.at(-1).summary, 'Git 推送：origin/main');

    // 已暂存清空后：commit 报错；不存在的路径报错
    const emptyCommit = await api.gitWrite({ sessionId: sid, action: 'commit', message: 'again' });
    assert.deepEqual(emptyCommit, { ok: false, error: '没有已暂存的变更可提交' });
    const badUnstage = await api.gitWrite({ sessionId: sid, action: 'unstage', paths: ['src/nope.ts'] });
    assert.equal(badUnstage.ok, false);
    assert.match(badUnstage.error, /路径不存在/);

    // 错误语义：缺 session / 未知 session / 非 git 仓库 / 参数校验
    assert.deepEqual(await api.gitWrite({ action: 'stage', paths: ['src/index.ts'] }), { ok: false, error: '缺少会话 ID' });
    assert.deepEqual(await api.gitWrite({ sessionId: 'no-such', action: 'stage', paths: ['src/index.ts'] }), { ok: false, error: '会话不存在' });
    assert.deepEqual(await api.getWorkspaceGitStatus({ sessionId: 'no-such' }), { ok: false, error: '会话不存在' });
    assert.deepEqual(await api.getWorkspaceGitStatus({}), { ok: false, error: '缺少会话 ID' });
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'force' })).ok, false, '未知 action 报错');
    const extraPush = await api.gitWrite({ sessionId: sid, action: 'push', paths: [] });
    assert.equal(extraPush.ok, false, 'push 多余字段报错');
    assert.match(extraPush.error, /额外字段/);
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'stage' })).ok, false, 'stage 缺 paths 报错');
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'stage', paths: [] })).ok, false, 'stage 空 paths 报错');
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'stage', paths: ['src/index.ts'] })).ok, true, 'index.ts 仍可暂存');
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'stage', paths: ['src/index.ts'] })).ok, true, '重复 stage 幂等成功');
    const badStage = await api.gitWrite({ sessionId: sid, action: 'stage', paths: ['src/nope.ts'] });
    assert.equal(badStage.ok, false, '不存在的路径报错');
    assert.match(badStage.error, /路径不存在/);
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'commit', message: '   ' })).ok, false, '空消息报错');
    assert.equal((await api.gitWrite({ sessionId: sid, action: 'commit', message: 'x'.repeat(201) })).ok, false, '超长消息报错');

    // 非 git 仓库：状态与写操作均走错误语义
    localAgentChannels.getMockGitState(other).isGitRepo = false;
    assert.deepEqual(await api.getWorkspaceGitStatus({ sessionId: other }), { ok: false, error: '当前工作区不是 Git 仓库' });
    assert.deepEqual(
      await api.gitWrite({ sessionId: other, action: 'stage', paths: ['src/utils/format.ts'] }),
      { ok: false, error: '当前工作区不是 Git 仓库' },
    );

    // reset 后回到初始状态（证明状态确实存在内存表而非硬编码响应）
    localAgentChannels.resetMockGitState();
    const reset = await api.getWorkspaceGitStatus({ sessionId: sid });
    assert.equal(reset.ok, true);
    assert.equal(reset.data.dirtyCount, 3);
    assert.equal(reset.data.entries.filter((e) => e.staged).length, 1);
    assert.equal(reset.data.branch, 'develop', 'reset 恢复初始分支');
    assert.deepEqual(reset.data.branches, ['develop', 'main', 'r12-feature']);
    assert.deepEqual(reset.data.remotes, ['origin'], 'reset 恢复初始远程列表');

    // 不执行真实 git 命令 / 不碰工作树文件（源码锚点）
    const channelsSrc = readFileSync(resolve(here, '..', 'dev-mock', 'local-agent-channels.ts'), 'utf8');
    const mockApiSrc = readFileSync(resolve(here, '..', 'dev-mock-api.ts'), 'utf8');
    for (const src of [channelsSrc, mockApiSrc]) {
      assert.ok(!/child_process|execFile|execSync|spawnSync/.test(src), 'dev mock 不得执行真实 git 命令');
    }
    assert.ok(channelsSrc.includes('const mockGitStates = new Map<string, MockGitWriteState>()'), '状态为模块级 per-session 内存表');
    assert.ok(channelsSrc.includes('git.ahead = 0'), 'mock push 仅推进 ahead → 0 内存状态');
    assert.ok(channelsSrc.includes("const MOCK_GIT_DEFAULT_BRANCHES: readonly string[] = ['develop', 'main', 'r12-feature']"), 'mock 暴露固定本地分支列表');
    assert.ok(channelsSrc.includes("const MOCK_GIT_DEFAULT_REMOTES: readonly string[] = ['origin']"), 'mock 暴露固定远程列表');
    assert.ok(channelsSrc.includes('remote 与 branch 必须同时提供'), 'mock 校验显式成对字段');
    assert.ok(channelsSrc.includes("action === 'switchBranch'"), 'mock 实现 switchBranch 分支切换');
    assert.ok(channelsSrc.includes('git.branch = branch'), 'mock switchBranch 更新 per-session branch');
    assert.ok(mockApiSrc.includes('readMockWorkspaceGitStatus'), 'getWorkspaceGitStatus 与 gitWrite 共用同一状态源');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
}

// ── ⑤ 接线源码锚点 ─────────────────────────────────────────────────────────
{
  const inspectorSrc = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  assert.ok(inspectorSrc.includes('sessionId={activeSession.id}'), 'InspectorFilesContent 传当前会话 id');
  assert.ok(inspectorSrc.includes('onGitWrite={onGitWrite}'), 'InspectorFilesContent 传 api.gitWrite 桥');
  assert.ok(inspectorSrc.includes('onWritten={onRefreshGit}'), 'InspectorFilesContent 写成功后刷新 Git 状态');
  assert.ok(inspectorSrc.includes('onGitWritten?: () => void'), 'InspectorFilesContent 接收 onGitWritten');
  assert.ok(inspectorSrc.includes('onGitWritten?.()'), 'onWritten 冒泡：调用 onGitWritten');
  assert.ok(inspectorSrc.includes('onRefreshGit={reloadGitStatus}'), 'onWritten 同时保留既有 loadGitStatus 刷新');
  assert.ok(inspectorSrc.includes("api.getWorkspaceGitStatus(activeSession.workspaceRoot, activeSession.id)"), '复用现有 loadGitStatus');
  const sessionInspectorSrc = readFileSync(resolve(here, 'components', 'SessionInspector.tsx'), 'utf8');
  assert.ok(sessionInspectorSrc.includes('onGitWritten?: () => void'), 'SessionInspector 对外暴露可选 onGitWritten');
  assert.ok(sessionInspectorSrc.includes('onGitWritten,'), 'SessionInspector 透传 onGitWritten 到 fileProps');
  const inspectorShellSrc = readFileSync(resolve(here, 'components', 'InspectorShell.tsx'), 'utf8');
  assert.ok(inspectorShellSrc.includes("onGitWritten?: FilesContentProps['onGitWritten']"), 'InspectorShell 只做类型透传');
  const workbenchRenderSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  assert.ok(workbenchRenderSrc.includes('onGitWritten?: () => void'), 'LocalWorkbenchRender 接 onGitWritten');
  assert.ok(workbenchRenderSrc.includes('onGitWritten,'), 'LocalWorkbenchRender 透传 onGitWritten 给 SessionInspector');
  const workbenchPageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
  assert.ok(workbenchPageSrc.includes('onGitWritten: refreshHeaderBranch'), 'LocalWorkbench 把分支刷新回调接到 onGitWritten');
  assert.ok(workbenchPageSrc.includes('const refreshHeaderBranch = useCallback'), 'LocalWorkbench 定义 refreshHeaderBranch');
  assert.ok(workbenchPageSrc.includes('setHeaderBranch((prev) => (prev === nextBranch ? prev : nextBranch))'), 'branch 同值不写状态');
  const paneSrc = readFileSync(resolve(here, 'components', 'GitStatusPane.tsx'), 'utf8');
  assert.ok(paneSrc.includes('useDialogFocus') === false, 'GitStatusPane 自身不重复实现焦点陷阱（由 GitWriteDialog 复用 shared.useDialogFocus）');
  assert.ok(paneSrc.includes('data-testid="git-write-push"'), 'GitStatusPane 暴露 push 按钮 testid');
  assert.ok(paneSrc.includes('data-testid="git-branch-switch"'), 'GitStatusPane 暴露分支切换入口 testid');
  assert.ok(paneSrc.includes('data-testid="git-branch-picker"'), 'GitStatusPane 暴露分支列表 testid');
  assert.ok(paneSrc.includes('data-testid="git-branch-option"'), 'GitStatusPane 暴露分支选项 testid');
  const dialogSrc = readFileSync(resolve(here, 'components', 'GitWriteDialog.tsx'), 'utf8');
  assert.ok(dialogSrc.includes("from './shared'"), 'GitWriteDialog 复用项目 shared');
  assert.ok(dialogSrc.includes('useDialogFocus<'), 'GitWriteDialog 使用 useDialogFocus');
  assert.ok(dialogSrc.includes('data-testid="git-write-push-confirm-input"'), 'GitWriteDialog 暴露 push 确认输入 testid');
  assert.ok(dialogSrc.includes('data-testid="git-write-branch-target"'), 'GitWriteDialog 暴露 switchBranch 目标 testid');
  for (const testId of [
    'git-write-dialog', 'git-write-summary', 'git-write-paths', 'git-write-message',
    'git-write-confirm', 'git-write-cancel', 'git-write-error', 'git-write-busy',
    'git-write-dialog-push-target', 'git-write-push-confirm-input', 'git-write-push-confirm-hint',
    'git-write-branch-target', 'git-write-branch-hint',
    'git-push-target-change', 'git-push-remote', 'git-push-branch', 'git-push-explicit-hint',
  ]) {
    assert.ok(dialogSrc.includes(`data-testid="${testId}"`), `GitWriteDialog 保留 testid ${testId}`);
  }
  for (const testId of [
    'git-status-pane', 'git-status-branch', 'git-status-entry', 'git-write-stage',
    'git-write-unstage', 'git-write-commit', 'git-write-push', 'git-write-push-target',
    'git-branch-switch', 'git-branch-picker', 'git-branch-option', 'git-write-feedback',
  ]) {
    assert.ok(paneSrc.includes(testId), `GitStatusPane 保留 testid ${testId}`);
  }
  assert.ok(!dialogSrc.includes('antd'), '无 antd');
  for (const src of [dialogSrc, paneSrc]) {
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), '不新增裸 hex 色值');
  }
}

if (originalDocument === undefined) delete globalThis.document;
else globalThis.document = originalDocument;

console.log('git-write selftest: all cases passed（dialog / pane / push / mock / texts）');
