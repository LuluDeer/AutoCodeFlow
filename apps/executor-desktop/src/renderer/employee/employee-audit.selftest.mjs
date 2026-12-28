/**
 * C3 员工/授权活动记录 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/employee-audit.selftest.mjs
 * 覆盖：
 *  ① action 人话 / result 文案 / 操作者回退（username → #userId → 系统）；
 *  ② 响应归一（AuditLogDto 字段、坏行丢弃、坏信封 null、total 回落）；
 *  ③ 分页合并去重 + hasMore；
 *  ④ IPC 包络三态（ok / forbidden / error），403 绝不降级成空列表；
 *  ⑤ 组件护栏：active 门禁、切员工清空/作废在途、403 文案、空态、加载更多、重试；
 *  ⑥ 抽屉挂载与只读（无写按钮）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createUiStub } from '../local-agent/selftest-ui-stub.mjs';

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
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-audit selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'employee-audit-view.ts'));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function auditRow(overrides = {}) {
  return {
    id: 101,
    userId: 7,
    username: 'alice',
    action: 'employee.create',
    resource: 'employee',
    resourceId: '11111111-2222-4333-8444-555555555555',
    detail: null,
    ip: '10.0.0.1',
    result: 'success',
    createdAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

function page(rows, total = rows.length) {
  return { data: rows, total };
}

// ── ① 文案 / 操作者 ────────────────────────────────────────────────────────
test('action 人话映射：已知码给中文，未知码 null（不猜）', () => {
  assert.equal(view.employeeAuditActionLabel('employee.create'), '创建数字员工');
  assert.equal(view.employeeAuditActionLabel('employee.grant.request.approve'), '批准员工授权申请');
  assert.equal(view.employeeAuditActionLabel('  employee.grant.revoke  '), '撤销员工授权');
  assert.equal(view.employeeAuditActionLabel('employee.unknown.action'), null);
  assert.equal(view.employeeAuditActionLabel(''), null);
  assert.equal(view.employeeAuditActionLabel(null), null);
});

test('result 文案 / tone：success/failure 映射，未知原样，缺失 —', () => {
  assert.equal(view.employeeAuditResultLabel('success'), '成功');
  assert.equal(view.employeeAuditResultLabel('failure'), '失败');
  assert.equal(view.employeeAuditResultLabel('rejected'), 'rejected');
  assert.equal(view.employeeAuditResultLabel(''), '—');
  assert.equal(view.employeeAuditResultLabel(null), '—');
  assert.equal(view.employeeAuditResultTone('success'), 'success');
  assert.equal(view.employeeAuditResultTone('failure'), 'danger');
  assert.equal(view.employeeAuditResultTone('other'), 'neutral');
  assert.equal(view.employeeAuditResultTone(undefined), 'neutral');
});

test('操作者：username → #userId → 系统（后端 DTO 没有 principalId）', () => {
  assert.equal(view.employeeAuditOperator('alice', 7), 'alice');
  assert.equal(view.employeeAuditOperator('  bob  ', 7), 'bob');
  assert.equal(view.employeeAuditOperator(null, 7), '#7');
  assert.equal(view.employeeAuditOperator('', 7), '#7');
  assert.equal(view.employeeAuditOperator(null, null), '系统');
  assert.equal(view.employeeAuditOperator(undefined, undefined), '系统');
  assert.equal(view.employeeAuditOperator('   ', '12'), '#12');
});

// ── ② 响应归一 ────────────────────────────────────────────────────────────
test('normalize：AuditLogDto 行 → 视图；数字 id 转字符串；未知 action 保留原码', () => {
  const out = view.normalizeEmployeeAuditPage(page([auditRow()]));
  assert.ok(out);
  assert.equal(out.total, 1);
  assert.equal(out.items.length, 1);
  const item = out.items[0];
  assert.equal(item.id, '101');
  assert.equal(item.action, 'employee.create');
  assert.equal(item.actionLabel, '创建数字员工');
  assert.equal(item.result, 'success');
  assert.equal(item.resultLabel, '成功');
  assert.equal(item.resultTone, 'success');
  assert.equal(item.operator, 'alice');
  assert.equal(item.createdAt, '2026-12-25T08:00:00.000Z');

  const unknown = view.normalizeEmployeeAuditPage(
    page([auditRow({ id: 'abc', action: 'x.y', result: 'weird', username: null, userId: null })]),
  );
  assert.equal(unknown.items[0].id, 'abc');
  assert.equal(unknown.items[0].actionLabel, null);
  assert.equal(unknown.items[0].resultLabel, 'weird');
  assert.equal(unknown.items[0].resultTone, 'neutral');
  assert.equal(unknown.items[0].operator, '系统');
});

test('normalize：坏行丢弃（缺 id / 缺 action），坏信封 null，total 回落', () => {
  const out = view.normalizeEmployeeAuditPage(
    page([
      auditRow(),
      auditRow({ id: null }),
      auditRow({ action: '' }),
      auditRow({ action: 42 }),
      null,
      'x',
    ]),
  );
  assert.equal(out.items.length, 1, '只留合法行');

  assert.equal(view.normalizeEmployeeAuditPage(null), null);
  assert.equal(view.normalizeEmployeeAuditPage([]), null);
  assert.equal(view.normalizeEmployeeAuditPage({ data: 'x', total: 0 }), null);
  assert.equal(view.normalizeEmployeeAuditPage({ total: 0 }), null);

  const noTotal = view.normalizeEmployeeAuditPage({ data: [auditRow()] });
  assert.equal(noTotal.total, 1, 'total 缺失回落当前页行数');
  const badTotal = view.normalizeEmployeeAuditPage({ data: [auditRow()], total: -3 });
  assert.equal(badTotal.total, 1);
  const floatTotal = view.normalizeEmployeeAuditPage({ data: [auditRow()], total: 3.9 });
  assert.equal(floatTotal.total, 3, 'total 向下取整');
});

// ── ③ 分页合并 ────────────────────────────────────────────────────────────
test('分页合并：按 id 去重、保留顺序、total 取新页', () => {
  const p1 = view.normalizeEmployeeAuditPage(page([auditRow({ id: 1 }), auditRow({ id: 2 })], 3));
  const p2 = view.normalizeEmployeeAuditPage(page([auditRow({ id: 2 }), auditRow({ id: 3 })], 3));
  const merged = view.mergeEmployeeAuditPages(p1, p2);
  assert.deepEqual(merged.items.map((i) => i.id), ['1', '2', '3']);
  assert.equal(merged.total, 3);

  const items = view.mergeEmployeeAuditItems(p1.items, p2.items);
  assert.deepEqual(items.map((i) => i.id), ['1', '2', '3']);
  assert.deepEqual(view.mergeEmployeeAuditItems(null, p1.items).map((i) => i.id), ['1', '2']);
  assert.deepEqual(view.mergeEmployeeAuditItems(undefined, []), []);
});

test('hasMore：loaded < total 才为 true；坏 total 不显示加载更多', () => {
  assert.equal(view.hasMoreEmployeeAudit(2, 3), true);
  assert.equal(view.hasMoreEmployeeAudit(3, 3), false);
  assert.equal(view.hasMoreEmployeeAudit(3, 2), false);
  assert.equal(view.hasMoreEmployeeAudit(0, 0), false);
  assert.equal(view.hasMoreEmployeeAudit(0, Number.NaN), false);
  assert.equal(view.hasMoreEmployeeAudit(0, -1), false);
});

// ── ④ 403 / 错误映射 ───────────────────────────────────────────────────────
test('outcome：ok → 归一页；403（带 status 或缺 status 的固定文案）→ forbidden', () => {
  const ok = view.employeeAuditOutcome({ ok: true, data: page([auditRow()]) });
  assert.equal(ok.kind, 'ok');
  assert.equal(ok.page.items.length, 1);

  const empty = view.employeeAuditOutcome({ ok: true, data: page([], 0) });
  assert.equal(empty.kind, 'ok');
  assert.equal(empty.page.items.length, 0);

  assert.deepEqual(view.employeeAuditOutcome({ ok: false, status: 403, error: 'x' }), {
    kind: 'forbidden',
  });
  assert.deepEqual(
    view.employeeAuditOutcome({ ok: false, error: '审计资源不存在或无权访问' }),
    { kind: 'forbidden' },
  );
  assert.deepEqual(
    view.employeeAuditOutcome({ ok: false, error: 'Audit resource not found or access denied' }),
    { kind: 'forbidden' },
  );
  assert.deepEqual(view.employeeAuditOutcome({ ok: false, error: 'HTTP 403' }), {
    kind: 'forbidden',
  });
});

test('outcome：其它失败 → error（可重试）；坏信封 → error；绝不把失败当空列表', () => {
  assert.deepEqual(view.employeeAuditOutcome({ ok: false, error: '登录态已失效，请重新登录' }), {
    kind: 'error',
    message: '登录态已失效，请重新登录',
  });
  assert.deepEqual(view.employeeAuditOutcome({ ok: false }), {
    kind: 'error',
    message: '加载活动记录失败',
  });
  assert.deepEqual(view.employeeAuditOutcome({ ok: true, data: null }), {
    kind: 'error',
    message: '活动记录数据形状异常',
  });
  assert.deepEqual(view.employeeAuditOutcome(null), {
    kind: 'error',
    message: '活动记录返回格式异常',
  });
  assert.deepEqual(view.employeeAuditOutcome({ nope: 1 }), {
    kind: 'error',
    message: '活动记录返回格式异常',
  });
  const err = view.employeeAuditOutcome({ ok: false, error: 'HTTP 500' });
  assert.equal(err.kind, 'error');
  assert.notEqual(err.kind, 'ok');
});

// ── ⑤⑥ 组件 ───────────────────────────────────────────────────────────────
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

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

async function componentTests() {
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
  const uiStub = createUiStub(React.createElement);
  const sectionModule = loadTsModule(resolve(here, 'EmployeeAuditSection.tsx'), {
    react: reactStub,
    '../i18n': { formatLocaleDateTime: (value) => new Date(value).toISOString() },
    '../ui': uiStub,
    './employee-audit-view': view,
  });
  const Section = sectionModule.default;

  const calls = [];
  let respond = async () => ({ ok: true, data: page([], 0) });
  const api = {
    loadPage: async (query) => {
      calls.push(query);
      return respond(query);
    },
  };
  const props = { employeeId: 'emp-1', active: false, api };
  const render = () => runner.render(() => Section({ ...props }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  await testAsync('组件：active=false 不发请求；active=true 拉 page 1（pageSize 20）', async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls.length, 0, 'active=false 不得请求');

    respond = async () => ({
      ok: true,
      data: page(
        [
          auditRow({ id: 1, action: 'employee.create', username: '张三' }),
          auditRow({ id: 2, action: 'employee.grant.request.approve', username: null, userId: 9 }),
        ],
        3,
      ),
    });
    props.active = true;
    tree = render();
    runner.flush();
    await settle();
    tree = render();

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      resource: 'employee',
      resourceId: 'emp-1',
      page: 1,
      pageSize: 20,
    });
    assert.equal(byTestId(tree, 'employee-audit-row').length, 2);
    const text = textOf(tree);
    assert.ok(text.includes('活动记录'));
    assert.ok(text.includes('员工与授权的活动记录（不含会话审计）'), '必须说明不是会话审计');
    assert.ok(text.includes('创建数字员工'));
    assert.ok(text.includes('employee.create'), '原始 action 码要展示');
    assert.ok(text.includes('操作者：张三'));
    assert.ok(text.includes('操作者：#9'), 'username 缺失回落 #userId');
    assert.ok(text.includes('成功'));
    assert.ok(text.includes('共 3 条'));
    assert.equal(byTestId(tree, 'employee-audit-load-more').length, 1, '3 条未加载完 → 加载更多');
  });

  await testAsync('组件：加载更多 → 合并去重、追加页、到底后按钮消失', async () => {
    respond = async (query) => ({
      ok: true,
      data:
        query.page === 2
          ? page([auditRow({ id: 2, action: 'employee.create' }), auditRow({ id: 3 })], 3)
          : page([auditRow({ id: 1 }), auditRow({ id: 2 })], 3),
    });
    let tree = render();
    const more = byTestId(tree, 'employee-audit-load-more')[0];
    assert.ok(more);
    assert.equal(typeof more.props.onClick, 'function');
    more.props.onClick();
    await settle();
    tree = render();

    assert.equal(calls.length, 2);
    assert.equal(calls[1].page, 2);
    assert.equal(byTestId(tree, 'employee-audit-row').length, 3, '重复 id 不双显');
    assert.equal(byTestId(tree, 'employee-audit-load-more').length, 0, '到底后不再显示加载更多');
  });

  await testAsync('组件：403 → 明确「无权限」而非空列表；切员工重读', async () => {
    respond = async () => ({ ok: false, error: '审计资源不存在或无权访问', status: 403 });
    props.employeeId = 'emp-2';
    let tree = render();
    runner.flush();
    await settle();
    tree = render();

    assert.equal(calls[calls.length - 1].resourceId, 'emp-2');
    assert.equal(byTestId(tree, 'employee-audit-forbidden').length, 1);
    assert.ok(textOf(tree).includes('无权限查看该员工的活动记录'));
    assert.equal(textOf(tree).includes('暂无活动记录'), false, '403 绝不能显示成暂无记录');
    assert.equal(byTestId(tree, 'employee-audit-row').length, 0);
  });

  await testAsync('组件：空列表 → 暂无活动记录；错误 → 可重试并成功恢复', async () => {
    respond = async () => ({ ok: true, data: page([], 0) });
    props.employeeId = 'emp-3';
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(byTestId(tree, 'employee-audit-empty').length, 1);
    assert.ok(textOf(tree).includes('暂无活动记录'));

    respond = async () => ({ ok: false, error: '服务器开小差了' });
    props.employeeId = 'emp-4';
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.ok(textOf(tree).includes('服务器开小差了'));
    const retry = walk(tree).find(
      (node) => node.type === uiStub.Button && textOf(node) === '重试',
    );
    assert.ok(retry, '错误态应有重试按钮');
    const before = calls.length;
    respond = async () => ({ ok: true, data: page([auditRow({ id: 9 })], 1) });
    retry.props.onClick();
    await settle();
    tree = render();
    assert.equal(calls.length, before + 1);
    assert.equal(calls[calls.length - 1].page, 1, '重试应重拉失败的那一页');
    assert.equal(byTestId(tree, 'employee-audit-row').length, 1);
  });

  await testAsync('组件：切员工作废在途响应（旧员工的迟到数据不得串号）', async () => {
    let resolveSlow;
    const slow = new Promise((resolve) => {
      resolveSlow = resolve;
    });
    respond = (query) =>
      query.resourceId === 'emp-5'
        ? slow
        : Promise.resolve({
            ok: true,
            data: page([auditRow({ id: 6, action: 'employee.create', username: 'emp6' })], 1),
          });

    props.employeeId = 'emp-5';
    let tree = render();
    runner.flush();
    assert.equal(calls[calls.length - 1].resourceId, 'emp-5');

    props.employeeId = 'emp-6';
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls[calls.length - 1].resourceId, 'emp-6');
    assert.ok(textOf(tree).includes('emp6'));

    resolveSlow({ ok: true, data: page([auditRow({ id: 5, action: 'employee.archive', username: 'emp5' })], 1) });
    await settle();
    tree = render();
    assert.equal(textOf(tree).includes('emp5'), false, '迟到响应不得覆盖新员工');
    assert.equal(textOf(tree).includes('归档数字员工'), false);
    assert.ok(textOf(tree).includes('emp6'));
  });

  await testAsync('组件：只读 —— 界面没有任何写操作按钮', async () => {
    const tree = render();
    const buttons = walk(tree).filter((node) => node.type === uiStub.Button);
    const labels = buttons.map((b) => textOf(b));
    assert.ok(labels.every((l) => l === '加载更多' || l === '重试' || l === ''), labels.join('|'));
    const text = textOf(tree);
    for (const word of ['编辑', '保存', '删除', '新建', '提交']) {
      assert.equal(text.includes(word), false, `不应出现写操作文案：${word}`);
    }
  });

  // 卸载清理（避免残留引用）
  props.active = false;
  render();
  runner.flush();
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  test('抽屉挂载两个新组件（employeeId + active 传下去）', () => {
    const drawerSrc = stripComments(readFileSync(resolve(here, 'EmployeeDrawer.tsx'), 'utf8'));
    assert.ok(drawerSrc.includes('<EmployeeAuditSection employeeId={selected.employeeId} active={active} />'));
    assert.ok(drawerSrc.includes('<WorkScheduleLine employeeId={selected.employeeId} active={active} />'));
  });

  test('组件护栏：active 门禁、清空/作废在途、无 IPC 直连、纯函数无 window', () => {
    const src = stripComments(readFileSync(resolve(here, 'EmployeeAuditSection.tsx'), 'utf8'));
    const viewSrc = stripComments(readFileSync(resolve(here, 'employee-audit-view.ts'), 'utf8'));
    assert.ok(src.includes('if (!active) return'), 'active=false 不得发请求');
    assert.ok(src.includes('seqRef.current += 1'), '切员工要作废在途响应');
    assert.ok(src.includes('setItems(null)'), '切员工清空上一位员工的行');
    assert.ok(src.includes('employeeAuditOutcome'), '走纯函数归一 403/错误');
    assert.ok(src.includes('employee-audit-forbidden'), '403 独立文案节点');
    assert.ok(src.includes('无权限查看该员工的活动记录'));
    assert.ok(src.includes('暂无活动记录'));
    assert.ok(src.includes('加载更多'));
    assert.ok(
      !src.includes('acfConsole:employeeAuditResource') && !src.includes('ipcRenderer'),
      'channel 字面量只出现在 main/preload，组件只走 window.electronAPI.acfConsole 桥',
    );
    assert.ok(!viewSrc.includes('electronAPI') && !viewSrc.includes('acfConsole'), '纯函数不得碰 IPC');
    assert.ok(!viewSrc.includes('window'), '纯函数不得碰 window');
  });
}

await componentTests();
sourceGuardTests();
console.log(`\nemployee-audit selftest ok (${passed} tests)`);
