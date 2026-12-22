/**
 * R8 / D14「编辑用户消息」自检：
 * - user-message-edit.ts 纯 helper（预填 / 可编辑判定 / 校验 / fork 入参）
 * - UserMessageEditForm.tsx（初始值、禁用、trim、Esc、Ctrl/Cmd+Enter、计数、错误）
 * - ConversationMessage（无 onEdit 旧 DOM 不变；有 onEdit 才渲染编辑按钮）
 *
 * 运行：node apps/executor-desktop/src/renderer/local-agent/user-message-edit.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

let assertionCount = 0;
const ok = (value, message) => { assertionCount += 1; assert.ok(value, message); };
const eq = (actual, expected, message) => { assertionCount += 1; assert.equal(actual, expected, message); };
const deepEq = (actual, expected, message) => { assertionCount += 1; assert.deepEqual(actual, expected, message); };
const throws = (fn, pattern, message) => { assertionCount += 1; assert.throws(fn, pattern, message); };

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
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
    throw new Error(`user-message-edit selftest: 未注入依赖 ${spec} (${file})`);
  });
  return mod.exports;
}

/* ── 最小 React 替身：hooks 状态跨重渲染保留；ref 由测试手动挂 textarea 替身 ── */
let activeHarness = null;

function createElement(type, props, ...children) {
  return activeHarness.createElement(type, props, ...children);
}

function createHarness() {
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];
  return {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true);
      return {
        type: typeof type === 'function' ? (type.name || 'component') : String(type),
        props: props || {},
        children: flat,
      };
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(fn) {
      const i = cursor++;
      if (!(i in slots)) { slots[i] = true; pendingEffects.push(fn); }
    },
    useId() {
      const i = cursor++;
      if (!(i in slots)) slots[i] = `ue-${i}`;
      return slots[i];
    },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    render(Component, props) { cursor = 0; return Component(props); },
    flushEffects() { const queue = pendingEffects; pendingEffects = []; for (const fn of queue) fn(); },
  };
}

const react = {
  __esModule: true,
  createElement: (...args) => activeHarness.createElement(...args),
  useState: (initial) => activeHarness.useState(initial),
  useRef: (initial) => activeHarness.useRef(initial),
  useEffect: (fn) => activeHarness.useEffect(fn),
  useId: () => activeHarness.useId(),
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
};
react.default = react;

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}

function hasClass(node, token) {
  return String(node?.props?.className ?? '').split(/\s+/).includes(token);
}

/** 把 textarea 的 ref.current 换成可观测替身（focus / setSelectionRange 调用记录）。 */
function attachInputRef(tree) {
  for (const node of walk(tree)) {
    if (node.props?.['data-testid'] !== 'wb-user-edit-input') continue;
    const ref = node.props.ref;
    if (!ref || typeof ref !== 'object' || ref.current) continue;
    ref.current = {
      value: node.props.value ?? '',
      focusCount: 0,
      selection: null,
      focus() { this.focusCount += 1; },
      setSelectionRange(start, end) { this.selection = [start, end]; },
    };
  }
}

function keyEvent(overrides = {}) {
  return {
    key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    nativeEvent: { isComposing: false },
    prevented: 0,
    stopped: 0,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; },
    ...overrides,
  };
}

activeHarness = createHarness();

let locale = 'zh';
const editTexts = loadTsModule(resolve(here, 'user-message-edit-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const messageRenderTexts = loadTsModule(resolve(here, 'message-render-texts.ts'), {
  '../i18n': { getRendererLocale: () => locale },
});
const editHelpers = loadTsModule(resolve(here, 'user-message-edit.ts'));
const UserMessageEditForm = loadTsModule(resolve(here, 'components/UserMessageEditForm.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../user-message-edit': editHelpers,
  '../user-message-edit-texts': editTexts,
}).UserMessageEditForm;

