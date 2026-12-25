/**
 * employee-audit.selftest.ts — C3 员工/授权活动记录 main 侧自检。
 *
 * 无 electron / 无真网：request 注入假实现；断言入参校验（非法零请求）、
 * URL 构造、分页钳制、403 识别（只有固定文案/码才带 status:403）、包络透传。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-audit.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_AUDIT_CHANNEL,
  EMPLOYEE_AUDIT_FORBIDDEN_EN_MESSAGE,
  EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE,
  EMPLOYEE_AUDIT_MAX_PAGE,
  EMPLOYEE_AUDIT_MAX_PAGE_SIZE,
  buildEmployeeAuditPath,
  isEmployeeAuditForbidden,
  registerEmployeeAuditIpcHandlers,
} from './employee-audit';
import type { AcfResult } from './types';

const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const GRANT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REQUEST_ID = '99999999-8888-4777-8666-555555555555';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

function pathOf(input: unknown): string {
  const built = buildEmployeeAuditPath(input);
  assert.equal(built.ok, true, `期望合法入参：${JSON.stringify(input)}`);
  return built.ok ? built.path : '';
}

function fakeIpc(): {
  handlers: Map<string, (event: unknown, input: unknown) => unknown>;
  ipc: GuardedIpcMain;
} {
  const handlers = new Map<string, (event: unknown, input: unknown) => unknown>();
  const ipc = {
    handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) {
      handlers.set(channel, listener);
    },
    on() {
      /* 未用 */
    },
  } as unknown as GuardedIpcMain;
  return { handlers, ipc };
}

