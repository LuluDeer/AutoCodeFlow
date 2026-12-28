/**
 * employee-taskboard-write.selftest.ts — C9 员工任务板写通道自检。
 *
 * 覆盖：① 入参白名单（未知键/任意对象透传一律拒绝、零请求）；
 * ② 形状校验（UUID / entityType 长度/分隔符 / entityId 长度/穿越 / state 非
 *    object / 超过 64 KiB / expectedVersion 缺失/0/小数/负数）；
 * ③ 请求形态（PUT、路由前缀 `/api/employee-desk/.../task-board/:t/:id`、
 *    body 只含 `{state, expectedVersion}`）；
 * ④ 失败语义（409 → status 409 可区分且文案透传；401 → status 401；
 *    未登录零请求；网络错误不伪装成功）；
 * ⑤ 注册面（字面量 channel，handler 复用同一校验）。
 * 不跑 electron：getContext / fetchImpl / refresh 全部注入，绝无真网。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-taskboard-write.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL,
  employeeTaskBoardUpsertPath,
  parseEmployeeTaskBoardUpsertInput,
  registerEmployeeTaskBoardWriteIpcHandlers,
  upsertEmployeeTaskBoard,
  type EmployeeTaskBoardWriteDeps,
} from './employee-taskboard-write';
import type { AcfContext } from './types';

const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const BASE_URL = 'http://admin.local';

const CTX = {
  baseUrl: BASE_URL,
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  session: {
    accessEnc: '',
    refreshEnc: '',
    user: { id: 'u1', username: 'u', role: 'user' },
    expiresAt: 0,
  },
} as unknown as AcfContext;

let cases = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

interface Reply {
  status?: number;
  body?: unknown;
  throws?: Error;
}

/**
 * 假 fetch：记录请求并按 reply 造 Response。acfFetch 只读 status/text，
 * 故这里用真 Response（Node 全局），不伪造类型。
 */
function harness(reply: Reply = {}): {
  deps: EmployeeTaskBoardWriteDeps;
  calls: RecordedCall[];
  refreshed: number;
} {
  const calls: RecordedCall[] = [];
  const state = { refreshed: 0 };
  const fetchImpl = (async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(init.body) : undefined,
    });
    if (reply.throws) throw reply.throws;
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(reply.body ?? { ok: true }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  const deps: EmployeeTaskBoardWriteDeps = {
    getContext: () => CTX,
    fetchImpl,
    refresh: async () => {
      state.refreshed += 1;
      return 'access-2';
    },
  };
  return { deps, calls, ...state, get refreshed() {
    return state.refreshed;
  } };
}

function validInput(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    employeeId: EMPLOYEE_ID,
    entityType: 'task',
    entityId: 'TASK-001',
    patch: {
      state: { status: 'completed', title: '同步订单', note: '已和客户确认' },
      expectedVersion: 2,
    },
    ...over,
  };
}

function pathOf(url: string): string {
  return url.startsWith(BASE_URL) ? url.slice(BASE_URL.length) : url;
}