const markdownProseStub = (props) => createElement('div', { 'data-testid': 'markdown' }, props.text);
const conversationMessageParts = loadTsModule(resolve(here, 'components/conversation-message-parts.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../view-model': {
    decisionDeepLink: (id) => `/decisions/${id}`,
    formatClock: (value) => String(value ?? ''),
    messageViewOf: () => ({ displayKind: 'message' }),
  },
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
  '../message-render-texts': messageRenderTexts,
  './MarkdownProse': { MarkdownProse: markdownProseStub, copyTextToClipboard: async () => true },
});
const ConversationStep = loadTsModule(resolve(here, 'components/ConversationStep.tsx'), {
  react,
  '@ant-design/x': { __esModule: true, Bubble: () => null, ThoughtChain: () => null, Sender: () => null },
  '../../components/Icon': { __esModule: true, default: () => createElement('span', null) },
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  '../view-model': {
    decisionDeepLink: (id) => `/decisions/${id}`,
    formatClock: (value) => String(value ?? ''),
    messageViewOf: () => ({ displayKind: 'message' }),
  },
  './shared': { t: (key) => key },
  '../texts': { lt: (key) => key },
  '../message-render-texts': messageRenderTexts,
  './MarkdownProse': { MarkdownProse: markdownProseStub, copyTextToClipboard: async () => true },
  './conversation-message-parts': conversationMessageParts,
});

const {
  USER_MESSAGE_EDIT_MAX_CHARS,
  userMessageEditText,
  canEditUserMessage,
  validateUserMessageEdit,
  buildUserMessageForkInput,
} = editHelpers;

/* ── ① 预填：detail（trim 非空）优先，否则 summary；保留内部换行 ─────────── */
eq(USER_MESSAGE_EDIT_MAX_CHARS, 20000, '① 上限常量 20000');
eq(userMessageEditText({ kind: 'user', summary: '摘要', detail: '第一行\n第二行' }), '第一行\n第二行', '① detail 优先并保留内部换行');
eq(userMessageEditText({ kind: 'user', summary: '只有摘要' }), '只有摘要', '① 无 detail 回退 summary');
eq(userMessageEditText({ kind: 'user', summary: '摘要', detail: '   \n\t ' }), '摘要', '① detail 仅空白回退 summary');
eq(userMessageEditText({ kind: 'user', summary: ' 摘要\n第二行 ', detail: '   ' }), ' 摘要\n第二行 ', '① summary 原样保留内部换行');
eq(userMessageEditText({ kind: 'user', summary: '', detail: '' }), '', '① 都空返回空串');
eq(userMessageEditText({ kind: 'user', summary: '   ', detail: '  ' }), '', '① 全空白返回空串');
eq(userMessageEditText(null), '', '① null step 返回空串');
eq(userMessageEditText({ kind: 'user', summary: '摘要', detail: ' 前后有空白\n中间 ' }), ' 前后有空白\n中间 ', '① detail trim 非空时原样返回');

/* ── ② 可编辑判定：user + 非空 stepId + !busy + 非活跃态 ─────────────────── */
const userStep = { kind: 'user', stepId: 'step-1', summary: 'hi' };
for (const status of ['idle', 'succeeded', 'failed', 'cancelled']) {
  ok(canEditUserMessage(userStep, status, false), `② ${status} 可编辑`);
}
for (const status of ['running', 'waiting_approval', 'queued']) {
  eq(canEditUserMessage(userStep, status, false), false, `② ${status} 不可编辑`);
}
eq(canEditUserMessage(userStep, 'idle', true), false, '② busy 不可编辑');
eq(canEditUserMessage({ kind: 'user' }, 'idle', false), false, '② 无 stepId 旧消息不可编辑');
eq(canEditUserMessage({ kind: 'user', stepId: '   ' }, 'idle', false), false, '② 空白 stepId 不可编辑');
eq(canEditUserMessage({ kind: 'assistant', stepId: 'step-2' }, 'idle', false), false, '② assistant 不可编辑');
eq(canEditUserMessage({ kind: 'tool', stepId: 'step-3' }, 'succeeded', false), false, '② 非 user 不可编辑');
eq(canEditUserMessage(null, 'idle', false), false, '② 空 step 不可编辑');
eq(canEditUserMessage(userStep, 'unknown-status', false), false, '② 未知状态 fail-closed');