async function pureChecks(): Promise<void> {
  await check('路径：三类资源 + page/pageSize/action/result 逐项拼装', () => {
    assert.equal(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: 2, pageSize: 20 }),
      `/api/audit/resource/employee/${EMPLOYEE_ID}?page=2&pageSize=20`,
    );
    assert.equal(
      pathOf({
        resource: 'employee_grant',
        resourceId: GRANT_ID,
        action: 'employee.grant.create',
        result: 'success',
      }),
      `/api/audit/resource/employee_grant/${GRANT_ID}?page=1&pageSize=20&action=employee.grant.create&result=success`,
    );
    assert.equal(
      pathOf({ resource: 'employee_grant_request', resourceId: REQUEST_ID, result: 'failure' }),
      `/api/audit/resource/employee_grant_request/${REQUEST_ID}?page=1&pageSize=20&result=failure`,
    );
    assert.equal(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID.toUpperCase() }),
      `/api/audit/resource/employee/${EMPLOYEE_ID.toUpperCase()}?page=1&pageSize=20`,
      'UUID 大小写均可',
    );
  });

  await check('分页钳制：page 1..10000、pageSize 1..100，坏值回落默认', () => {
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: 0 }).includes('page=1&'),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: -5 }).includes('page=1&'),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: 2.9 }).includes('page=2&'),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: 99999 }).includes(
        `page=${EMPLOYEE_AUDIT_MAX_PAGE}&`,
      ),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, pageSize: 0 }).includes(
        'pageSize=1',
      ),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, pageSize: 500 }).includes(
        `pageSize=${EMPLOYEE_AUDIT_MAX_PAGE_SIZE}`,
      ),
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, pageSize: Number.NaN }).includes(
        'pageSize=20',
      ),
      'NaN → 默认 20',
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, pageSize: Infinity }).includes(
        'pageSize=20',
      ),
      'Infinity → 默认 20',
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, page: '3' as unknown as number }).includes(
        'page=1&',
      ),
      '字符串 page 不猜数字，回落默认',
    );
  });

  await check('resource 白名单：只允许 employee / employee_grant / employee_grant_request', () => {
    for (const resource of ['agent_session', 'task', 'project', 'employee_grant_requests', '']) {
      assert.equal(
        buildEmployeeAuditPath({ resource, resourceId: EMPLOYEE_ID }).ok,
        false,
        `应拒绝 resource=${resource}`,
      );
    }
    assert.equal(buildEmployeeAuditPath({ resourceId: EMPLOYEE_ID }).ok, false);
    assert.equal(buildEmployeeAuditPath(null).ok, false);
    assert.equal(buildEmployeeAuditPath('employee').ok, false);
  });

  await check('resourceId：严格 UUID 形状，非字符串/注入形态一律拒绝', () => {
    for (const resourceId of [
      'abc',
      '11111111-2222-4333-8444-55555555555', // 少一位
      `${EMPLOYEE_ID}/../../etc/passwd`,
      `${EMPLOYEE_ID}?x=1`,
      'zzzzzzzz-2222-4333-8444-555555555555',
      123,
      null,
    ]) {
      assert.equal(
        buildEmployeeAuditPath({ resource: 'employee', resourceId }).ok,
        false,
        `应拒绝 resourceId=${String(resourceId)}`,
      );
    }
    assert.ok(
      pathOf({ resource: 'employee', resourceId: `  ${EMPLOYEE_ID}  ` }).includes(EMPLOYEE_ID),
      '两侧空白 trim 后可接受',
    );
  });

  await check('action：可省略；有界（≤120）且字符集收窄；非法返回错误', () => {
    assert.equal(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID }).includes('action='),
      false,
      '未传 action 不得带空过滤',
    );
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, action: '  employee.create  ' }).includes(
        'action=employee.create',
      ),
    );
    for (const action of ['', 'a b', 'a/b', 'a?b', 'a&b', '../x', 'x'.repeat(121), 42]) {
      assert.equal(
        buildEmployeeAuditPath({ resource: 'employee', resourceId: EMPLOYEE_ID, action }).ok,
        false,
        `应拒绝 action=${String(action).slice(0, 20)}`,
      );
    }
    assert.ok(
      pathOf({ resource: 'employee', resourceId: EMPLOYEE_ID, action: 'x'.repeat(120) }).includes(
        `action=${'x'.repeat(120)}`,
      ),
      '恰好 120 可接受',
    );
  });

  await check('result：仅 success / failure；actionLike 不在本 channel 契约内（不拼进 URL）', () => {
    for (const result of ['pending', 'rejected', '', 1, true]) {
      assert.equal(
        buildEmployeeAuditPath({ resource: 'employee', resourceId: EMPLOYEE_ID, result }).ok,
        false,
        `应拒绝 result=${String(result)}`,
      );
    }
    const path = pathOf({
      resource: 'employee',
      resourceId: EMPLOYEE_ID,
      result: 'failure',
      actionLike: 'employee',
    });
    assert.ok(path.endsWith('?page=1&pageSize=20&result=failure'), path);
    assert.equal(path.includes('actionLike'), false, 'actionLike 不得被透传');
  });

  await check('403 识别：只认后端固定文案（zh/en）或稳定码，不误伤其它错误', () => {
    assert.equal(isEmployeeAuditForbidden(EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE), true);
    assert.equal(isEmployeeAuditForbidden(EMPLOYEE_AUDIT_FORBIDDEN_EN_MESSAGE), true);
    assert.equal(isEmployeeAuditForbidden('AUDIT_RESOURCE_FORBIDDEN'), true);
    assert.equal(isEmployeeAuditForbidden('HTTP 403'), true);
    assert.equal(isEmployeeAuditForbidden('登录态已失效，请重新登录'), false);
    assert.equal(isEmployeeAuditForbidden('HTTP 500'), false);
    assert.equal(isEmployeeAuditForbidden('网络请求失败：fetch failed'), false);
    assert.equal(isEmployeeAuditForbidden(''), false);
    assert.equal(isEmployeeAuditForbidden(null), false);
  });
}

