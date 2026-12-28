/**
 * C10 任务板进度 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/taskboard-progress.selftest.mjs
 * 覆盖：
 *  ① task-board 行 → 进度视图（状态/标签/颜色键/更新时间/来源会话）；
 *  ② 缺字段/坏类型一律 null，不补默认值、不编造；
 *  ③ 未知状态原样回显；shouldPollTaskBoard 仅 active 且有非终态时 true（5s）；
 *  ④ mergeTaskBoardPage 去重、version 新者胜、顺序稳定、total 不缩水；
 *  ⑤ 组件护栏：不直连 IPC、只经 loadBoard 注入、active 门禁；
 *  ⑥ 组件行为（hook harness）：加载态/空态/失败态+重试/刷新按钮/refreshKey 重读/
 *     切员工清空/pending 5s 轮询 → 终态停轮询 → active=false 不发请求且清定时器；
 *  ⑦ C9 就地更新（hook harness）：完成 → 乐观显示 → 服务端回包为准；
 *     打回 409 → 回滚 + 「任务已被更新，请刷新后重试」；备注 → 合并 state.note。
 * ALLOW: C9 就地更新行为段与既有 hook harness 共用同一份 runner / ui / React stub 夹具，拆分需先抽共享夹具，属独立测试重构任务。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLucideStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`taskboard-progress selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const progress = loadTsModule(resolve(here, 'taskboard-progress.ts'), { './model': {} });

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function row(overrides = {}) {
  return {
    id: 'row-1',
    entityType: 'task',
    entityId: 'task-1',
    state: {},
    version: 1,
    updatedAt: null,
    ...overrides,
  };
}

test('task-board 行 → 进度视图：状态/标签/颜色/更新时间/来源会话', () => {
  const view = progress.toTaskBoardProgressView({
    id: 'r1',
    entityType: 'task',
    entityId: 'task-1',
    state: { status: ' pending ', title: '同步订单', sourceSessionId: 'sess-1', progress: 40 },
    version: 2,
    updatedAt: '2026-12-25T08:00:00.000Z',
  });
  assert.equal(view.status, 'pending');
  assert.equal(view.statusLabel, '排队中');
  assert.equal(view.statusColorKey, 'warning');
  assert.equal(view.terminal, false);
  assert.equal(view.title, '同步订单');
  assert.equal(view.updatedAt, '2026-12-25T08:00:00.000Z');
  assert.equal(view.sourceSessionId, 'sess-1');
  assert.equal(view.progressPercent, 40);
  assert.equal(view.version, 2);
  assert.equal(progress.taskBoardStatusLabel('running', 'en'), 'Running');
  assert.equal(progress.taskBoardStatusLabel('success', 'en'), 'Completed');
});

test('缺字段/坏类型一律 null，不编造状态、来源、时间、进度', () => {
  const bare = progress.toTaskBoardProgressView({
    id: 'r2',
    entityType: 'customer',
    entityId: 'C-001',
    state: {},
    version: 1,
    updatedAt: null,
  });
  for (const key of [
    'status',
    'statusLabel',
    'statusColorKey',
    'terminal',
    'title',
    'sourceSessionId',
    'errorMessage',
    'progressPercent',
    'updatedAt',
  ]) {
    assert.equal(bare[key], null, `${key} 应为 null`);
  }
  const junk = progress.toTaskBoardProgressView({
    id: 'r3',
    entityType: 'task',
    entityId: 't3',
    state: { status: 42, title: '   ', sourceSessionId: '', progress: 101, errorMessage: { nope: true } },
    version: Number.NaN,
    updatedAt: '   ',
  });
  assert.equal(junk.status, null);
  assert.equal(junk.title, null);
  assert.equal(junk.sourceSessionId, null);
  assert.equal(junk.progressPercent, null);
  assert.equal(junk.version, null);
  assert.equal(junk.updatedAt, null);
  assert.equal(junk.errorMessage, null);
});

test('未知状态原样回显（不假装终态）；别名只读既有字段', () => {
  const view = progress.toTaskBoardProgressView({
    id: 'r4',
    entityType: 'task',
    entityId: 't4',
    state: {
      status: 'Mystery_State',
      executionStatus: 'success',
      agentSessionId: 'sess-2',
      error: '连接超时',
      taskName: '导出报表',
    },
    version: 1,
    updatedAt: null,
  });
  assert.equal(view.status, 'mystery_state');
  assert.equal(view.statusLabel, 'mystery_state');
  assert.equal(view.statusColorKey, 'neutral');
  assert.equal(view.terminal, null);
  assert.equal(view.sourceSessionId, 'sess-2');
  assert.equal(view.errorMessage, '连接超时');
  assert.equal(view.title, '导出报表');

  const byAlias = progress.toTaskBoardProgressView({
    id: 'r5',
    entityType: 'task',
    entityId: 't5',
    state: { executionStatus: 'success' },
    version: 1,
    updatedAt: null,
  });
  assert.equal(byAlias.status, 'success');
  assert.equal(byAlias.terminal, true);
});

test('轮询建议：仅 active 且有非终态时 true（5s），静止不轮询', () => {
  assert.equal(progress.TASK_BOARD_POLL_MS, 5000);
  assert.equal(progress.shouldPollTaskBoard({ active: false, lastStatuses: ['running'] }), false);
  assert.equal(progress.shouldPollTaskBoard({ active: true, lastStatuses: ['pending'] }), true);
  assert.equal(progress.shouldPollTaskBoard({ active: true, lastStatuses: ['success', 'running'] }), true);
  assert.equal(
    progress.shouldPollTaskBoard({
      active: true,
      lastStatuses: ['success', 'failed', 'timeout', 'killed', 'cancelled'],
    }),
    false,
  );
  assert.equal(progress.shouldPollTaskBoard({ active: true, lastStatuses: [] }), false);
  assert.equal(progress.shouldPollTaskBoard({ active: true, lastStatuses: [null, undefined, ''] }), false);
  assert.equal(progress.shouldPollTaskBoard({ active: true, lastStatuses: ['mystery'] }), true);
  assert.equal(progress.taskBoardPollDelayMs({ active: true, lastStatuses: ['waiting'] }), 5000);
  assert.equal(progress.taskBoardPollDelayMs({ active: true, lastStatuses: ['success'] }), null);
  assert.equal(progress.isTerminalTaskBoardStatus('success'), true);
  assert.equal(progress.isTerminalTaskBoardStatus('running'), false);
  assert.equal(progress.isTerminalTaskBoardStatus(null), false);
});

test('mergeTaskBoardPage：按 id 去重、version 新者胜、顺序稳定、total 不缩水', () => {
  const a1 = row({ id: 'a', version: 1, state: { status: 'pending' } });
  const a2 = row({ id: 'a', version: 2, state: { status: 'success' } });
  const b = row({ id: 'b', version: 1, state: { status: 'running' } });
  const c = row({ id: 'c', version: 1, state: { status: 'pending' } });
  const prev = { items: [a1, b, a1], total: 2 };
  const next = { items: [a2, c, c], total: 3 };
  const merged = progress.mergeTaskBoardPage(prev, next);
  assert.deepEqual(merged.items.map((item) => item.id), ['a', 'b', 'c']);
  assert.equal(merged.items[0], a2, '同 id 应取 version 更大的快照');
  assert.equal(merged.total, 3);
  assert.equal(progress.mergeTaskBoardPage(merged, next).items.length, 3, '重复合并不增长');
  const stale = progress.mergeTaskBoardPage(merged, { items: [a1], total: 3 });
  assert.equal(stale.items[0], a2, '旧 version 不应覆盖新快照');
  assert.deepEqual(progress.mergeTaskBoardPage(null, next).items.map((item) => item.id), ['a', 'c']);
  assert.equal(progress.mergeTaskBoardPage(null, null).items.length, 0);
});

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('组件护栏：不直连 IPC，只经 loadBoard 注入；active 门禁/刷新/重试/轮询都接上', () => {
  const rawSrc = readFileSync(resolve(here, 'EmployeeTaskBoardProgress.tsx'), 'utf8');
  const src = stripComments(rawSrc);
  const pureSrc = readFileSync(resolve(here, 'taskboard-progress.ts'), 'utf8');
  assert.ok(!src.includes("from './api'"), '组件不得 import ./api');
  assert.ok(
    !src.includes('electronAPI') && !src.includes('acfConsole') && !src.includes('employeeTaskBoard'),
    '组件不得直连 IPC',
  );
  assert.ok(src.includes('loadBoard'), '应通过 loadBoard prop 取数');
  assert.ok(src.includes('refreshKey'), '应暴露 refreshKey 事件重读接缝');
  assert.ok(src.includes('if (!active) return'), 'active=false 不得发请求');
  assert.ok(src.includes('shouldPollTaskBoard'), '轮询应走纯函数建议');
  assert.ok(src.includes('TASK_BOARD_POLL_MS'), '轮询间隔用导出常量');
  assert.ok(src.includes('mergeTaskBoardPage'), '刷新应合并去重');
  assert.ok(src.includes('employee.action.refresh'), '应有刷新按钮');
  assert.ok(src.includes('InlineError'), '错误态应明确展示');
  assert.ok(src.includes('employee.detail.followingEmpty'), '空态文案');
  assert.ok(!pureSrc.includes('electron') && !pureSrc.includes('window.'), '纯函数不得碰 IPC/window');
});

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

async function componentTest() {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const ui = {
    __esModule: true,
    cn: (...parts) => parts.filter(Boolean).join(' '),
    Badge: function Badge({ children, tone, ...rest }) {
      return React.createElement('span', { ...rest, 'data-tone': tone }, children);
    },
    Button: function Button({ children, variant, size, ...rest }) {
      return React.createElement('button', rest, children);
    },
    Input: function Input({ value, onChange, ...rest }) {
      return React.createElement('input', { ...rest, value, onChange });
    },
    Spinner: function Spinner() {
      return React.createElement('span', { 'data-spinner': 'true' });
    },
  };
  const texts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const shared = loadTsModule(resolve(here, 'shared.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../ui': ui,
    './texts': texts,
  });
  // C9：组件新增 taskboard-edit / taskboard-edit-texts 两个依赖（纯函数 + 局部文案）。
  const editTexts = loadTsModule(resolve(here, 'taskboard-edit-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const edit = loadTsModule(resolve(here, 'taskboard-edit.ts'), { './model': {} });
  const boardModule = loadTsModule(resolve(here, 'EmployeeTaskBoardProgress.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../i18n': {
      getRendererLocale: () => 'zh',
      formatLocaleDateTime: (value) => new Date(value).toISOString(),
    },
    '../ui': ui,
    './model': {},
    './shared': shared,
    './taskboard-progress': progress,
    './taskboard-edit': edit,
    './taskboard-edit-texts': editTexts,
    './texts': texts,
  });
  const Component = boardModule.default;
  const TaskBoardProgressRow = boardModule.TaskBoardProgressRow;

  const timers = [];
  let timerSeq = 0;
  globalThis.window = {
    setTimeout: (fn, ms) => {
      const id = ++timerSeq;
      timers.push({ id, fn, ms, cleared: false, fired: false });
      return id;
    },
    clearTimeout: (id) => {
      const timer = timers.find((item) => item.id === id);
      if (timer) timer.cleared = true;
    },
  };
  const activeTimers = () => timers.filter((timer) => !timer.cleared && !timer.fired);

  const pendingRow = {
    id: 'task-a',
    entityType: 'task',
    entityId: 'A-1',
    state: { status: 'pending', title: '同步订单', sourceSessionId: 'sess-1' },
    version: 1,
    updatedAt: '2026-12-25T08:00:00.000Z',
  };
  const successRow = {
    ...pendingRow,
    state: { ...pendingRow.state, status: 'success' },
    version: 2,
    updatedAt: '2026-12-25T08:00:05.000Z',
  };

  let calls = 0;
  let mode = 'ok';
  let result = { items: [pendingRow], total: 1 };
  const loadBoard = async () => {
    calls += 1;
    if (mode === 'fail') throw new Error('中台暂时不可用');
    return result;
  };
  const props = { active: true, loadBoard, employeeId: 'emp-1' };
  const render = () => runner.render(() => Component({ ...props }));
  const settle = async () => {
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
  };

  // ① 首次渲染即加载态（不闪空态），加载后出列表，pending 排 5s 轮询。
  let tree = render();
  assert.ok(renderToStaticMarkup(tree).includes('加载中'), '首次渲染应为加载态而不是空态');
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 1, 'active 首次加载恰一次');
  let markup = renderToStaticMarkup(tree);
  assert.ok(markup.includes('同步订单'), '应显示标题');
  assert.ok(markup.includes('排队中'), '应显示状态标签');
  assert.ok(markup.includes('更新于'), '应显示更新时间');
  assert.ok(markup.includes('会话') && markup.includes('sess-1'), '应显示来源会话');
  assert.equal(activeTimers().length, 1, 'pending 应排一轮轮询');
  assert.equal(activeTimers()[0].ms, 5000, '轮询间隔应为 5s');

  // ② 轮询拿到终态：显示已完成，且不再排下一轮。
  result = { items: [successRow], total: 1 };
  const timer = activeTimers()[0];
  timer.fired = true;
  timer.fn();
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 2, '5s 轮询应触发第二次加载');
  markup = renderToStaticMarkup(tree);
  assert.ok(markup.includes('已完成'), '轮询后应显示终态标签');
  assert.equal(activeTimers().length, 0, '全终态后不应继续轮询');

  // ③ 手动刷新按钮：拿到 running 后重新排轮询。
  result = {
    items: [{ ...pendingRow, state: { ...pendingRow.state, status: 'running' }, version: 3 }],
    total: 1,
  };
  const findButton = () =>
    walk(tree).find((el) => el.type === ui.Button && textOf(el).includes('刷新'));
  const refreshButton = findButton();
  assert.ok(refreshButton, '应有刷新按钮');
  assert.equal(typeof refreshButton.props.onClick, 'function');
  refreshButton.props.onClick();
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 3, '刷新按钮应触发加载');
  assert.ok(renderToStaticMarkup(tree).includes('运行中'), '刷新后应显示运行中');
  assert.equal(activeTimers().length, 1, 'running 时应重新排轮询');

  // ④ active=false：清掉轮询定时器，不发请求。
  props.active = false;
  tree = render();
  runner.flush();
  assert.equal(activeTimers().length, 0, 'active=false 应清掉轮询定时器');
  assert.equal(calls, 3, 'active=false 不得发请求');

  // ⑤ 回到 active：重读一次。
  props.active = true;
  render();
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 4, 'active 恢复后应重读');
  assert.equal(activeTimers().length, 1, 'running 状态恢复后应继续轮询');

  // ⑥ 失败态：错误明确 + 保留旧行 + 不伪装空态 + 重试可恢复。
  mode = 'fail';
  findButton().props.onClick();
  await settle();
  tree = render();
  markup = renderToStaticMarkup(tree);
  assert.equal(calls, 5, '失败前应发起一次加载');
  assert.ok(markup.includes('中台暂时不可用'), '失败应显示错误文案');
  assert.ok(markup.includes('运行中'), '失败时应保留已有行');
  assert.ok(!markup.includes('暂时没有正在跟进的事'), '失败不得伪装成空态');
  const errorEl = walk(tree).find((el) => el.type === shared.InlineError);
  assert.ok(errorEl && errorEl.props.message === '中台暂时不可用', '应把错误交给 InlineError');
  assert.equal(typeof errorEl.props.onRetry, 'function', '错误态应提供重试');
  mode = 'ok';
  result = { items: [{ ...successRow, version: 4 }], total: 1 };
  errorEl.props.onRetry();
  await settle();
  tree = render();
  runner.flush();
  markup = renderToStaticMarkup(tree);
  assert.equal(calls, 6, '重试应再读一次');
  assert.ok(!markup.includes('中台暂时不可用'), '重试成功后错误应清除');
  assert.ok(markup.includes('已完成'), '重试成功后应显示最新行');
  assert.equal(activeTimers().length, 0, '终态后不轮询');

  // ⑥-b refreshKey 变化：重读一次（派活/事件驱动接缝），不清旧行。
  result = {
    items: [{ ...pendingRow, state: { ...pendingRow.state, status: 'running' }, version: 5 }],
    total: 1,
  };
  props.refreshKey = 'dispatch-approved-1';
  render();
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 7, 'refreshKey 变化应触发重读');
  assert.ok(renderToStaticMarkup(tree).includes('运行中'), 'refreshKey 重读后应显示最新状态');
  assert.equal(activeTimers().length, 1, 'refreshKey 重读出 running 后应排轮询');

  // ⑦ 切员工：先清空旧行（加载态），再显示新员工的空态，不残留旧数据。
  result = { items: [], total: 0 };
  props.employeeId = 'emp-2';
  render();
  runner.flush();
  tree = render();
  runner.flush();
  assert.ok(renderToStaticMarkup(tree).includes('加载中'), '切员工应先清空旧行进入加载态');
  assert.ok(!renderToStaticMarkup(tree).includes('运行中'), '切员工不得残留上一位员工的行');
  assert.equal(activeTimers().length, 0, '切员工清空后不应保留旧轮询');
  await settle();
  tree = render();
  runner.flush();
  assert.equal(calls, 8, '切员工应重读新员工');
  markup = renderToStaticMarkup(tree);
  assert.ok(markup.includes('暂时没有正在跟进的事'), '新员工空板应显示空态');
  assert.ok(!markup.includes('同步订单') && !markup.includes('运行中'), '旧员工数据不残留');

  // ⑧ C9 就地更新：完成 → 乐观更新 → 服务端回包为准；打回 409 → 回滚 + 冲突提示；
  //   备注 → 合并 state.note 提交。
  result = { items: [{ ...pendingRow, id: 'task-b', entityId: 'B-2' }], total: 1 };
  props.refreshKey = 'c9-refresh';
  render();
  runner.flush();
  await settle();
  tree = render();
  runner.flush();
  assert.ok(renderToStaticMarkup(tree).includes('B-2'), 'C9 夹具行应显示');

  const saves = [];
  let saveMode = 'ok';
  props.onSave = async (input) => {
    saves.push(input);
    if (saveMode === 'conflict') {
      const err = new Error('工作事实 task/B-2 版本冲突：当前版本 3');
      err.status = 409;
      throw err;
    }
    return {
      ...pendingRow,
      id: input.id,
      entityType: input.entityType,
      entityId: input.entityId,
      state: input.patch.state,
      version: input.patch.expectedVersion + 1,
      updatedAt: '2026-12-25T09:00:00.000Z',
    };
  };
  tree = render();
  runner.flush();
  // 行内操作区在 TaskBoardProgressRow 里（函数组件），手动渲染该行取按钮。
  const rowTreeFor = (id) => {
    const el = walk(tree).find((node) => node.props?.view && node.props.view.id === id);
    return el ? TaskBoardProgressRow({ view: el.props.view, actions: el.props.actions }) : null;
  };
  const findRowButton = (label) =>
    walk(rowTreeFor('task-b')).find((el) => el.type === ui.Button && textOf(el).trim() === label);
  assert.ok(findRowButton('完成'), '每行应有「完成」操作');
  assert.ok(findRowButton('打回'), '每行应有「打回」操作');
  assert.ok(findRowButton('备注'), '每行应有「备注」入口');

  findRowButton('完成').props.onClick();
  tree = render();
  runner.flush();
  assert.ok(renderToStaticMarkup(tree).includes('已完成'), '点击完成应立刻乐观显示已完成');
  assert.equal(saves.length, 1, '应调用 onSave 一次');
  assert.equal(saves[0].action, 'done');
  assert.equal(saves[0].patch.expectedVersion, 1, 'expectedVersion 取当前 version');
  assert.equal(saves[0].patch.state.status, 'completed');
  assert.equal(saves[0].patch.state.title, '同步订单', '其它 state 字段应保留');
  assert.ok(
    walk(rowTreeFor('task-b')).some((el) => el.type === ui.Button && el.props.disabled === true),
    '提交中该行按钮应禁用',
  );
  await settle();
  tree = render();
  runner.flush();
  markup = renderToStaticMarkup(tree);
  assert.ok(markup.includes('2026-12-25T09:00:00.000Z'), '成功应以服务端回包为准（updatedAt）');

  saveMode = 'conflict';
  findRowButton('打回').props.onClick();
  tree = render();
  runner.flush();
  assert.ok(renderToStaticMarkup(tree).includes('排队中'), '打回应乐观显示排队中');
  await settle();
  tree = render();
  runner.flush();
  markup = renderToStaticMarkup(tree);
  assert.ok(markup.includes('任务已被更新，请刷新后重试'), '409 应显示冲突提示');
  assert.ok(markup.includes('已完成'), '冲突失败应回滚到改前状态');
  assert.equal(saves.length, 2);
  assert.equal(saves[1].action, 'reopen');
  assert.equal(saves[1].patch.expectedVersion, 2, '打回用的是回包后的当前 version');

  saveMode = 'ok';
  findRowButton('备注').props.onClick();
  tree = render();
  runner.flush();
  const noteInput = walk(rowTreeFor('task-b')).find((el) => el.type === ui.Input);
  assert.ok(noteInput, '点备注应出现一行备注输入框');
  noteInput.props.onChange({ target: { value: '  客户已确认  ' } });
  tree = render();
  runner.flush();
  findRowButton('保存备注').props.onClick();
  tree = render();
  runner.flush();
  assert.equal(saves.length, 3);
  assert.equal(saves[2].action, 'note');
  assert.equal(saves[2].patch.state.note, '客户已确认');
  assert.equal(saves[2].patch.state.status, 'completed', '备注不改状态');
  await settle();
  tree = render();
  runner.flush();
  assert.ok(renderToStaticMarkup(tree).includes('备注：客户已确认'), '保存后应显示备注');
}

await componentTest();
passed += 1;
console.log('ok - 组件行为（hook harness）');
console.log(`taskboard-progress selftest: ${passed} passed`);