/* ── ③ 校验：trim 外层保留内部换行，非空，≤ 20000 ───────────────────────── */
deepEq(validateUserMessageEdit('  第一行\n第二行  '), { ok: true, text: '第一行\n第二行' }, '③ trim 外层保留内部换行');
const emptyResult = validateUserMessageEdit(' \n\t ');
eq(emptyResult.ok, false, '③ 全空白无效');
eq(emptyResult.code, 'empty', '③ empty code');
ok(typeof emptyResult.message === 'string' && emptyResult.message.length > 0, '③ empty 带说明');
eq(validateUserMessageEdit('').code, 'empty', '③ 空串为空');
eq(validateUserMessageEdit('a'.repeat(20000)).ok, true, '③ 恰好 20000 可保存');
eq(validateUserMessageEdit('a'.repeat(20000)).text.length, 20000, '③ 20000 文本不丢字符');
const tooLongResult = validateUserMessageEdit('a'.repeat(20001));
eq(tooLongResult.ok, false, '③ 20001 超长');
eq(tooLongResult.code, 'too_long', '③ too_long code');
ok(typeof tooLongResult.message === 'string' && tooLongResult.message.includes('20000'), '③ too_long 说明含上限');
eq(validateUserMessageEdit('a'.repeat(20000) + '   ').ok, true, '③ 超限判定在 trim 后');
eq(validateUserMessageEdit('a'.repeat(20000) + '\n').text.length, 20000, '③ 尾部换行被 trim');

/* ── ④ buildUserMessageForkInput：校验后构造 {id,targetStepId,messageOverride} ── */
deepEq(
  buildUserMessageForkInput('sess-1', 'step-2', '  第一行\n第二行  '),
  { id: 'sess-1', targetStepId: 'step-2', messageOverride: '第一行\n第二行' },
  '④ 构造 fork 入参并 trim 文本',
);
throws(() => buildUserMessageForkInput('sess-1', 'step-2', '   '), /empty/, '④ 空文本抛错');
throws(() => buildUserMessageForkInput('sess-1', 'step-2', 'a'.repeat(20001)), /too_long/, '④ 超长抛错');
throws(() => buildUserMessageForkInput('', 'step-2', 'hi'), /sessionId/, '④ 空 sessionId 抛错');
throws(() => buildUserMessageForkInput('sess-1', '', 'hi'), /stepId/, '④ 空 stepId 抛错');

/* ── ⑤ 文案 zh/en 成对（i18n 守卫同口径） ─────────────────────────────── */
deepEq(
  Object.keys(editTexts.USER_MESSAGE_EDIT_TEXTS_EN).sort(),
  Object.keys(editTexts.USER_MESSAGE_EDIT_TEXTS_ZH).sort(),
  '⑤ zh/en 文案键成对',
);
locale = 'zh';
eq(editTexts.userMessageEditT('userMessageEdit.action'), '编辑消息', '⑤ zh action');
eq(editTexts.userMessageEditT('userMessageEdit.tooLong', 20000), '消息不能超过 20000 个字符', '⑤ zh tooLong 插值');
locale = 'en';
eq(editTexts.userMessageEditT('userMessageEdit.action'), 'Edit message', '⑤ en action');
eq(editTexts.userMessageEditT('userMessageEdit.tooLong', 20000), 'Message cannot exceed 20000 characters', '⑤ en tooLong 插值');
locale = 'zh';

/* ── 表单挂载 helper ──────────────────────────────────────────────────── */
function mountForm(overrides = {}) {
  const env = createHarness();
  activeHarness = env;
  const calls = { save: [], cancel: 0 };
  const props = {
    initialText: 'hello',
    onSave: (text) => calls.save.push(text),
    onCancel: () => { calls.cancel += 1; },
    ...overrides,
  };
  const tree = env.render(UserMessageEditForm, props);
  attachInputRef(tree);
  env.flushEffects();
  return { env, props, calls, tree };
}

function rerenderForm(mounted, nextProps = mounted.props) {
  const tree = mounted.env.render(UserMessageEditForm, nextProps);
  attachInputRef(tree);
  mounted.env.flushEffects();
  return tree;
}

