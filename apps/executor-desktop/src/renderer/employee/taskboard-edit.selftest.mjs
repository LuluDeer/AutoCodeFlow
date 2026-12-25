/**
 * C9 任务板就地更新 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/taskboard-edit.selftest.mjs
 * 覆盖：
 *  ① 状态合并（done → completed、reopen → pending、note → state.note），保留
 *    其它 state 字段；原数组/原对象不被改动；
 *  ② 乐观更新 version+1 / updatedAt=now，rollback 快照独立；
 *  ③ 回滚：仍是本次乐观对象才还原；已被更新快照替换的行不回滚（不静默覆盖）；
 *  ④ nextTaskBoardPatch：expectedVersion 取当前 version（缺失/0 → null）；
 *  ⑤ isConflictError：status 409 或冲突文案；其它错误 false；
 *  ⑥ 文案键 zh/en 一致、「打回」不暗示删除；组件护栏（onSave 注入、不直连 IPC）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
    throw new Error(`taskboard-edit selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const edit = loadTsModule(resolve(here, 'taskboard-edit.ts'), { './model': {} });
const progress = loadTsModule(resolve(here, 'taskboard-progress.ts'), { './model': {} });
const texts = loadTsModule(resolve(here, 'taskboard-edit-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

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
    entityId: 'T-1',
    state: { status: 'pending', title: '同步订单', progress: 30, sourceSessionId: 'sess-1' },
    version: 4,
    updatedAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

const NOW = '2026-12-25T09:30:00.000Z';

test('done：state.status → completed（已知终态），其它 state 字段保留', () => {
  const item = row();
  const before = JSON.stringify(item);
  const next = edit.nextTaskBoardState(item.state, { action: 'done' });
  assert.equal(next.status, 'completed');
  assert.equal(next.title, '同步订单');
  assert.equal(next.progress, 30);
  assert.equal(next.sourceSessionId, 'sess-1');
  assert.equal(JSON.stringify(item), before, '不得改动原 state');
  assert.notEqual(next, item.state, '应返回新对象');
});

test('reopen：state.status → pending（不是删除；行仍在）', () => {
  const item = row({ state: { status: 'completed', title: '同步订单' } });
  const next = edit.nextTaskBoardState(item.state, { action: 'reopen' });
  assert.equal(next.status, 'pending');
  assert.equal(next.title, '同步订单');
  assert.equal(edit.TASK_BOARD_REOPEN_STATUS, 'pending');
  assert.equal(edit.TASK_BOARD_DONE_STATUS, 'completed');
});

test('note：加一行备注（trim、换行压空格、≤200），空串清除备注', () => {
  const added = edit.nextTaskBoardState({ status: 'pending' }, { action: 'note', note: '  已和客户确认\n明天回访  ' });
  assert.equal(added.note, '已和客户确认 明天回访');
  assert.equal(added.status, 'pending', '备注不应改状态');
  const long = edit.nextTaskBoardState({}, { action: 'note', note: 'x'.repeat(500) });
  assert.equal(long.note.length, 200);
  const cleared = edit.nextTaskBoardState({ status: 'pending', note: '旧备注' }, { action: 'note', note: '   ' });
  assert.equal('note' in cleared, false, '空备注应清除 state.note');
  assert.equal(cleared.status, 'pending');
  assert.equal(edit.nextTaskBoardState({}, { action: 'note', note: 42 }), null, 'note 非字符串不猜');
  assert.equal(edit.nextTaskBoardState({}, { action: 'bogus' }), null, '未知动作 → null');
});

test('nextTaskBoardPatch：expectedVersion 取当前 version，state 是合并后的整份快照', () => {
  const item = row();
  const patch = edit.nextTaskBoardPatch(item, { action: 'done' });
  assert.equal(patch.expectedVersion, 4);
  assert.equal(patch.state.status, 'completed');
  assert.equal(patch.state.title, '同步订单');
  assert.deepEqual(Object.keys(patch).sort(), ['expectedVersion', 'state']);
  assert.deepEqual(Object.keys(patch.state).sort(), ['progress', 'sourceSessionId', 'status', 'title']);
});

test('nextTaskBoardPatch：version 缺失/0/非整数 → null（绝不拿 0 去撞「新建意图」）', () => {
  for (const version of [0, -1, 1.5, Number.NaN, undefined]) {
    assert.equal(edit.nextTaskBoardPatch(row({ version }), { action: 'done' }), null, `version=${String(version)}`);
  }
  assert.equal(edit.nextTaskBoardPatch(row(), { action: 'note' }), null, 'note 动作没给 note → null');
});

test('applyOptimisticTaskBoard：version+1、updatedAt=now、不改原数组/原对象', () => {
  const items = [row(), row({ id: 'row-2', entityId: 'T-2', version: 1 })];
  const snapshot = JSON.stringify(items);
  const { nextItems, rollback } = edit.applyOptimisticTaskBoard(items, { id: 'row-1', action: 'done' }, NOW);
  assert.equal(JSON.stringify(items), snapshot, '原数组与原对象必须原样');
  assert.notEqual(nextItems, items);
  assert.notEqual(rollback, items);
  assert.equal(nextItems.length, 2);
  assert.equal(nextItems[0].version, 5);
  assert.equal(nextItems[0].state.status, 'completed');
  assert.equal(nextItems[0].updatedAt, NOW);
  assert.equal(nextItems[1], items[1], '未改动的行保持原引用');
  assert.equal(rollback[0], items[0], 'rollback 保存改前快照引用');
  assert.equal(rollback[0].version, 4);
  assert.equal(rollback[0].state.status, 'pending');
});

test('applyOptimisticTaskBoard：找不到 id / 非法动作 → 原样拷贝，不造行', () => {
  const items = [row()];
  const missing = edit.applyOptimisticTaskBoard(items, { id: 'nope', action: 'done' }, NOW);
  assert.deepEqual(missing.nextItems, items);
  assert.notEqual(missing.nextItems, items);
  const bogus = edit.applyOptimisticTaskBoard(items, { id: 'row-1', action: 'delete' }, NOW);
  assert.deepEqual(bogus.nextItems, items);
  assert.equal(bogus.nextItems[0].version, 4);
});

test('applyOptimisticTaskBoard：note 动作只改 note，状态与 version 语义一致', () => {
  const items = [row()];
  const { nextItems } = edit.applyOptimisticTaskBoard(items, { id: 'row-1', action: 'note', note: ' 补一句 ' }, NOW);
  assert.equal(nextItems[0].state.note, '补一句');
  assert.equal(nextItems[0].state.status, 'pending');
  assert.equal(nextItems[0].version, 5);
});

test('回滚：仍是本次乐观对象 → 还原快照；已被更新快照替换 → 不回滚（不静默覆盖）', () => {
  const items = [row()];
  const applied = edit.applyOptimisticTaskBoard(items, { id: 'row-1', action: 'done' }, NOW);
  const restored = edit.revertOptimisticTaskBoard(applied.nextItems, applied.rollback, applied.nextItems);
  assert.equal(restored[0], items[0], '应还原到改前快照');
  assert.equal(restored[0].version, 4);
  assert.equal(restored[0].state.status, 'pending');

  // 写请求在飞期间，另一客户端已把该行推到 version 5：轮询合并后用服务端行替换了
  // 乐观对象（mergeTaskBoardPage 同 version 取 next）。此时失败回滚不得盖掉它。
  const serverNewer = { ...applied.nextItems[0], state: { ...applied.nextItems[0].state, note: '别人的改动' } };
  const merged = progress.mergeTaskBoardPage({ items: applied.nextItems, total: 1 }, { items: [serverNewer], total: 1 });
  assert.equal(merged.items[0], serverNewer, '同 version 应取后到的服务端行');
  const afterConflict = edit.revertOptimisticTaskBoard(merged.items, applied.rollback, applied.nextItems);
  assert.equal(afterConflict[0], serverNewer, '更新快照不应被旧 rollback 覆盖');
  assert.equal(afterConflict[0].state.note, '别人的改动');
});

test('isConflictError：status 409 或冲突文案 → true；其它错误 false', () => {
  const withStatus = Object.assign(new Error('whatever'), { status: 409 });
  assert.equal(edit.isConflictError(withStatus), true);
  assert.equal(edit.isConflictError(new Error('工作事实 task/T-1 版本冲突：当前版本 5')), true);
  assert.equal(edit.isConflictError(new Error('TASK_BOARD_VERSION_CONFLICT')), true);
  assert.equal(edit.isConflictError(Object.assign(new Error('x'), { status: 500 })), false);
  assert.equal(edit.isConflictError(new Error('网络请求失败')), false);
  assert.equal(edit.isConflictError(null), false);
  assert.equal(edit.taskBoardErrorStatus(withStatus), 409);
  assert.equal(edit.taskBoardErrorStatus(new Error('x')), null);
});

test('进度视图读 state.note（≤200）；无 note 时 null', () => {
  const withNote = progress.toTaskBoardProgressView(row({ state: { status: 'pending', note: ' 已确认 ' } }));
  assert.equal(withNote.note, '已确认');
  const without = progress.toTaskBoardProgressView(row({ state: { status: 'pending' } }));
  assert.equal(without.note, null);
  const long = progress.toTaskBoardProgressView(row({ state: { note: 'y'.repeat(400) } }));
  assert.equal(long.note.length, 200);
});

test('文案：zh/en 键集一致；「打回」不暗示删除', () => {
  assert.deepEqual(Object.keys(texts.TASK_BOARD_EDIT_TEXTS.zh).sort(), Object.keys(texts.TASK_BOARD_EDIT_TEXTS.en).sort());
  assert.equal(texts.tTaskBoardEdit('taskboardEdit.action.reopen'), '打回');
  assert.equal(texts.tTaskBoardEdit('taskboardEdit.action.done'), '完成');
  assert.equal(texts.tTaskBoardEdit('taskboardEdit.conflict'), '任务已被更新，请刷新后重试');
  const reopenTitle = texts.TASK_BOARD_EDIT_TEXTS.zh['taskboardEdit.action.reopenTitle'];
  assert.ok(!String(reopenTitle).includes('删除'));
  assert.ok(!String(texts.TASK_BOARD_EDIT_TEXTS.zh['taskboardEdit.action.reopen']).includes('删除'));
});

test('组件护栏：onSave 注入、不 import api、不直连 IPC；纯函数不碰 window/React', () => {
  const raw = readFileSync(resolve(here, 'EmployeeTaskBoardProgress.tsx'), 'utf8');
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.ok(src.includes('onSave'), '应暴露 onSave prop');
  assert.ok(src.includes('applyOptimisticTaskBoard'), '应走乐观更新纯函数');
  assert.ok(src.includes('isConflictError'), '应识别冲突');
  assert.ok(src.includes('taskboardEdit.conflict'), '应显示冲突提示文案');
  assert.ok(src.includes('sendingId'), '提交中应禁用该行');
  assert.ok(!src.includes("from './api'"), '组件不得 import ./api');
  assert.ok(!src.includes('electronAPI') && !src.includes('acfConsole'), '组件不得直连 IPC');

  const pure = readFileSync(resolve(here, 'taskboard-edit.ts'), 'utf8');
  assert.ok(!pure.includes('window.') && !pure.includes('electron'), '纯函数不得碰 IPC/window');
  assert.ok(!/from 'react'/.test(pure), '纯函数不得依赖 React');

  const center = readFileSync(resolve(here, 'EmployeeCenter.tsx'), 'utf8');
  assert.ok(center.includes('onSave='), 'EmployeeCenter 应注入 onSave');
  assert.ok(center.includes('upsertTaskBoardItem'), 'EmployeeCenter 应接写封装');
  const api = readFileSync(resolve(here, 'api.ts'), 'utf8');
  assert.ok(api.includes("'employeeTaskBoardUpsert'"), 'api 应调用写通道桥方法');
  assert.ok(api.includes('upsertTaskBoardItem'), 'api 应导出 upsertTaskBoardItem');
});

console.log(`taskboard-edit selftest: ${passed} passed`);