async function parseChecks(): Promise<void> {
  await check('入参非对象 → 拒绝（零请求）', () => {
    for (const bad of [null, undefined, 'x', 42, [], [validInput()]]) {
      const parsed = parseEmployeeTaskBoardUpsertInput(bad);
      assert.equal(parsed.ok, false);
    }
  });

  await check('employeeId 必须是 UUID 形状（与后端 isUuidShape 同口径）', () => {
    const bad = ['', 'abc', '1111', `${EMPLOYEE_ID}-x`, `urn:uuid:${EMPLOYEE_ID}`, `${EMPLOYEE_ID}00`];
    for (const employeeId of bad) {
      const parsed = parseEmployeeTaskBoardUpsertInput(validInput({ employeeId }));
      assert.equal(parsed.ok, false, `应拒绝 ${employeeId}`);
    }
    const parsed = parseEmployeeTaskBoardUpsertInput(validInput({ employeeId: ` ${EMPLOYEE_ID} ` }));
    assert.equal(parsed.ok, true, '首尾空白应 trim 后放行');
  });

  await check('entityType 超 64 / 含分隔符 / 含穿越 → 拒绝', () => {
    const bad = [
      '',
      'x'.repeat(65),
      'task/sub',
      'task\\sub',
      '../task',
      'task\nsub',
      'task\u0000x',
    ];
    for (const entityType of bad) {
      assert.equal(parseEmployeeTaskBoardUpsertInput(validInput({ entityType })).ok, false, `应拒绝 ${JSON.stringify(entityType)}`);
    }
    assert.equal(parseEmployeeTaskBoardUpsertInput(validInput({ entityType: 'x'.repeat(64) })).ok, true);
  });

  await check('entityId 超 128 / 含分隔符 / 含穿越 → 拒绝', () => {
    const bad = ['', 'x'.repeat(129), 'C/001', 'C\\001', 'C..001'];
    for (const entityId of bad) {
      assert.equal(parseEmployeeTaskBoardUpsertInput(validInput({ entityId })).ok, false, `应拒绝 ${entityId}`);
    }
    assert.equal(parseEmployeeTaskBoardUpsertInput(validInput({ entityId: 'x'.repeat(128) })).ok, true);
  });

  await check('patch 是白名单对象：多一个字段就拒绝（不做任意对象透传）', () => {
    const bad = [
      { state: { a: 1 }, expectedVersion: 1, title: 'x' },
      { state: { a: 1 }, expectedVersion: 1, version: 2 },
      { state: { a: 1 }, expectedVersion: 1, employeeId: EMPLOYEE_ID },
    ];
    for (const patch of bad) {
      const parsed = parseEmployeeTaskBoardUpsertInput(validInput({ patch }));
      assert.equal(parsed.ok, false);
      if (!parsed.ok) assert.match(parsed.error, /不支持的字段/);
    }
    assert.equal(parseEmployeeTaskBoardUpsertInput(validInput({ patch: 'x' })).ok, false);
    assert.equal(parseEmployeeTaskBoardUpsertInput({ ...validInput(), patch: undefined }).ok, false);
  });

  await check('state 必须是可序列化 JSON object（数组/null/超 64 KiB 拒绝）', () => {
    for (const state of [null, [], 'x', 42, [{ a: 1 }]]) {
      assert.equal(
        parseEmployeeTaskBoardUpsertInput(validInput({ patch: { state, expectedVersion: 1 } })).ok,
        false,
      );
    }
    const big = { blob: 'x'.repeat(64 * 1024 + 1) };
    assert.equal(
      parseEmployeeTaskBoardUpsertInput(validInput({ patch: { state: big, expectedVersion: 1 } })).ok,
      false,
    );
    const atLimit = { blob: 'x'.repeat(64 * 1024 - 11) }; // {"blob":""} 共 11 字节
    assert.equal(
      parseEmployeeTaskBoardUpsertInput(validInput({ patch: { state: atLimit, expectedVersion: 1 } })).ok,
      true,
    );
  });

  await check('expectedVersion 必填且为 ≥1 整数（0/省略=新建意图，本通道不接）', () => {
    const bad = [undefined, null, 0, -1, 1.5, '2', Number.NaN, 2_147_483_648];
    for (const expectedVersion of bad) {
      const parsed = parseEmployeeTaskBoardUpsertInput(
        validInput({ patch: { state: {}, expectedVersion } }),
      );
      assert.equal(parsed.ok, false, `应拒绝 ${String(expectedVersion)}`);
    }
    const ok = parseEmployeeTaskBoardUpsertInput(validInput({ patch: { state: {}, expectedVersion: 1 } }));
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.value.patch.expectedVersion, 1);
  });

  await check('路由：/api/employee-desk/:employeeId/task-board/:entityType/:entityId（动态段编码）', () => {
    const parsed = parseEmployeeTaskBoardUpsertInput(validInput({ entityId: '客户 001' }));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(
      employeeTaskBoardUpsertPath(parsed.value),
      `/api/employee-desk/${EMPLOYEE_ID}/task-board/task/${encodeURIComponent('客户 001')}`,
    );
  });
}