/* ── ⑥ 初始值 / 字符计数 / 聚焦末尾 / role + aria-label ─────────────────── */
{
  const mounted = mountForm({ initialText: 'hello' });
  const input = byTestId(mounted.tree, 'wb-user-edit-input')[0];
  ok(input, '⑥ textarea 存在');
  eq(input.props.value, 'hello', '⑥ 初始值来自 initialText');
  eq(textOf(byTestId(mounted.tree, 'wb-user-edit-count')[0]), '5/20000', '⑥ 字符计数');
  const form = byTestId(mounted.tree, 'wb-user-edit-form')[0];
  eq(form.props.role, 'form', '⑥ form role');
  ok(String(form.props['aria-label'] || '').length > 0, '⑥ form aria-label');
  ok(String(input.props['aria-label'] || '').length > 0, '⑥ textarea aria-label');
  eq(byTestId(mounted.tree, 'wb-user-edit-save')[0].props.disabled, false, '⑥ 有效文本保存按钮可用');
  eq(textOf(byTestId(mounted.tree, 'wb-user-edit-error')[0]), '', '⑥ 无错误时不显示错误');
  const fake = input.props.ref.current;
  eq(fake.focusCount, 1, '⑥ 进入时聚焦 textarea');
  deepEq(fake.selection, [5, 5], '⑥ 光标在末尾');
}

/* ── ⑦ 空 / 空白禁用并说明原因；输入有效后恢复，保存传 trimmed 文本 ─────── */
{
  const mounted = mountForm({ initialText: '  \n\t ' });
  eq(byTestId(mounted.tree, 'wb-user-edit-save')[0].props.disabled, true, '⑦ 空白时保存禁用');
  ok(textOf(byTestId(mounted.tree, 'wb-user-edit-error')[0]).includes('不能为空'), '⑦ 空白原因');
  eq(textOf(byTestId(mounted.tree, 'wb-user-edit-count')[0]), '5/20000', '⑦ 空白也计数');

  const input = byTestId(mounted.tree, 'wb-user-edit-input')[0];
  input.props.onChange({ target: { value: '  hello \n world  ' } });
  const tree2 = rerenderForm(mounted);
  eq(byTestId(tree2, 'wb-user-edit-save')[0].props.disabled, false, '⑦ 输入有效后保存可用');
  eq(textOf(byTestId(tree2, 'wb-user-edit-error')[0]), '', '⑦ 有效后错误清空');
  eq(textOf(byTestId(tree2, 'wb-user-edit-count')[0]), '17/20000', '⑦ 计数随输入更新');

  byTestId(tree2, 'wb-user-edit-save')[0].props.onClick();
  deepEq(mounted.calls.save, ['hello \n world'], '⑦ 保存回调传 trimmed 文本并保留内部换行');
  eq(mounted.calls.cancel, 0, '⑦ 保存不触发取消');
}

/* ── ⑧ 超长禁用 + 边界 + 自定义 maxLength ──────────────────────────────── */
{
  const mounted = mountForm({ initialText: 'a'.repeat(20001) });
  eq(byTestId(mounted.tree, 'wb-user-edit-save')[0].props.disabled, true, '⑧ 20001 超长禁用');
  ok(textOf(byTestId(mounted.tree, 'wb-user-edit-error')[0]).includes('20000'), '⑧ 超长原因含上限');
  eq(textOf(byTestId(mounted.tree, 'wb-user-edit-count')[0]), '20001/20000', '⑧ 超长计数');
  eq(byTestId(mounted.tree, 'wb-user-edit-input')[0].props['aria-invalid'], true, '⑧ 超长 aria-invalid');

  const atLimit = mountForm({ initialText: 'a'.repeat(20000) });
  eq(byTestId(atLimit.tree, 'wb-user-edit-save')[0].props.disabled, false, '⑧ 恰好 20000 可保存');
  eq(textOf(byTestId(atLimit.tree, 'wb-user-edit-error')[0]), '', '⑧ 边界无错误');

  const custom = mountForm({ initialText: 'a'.repeat(11), maxLength: 10 });
  eq(byTestId(custom.tree, 'wb-user-edit-save')[0].props.disabled, true, '⑧ 自定义 maxLength 超长禁用');
  ok(textOf(byTestId(custom.tree, 'wb-user-edit-error')[0]).includes('10'), '⑧ 自定义上限原因');
  eq(textOf(byTestId(custom.tree, 'wb-user-edit-count')[0]), '11/10', '⑧ 自定义计数');
}

