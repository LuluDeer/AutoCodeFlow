/** 内存渲染真实审批组件，检查按键分流、范围确认、拒绝编辑和复制；不模拟浏览器默认点击。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { checkApprovalShortcuts } from './approval-shortcut.check.mjs';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

function load(name, deps) {
  const file = new URL(name, import.meta.url);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, (spec) => {
    assert.ok(Object.hasOwn(deps, spec), `缺少测试依赖 ${spec}`);
    return deps[spec];
  });
  return exports;
}

function createElement(type, props = {}, ...children) {
  if (typeof type === 'function') return type({ ...props, children });
  return { type, props: props ?? {}, children: children.flat(Infinity) };
}
function walk(node) {
  return node && typeof node === 'object' ? [node, ...node.children.flatMap(walk)] : [];
}
function text(node) {
  return node?.children ? node.children.map(text).join('') : typeof node === 'string' ? node : '';
}

let slots, cursor, api, copied;
const react = {
  createElement,
  useState(initial) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
  },
  useRef(initial) { return slots[cursor++] ??= { current: initial }; },
  useEffect(fn) { fn(); },
};
const locale = { '../i18n': { resolveRendererLocale: () => 'zh', getRendererLocale: () => 'zh' } };
const deps = {
  react, 'lucide-react': createLucideStub(createElement), '../../ui': createUiStub(createElement),
  '../texts': load('./texts.ts', locale), '../message-render-texts': load('./message-render-texts.ts', locale),
  '../view-model': { formatClock: String }, './shared': { t: (key) => key },
  './MarkdownProse': { copyTextToClipboard: async (value) => { copied = value; return true; } },
};
deps['./conversation-message-parts'] = load('./components/conversation-message-parts.tsx', deps);
const { ConversationApprovalCard } = load('./components/ConversationStep.tsx', deps);
checkApprovalShortcuts({
  walk,
  renderApproval(props) { slots = []; cursor = 0; return ConversationApprovalCard(props); },
});

const decisions = [];
const cwd = `/projects/${'long-path/'.repeat(25)}target`;
const command = 'npm run check &&\n  npm run build';
const item = {
  key: 'k', status: 'pending', title: '验证构建', reason: '检查结果', tool: 'run_command',
  detail: `命令：${command}\n工作目录：${cwd}`,
  optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'],
};
let tree, focus;
slots = [];
function render(actingKey = null, request = item) {
  cursor = 0;
  tree = ConversationApprovalCard({
    item: request, actingKey, onDecide: (...args) => decisions.push(args), registerApi: (value) => { api = value; },
  });
  for (const node of walk(tree)) {
    if (node.props.ref) node.props.ref.current = { focus() { focus = node.type; } };
  }
}
const scope = (name) => walk(tree).find((n) => n.props['data-approval-scope'] === name);
const grant = () => walk(tree).find((n) => n.props.className?.includes('wb-approval-grant-btn'));
const deny = () => walk(tree).find((n) => n.props.className?.includes('wb-approval-deny-btn'));
const input = () => walk(tree).find((n) => n.type === 'input');
const event = (key, tagName = 'ARTICLE', extra = {}) => ({
  key, target: { tagName }, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra,
});
const press = (...args) => { const e = event(...args); tree.props.onKeyDown(e); return e; };

render();
for (const value of [item.title, item.reason, item.tool, '网络访问', command, cwd, '工作目录', '仅这次', '本会话', '本工作区']) {
  assert.ok(text(tree).includes(value), `审批首屏应保留 ${value}`);
}
assert.equal(scope('once').props['aria-pressed'], true);
assert.ok(!press('Enter', 'BUTTON').defaultPrevented, '复制、详情、拒绝由原生按钮处理');
assert.ok(press('Enter', 'BUTTON', { repeat: true }).defaultPrevented);
assert.ok(press('Enter', 'BUTTON', { nativeEvent: { keyCode: 229 } }).defaultPrevented);
press('y', 'ARTICLE', { repeat: true });
walk(tree).find((n) => n.props.title === '复制命令').props.onClick();
assert.equal(copied, command);
scope('session').props.onClick();
render();
assert.ok(text(grant()).includes('允许本次会话'));
press('3');
render();
assert.equal(scope('workspace').props['aria-pressed'], true);
assert.ok(text(grant()).includes('允许整个工作区'));
assert.deepEqual(decisions, []);
press('Enter');
assert.deepEqual(decisions.splice(0), [['k', 'grant', { scope: 'workspace' }]]);

deny().props.onClick();
render();
assert.ok(!grant() && scope('workspace').props.disabled);
assert.ok(!press('Enter', 'BUTTON').defaultPrevented, '取消按钮不能被卡片截获为拒绝');
press('Y', 'BUTTON');
api.grant();
press('2');
render();
assert.ok(!grant());
api.cancelDeny();
render();
assert.equal(focus, 'button');
assert.equal(scope('once').props['aria-pressed'], true);
press('ArrowDown');
render();
assert.equal(scope('session').props['aria-pressed'], true);
press('4');
render();
assert.equal(focus, 'input');
input().props.onChange({ target: { value: '不需要联网' } });
render();
input().props.onKeyDown(event('Enter', 'INPUT', { nativeEvent: { isComposing: true } }));
input().props.onKeyDown(event('Enter', 'INPUT', { repeat: true }));
assert.deepEqual(decisions, []);
input().props.onKeyDown(event('Enter', 'INPUT'));
assert.deepEqual(decisions.splice(0), [['k', 'deny', { reason: '不需要联网' }]]);
render('k');
assert.ok(deny().props.disabled && input().props.disabled);
api.deny();
render();
assert.equal(input().props.value, '不需要联网', '提交失败后保留理由');
input().props.onKeyDown(event('Escape', 'INPUT'));
render();
assert.equal(focus, 'button');
assert.equal(scope('once').props['aria-pressed'], true);
assert.deepEqual(decisions, []);
render(null, { ...item, tool: 'edit', detail: 'src/report.md' });
assert.ok(text(tree).includes('影响对象src/report.md'));
render(null, { ...item, detail: `cwd: ${cwd}` });
assert.equal(text(tree).split(cwd).length, 2, '只有目录时不重复渲染为命令');
console.log('approval-reading: 审批内容、显式范围确认、拒绝态与焦点、复制和按键防误批通过');
