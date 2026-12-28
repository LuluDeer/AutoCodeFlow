/**
 * employee-session-search.selftest.ts — C1 员工会话全文检索主进程自检。
 *
 * 无 electron / 无真网：request 注入假实现；断言入参白名单（空 q 零请求）、
 * URL 拼装（cursor 不透明原样透传）、响应归一、错误脱敏与字面量 channel 注册。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-session-search.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import {
  EMPLOYEE_SESSION_SEARCH_CHANNEL,
  buildEmployeeSessionSearchPath,
  normalizeEmployeeSessionSearchResult,
  parseEmployeeSessionSearchInput,
  redactEmployeeSessionError,
  registerEmployeeSessionSearchIpcHandlers,
  searchEmployeeSessionMessages,
  type EmployeeSessionSearchDeps,
} from './employee-session-search';

const SESSION_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SESSION_B = '11111111-2222-4333-8444-555555555555';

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

function harness(reply?: AcfResult<unknown>): { deps: EmployeeSessionSearchDeps; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const deps: EmployeeSessionSearchDeps = {
    request: async (path, options) => {
      calls.push({ path, method: options?.method ?? 'GET', body: options?.body });
      return reply ?? { ok: true, data: { items: [], nextCursor: null } };
    },
  };
  return { deps, calls };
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

function parsed(input: unknown): ReturnType<typeof parseEmployeeSessionSearchInput> {
  return parseEmployeeSessionSearchInput(input);
}

async function run(): Promise<void> {
  console.log('employee-session-search selftest');

  await check('q 去空白后必须非空（空/纯空白/非字符串 → 拒绝，零请求）', async () => {
    assert.equal(parsed({ q: '' }).ok, false);
    assert.equal(parsed({ q: '   \t\n ' }).ok, false);
    assert.equal(parsed({ q: 42 }).ok, false);
    assert.equal(parsed({}).ok, false);
    assert.equal(parsed(null).ok, false);
    assert.equal(parsed('q').ok, false);
    const { deps, calls } = harness();
    const result = await searchEmployeeSessionMessages({ q: '   ' }, deps);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0, '空 q 不得发出请求');
  });

  await check('q trim + 钳 100 字；limit 钳 1..50；非法数字形状拒绝', async () => {
    const p = parsed({ q: '  查订单  ' });
    assert.ok(p.ok && p.query.q === '查订单');
    const long = parsed({ q: 'x'.repeat(300) });
    assert.ok(long.ok);
    assert.equal(long.query.q.length, 100, 'q 超限应钳到 100');
    const clamped = parsed({ q: 'a', limit: 999 });
    assert.ok(clamped.ok && clamped.query.limit === 50);
    const low = parsed({ q: 'a', limit: 0 });
    assert.ok(low.ok && low.query.limit === 1);
    const frac = parsed({ q: 'a', limit: 12.9 });
    assert.ok(frac.ok && frac.query.limit === 12);
    assert.equal(parsed({ q: 'a', limit: '20' }).ok, false);
    assert.equal(parsed({ q: 'a', limit: Number.NaN }).ok, false);
  });

  await check('role 白名单、tool ≤64、from/to 时间形状、cursor ≤512 且原样保留', async () => {
    for (const role of ['system', 'user', 'assistant', 'tool']) {
      const p = parsed({ q: 'a', role });
      assert.ok(p.ok && p.query.role === role);
    }
    assert.equal(parsed({ q: 'a', role: 'root' }).ok, false);
    assert.equal(parsed({ q: 'a', role: 3 }).ok, false);
    const tool = parsed({ q: 'a', tool: '  notify.send  ' });
    assert.ok(tool.ok && tool.query.tool === 'notify.send');
    assert.equal(parsed({ q: 'a', tool: 'x'.repeat(65) }).ok, false);
    assert.equal(parsed({ q: 'a', from: 'not-a-date' }).ok, false);
    assert.equal(parsed({ q: 'a', to: 'x'.repeat(80) }).ok, false);
    const range = parsed({
      q: 'a',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-25T23:59:59.000Z',
    });
    assert.ok(range.ok && range.query.from === '2026-12-01T00:00:00.000Z');
    const cursor = '  opaque+/=cursor==  ';
    const c = parsed({ q: 'a', cursor });
    assert.ok(c.ok);
    assert.equal(c.query.cursor, cursor, 'cursor 是不透明串：不 trim、不改写');
    assert.equal(parsed({ q: 'a', cursor: 'x'.repeat(513) }).ok, false);
    assert.equal(parsed({ q: 'a', cursor: 7 }).ok, false);
    assert.equal(parsed({ q: 'a', cursor: 'a\nb' }).ok, false);
  });

  await check('URL 拼装：固定顺序、URLSearchParams 编码、可选参数省略', async () => {
    const path = buildEmployeeSessionSearchPath({
      q: '预算 & "报价"',
      role: 'assistant',
      tool: 'notify.send',
      from: '2026-12-01',
      to: '2026-12-25',
      cursor: 'abc+/=',
      limit: 20,
    });
    assert.ok(path.startsWith('/api/agent/session-query/search?'));
    const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    assert.equal(params.get('q'), '预算 & "报价"');
    assert.equal(params.get('role'), 'assistant');
    assert.equal(params.get('tool'), 'notify.send');
    assert.equal(params.get('from'), '2026-12-01');
    assert.equal(params.get('to'), '2026-12-25');
    assert.equal(params.get('cursor'), 'abc+/=');
    assert.equal(params.get('limit'), '20');
    assert.deepEqual(
      [...params.keys()],
      ['q', 'role', 'tool', 'from', 'to', 'cursor', 'limit'],
      '参数顺序应稳定',
    );
    assert.equal(buildEmployeeSessionSearchPath({ q: 'a' }), '/api/agent/session-query/search?q=a');
  });

  await check('响应归一：合法项保留、坏行丢弃、nextCursor/total 只认合法形状', async () => {
    const page = normalizeEmployeeSessionSearchResult({
      items: [
        {
          sessionId: SESSION_A,
          seq: 3,
          role: 'assistant',
          toolName: null,
          snippet: '预算 [[超支]] 了',
          createdAt: '2026-12-25T08:00:00.000Z',
        },
        { sessionId: SESSION_B, seq: 1, role: 'user', snippet: '没有 toolName' },
        { sessionId: '', seq: 1, role: 'user', snippet: '缺 id' },
        { sessionId: SESSION_B, seq: -1, role: 'user', snippet: 'seq 非法' },
        { sessionId: SESSION_B, seq: 2, role: '', snippet: '缺 role' },
        { sessionId: SESSION_B, seq: 2, role: 'user' },
        'not-a-row',
      ],
      nextCursor: 'cursor-2',
      total: 7,
    });
    assert.ok(page);
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0].toolName, null);
    assert.equal(page.items[1].toolName, null);
    assert.equal(page.items[0].snippet, '预算 [[超支]] 了', 'snippet 原样（不做 HTML 转义）');
    assert.equal(page.nextCursor, 'cursor-2');
    assert.equal(page.total, 7);
    const bare = normalizeEmployeeSessionSearchResult({ items: [] });
    assert.ok(bare && bare.nextCursor === null && bare.total === undefined);
    assert.equal(normalizeEmployeeSessionSearchResult({}), null);
    assert.equal(normalizeEmployeeSessionSearchResult({ items: 'x' }), null);
    assert.equal(normalizeEmployeeSessionSearchResult(null), null);
  });

  await check('检索请求：命中假 request 的路径，逐页 cursor 原样透传', async () => {
    const first = harness({
      ok: true,
      data: {
        items: [
          { sessionId: SESSION_A, seq: 5, role: 'user', toolName: null, snippet: '[[预算]]', createdAt: null },
        ],
        nextCursor: 'opaque==next',
        total: 2,
      },
    });
    const r1 = await searchEmployeeSessionMessages({ q: '预算', limit: 20 }, first.deps);
    assert.ok(r1.ok);
    assert.equal(first.calls.length, 1);
    assert.equal(first.calls[0].method, 'GET');
    assert.equal(first.calls[0].body, undefined);
    const p1 = new URLSearchParams(first.calls[0].path.split('?')[1]);
    assert.equal(p1.get('q'), '预算');
    assert.equal(p1.get('limit'), '20');
    assert.equal(r1.data.nextCursor, 'opaque==next');

    const second = harness({ ok: true, data: { items: [], nextCursor: null } });
    const r2 = await searchEmployeeSessionMessages(
      { q: '预算', cursor: r1.data.nextCursor ?? '' },
      second.deps,
    );
    assert.ok(r2.ok);
    const p2 = new URLSearchParams(second.calls[0].path.split('?')[1]);
    assert.equal(p2.get('cursor'), 'opaque==next', 'cursor 必须原样透传');
    assert.equal(r2.data.nextCursor, null);
  });

  await check('失败面：服务端错误透传（脱敏）、抛异常归一、坏响应不伪造空列表', async () => {
    const denied = harness({ ok: false, error: '无权访问该会话' });
    const r = await searchEmployeeSessionMessages({ q: 'a' }, denied.deps);
    assert.deepEqual(r, { ok: false, error: '无权访问该会话' });

    const badShape = harness({ ok: true, data: { nope: true } });
    const r2 = await searchEmployeeSessionMessages({ q: 'a' }, badShape.deps);
    assert.equal(r2.ok, false);
    assert.ok(r2.error.includes('格式异常'));

    const throwing: EmployeeSessionSearchDeps = {
      request: async () => {
        throw new Error('boom Bearer abc.def.ghi eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2l4');
      },
    };
    const r3 = await searchEmployeeSessionMessages({ q: 'a' }, throwing);
    assert.equal(r3.ok, false);
    assert.ok(!r3.error.includes('abc.def.ghi'), 'Bearer 原文不得外泄');
    assert.ok(!r3.error.includes('eyJhbGci'), 'JWT 原文不得外泄');
  });

  await check('错误脱敏：password/token 键值对替换并截断到 300', () => {
    const text = redactEmployeeSessionError('password=supersecret token:abc123 ' + 'x'.repeat(500));
    assert.ok(!text.includes('supersecret'));
    assert.ok(!text.includes('abc123'));
    assert.ok(text.length <= 300);
    assert.equal(redactEmployeeSessionError(null), 'acf_console_failed');
  });

  await check('IPC：唯一字面量 channel，合法入参走注入 request，非法入参零请求', async () => {
    assert.equal(EMPLOYEE_SESSION_SEARCH_CHANNEL, 'acfConsole:employeeSessionSearch');
    const { ipc, handlers } = fakeIpc();
    const { deps, calls } = harness({
      ok: true,
      data: { items: [], nextCursor: 'c1', total: 0 },
    });
    registerEmployeeSessionSearchIpcHandlers(ipc, deps);
    assert.deepEqual([...handlers.keys()], ['acfConsole:employeeSessionSearch']);
    const handler = handlers.get(EMPLOYEE_SESSION_SEARCH_CHANNEL);
    assert.ok(handler);
    const ok = await handler({}, { q: '  报表 ', role: 'assistant', limit: 5, cursor: 'c0' });
    assert.deepEqual(ok, {
      ok: true,
      data: { items: [], nextCursor: 'c1', total: 0 },
    });
    assert.equal(calls.length, 1);
    const q = new URLSearchParams(calls[0].path.split('?')[1]);
    assert.equal(q.get('q'), '报表');
    assert.equal(q.get('role'), 'assistant');
    assert.equal(q.get('limit'), '5');
    assert.equal(q.get('cursor'), 'c0');

    const before = calls.length;
    const bad = await handler({}, { q: '   ' });
    assert.equal((bad as { ok: boolean }).ok, false);
    assert.equal(calls.length, before, '非法入参不得发出请求');
    const badRole = await handler({}, { q: 'x', role: 'nope' });
    assert.equal((badRole as { ok: boolean }).ok, false);
    assert.equal(calls.length, before);
  });

  await check('IPC：服务端 403 文案原样可读（经脱敏）；handler 抛异常也收敛为包络', async () => {
    const { ipc, handlers } = fakeIpc();
    registerEmployeeSessionSearchIpcHandlers(ipc, {
      request: async () => ({ ok: false, error: '无权查看该员工会话' }),
    });
    const handler = handlers.get(EMPLOYEE_SESSION_SEARCH_CHANNEL);
    assert.ok(handler);
    const denied = await handler({}, { q: '预算' });
    assert.deepEqual(denied, { ok: false, error: '无权查看该员工会话' });

    const { ipc: ipc2, handlers: h2 } = fakeIpc();
    registerEmployeeSessionSearchIpcHandlers(ipc2, {
      request: async () => {
        throw new Error('raw stack trace password=hunter2');
      },
    });
    const failed = await h2.get(EMPLOYEE_SESSION_SEARCH_CHANNEL)!({}, { q: '预算' });
    assert.equal((failed as { ok: boolean }).ok, false);
    assert.ok(!String((failed as { error: string }).error).includes('hunter2'));
  });

  console.log(`employee-session-search selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