async function registrationChecks(): Promise<void> {
  await check('注册：只注册 1 个字面量 channel，成功透传 {data,total}', async () => {
    const { handlers, ipc } = fakeIpc();
    const calls: Array<{ path: string; options: unknown }> = [];
    registerEmployeeAuditIpcHandlers(ipc, {
      request: async (path, options) => {
        calls.push({ path, options });
        return { ok: true, data: { data: [], total: 0 } };
      },
    });
    assert.deepEqual([...handlers.keys()], [EMPLOYEE_AUDIT_CHANNEL]);
    assert.equal(EMPLOYEE_AUDIT_CHANNEL, 'acfConsole:employeeAuditResource');

    const handler = handlers.get(EMPLOYEE_AUDIT_CHANNEL)!;
    const out = await handler({}, { resource: 'employee', resourceId: EMPLOYEE_ID });
    assert.deepEqual(out, { ok: true, data: { data: [], total: 0 } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, `/api/audit/resource/employee/${EMPLOYEE_ID}?page=1&pageSize=20`);
    assert.equal(calls[0].options, undefined, 'GET 不传 method/body');
  });

  await check('非法入参 → 零请求 + {ok:false,error}', async () => {
    const { handlers, ipc } = fakeIpc();
    let called = 0;
    registerEmployeeAuditIpcHandlers(ipc, {
      request: async () => {
        called += 1;
        return { ok: true, data: null };
      },
    });
    const handler = handlers.get(EMPLOYEE_AUDIT_CHANNEL)!;
    for (const input of [
      undefined,
      {},
      { resource: 'agent_session', resourceId: EMPLOYEE_ID },
      { resource: 'employee', resourceId: 'not-a-uuid' },
      { resource: 'employee', resourceId: EMPLOYEE_ID, result: 'bogus' },
    ]) {
      const out = (await handler({}, input)) as { ok: boolean; error?: string };
      assert.equal(out.ok, false);
      assert.ok(typeof out.error === 'string' && out.error.length > 0);
    }
    assert.equal(called, 0, '非法入参不得发请求');
  });

  await check('403：固定文案/码 → {ok:false,error,status:403}；其它失败不带 status', async () => {
    const { handlers, ipc } = fakeIpc();
    let reply: AcfResult<unknown> = { ok: false, error: EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE };
    registerEmployeeAuditIpcHandlers(ipc, { request: async () => reply });
    const handler = handlers.get(EMPLOYEE_AUDIT_CHANNEL)!;
    const input = { resource: 'employee', resourceId: EMPLOYEE_ID };

    const forbidden = (await handler({}, input)) as {
      ok: boolean;
      error?: string;
      status?: number;
    };
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.error, EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE);

    reply = { ok: false, error: EMPLOYEE_AUDIT_FORBIDDEN_EN_MESSAGE };
    assert.equal(((await handler({}, input)) as { status?: number }).status, 403);

    reply = { ok: false, error: 'HTTP 403' };
    assert.equal(((await handler({}, input)) as { status?: number }).status, 403);

    reply = { ok: false, error: '登录态已失效，请重新登录' };
    const unauthorized = (await handler({}, input)) as Record<string, unknown>;
    assert.equal(unauthorized.ok, false);
    assert.equal('status' in unauthorized, false, '401 不得被当成 403');

    reply = { ok: false, error: 'HTTP 500' };
    const server = (await handler({}, input)) as Record<string, unknown>;
    assert.equal('status' in server, false);

    reply = { ok: false, error: '' };
    const empty = (await handler({}, input)) as { ok: boolean; error?: string };
    assert.equal(empty.ok, false);
    assert.equal(empty.error, '活动记录请求失败', '空错误串回落固定文案');
  });

  await check('request 抛异常 → 捕获成 {ok:false,error}，不外泄堆栈', async () => {
    const { handlers, ipc } = fakeIpc();
    registerEmployeeAuditIpcHandlers(ipc, {
      request: async () => {
        throw new Error('socket hang up');
      },
    });
    const out = (await handlers.get(EMPLOYEE_AUDIT_CHANNEL)!({}, {
      resource: 'employee',
      resourceId: EMPLOYEE_ID,
    })) as { ok: boolean; error?: string };
    assert.equal(out.ok, false);
    assert.equal(out.error, 'socket hang up');
  });
}

async function main(): Promise<void> {
  console.log('employee-audit selftest');
  await pureChecks();
  await registrationChecks();
  console.log(`\nemployee-audit.selftest: ${cases} cases passed`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