/* ── ⑨ 键盘：Ctrl/Cmd+Enter 保存、Esc 取消、单 Enter 不拦截 ─────────────── */
{
  const mounted = mountForm({ initialText: '  hi there  ' });
  const input = byTestId(mounted.tree, 'wb-user-edit-input')[0];

  const plain = keyEvent({ key: 'Enter' });
  input.props.onKeyDown(plain);
  eq(mounted.calls.save.length, 0, '⑨ 单独 Enter 不保存');
  eq(plain.prevented, 0, '⑨ 单独 Enter 不拦截换行');

  const ctrl = keyEvent({ key: 'Enter', ctrlKey: true });
  input.props.onKeyDown(ctrl);
  deepEq(mounted.calls.save, ['hi there'], '⑨ Ctrl+Enter 保存 trimmed 文本');
  eq(ctrl.prevented, 1, '⑨ Ctrl+Enter preventDefault');

  const meta = keyEvent({ key: 'Enter', metaKey: true });
  input.props.onKeyDown(meta);
  eq(mounted.calls.save.length, 2, '⑨ Cmd+Enter 也保存');
  eq(meta.prevented, 1, '⑨ Cmd+Enter preventDefault');

  const esc = keyEvent({ key: 'Escape' });
  input.props.onKeyDown(esc);
  eq(mounted.calls.cancel, 1, '⑨ Esc 取消');
  eq(esc.prevented, 1, '⑨ Esc preventDefault');
  eq(esc.stopped, 1, '⑨ Esc 阻止冒泡');

  byTestId(mounted.tree, 'wb-user-edit-cancel')[0].props.onClick();
  eq(mounted.calls.cancel, 2, '⑨ 取消按钮触发 onCancel');
}
{
  const mounted = mountForm({ initialText: '   ' });
  const ctrl = keyEvent({ key: 'Enter', ctrlKey: true });
  byTestId(mounted.tree, 'wb-user-edit-input')[0].props.onKeyDown(ctrl);
  eq(mounted.calls.save.length, 0, '⑨ 空白时 Ctrl+Enter 不保存');
  eq(ctrl.prevented, 1, '⑨ 空白时仍阻止换行');
}

/* ── ⑩ busy 禁用 / 外部 error 提示 ─────────────────────────────────────── */
{
  const mounted = mountForm({ initialText: 'hello', busy: true });
  eq(byTestId(mounted.tree, 'wb-user-edit-save')[0].props.disabled, true, '⑩ busy 保存禁用');
  ok(textOf(byTestId(mounted.tree, 'wb-user-edit-save')[0]).includes('保存中'), '⑩ busy 文案');
  byTestId(mounted.tree, 'wb-user-edit-input')[0].props.onKeyDown(keyEvent({ key: 'Enter', ctrlKey: true }));
  eq(mounted.calls.save.length, 0, '⑩ busy 时 Ctrl+Enter 不保存');
}
{
  const mounted = mountForm({ initialText: 'hello', error: 'fork 失败：网络中断' });
  eq(textOf(byTestId(mounted.tree, 'wb-user-edit-error')[0]), 'fork 失败：网络中断', '⑩ 外部 error 原样展示');
  eq(byTestId(mounted.tree, 'wb-user-edit-input')[0].props['aria-invalid'], true, '⑩ 外部 error 时 aria-invalid');
  const tree2 = rerenderForm(mounted, { ...mounted.props, error: null });
  eq(textOf(byTestId(tree2, 'wb-user-edit-error')[0]), '', '⑩ error 清除后提示消失');
}

/* ── ⑪ 预填 → 表单初始值（detail 优先） ───────────────────────────────── */
{
  const prefill = userMessageEditText({ kind: 'user', summary: '短摘要', detail: '第一行\n第二行' });
  const mounted = mountForm({ initialText: prefill });
  eq(byTestId(mounted.tree, 'wb-user-edit-input')[0].props.value, '第一行\n第二行', '⑪ 预填文本进入表单');
}

