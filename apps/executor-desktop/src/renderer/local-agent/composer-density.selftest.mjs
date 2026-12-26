/** 输入工具栏状态/回调的内存自测；真实弹层、点击命中与窄窗几何由桌面验收覆盖。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

function load(name, deps = {}) {
  const fileName = resolve(import.meta.dirname, name);
  const js = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, (id) => {
    assert.ok(Object.hasOwn(deps, id), `未注入 ${id}`);
    return deps[id];
  });
  return exports;
}

let locale = 'zh';
const { queueComposerCopy } = load('message-queue-texts.ts', { '../i18n': { getRendererLocale: () => locale } });
const state = { approvalBlocked: false, queued: false, busy: false };
for (locale of ['zh', 'en']) {
  const running = queueComposerCopy(state);
  assert.match(running.status, /Enter.*(成功|succeeds)/);
  assert.equal(running.queueLabel, locale === 'zh' ? '入队' : 'Queue');
  const paused = queueComposerCopy({ ...state, paused: true, queued: true });
  assert.match(paused.status, /(本轮排队中|Run queued).*Enter.*(暂停|paused)/);
  assert.doesNotMatch(paused.status, /成功|succeeds/);
  for (const block of [{ approvalBlocked: true }, { busy: true }]) {
    const copy = queueComposerCopy({ ...state, ...block });
    assert.equal(copy.queueLabel, undefined);
    assert.doesNotMatch(copy.status, /Enter|入队/);
    if (block.approvalBlocked) assert.match(copy.status, /审批.*起草|approval.*draft/);
  }
}

const createElement = (type, props, ...children) => ({ type, props, children: children.flat(Infinity) });
const ui = createUiStub(createElement);
const { ComposerToolbar } = load('components/ComposerToolbar.tsx', {
  react: { createElement, useState: (value) => [value, () => {}], useRef: (current) => ({ current }) },
  '../../ui': ui,
  'lucide-react': createLucideStub(createElement),
  '../texts': { lt: (key) => key },
  '../composer': { ...load('composer/context.ts'), tComposer: (key) => key },
  '../composer/action-state': load('composer/action-state.ts'),
  '../composer/PermissionMenu': { PermissionMenu: () => null },
});
function find(node, test) {
  if (!node || typeof node !== 'object') return undefined;
  if (test(node)) return node;
  for (const child of node.children) {
    const result = find(child, test);
    if (result) return result;
  }
}
const byId = (node, id) => find(node, (entry) => entry.props?.['data-testid'] === id)?.props;
const actions = [];
const render = (patch = {}) => ComposerToolbar({
  active: true, busy: false, canCancel: true, sendDisabled: false, canSubmitOverride: true,
  model: '__relay_model__|long-model-id', models: [], permissionMode: 'guarded',
  queueLabel: 'Queue', onSend: () => actions.push('submit'), onCancel: () => actions.push('cancel'),
  ...patch,
});
const tree = render({ usageTotal: 95, contextWindow: 100 });
byId(tree, 'wb-queue-submit').onClick();
byId(tree, 'wb-send').onClick();
assert.deepEqual(actions, ['submit', 'cancel']);
assert.equal(byId(tree, 'wb-model-select').title, 'long-model-id');
assert.match(byId(tree, 'wb-composer-options')['aria-label'], /95%/);
const options = find(tree, (node) => node.type === ui.PopoverContent);
assert.ok(byId(options, 'wb-thought-level') && byId(options, 'wb-header-usage'));
for (const patch of [{ queueLabel: undefined }, { busy: true }, { canSubmitOverride: false }, { sendDisabled: true }]) {
  assert.equal(byId(render(patch), 'wb-queue-submit'), undefined);
}
assert.equal(byId(render({ canCancel: false }), 'wb-send').disabled, true);
const idle = render({ active: false });
assert.equal(byId(idle, 'wb-queue-submit'), undefined);
byId(idle, 'wb-send').onClick();
assert.deepEqual(actions, ['submit', 'cancel', 'submit']);
console.log('composer-density: 双语状态、提交与停止分离、更多选项、阈值与中继模型断言通过');
