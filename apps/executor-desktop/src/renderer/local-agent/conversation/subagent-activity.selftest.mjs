/**
 * M1 对话内子代理活动条自检：
 * 纯投影（直接子会话 / 软删脏 id / 活跃计数 / 耗时边界）
 * + 组件（空不渲染 / 真实字段 / 取消禁用 / 回调）
 * + 源码接线（ConversationPane / LocalWorkbenchRender）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks += 1; };
const eq = (actual, expected, message) => { assert.equal(actual, expected, message); checks += 1; };
const deep = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks += 1; };
const match = (value, regex, message) => { assert.match(value, regex, message); checks += 1; };

const here = resolve(import.meta.dirname);
const root = resolve(here, '..');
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
    throw new Error(`subagent-activity selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter(
    (value) => value !== null && value !== undefined && value !== false && value !== true,
  );
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props ?? {},
    children: flat,
  };
}

const react = { __esModule: true, createElement, Fragment: Symbol('Fragment') };
react.default = react;

function byTestId(node, id, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.props?.['data-testid'] === id) out.push(node);
  for (const child of node.children ?? []) byTestId(child, id, out);
  return out;
}

function textOf(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (!Array.isArray(node) && typeof node === 'object') {
    for (const child of node.children ?? []) textOf(child, out);
  }
  return out;
}

const subagents = loadTsModule(resolve(here, 'subagents.ts'));
let locale = 'zh';
const texts = loadTsModule(resolve(here, 'subagents-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
const Strip = loadTsModule(resolve(here, 'SubagentActivityStrip.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  './subagents': subagents,
  './subagents-texts': texts,
}).default;

// ① zh/en 文案成对，活动条标题只由真实数量与真实活跃数派生。
deep(
  Object.keys(texts.SUBAGENTS_TEXTS_ZH).sort(),
  Object.keys(texts.SUBAGENTS_TEXTS_EN).sort(),
  '子会话文案必须中英逐键成对',
);
eq(texts.subagentsT('subagent.activity.count', 3, 2), '子代理 3 个（2 运行中）', '中文标题口径固定');
locale = 'en';
eq(texts.subagentsT('subagent.activity.count', 3, 2), '3 subagents (2 running)', '英文标题口径固定');
locale = 'zh';

// ② 纯投影：严格 parentId、软删/脏 id 排除、活跃计数、耗时边界、20 行上限。
{
  const sessions = [
    { id: 'p', title: '父会话', status: 'running' },
    { id: 'a', parentId: 'p', title: '运行中', status: 'running', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:01:30Z' },
    { id: 'b', parentId: 'p', title: '排队', status: 'queued', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:10Z' },
    { id: 'c', parentId: 'p', title: '审批', status: 'waiting_approval', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:20Z' },
    { id: 'd', parentId: 'p', title: '完成', status: 'succeeded', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:30Z' },
    { id: 'del', parentId: 'p', title: '软删', status: 'running', deletedAt: '2026-12-21T00:00:00Z' },
    { id: '', parentId: 'p', title: '空 id', status: 'running' },
    { id: 42, parentId: 'p', title: '数字 id', status: 'running' },
    { id: 'other', parentId: 'other-parent', title: '跨父会话', status: 'running' },
    null,
    undefined,
    'bad',
  ];
  const view = subagents.projectSubagentActivity(sessions, 'p');
  deep(view.items.map((item) => item.id), ['a', 'b', 'c', 'd'], '只保留当前父会话的真实直接子会话');
  eq(view.count, 4, '计数等于真实投影条数');
  eq(view.activeCount, 3, '活跃数只含 queued/running/waiting_approval');
  eq(subagents.projectSubagentActivity(sessions, 'missing').count, 0, '严格匹配父 id');
  eq(subagents.projectSubagentActivity(null, 'p').count, 0, '脏 sessions 投影为空');

  eq(subagents.subagentElapsedMs(view.items[0]), 90000, '耗时只由 createdAt→updatedAt 派生');
  eq(subagents.subagentElapsedMs({ createdAt: '', updatedAt: '2026-12-20T00:00:30Z' }), null, '非法起点无耗时');
  eq(subagents.subagentElapsedMs({ createdAt: '2026-12-20T00:00:30Z', updatedAt: 'not-a-date' }), null, '非法终点无耗时');
  eq(subagents.subagentElapsedMs({ createdAt: '2026-12-20T00:00:30Z', updatedAt: '2026-12-20T00:00:20Z' }), null, '时间倒挂无耗时');
  eq(subagents.subagentElapsedMs(null), null, '缺项无耗时');
  eq(texts.subagentsDurationText(90000), '时长 1m 30s', '稳定耗时文案');
  eq(texts.subagentsDurationText(null), '时长未知', '边界走稳定占位');

  const many = Array.from({ length: 25 }, (_, i) => ({
    id: `c${i}`, parentId: 'p', title: `子会话 ${i}`, status: 'running',
    createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:01Z',
  }));
  eq(subagents.projectSubagentActivity(many, 'p').count, subagents.SUBAGENT_DIRECTORY_MAX, '投影最多 20 行');
  eq(subagents.SUBAGENT_DIRECTORY_MAX, 20, '20 行上限口径固定');
}

// ③ 空缺省 / 空数组不渲染任何 DOM。
for (const props of [{}, { subsessions: null }, { subsessions: [] }]) {
  eq(Strip(props), null, '缺省或空子会话不挂载活动条');
}

// ④ 真实字段、状态/耗时、打开/取消回调、终态禁用。
{
  const opened = [];
  const cancelled = [];
  const items = [
    { id: 'a', title: '运行中任务', goal: '目标 A', status: 'running', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:01:30Z' },
    { id: 'b', title: '', goal: '排队目标', status: 'queued', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:10Z' },
    { id: 'c', title: '已完成任务', goal: '', status: 'succeeded', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:30Z' },
  ];
  const tree = Strip({ subsessions: items, onOpen: (id) => opened.push(id), onCancel: (id) => cancelled.push(id) });
  eq(byTestId(tree, 'wb-subagent-activity').length, 1, '非空投影渲染活动条');
  eq(byTestId(tree, 'wb-subagent-activity')[0].props['aria-label'], '子代理活动', '活动条 aria 来自文案表');
  eq(textOf(byTestId(tree, 'wb-subagent-activity-count')[0]).join(''), '子代理 3 个（2 运行中）', '标题显示真实总数与活跃数');
  eq(byTestId(tree, 'wb-subagent-activity-item').length, 3, '每条真实子会话一行');
  eq(byTestId(tree, 'wb-subagent-activity-open').length, 3, '每行都有打开入口');
  eq(byTestId(tree, 'wb-subagent-activity-cancel').length, 3, '每行都有取消入口');
  eq(textOf(byTestId(tree, 'wb-subagent-activity-item')[0]).join(''), '运行中任务运行中 · 时长 1m 30s打开取消', '行内只展示真实 title/status/静态耗时');
  eq(byTestId(tree, 'wb-subagent-activity-item')[1].props.title, undefined, '行容器不伪造 title 属性');
  eq(byTestId(tree, 'wb-subagent-activity-item')[1].children[0].children[0].props.title, '排队目标', '缺 title 时回落到真实 goal');
  eq(textOf(byTestId(tree, 'wb-subagent-activity-meta')[1]).join(''), '排队中 · 时长 10s', '每行耗时来自真实时间差');
  eq(byTestId(tree, 'wb-subagent-activity-open')[0].props['aria-label'], '打开子会话 运行中任务', '打开 aria 使用真实标题');
  eq(byTestId(tree, 'wb-subagent-activity-cancel')[0].props.disabled, false, '活跃且桥可用时可取消');
  eq(byTestId(tree, 'wb-subagent-activity-cancel')[2].props.disabled, true, '终态取消按钮禁用');
  eq(byTestId(tree, 'wb-subagent-activity-cancel')[2].props.title, '终态会话不可取消', '终态禁用原因通过 title 说明');
  byTestId(tree, 'wb-subagent-activity-open')[0].props.onClick();
  byTestId(tree, 'wb-subagent-activity-cancel')[1].props.onClick();
  deep(opened, ['a'], '打开回调只传被点项 id');
  deep(cancelled, ['b'], '取消回调只传被点项 id');
  byTestId(tree, 'wb-subagent-activity-cancel')[2].props.onClick();
  deep(cancelled, ['b'], '终态按钮点击不触发取消');
  const rendered = textOf(tree).join('');
  ok(!/ETA|进度|迭代|预算|progress|iteration|budget/i.test(rendered), '活动条不展示无真实字段的指标');
}

// ⑤ busy / 无桥 / 无回调时禁用取消并给出 title 原因。
for (const [props, reason] of [
  [{ busy: true, bridgeReady: true, onCancel() {} }, '操作进行中，暂不能取消子会话'],
  [{ busy: false, bridgeReady: false, onCancel() {} }, '本地执行器桥不可用，无法取消子会话'],
]) {
  const tree = Strip({
    subsessions: [{ id: 'a', title: '任务 A', status: 'running', createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:01Z' }],
    ...props,
  });
  const cancel = byTestId(tree, 'wb-subagent-activity-cancel')[0];
  eq(cancel.props.disabled, true, '在途或无桥时取消禁用');
  eq(cancel.props.title, reason, '禁用原因通过 title 说明');
  cancel.props.onClick();
}
{
  const tree = Strip({
    subsessions: [{ id: 'a', title: '任务 A', status: 'running' }],
  });
  eq(byTestId(tree, 'wb-subagent-activity-open')[0].props.disabled, true, '无打开回调时打开按钮禁用');
  eq(byTestId(tree, 'wb-subagent-activity-cancel')[0].props.disabled, true, '无取消回调时取消按钮禁用');
  eq(textOf(byTestId(tree, 'wb-subagent-activity-meta')[0]).join(''), '运行中 · 时长未知', '缺失时间走稳定占位');
}

// ⑥ 组件自身最多 20 行；终态/脏 id 不因额外传入而绕过投影口径。
{
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: `c${i}`, title: `子会话 ${i}`, status: 'running',
    createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:01Z',
  }));
  items.push(null, { id: '', title: '脏 id', status: 'running' });
  const tree = Strip({ subsessions: items });
  eq(byTestId(tree, 'wb-subagent-activity-item').length, 20, '组件展示不超过 20 行');
  eq(textOf(byTestId(tree, 'wb-subagent-activity-count')[0]).join(''), '子代理 20 个（20 运行中）', '计数只覆盖实际展示项');
}

// ⑦ 源码接线：ConversationPane 可选 props + 动态挂载；组合层只传真实直接子会话。
{
  const paneSrc = readFileSync(resolve(root, 'components', 'ConversationPane.tsx'), 'utf8');
  match(paneSrc, /subsessions\?: readonly SubagentSessionRef\[\] \| null;/, 'ConversationPane 暴露可选 subsessions');
  ok(paneSrc.includes('onOpenSubsession?: (id: string) => void;'), 'ConversationPane 暴露可选打开回调');
  ok(paneSrc.includes('onCancelSubsession?: (id: string) => void;'), 'ConversationPane 暴露可选取消回调');
  ok(paneSrc.includes("let subagentActivityStripRuntime: SubagentActivityStripModule | null = null;"), '活动条动态装载带 runtime 回退');
  ok(paneSrc.includes("void import('../conversation/SubagentActivityStrip')"), '动态 import 不进旧 selftest 严格依赖表');
  ok(paneSrc.includes('notifyConversationFindRuntime();'), '模块就绪后触发重渲染，避免首帧漏挂');
  match(paneSrc, /subsessions && subsessions\.length > 0 \? \(\s*<subagentActivityStripRuntime\.SubagentActivityStrip/, '空数组不挂载活动条');
  match(paneSrc, /<subagentActivityStripRuntime\.SubagentActivityStrip[\s\S]*?busy=\{backgroundWorksBusy\}[\s\S]*?bridgeReady=\{backgroundWorksBridgeReady\}[\s\S]*?onOpen=\{onOpenSubsession\}[\s\S]*?onCancel=\{onCancelSubsession\}/, '忙碌/桥状态与回调从 ConversationPane 下传');

  const pageSrc = readFileSync(resolve(root, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  ok(pageSrc.includes('projectSubagentSessions(c.sessions, c.activeSession?.id)'), '组合层按当前会话 id 投影直接子会话');
  ok(pageSrc.includes('subsessions: directSubsessions,'), '只把真实投影传给对话区');
  ok(pageSrc.includes('onOpenSubsession: c.selectSession,'), '打开走既有 selectSession');
  ok(pageSrc.includes('onCancelSubsession: (id) => { void c.cancelSession(id); },'), '取消走既有 cancelSession');

  const stripSrc = readFileSync(resolve(here, 'SubagentActivityStrip.tsx'), 'utf8');
  for (const id of [
    'wb-subagent-activity',
    'wb-subagent-activity-count',
    'wb-subagent-activity-item',
    'wb-subagent-activity-open',
    'wb-subagent-activity-cancel',
  ]) {
    ok(stripSrc.includes(`data-testid="${id}"`), `${id} testid 固定`);
  }
  ok(!stripSrc.includes('Date.now('), '组件不读系统时钟');
  ok(!stripSrc.includes('ipcRenderer'), '组件不新增 IPC');
  const helperSrc = readFileSync(resolve(here, 'subagents.ts'), 'utf8');
  match(helperSrc, /export function projectSubagentActivity[\s\S]*?projectSubagentSessions\(sessions, parentId\)[\s\S]*?countActiveSubagents\(items\)/, '活动条投影复用直接子会话过滤与活跃计数');
}

console.log(`M1 subagent-activity selftest: ${checks} assertions passed`);
