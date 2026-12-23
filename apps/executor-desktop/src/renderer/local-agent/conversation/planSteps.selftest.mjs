/** Plan 底座自测：解析边界、文案成对、TodoPanel 计数/折叠/流式/全完成。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`planSteps selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ① 解析：空值、无结构文本、非 x/✓ 标记都不识别。
const { parsePlanSteps } = loadTs('planSteps.ts');
eq(parsePlanSteps(null), [], 'null → []');
eq(parsePlanSteps(undefined), [], 'undefined → []');
eq(parsePlanSteps(''), [], '空串 → []');
eq(parsePlanSteps('  \n\n'), [], '纯空白行 → []');
eq(parsePlanSteps('一段普通文本\n没有列表'), [], '普通文本 → []');
eq(parsePlanSteps('- 普通项目\n* 普通项目'), [], '裸 bullet 不识别');
eq(parsePlanSteps('- [-] 取消\n- [~] 未知'), [], '非 x/✓ 标记不算完成也不识别');

// ② 解析：四种列表形态、顺序、状态、稳定 id、CRLF。
const markdown = [
  '- [ ] 第一项',
  '',
  '- [x] 第二项',
  '* [X] 第三项',
  '4. 第四项',
  '5. [✓] 第五项',
  '- ✓ 第六项',
].join('\n');
const steps = parsePlanSteps(markdown);
eq(steps.map((s) => s.text), ['第一项', '第二项', '第三项', '第四项', '第五项', '第六项'], '保序且去空白行');
eq(
  steps.map((s) => s.state),
  ['pending', 'completed', 'completed', 'pending', 'completed', 'completed'],
  '完成口径只认 [x]/✓',
);
eq(steps.map((s) => s.id), parsePlanSteps(markdown).map((s) => s.id), '重复调用 id 稳定');
eq(new Set(steps.map((s) => s.id)).size, steps.length, 'id 唯一');
ok(steps[0].id.startsWith('plan-1-') && steps[5].id.startsWith('plan-6-'), 'id 含递增序号');
eq(parsePlanSteps(markdown.replace(/\n/g, '\r\n')).map((s) => s.text), steps.map((s) => s.text), 'CRLF 等价');
eq(parsePlanSteps('- [ ] 同文\n\n- [ ] 同文').length, 2, '重复文本不去重，只去空白行');

// ③ 文案：zh/en 键集一致、插值与当前语言切换。
let locale = 'zh';
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
const texts = loadTs('../texts-plan.ts', { '../i18n': { resolveRendererLocale: () => locale } });
eq(Object.keys(texts.PLAN_ZH).sort(), Object.keys(texts.PLAN_EN).sort(), 'zh/en 键集一致');
eq(texts.tPlan('plan.count', 2, 3), '2/3', '中文计数插值');
locale = 'en';
eq(texts.tPlan('plan.title.default'), 'Plan', '英文文案生效');
eq(texts.tPlan('plan.count.aria', 1, 2), '1 of 2 steps completed', '英文插值');
locale = 'zh';

// ④ 组件：hook 内存替身（只用 useState / useId，无副作用）。
let slots = [];
let hookIndex = 0;
const runnerReact = {
  ...React,
  useId: () => 'todo-body',
  useState(initial) {
    const i = hookIndex++;
    if (slots[i] === undefined) slots[i] = typeof initial === 'function' ? initial() : initial;
    return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
  },
};
const tStub = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const TodoPanel = loadTs('../components/TodoPanel.tsx', {
  react: { __esModule: true, default: runnerReact, ...runnerReact },
  '../../ui': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  '../texts-plan': { tPlan: tStub },
  '../conversation/planSteps': { parsePlanSteps },
}).default;

function render(Comp, props) {
  hookIndex = 0;
  return Comp(props);
}
function findAll(node, id, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) findAll(child, id, out); return out; }
  if (node.props?.['data-testid'] === id) out.push(node);
  if (node.props?.children) findAll(node.props.children, id, out);
  return out;
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

const three = [
  { id: 'p1', text: 'A', state: 'completed' },
  { id: 'p2', text: 'B', state: 'in_progress' },
  { id: 'p3', text: 'C', state: 'pending' },
];
slots = [];
let tree = render(TodoPanel, { steps: three, streaming: true, title: '我的计划' });
ok(tree !== null, '面板可渲染');
eq(textOf(findAll(tree, 'wb-todo-toggle')[0]).includes('我的计划'), true, 'title 覆盖默认标题');
eq(textOf(findAll(tree, 'wb-todo-toggle')[0]).includes('plan.count(1|3)'), true, '显示 completed/total');
eq(textOf(findAll(tree, 'wb-todo-current')[0]), 'B', '优先显示 in_progress');
eq(findAll(tree, 'wb-todo-streaming').length, 1, 'streaming 有动效点');
ok(String(findAll(tree, 'wb-todo-streaming')[0].props.className).includes('motion-reduce:animate-none'), 'reduced-motion 关闭动效');
eq(findAll(tree, 'wb-todo-list').length, 0, '默认收起');

findAll(tree, 'wb-todo-toggle')[0].props.onClick();
tree = render(TodoPanel, { steps: three });
eq(findAll(tree, 'wb-todo-list').length, 1, '点击后展开');
eq(findAll(tree, 'wb-todo-item').map((n) => n.props['data-state']), ['in_progress', 'pending'], '只列未完成步骤');

slots = [];
tree = render(TodoPanel, { steps: [{ id: 'a', text: 'A', state: 'pending' }] });
eq(textOf(findAll(tree, 'wb-todo-current')[0]), 'A', '无 in_progress 时回退第一条 pending');

// ⑤ 全完成：默认整卡 null；defaultOpen=true 保留摘要且无法展开。
const done = three.map((step) => ({ ...step, state: 'completed' }));
slots = [];
eq(render(TodoPanel, { steps: done }), null, '全完成默认返回 null');
slots = [];
tree = render(TodoPanel, { steps: done, defaultOpen: true });
ok(tree !== null, 'defaultOpen 保留全完成卡');
eq(findAll(tree, 'wb-todo-done').length, 1, '全完成摘要');
eq(findAll(tree, 'wb-todo-toggle').length, 0, '全完成无可展开入口');
slots = [];
eq(render(TodoPanel, { steps: [] }), null, '空步骤返回 null');

// ⑥ 静态边界：无网络、只用 text-ui-* 字阶、单文件 < 300 行。
for (const rel of ['planSteps.ts', '../texts-plan.ts', '../components/TodoPanel.tsx']) {
  const src = readFileSync(resolve(here, rel), 'utf8');
  ok(!/\b(?:fetch|XMLHttpRequest|axios|WebSocket)\s*\(/.test(src), `${rel} 无网络调用`);
  ok(!/text-(?!ui-)(?:xs|sm|base|lg|xl|2xl|3xl|\[[^\]]+\])/.test(src), `${rel} 仅用 text-ui-* 字阶`);
  ok(src.split('\n').length < 300, `${rel} 单文件 < 300 行`);
}

console.log(`planSteps selftest passed (${checks} checks)`);
