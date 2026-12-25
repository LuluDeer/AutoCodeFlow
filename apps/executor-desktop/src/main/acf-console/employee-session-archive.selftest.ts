/**
 * employee-session-archive.selftest.ts — C2 员工会话归档主进程自检。
 *
 * 无 electron / 无真网：request 注入假实现；断言 UUID/summary 校验、分页钳制、
 * URL 拼装、响应归一、403/404 文案可读、4 个 literal channel 注册，以及
 * DELETE 取消归档通道（入参校验 / 方法 / 路径 / 错误归一 / 脱敏）。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-session-archive.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import {
  EMPLOYEE_SESSION_ARCHIVE_CHANNELS,
  EMPLOYEE_SESSION_ARCHIVE_SUMMARY_MAX,
  buildEmployeeSessionArchiveDeletePath,
  buildEmployeeSessionArchiveGetPath,
  buildEmployeeSessionArchiveListPath,
  createEmployeeSessionArchive,
  deleteEmployeeSessionArchive,
  getEmployeeSessionArchive,
  listEmployeeSessionArchives,
  normalizeEmployeeSessionArchiveList,
  normalizeEmployeeSessionArchiveRow,
  parseEmployeeSessionArchiveCreateInput,
  parseEmployeeSessionArchiveDeleteInput,
  parseEmployeeSessionArchiveGetInput,
  parseEmployeeSessionArchiveListInput,
  registerEmployeeSessionArchiveIpcHandlers,
  type EmployeeSessionArchiveDeps,
} from './employee-session-archive';

const ARCHIVE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const THREAD_ID = '99999999-8888-4777-8666-555555555555';
const SESSION_ID = '22222222-3333-4444-8555-666666666666';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

interface RecordedCall {
  path: string;
  method: string;
  body: unknown;
}

function harness(reply?: AcfResult<unknown>): { deps: EmployeeSessionArchiveDeps; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const deps: EmployeeSessionArchiveDeps = {
    request: async (path, options) => {
      calls.push({ path, method: options?.method ?? 'GET', body: options?.body });
      return reply ?? { ok: true, data: null };
    },
  };
  return { deps, calls };
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ARCHIVE_ID,
    employeeId: EMPLOYEE_ID,
    cloneId: null,
    userId: 7,
    sessionId: SESSION_ID,
    threadId: THREAD_ID,
    summary: '小安 · 已结束 · 2026-12-25 08:00 · 查订单',
    archivedAt: '2026-12-25T08:30:00.000Z',
    createdAt: '2026-12-25T08:30:00.000Z',
    ...overrides,
  };
}

type Handler = (event: unknown, input: unknown) => Promise<unknown>;

function fakeIpc(): { ipc: GuardedIpcMain; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  const ipc = {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener as Handler);
    },
    on: () => undefined,
  } as unknown as GuardedIpcMain;
  return { ipc, handlers };
}

async function run(): Promise<void> {
  console.log('employee-session-archive selftest');

  await check('POST 入参：threadId 必须 UUID 形状；summary ≤4000 且 trim；非法零请求', async () => {
    const ok = parseEmployeeSessionArchiveCreateInput({ threadId: `  ${THREAD_ID}  ` });
    assert.ok(ok.ok && ok.value.threadId === THREAD_ID);
    assert.equal(parseEmployeeSessionArchiveCreateInput({ threadId: 'abc' }).ok, false);
    assert.equal(parseEmployeeSessionArchiveCreateInput({}).ok, false);
    assert.equal(parseEmployeeSessionArchiveCreateInput(null).ok, false);
    assert.equal(
      parseEmployeeSessionArchiveCreateInput({ threadId: THREAD_ID, summary: 12 }).ok,
      false,
    );
    assert.equal(
      parseEmployeeSessionArchiveCreateInput({
        threadId: THREAD_ID,
        summary: 'x'.repeat(EMPLOYEE_SESSION_ARCHIVE_SUMMARY_MAX + 1),
      }).ok,
      false,
      'summary 超 DTO 上限应拒绝（不静默截断）',
    );
    const trimmed = parseEmployeeSessionArchiveCreateInput({
      threadId: THREAD_ID,
      summary: '  我的摘要  ',
    });
    assert.ok(trimmed.ok && trimmed.value.summary === '我的摘要');
    const blank = parseEmployeeSessionArchiveCreateInput({
      threadId: THREAD_ID,
      summary: '   ',
    });
    assert.ok(blank.ok && blank.value.summary === undefined, '空 summary 应省略，由后端生成确定性摘要');
  });

  await check('GET 列表入参：employeeId 可选 UUID、page≤10000、pageSize≤100', async () => {
    assert.deepEqual(parseEmployeeSessionArchiveListInput(undefined), { ok: true, value: {} });
    const p = parseEmployeeSessionArchiveListInput({
      employeeId: EMPLOYEE_ID,
      page: 99999,
      pageSize: 500,
    });
    assert.ok(p.ok);
    assert.equal(p.value.employeeId, EMPLOYEE_ID);
    assert.equal(p.value.page, 10_000);
    assert.equal(p.value.pageSize, 100);
    const low = parseEmployeeSessionArchiveListInput({ page: 0, pageSize: 0 });
    assert.ok(low.ok && low.value.page === 1 && low.value.pageSize === 1);
    assert.equal(parseEmployeeSessionArchiveListInput({ employeeId: 'x' }).ok, false);
    assert.equal(parseEmployeeSessionArchiveListInput('x').ok, false);
    assert.equal(parseEmployeeSessionArchiveGetInput({ id: 'x' }).ok, false);
    assert.ok(parseEmployeeSessionArchiveGetInput({ id: ARCHIVE_ID }).ok);
  });

  await check('URL 拼装：列表按 employeeId/page/pageSize，详情路径 encode', async () => {
    assert.equal(buildEmployeeSessionArchiveListPath({}), '/api/employee-session-archives');
    const path = buildEmployeeSessionArchiveListPath({
      employeeId: EMPLOYEE_ID,
      page: 2,
      pageSize: 20,
    });
    const params = new URLSearchParams(path.split('?')[1]);
    assert.equal(path.split('?')[0], '/api/employee-session-archives');
    assert.equal(params.get('employeeId'), EMPLOYEE_ID);
    assert.equal(params.get('page'), '2');
    assert.equal(params.get('pageSize'), '20');
    assert.equal(
      buildEmployeeSessionArchiveGetPath(ARCHIVE_ID),
      `/api/employee-session-archives/${ARCHIVE_ID}`,
    );
  });

  await check('create：POST body 只带 threadId/summary，响应归一，错误原样可读', async () => {
    const { deps, calls } = harness({ ok: true, data: row() });
    const created = await createEmployeeSessionArchive({ threadId: THREAD_ID, summary: '摘要' }, deps);
    assert.ok(created.ok);
    assert.equal(created.data.threadId, THREAD_ID);
    assert.equal(created.data.archivedAt, '2026-12-25T08:30:00.000Z');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].path, '/api/employee-session-archives');
    assert.deepEqual(calls[0].body, { threadId: THREAD_ID, summary: '摘要' });

    const { deps: deps2, calls: calls2 } = harness({ ok: true, data: row() });
    await createEmployeeSessionArchive({ threadId: THREAD_ID }, deps2);
    assert.deepEqual(calls2[0].body, { threadId: THREAD_ID }, '省略 summary 时不应带该键');

    const conflict = harness({ ok: false, error: '该线程已归档' });
    const r = await createEmployeeSessionArchive({ threadId: THREAD_ID }, conflict.deps);
    assert.deepEqual(r, { ok: false, error: '该线程已归档' });

    const bad = harness({ ok: true, data: { id: ARCHIVE_ID } });
    const r2 = await createEmployeeSessionArchive({ threadId: THREAD_ID }, bad.deps);
    assert.equal(r2.ok, false);
  });

  await check('list：信封归一（data/total/page/pageSize），坏行丢弃', async () => {
    const { deps, calls } = harness({
      ok: true,
      data: {
        data: [row(), { id: 'only-id' }, 'junk'],
        total: 3,
        page: 1,
        pageSize: 20,
      },
    });
    const listed = await listEmployeeSessionArchives(
      { employeeId: EMPLOYEE_ID, page: 1, pageSize: 20 },
      deps,
    );
    assert.ok(listed.ok);
    assert.equal(listed.data.data.length, 1);
    assert.equal(listed.data.total, 3);
    assert.equal(listed.data.page, 1);
    assert.equal(listed.data.pageSize, 20);
    const params = new URLSearchParams(calls[0].path.split('?')[1]);
    assert.equal(params.get('employeeId'), EMPLOYEE_ID);
    assert.equal(params.get('page'), '1');
    assert.equal(params.get('pageSize'), '20');

    assert.equal(normalizeEmployeeSessionArchiveList({ data: 'x' }), null);
    assert.equal(normalizeEmployeeSessionArchiveList(null), null);
    assert.equal(normalizeEmployeeSessionArchiveRow({ id: 'x' }), null);
  });

  await check('get：404 文案原样可读；不区分「无权」与「不存在」；抛异常归一', async () => {
    const missing = harness({ ok: false, error: '归档记录不存在' });
    const r = await getEmployeeSessionArchive(ARCHIVE_ID, missing.deps);
    assert.deepEqual(r, { ok: false, error: '归档记录不存在' });
    assert.equal(missing.calls[0].path, `/api/employee-session-archives/${ARCHIVE_ID}`);
    assert.equal(missing.calls[0].method, 'GET');

    const { deps } = harness({ ok: true, data: row() });
    const got = await getEmployeeSessionArchive(ARCHIVE_ID, deps);
    assert.ok(got.ok && got.data.id === ARCHIVE_ID);

    const throwing: EmployeeSessionArchiveDeps = {
      request: async () => {
        throw new Error('boom Bearer secret.token.value');
      },
    };
    const r2 = await getEmployeeSessionArchive(ARCHIVE_ID, throwing);
    assert.equal(r2.ok, false);
    assert.ok(!r2.error.includes('secret.token.value'));
  });

  await check('IPC：4 个字面量 channel 注册，非法入参零请求，服务端 403 文案可读', async () => {
    assert.deepEqual(Object.values(EMPLOYEE_SESSION_ARCHIVE_CHANNELS), [
      'acfConsole:employeeSessionArchiveCreate',
      'acfConsole:employeeSessionArchiveList',
      'acfConsole:employeeSessionArchiveGet',
      'acfConsole:employeeSessionArchiveDelete',
    ]);
    assert.equal(EMPLOYEE_SESSION_ARCHIVE_CHANNELS.delete, 'acfConsole:employeeSessionArchiveDelete');
    assert.ok(
      !Object.values(EMPLOYEE_SESSION_ARCHIVE_CHANNELS).some((name) => /undo|restore|batch/i.test(name)),
      '只有单条 DELETE 取消归档：不得注册 undo/restore/批量通道',
    );

    const { ipc, handlers } = fakeIpc();
    const calls: RecordedCall[] = [];
    const deps: EmployeeSessionArchiveDeps = {
      request: async (path, options) => {
        calls.push({ path, method: options?.method ?? 'GET', body: options?.body });
        if ((options?.method ?? 'GET') === 'GET' && path.includes('?')) {
          return {
            ok: true,
            data: { data: [row()], total: 1, page: 1, pageSize: 20 },
          };
        }
        return { ok: true, data: row() };
      },
    };
    registerEmployeeSessionArchiveIpcHandlers(ipc, deps);
    assert.equal(handlers.size, 4);
    const create = handlers.get('acfConsole:employeeSessionArchiveCreate');
    assert.ok(create);
    const created = await create({}, { threadId: THREAD_ID });
    assert.equal((created as { ok: boolean }).ok, true);
    assert.equal(calls.length, 1);

    const bad = await create({}, { threadId: 'not-a-uuid' });
    assert.equal((bad as { ok: boolean }).ok, false);
    assert.equal(calls.length, 1, '非法 threadId 不得发请求');

    const list = handlers.get('acfConsole:employeeSessionArchiveList');
    assert.ok(list);
    const listed = await list({}, { employeeId: EMPLOYEE_ID });
    assert.equal((listed as { ok: boolean }).ok, true);
    assert.equal(calls.length, 2);

    const get = handlers.get('acfConsole:employeeSessionArchiveGet');
    assert.ok(get);
    const got = await get({}, { id: ARCHIVE_ID });
    assert.equal((got as { ok: boolean }).ok, true);
    assert.equal(calls.length, 3);

    const del = handlers.get('acfConsole:employeeSessionArchiveDelete');
    assert.ok(del);
    const deleted = await del({}, { id: ARCHIVE_ID });
    assert.equal((deleted as { ok: boolean }).ok, true);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].method, 'DELETE');
    assert.equal(calls[3].path, `/api/employee-session-archives/${ARCHIVE_ID}`);
    assert.equal(calls[3].body, undefined, 'DELETE 不带 body');

    const badDel = await del({}, { id: 'not-a-uuid' });
    assert.equal((badDel as { ok: boolean }).ok, false);
    assert.equal(calls.length, 4, '非法 id 不得发 DELETE 请求');
    const badDelShape = await del({}, null);
    assert.equal((badDelShape as { ok: boolean }).ok, false);
    assert.equal(calls.length, 4);

    const { ipc: deniedIpc, handlers: deniedHandlers } = fakeIpc();
    registerEmployeeSessionArchiveIpcHandlers(deniedIpc, {
      request: async () => ({ ok: false, error: '无权访问该员工会话归档' }),
    });
    const denied = await deniedHandlers.get('acfConsole:employeeSessionArchiveList')!(
      {},
      { employeeId: EMPLOYEE_ID },
    );
    assert.deepEqual(denied, { ok: false, error: '无权访问该员工会话归档' });
  });

  await check('delete 入参：{id} 必填 UUID 形状；非对象/缺 id/注入串一律拒绝', async () => {
    const ok = parseEmployeeSessionArchiveDeleteInput({ id: `  ${ARCHIVE_ID}  ` });
    assert.ok(ok.ok);
    assert.equal(ok.value.id, ARCHIVE_ID);
    assert.equal(parseEmployeeSessionArchiveDeleteInput({}).ok, false);
    assert.equal(parseEmployeeSessionArchiveDeleteInput({ id: 'abc' }).ok, false);
    assert.equal(parseEmployeeSessionArchiveDeleteInput({ id: `${ARCHIVE_ID}/../x` }).ok, false);
    assert.equal(parseEmployeeSessionArchiveDeleteInput(null).ok, false);
    assert.equal(parseEmployeeSessionArchiveDeleteInput(ARCHIVE_ID).ok, false);
    // 直接调用 deleteEmployeeSessionArchive（不经 IPC）也必须先校验、零请求。
    const { deps, calls } = harness({ ok: true, data: row() });
    const bad = await deleteEmployeeSessionArchive({ id: 'nope' }, deps);
    assert.equal(bad.ok, false);
    assert.equal(calls.length, 0);
  });

  await check('delete：DELETE 路径/无 body、返回被删行归一、错误归一与脱敏', async () => {
    assert.equal(
      buildEmployeeSessionArchiveDeletePath(ARCHIVE_ID),
      `/api/employee-session-archives/${ARCHIVE_ID}`,
    );
    assert.equal(
      buildEmployeeSessionArchiveDeletePath('a/b'),
      `/api/employee-session-archives/${encodeURIComponent('a/b')}`,
    );

    const { deps, calls } = harness({ ok: true, data: row() });
    const deleted = await deleteEmployeeSessionArchive({ id: ARCHIVE_ID }, deps);
    assert.ok(deleted.ok);
    assert.equal(deleted.data.id, ARCHIVE_ID);
    assert.equal(deleted.data.threadId, THREAD_ID);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'DELETE');
    assert.equal(calls[0].path, `/api/employee-session-archives/${ARCHIVE_ID}`);
    assert.equal(calls[0].body, undefined);

    // 404 同形错误（他人/不存在/重复删除）：文案原样可读，不区分。
    const missing = harness({ ok: false, error: '会话归档 不存在或无权访问' });
    const r = await deleteEmployeeSessionArchive({ id: ARCHIVE_ID }, missing.deps);
    assert.deepEqual(r, { ok: false, error: '会话归档 不存在或无权访问' });
    assert.equal(missing.calls[0].method, 'DELETE');

    // 403 文案可读。
    const denied = harness({ ok: false, error: '无权访问该员工会话归档' });
    const rDenied = await deleteEmployeeSessionArchive({ id: ARCHIVE_ID }, denied.deps);
    assert.deepEqual(rDenied, { ok: false, error: '无权访问该员工会话归档' });

    // 抛异常 → 归一且脱敏（Bearer/JWT/password 不进 error）。
    const throwing: EmployeeSessionArchiveDeps = {
      request: async () => {
        throw new Error('boom Bearer secret.token.value password=hunter2');
      },
    };
    const rThrow = await deleteEmployeeSessionArchive({ id: ARCHIVE_ID }, throwing);
    assert.equal(rThrow.ok, false);
    assert.ok(!rThrow.error.includes('secret.token.value'));
    assert.ok(!rThrow.error.includes('hunter2'));

    // 响应形状不对（非归档行）→ 明确报格式异常，不编造成功。
    const bad = harness({ ok: true, data: { deleted: true } });
    const rBad = await deleteEmployeeSessionArchive({ id: ARCHIVE_ID }, bad.deps);
    assert.equal(rBad.ok, false);
    assert.ok(rBad.error.includes('格式异常'));
  });

  console.log(`employee-session-archive selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