async function requestChecks(): Promise<void> {
  await check('非法入参：零请求，不回包假成功', async () => {
    const { deps, calls } = harness();
    const result = await upsertEmployeeTaskBoard({ employeeId: 'nope' }, deps);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 0);
  });

  await check('未登录：status 401、零请求', async () => {
    const { calls } = harness();
    const result = await upsertEmployeeTaskBoard(validInput(), {
      getContext: () => null,
      fetchImpl: async () => new Response('{}'),
    });
    assert.deepEqual(result, { ok: false, error: '尚未登录中台，请先到「连接中台」登录', status: 401 });
    assert.equal(calls.length, 0);
  });

  await check('合法入参：PUT + 精确路由 + body 只含 state/expectedVersion（按当前 version）', async () => {
    const { deps, calls } = harness({ status: 200, body: { id: 'row-1', version: 3 } });
    const result = await upsertEmployeeTaskBoard(validInput(), deps);
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'PUT');
    assert.equal(
      pathOf(calls[0].url),
      `/api/employee-desk/${EMPLOYEE_ID}/task-board/task/TASK-001`,
    );
    assert.deepEqual(calls[0].body, {
      state: { status: 'completed', title: '同步订单', note: '已和客户确认' },
      expectedVersion: 2,
    });
    if (result.ok) assert.deepEqual(result.data, { id: 'row-1', version: 3 });
  });

  await check('409 版本冲突：保留 status=409（渲染层据此提示刷新，不静默覆盖）', async () => {
    const { deps, calls } = harness({
      status: 409,
      body: {
        errorCode: 'TASK_BOARD_VERSION_CONFLICT',
        message: '工作事实 task/TASK-001 版本冲突：当前版本 5',
        params: { currentVersion: 5 },
      },
    });
    const result = await upsertEmployeeTaskBoard(validInput(), deps);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    if (result.ok) return;
    assert.equal(result.status, 409);
    assert.match(result.error, /版本冲突/);
  });

  await check('401：先后刷新一次再写；仍 401 → status 401 且不再重试', async () => {
    const h = harness({ status: 401, body: { code: 401, message: 'expired', data: null } });
    const result = await upsertEmployeeTaskBoard(validInput(), h.deps);
    assert.equal(result.ok, false);
    assert.equal(h.refreshed, 1, '401 应触发一次刷新单飞');
    assert.equal(h.calls.length, 2, '刷新后应重试一次，不无限重试');
    if (!result.ok) assert.equal(result.status, 401);
  });

  await check('4xx/5xx 文案透传；网络异常不伪装成功', async () => {
    const forbidden = harness({ status: 403, body: { message: '员工授权已失效' } });
    const r1 = await upsertEmployeeTaskBoard(validInput(), forbidden.deps);
    assert.equal(r1.ok, false);
    if (!r1.ok) {
      assert.equal(r1.status, 403);
      assert.match(r1.error, /员工授权已失效/);
    }
    const network = harness({ throws: new Error('network down') });
    const r2 = await upsertEmployeeTaskBoard(validInput(), network.deps);
    assert.equal(r2.ok, false);
    if (!r2.ok) {
      assert.equal(r2.status, undefined, '网络失败不应伪造 HTTP status');
      assert.match(r2.error, /network down/);
    }
  });
}

async function registrationChecks(): Promise<void> {
  await check('注册字面量 channel，handler 复用同一白名单校验', async () => {
    const handlers = new Map<string, (event: unknown, input: unknown) => unknown>();
    const fake = {
      handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) {
        handlers.set(channel, listener);
      },
      on() {
        /* 未用 */
      },
    } as unknown as GuardedIpcMain;
    registerEmployeeTaskBoardWriteIpcHandlers(fake);
    assert.deepEqual([...handlers.keys()], [EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL]);
    assert.equal(EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL, 'acfConsole:employeeTaskBoardUpsert');

    const handler = handlers.get(EMPLOYEE_TASK_BOARD_UPSERT_CHANNEL)!;
    const rejected = await handler({}, { employeeId: 'nope' });
    assert.equal((rejected as { ok: boolean }).ok, false);
    assert.equal((rejected as { status?: number }).status, undefined, '校验失败不伪造 409');
  });
}

async function run(): Promise<void> {
  await parseChecks();
  await requestChecks();
  await registrationChecks();
  console.log(`employee-taskboard-write selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
