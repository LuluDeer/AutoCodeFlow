/**
 * employee-proactive.selftest.ts — C3 员工主动汇报数据层轻量自检。
 *
 * 无 electron / 无真网：request 全部注入假实现，断言三条调用路径、
 * 分页/status 拼接、非法入参零请求、错误透传不静默降级。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-proactive.selftest.js
 */
import assert from 'node:assert/strict';
import {
  getEmployeeProactiveMute,
  getEmployeeProactiveReports,
  setEmployeeProactiveMute,
  type EmployeeDeskDeps,
} from './employee-desk';
import type { AcfResult } from './types';

const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';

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

function harness(reply?: AcfResult<unknown>): { deps: EmployeeDeskDeps; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const deps: EmployeeDeskDeps = {
    request: async (path, options) => {
      calls.push({ path, method: options?.method ?? 'GET', body: options?.body });
      return reply ?? { ok: true, data: {} };
    },
  };
  return { deps, calls };
}

async function run(): Promise<void> {
  console.log('employee-proactive selftest');

  await check('reports 路径与分页/status 拼接（pageSize 钳到 100）', async () => {
    const { deps, calls } = harness();
    await getEmployeeProactiveReports(EMPLOYEE_ID, {}, deps);
    await getEmployeeProactiveReports(EMPLOYEE_ID, { page: 2, pageSize: 500 }, deps);
    await getEmployeeProactiveReports(EMPLOYEE_ID, { status: 'suppressed_muted' }, deps);
    await getEmployeeProactiveReports(
      EMPLOYEE_ID,
      { page: 1, pageSize: 20, status: 'sent' },
      deps,
    );
    await getEmployeeProactiveReports(EMPLOYEE_ID, { page: -5, pageSize: 0 }, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `GET /api/employee-proactive/${EMPLOYEE_ID}/reports`,
        `GET /api/employee-proactive/${EMPLOYEE_ID}/reports?page=2&pageSize=100`,
        `GET /api/employee-proactive/${EMPLOYEE_ID}/reports?status=suppressed_muted`,
        `GET /api/employee-proactive/${EMPLOYEE_ID}/reports?page=1&pageSize=20&status=sent`,
        `GET /api/employee-proactive/${EMPLOYEE_ID}/reports?page=1&pageSize=1`,
      ],
    );
    assert.ok(calls.every((c) => c.body === undefined), 'GET 不应带 body');
  });

  await check('mute GET/PUT 路径与 body 口径（布尔原样透传）', async () => {
    const { deps, calls } = harness();
    await getEmployeeProactiveMute(EMPLOYEE_ID, deps);
    await setEmployeeProactiveMute(EMPLOYEE_ID, { muted: true }, deps);
    await setEmployeeProactiveMute(EMPLOYEE_ID, { muted: false }, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `GET /api/employee-proactive/${EMPLOYEE_ID}/mute`,
        `PUT /api/employee-proactive/${EMPLOYEE_ID}/mute`,
        `PUT /api/employee-proactive/${EMPLOYEE_ID}/mute`,
      ],
    );
    assert.deepEqual(calls[1].body, { muted: true });
    assert.deepEqual(calls[2].body, { muted: false });
  });

  await check('非法入参零请求：坏 UUID / 非法 status / 非布尔 muted', async () => {
    const { deps, calls } = harness();
    const results = [
      await getEmployeeProactiveReports('../etc', {}, deps),
      await getEmployeeProactiveReports('not-a-uuid!', {}, deps),
      await getEmployeeProactiveReports('', {}, deps),
      await getEmployeeProactiveReports(EMPLOYEE_ID, { status: 'bogus' }, deps),
      await getEmployeeProactiveReports(EMPLOYEE_ID, { status: 'SENT' }, deps),
      await getEmployeeProactiveReports(EMPLOYEE_ID, { status: 123 as never }, deps),
      await getEmployeeProactiveMute('../etc', deps),
      await getEmployeeProactiveMute('', deps),
      await setEmployeeProactiveMute('../etc', { muted: true }, deps),
      await setEmployeeProactiveMute(EMPLOYEE_ID, {} as never, deps),
      await setEmployeeProactiveMute(EMPLOYEE_ID, { muted: 'yes' } as never, deps),
      await setEmployeeProactiveMute(EMPLOYEE_ID, null as never, deps),
    ];
    assert.ok(results.every((r) => !r.ok), '全部应 badParam');
    assert.equal(calls.length, 0, '非法入参不得发出任何请求');
    for (const result of results) {
      if (!result.ok) assert.match(result.error, /参数非法/);
    }
  });

  await check('status 缺省（undefined）不发 status 参数，等价于全部', async () => {
    const { deps, calls } = harness();
    await getEmployeeProactiveReports(EMPLOYEE_ID, { status: undefined }, deps);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, `/api/employee-proactive/${EMPLOYEE_ID}/reports`);
  });

  await check('服务端错误原样透传，不伪造空列表、不重试', async () => {
    const { deps, calls } = harness({ ok: false, error: '无权查看该员工的汇报' });
    const result = await getEmployeeProactiveReports(EMPLOYEE_ID, {}, deps);
    assert.deepEqual(result, { ok: false, error: '无权查看该员工的汇报' });
    assert.equal(calls.length, 1);
  });

  await check('request 抛异常 → 错误包络，不向上抛', async () => {
    const deps: EmployeeDeskDeps = {
      request: async () => {
        throw new Error('network down');
      },
    };
    assert.deepEqual(await getEmployeeProactiveMute(EMPLOYEE_ID, deps), {
      ok: false,
      error: 'network down',
    });
    assert.deepEqual(await setEmployeeProactiveMute(EMPLOYEE_ID, { muted: true }, deps), {
      ok: false,
      error: 'network down',
    });
  });

  console.log(`employee-proactive selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
