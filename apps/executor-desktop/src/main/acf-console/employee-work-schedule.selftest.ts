/**
 * employee-work-schedule.selftest.ts — C8 员工在岗时段 main 侧自检。
 *
 * 无 electron / 无真网：request 注入假实现；断言 UUID 校验（非法零请求）、
 * URL 构造、只读 GET、null 透传、错误包络与异常归一。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-work-schedule.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_WORK_SCHEDULE_CHANNEL,
  buildEmployeeWorkSchedulePath,
  registerEmployeeWorkScheduleIpcHandlers,
} from './employee-work-schedule';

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

async function main(): Promise<void> {
  console.log('employee-work-schedule selftest');

  await check('路径：只接受 UUID 形状的 employeeId，拼 /api/employees/:id/work-schedule', () => {
    const ok = buildEmployeeWorkSchedulePath({ employeeId: EMPLOYEE_ID });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.path, `/api/employees/${EMPLOYEE_ID}/work-schedule`);
    }
    const trimmed = buildEmployeeWorkSchedulePath({ employeeId: `  ${EMPLOYEE_ID}  ` });
    assert.equal(trimmed.ok, true);
    if (trimmed.ok) assert.ok(trimmed.path.includes(EMPLOYEE_ID));

    for (const employeeId of [
      'abc',
      '11111111-2222-4333-8444-55555555555',
      `${EMPLOYEE_ID}/../../x`,
      `${EMPLOYEE_ID}?x=1`,
      'zzzzzzzz-2222-4333-8444-555555555555',
      123,
      null,
    ]) {
      assert.equal(
        buildEmployeeWorkSchedulePath({ employeeId }).ok,
        false,
        `应拒绝 employeeId=${String(employeeId)}`,
      );
    }
    assert.equal(buildEmployeeWorkSchedulePath(null).ok, false);
    assert.equal(buildEmployeeWorkSchedulePath({}).ok, false);
  });

  await check('注册：只注册 1 个字面量 channel，成功透传 data（含 null = 未配置）', async () => {
    const { handlers, ipc } = fakeIpc();
    const calls: Array<{ path: string; options: unknown }> = [];
    let reply: unknown = null;
    registerEmployeeWorkScheduleIpcHandlers(ipc, {
      request: async (path, options) => {
        calls.push({ path, options });
        return { ok: true, data: reply };
      },
    });
    assert.deepEqual([...handlers.keys()], [EMPLOYEE_WORK_SCHEDULE_CHANNEL]);
    assert.equal(EMPLOYEE_WORK_SCHEDULE_CHANNEL, 'acfConsole:employeeWorkScheduleGet');

    const handler = handlers.get(EMPLOYEE_WORK_SCHEDULE_CHANNEL)!;
    const empty = await handler({}, { employeeId: EMPLOYEE_ID });
    assert.deepEqual(empty, { ok: true, data: null });
    assert.equal(calls[0].path, `/api/employees/${EMPLOYEE_ID}/work-schedule`);
    assert.equal(calls[0].options, undefined, '只读 GET，不传 method/body');

    reply = {
      id: 'sched-1',
      employeeId: EMPLOYEE_ID,
      enabled: true,
      startHour: 9,
      endHour: 18,
      timezone: 'Asia/Shanghai',
      workDays: [1, 2, 3, 4, 5],
      createdAt: '2026-12-25T00:00:00.000Z',
      updatedAt: '2026-12-25T00:00:00.000Z',
    };
    const configured = await handler({}, { employeeId: EMPLOYEE_ID });
    assert.deepEqual(configured, { ok: true, data: reply });
  });

  await check('非法入参 → 零请求 + {ok:false,error}', async () => {
    const { handlers, ipc } = fakeIpc();
    let called = 0;
    registerEmployeeWorkScheduleIpcHandlers(ipc, {
      request: async () => {
        called += 1;
        return { ok: true, data: null };
      },
    });
    const handler = handlers.get(EMPLOYEE_WORK_SCHEDULE_CHANNEL)!;
    for (const input of [undefined, {}, { employeeId: 'nope' }, { id: EMPLOYEE_ID }]) {
      const out = (await handler({}, input)) as { ok: boolean; error?: string };
      assert.equal(out.ok, false);
      assert.ok(typeof out.error === 'string' && out.error.length > 0);
    }
    assert.equal(called, 0);
  });

  await check('失败包络：错误原样透传（截断 300）；异常被捕获；无 status 字段', async () => {
    const { handlers, ipc } = fakeIpc();
    let reply: { ok: true; data: unknown } | { ok: false; error: string } = {
      ok: false,
      error: '员工不存在',
    };
    let throwNow = false;
    registerEmployeeWorkScheduleIpcHandlers(ipc, {
      request: async () => {
        if (throwNow) throw new Error('boom');
        return reply;
      },
    });
    const handler = handlers.get(EMPLOYEE_WORK_SCHEDULE_CHANNEL)!;
    const input = { employeeId: EMPLOYEE_ID };

    const failed = (await handler({}, input)) as Record<string, unknown>;
    assert.deepEqual(failed, { ok: false, error: '员工不存在' });
    assert.equal('status' in failed, false);

    reply = { ok: false, error: 'x'.repeat(500) };
    const long = (await handler({}, input)) as { error?: string };
    assert.equal(long.error?.length, 300, '错误串截断到 300');

    reply = { ok: false, error: '   ' };
    const blank = (await handler({}, input)) as { error?: string };
    assert.equal(blank.error, '工作时段请求失败');

    throwNow = true;
    const thrown = (await handler({}, input)) as { ok: boolean; error?: string };
    assert.equal(thrown.ok, false);
    assert.equal(thrown.error, 'boom');
  });

  console.log(`\nemployee-work-schedule.selftest: ${cases} cases passed`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