/* ── ⑫ ConversationMessage：无 onEdit 旧 DOM 不变 ─────────────────────── */
{
  const env = createHarness();
  activeHarness = env;
  const tree = env.render(ConversationStep.ConversationMessage, { role: 'user', text: '你好', detail: '详细' });
  eq(byTestId(tree, 'wb-edit-user-message').length, 0, '⑫ 无 onEdit 不渲染编辑按钮');
  eq(tree.props.className, 'wb-msg is-user flex justify-end', '⑫ 无 onEdit 的旧外层类名不变');
  eq(walk(tree).filter((n) => hasClass(n, 'relative')).length, 0, '⑫ 无 onEdit 不加 relative');
  eq(walk(tree).filter((n) => hasClass(n, 'group/msg')).length, 0, '⑫ 无 onEdit 不加 group');
  ok(walk(tree).some((n) => n.props?.text === '你好'), '⑫ 用户文本仍在');
}

/* ── ⑬ ConversationMessage：有 onEdit 才出现按钮、点击触发、样式约束 ──── */
{
  const env = createHarness();
  activeHarness = env;
  let edits = 0;
  const tree = env.render(ConversationStep.ConversationMessage, {
    role: 'user', text: '你好', detail: '详细', onEdit: () => { edits += 1; }, editLabel: '修改消息',
  });
  const button = byTestId(tree, 'wb-edit-user-message')[0];
  ok(button, '⑬ 有 onEdit 渲染编辑按钮');
  eq(button.props['aria-label'], '修改消息', '⑬ 传入 editLabel 作为 aria-label');
  eq(button.props.title, '修改消息', '⑬ 传入 editLabel 作为 title');
  eq(button.props.disabled, false, '⑬ 默认不禁用');
  button.props.onClick();
  eq(edits, 1, '⑬ 点击触发 onEdit');
  ok(walk(tree).some((n) => hasClass(n, 'group/msg')), '⑬ 外层 group/msg 容器');
  ok(hasClass(button, 'opacity-0'), '⑬ 默认 opacity 隐藏');
  ok(hasClass(button, 'group-hover/msg:opacity-100'), '⑬ hover 显现');
  ok(hasClass(button, 'focus-visible:opacity-100'), '⑬ 键盘 focus 可见');
  const bubble = walk(tree).find((n) => hasClass(n, 'max-w-[78%]'));
  ok(bubble, '⑬ 气泡宽度约束仍在');
  ok(hasClass(bubble, 'rounded-xl') && hasClass(bubble, 'bg-card-selected/75'), '⑬ 气泡样式类仍在');
  ok(walk(tree).some((n) => n.props?.text === '你好'), '⑬ 文本不受影响');
  eq(textOf(button), '', '⑬ 图标按钮不向气泡注入文字');
}

/* ── ⑭ editDisabled 禁用 + 缺省 zh label；assistant 分支不渲染 ─────────── */
{
  const env = createHarness();
  activeHarness = env;
  let edits = 0;
  const tree = env.render(ConversationStep.ConversationMessage, {
    role: 'user', text: 'hi', onEdit: () => { edits += 1; }, editDisabled: true,
  });
  const button = byTestId(tree, 'wb-edit-user-message')[0];
  eq(button.props.disabled, true, '⑭ editDisabled 禁用按钮');
  eq(button.props['aria-label'], '编辑消息', '⑭ 缺省 zh label 回退');
  if (!button.props.disabled) button.props.onClick();
  eq(edits, 0, '⑭ 禁用时点击不触发 onEdit');
}
{
  const env = createHarness();
  activeHarness = env;
  const tree = env.render(ConversationStep.ConversationMessage, {
    role: 'assistant', text: '回答', onEdit: () => {},
  });
  eq(byTestId(tree, 'wb-edit-user-message').length, 0, '⑭ assistant 分支不渲染编辑按钮');
}

console.log(`user-message-edit.selftest ok — ${assertionCount} assertions`);
