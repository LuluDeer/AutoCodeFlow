/**
 * employee-desk.selftest.ts — 数字员工模块数据层轻量自检（ADR-054 切片 B）。
 *
 * 无 electron / 无真网：request 全部注入假实现，断言路径拼接、入参校验
 * （非法零请求）、错误透传不静默降级。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-desk.selftest.js
 */
import assert from 'node:assert/strict';
import {
  cancelAccessRequest,
  cancelEmployeeSession,
  createAccessRequest,
  decideEmployeeApproval,
  decideEmployeeApprovalByPhrase,
  getEmployeeSessionDetail,
  getEmployeeReadCursor,
  ackEmployeeReadCursor,
  getEmployeeTaskBoard,
  listEmployeeDirectory,
  listEmployeeMemories,
  listEmployeeSessions,
  listMyAccessRequests,
  listMyEmployees,
  listSessionArtifacts,
  sendEmployeeSessionMessage,
  setEmployeeFavorite,
  steerEmployeeSession,
  type EmployeeDeskDeps,
} from './employee-desk';
import type { AcfResult } from './types';

const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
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
      return reply ?? { ok: true, data: { items: [] } };
    },
  };
  return { deps, calls };
}

async function run(): Promise<void> {
  console.log('employee-desk selftest');

  await check('我的员工/目录/申请/历史/task-board 路径与分页钳制', async () => {
    const { deps, calls } = harness();
    await listMyEmployees({ page: 2, pageSize: 500 }, deps);
    await listEmployeeDirectory({ q: ' 财务 ', page: 0, pageSize: 20 }, deps);
    await listMyAccessRequests({}, deps);
    await listEmployeeSessions(EMPLOYEE_ID, { pageSize: 20 }, deps);
    await getEmployeeTaskBoard(EMPLOYEE_ID, {}, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        'GET /api/employee-desk?page=2&pageSize=100',
        `GET /api/employee-desk/directory?page=1&pageSize=20&q=${encodeURIComponent('财务')}`,
        'GET /api/employee-desk/access-requests',
        `GET /api/employee-desk/${EMPLOYEE_ID}/sessions?pageSize=20`,
        `GET /api/employee-desk/${EMPLOYEE_ID}/task-board`,
      ],
    );
  });

  await check('产物/记忆只读面：路径、scope 枚举与分页拼接', async () => {
    const { deps, calls } = harness();
    await listSessionArtifacts(SESSION_ID, { pageSize: 20 }, deps);
    await listEmployeeMemories(EMPLOYEE_ID, { scope: 'team' }, deps);
    await listEmployeeMemories(EMPLOYEE_ID, {}, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `GET /api/employee-desk/sessions/${SESSION_ID}/artifacts?pageSize=20`,
        `GET /api/employee-desk/${EMPLOYEE_ID}/memories?scope=team`,
        `GET /api/employee-desk/${EMPLOYEE_ID}/memories`,
      ],
    );
  });

  await check('收藏 PUT/DELETE、申请创建/撤销 body 口径', async () => {
    const { deps, calls } = harness();
    await setEmployeeFavorite(EMPLOYEE_ID, true, deps);
    await setEmployeeFavorite(EMPLOYEE_ID, false, deps);
    await createAccessRequest(EMPLOYEE_ID, ' 需要用 ', deps);
    await createAccessRequest(EMPLOYEE_ID, undefined, deps);
    await cancelAccessRequest(REQUEST_ID, undefined, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `PUT /api/employee-desk/${EMPLOYEE_ID}/favorite`,
        `DELETE /api/employee-desk/${EMPLOYEE_ID}/favorite`,
        `POST /api/employee-desk/${EMPLOYEE_ID}/access-requests`,
        `POST /api/employee-desk/${EMPLOYEE_ID}/access-requests`,
        `POST /api/employee-desk/access-requests/${REQUEST_ID}/cancel`,
      ],
    );
    assert.deepEqual(calls[2].body, { reason: '需要用' });
    assert.deepEqual(calls[3].body, {});
    assert.deepEqual(calls[4].body, {});
  });

  await check('会话详情/消息/取消/steer 路径与 body', async () => {
    const { deps, calls } = harness();
    await getEmployeeSessionDetail(SESSION_ID, deps);
    await sendEmployeeSessionMessage(SESSION_ID, ' 继续 ', undefined, deps);
    await sendEmployeeSessionMessage(SESSION_ID, '改方向', 'steer', deps);
    await cancelEmployeeSession(SESSION_ID, deps);
    await steerEmployeeSession(SESSION_ID, '先停一下', deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `GET /api/agent/sessions/${SESSION_ID}`,
        `POST /api/agent/sessions/${SESSION_ID}/messages`,
        `POST /api/agent/sessions/${SESSION_ID}/messages`,
        `POST /api/agent/sessions/${SESSION_ID}/cancel`,
        `POST /api/agent/sessions/${SESSION_ID}/steer`,
      ],
    );
    assert.deepEqual(calls[1].body, { content: '继续' });
    assert.deepEqual(calls[2].body, { content: '改方向', mode: 'steer' });
  });

  await check('R81-V1 read-cursor：GET 路径与 POST seq body（非负整数校验）', async () => {
    const { deps, calls } = harness();
    await getEmployeeReadCursor(SESSION_ID, deps);
    await ackEmployeeReadCursor(SESSION_ID, 12, deps);
    await ackEmployeeReadCursor(SESSION_ID, 0, deps);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.path}`),
      [
        `GET /api/agent/sessions/${SESSION_ID}/read-cursor`,
        `POST /api/agent/sessions/${SESSION_ID}/read-cursor`,
        `POST /api/agent/sessions/${SESSION_ID}/read-cursor`,
      ],
    );
    assert.deepEqual(calls[1].body, { seq: 12 });
    assert.deepEqual(calls[2].body, { seq: 0 }, '0 是合法 seq（尚未读）');
  });

  await check('审批 grant scope / deny reason / phrase body 口径', async () => {
    const { deps, calls } = harness();
    await decideEmployeeApproval(
      { sessionId: SESSION_ID, key: 'tool:send_email', decision: 'grant', scope: 'once' },
      deps,
    );
    await decideEmployeeApproval(
      { sessionId: SESSION_ID, key: 'tool:send_email', decision: 'grant' },
      deps,
    );
    await decideEmployeeApproval(
      { sessionId: SESSION_ID, key: 'a/b', decision: 'deny', reason: ' 不行 ' },
      deps,
    );
    await decideEmployeeApprovalByPhrase(SESSION_ID, 'tool:send_email', 'allow once', deps);
    assert.equal(calls[0].path, `/api/agent/sessions/${SESSION_ID}/approvals/tool%3Asend_email/grant`);
    assert.deepEqual(calls[0].body, { scope: 'once' });
    assert.deepEqual(calls[1].body, {}, '缺省 scope 不传，由后端默认');
    assert.equal(calls[2].path, `/api/agent/sessions/${SESSION_ID}/approvals/a%2Fb/deny`);
    assert.deepEqual(calls[2].body, { reason: '不行' });
    assert.equal(calls[3].path, `/api/agent/sessions/${SESSION_ID}/approvals/tool%3Asend_email/phrase`);
    assert.deepEqual(calls[3].body, { phrase: 'allow once' });
  });

  await check('非法入参零请求：坏 UUID / 超限文本 / 非法枚举', async () => {
    const { deps, calls } = harness();
    const results = [
      await listEmployeeSessions('../etc', {}, deps),
      await setEmployeeFavorite(EMPLOYEE_ID, 'yes' as never, deps),
      await listEmployeeDirectory({ q: 'x'.repeat(101) }, deps),
      await createAccessRequest(EMPLOYEE_ID, 'x'.repeat(501), deps),
      await cancelAccessRequest(REQUEST_ID, 'x'.repeat(201), deps),
      await sendEmployeeSessionMessage(SESSION_ID, '   ', undefined, deps),
      await sendEmployeeSessionMessage(SESSION_ID, 'x'.repeat(4_001), undefined, deps),
      await sendEmployeeSessionMessage(SESSION_ID, 'hi', 'bogus' as never, deps),
      await steerEmployeeSession(SESSION_ID, '', deps),
      await decideEmployeeApproval(
        { sessionId: SESSION_ID, key: 'k', decision: 'maybe' as never },
        deps,
      ),
      await decideEmployeeApproval(
        { sessionId: SESSION_ID, key: 'k', decision: 'grant', scope: 'forever' as never },
        deps,
      ),
      await decideEmployeeApprovalByPhrase(SESSION_ID, 'k', 'x'.repeat(65), deps),
      await getEmployeeSessionDetail('not-a-uuid!', deps),
      await getEmployeeReadCursor('not-a-uuid!', deps),
      await ackEmployeeReadCursor('not-a-uuid!', 1, deps),
      await ackEmployeeReadCursor(SESSION_ID, -1, deps),
      await ackEmployeeReadCursor(SESSION_ID, 1.5, deps),
      await ackEmployeeReadCursor(SESSION_ID, Number.NaN, deps),
      await listSessionArtifacts('../etc', {}, deps),
      await listEmployeeMemories(EMPLOYEE_ID, { scope: 'bogus' }, deps),
      await listEmployeeMemories('not-a-uuid!', {}, deps),
    ];
    assert.ok(results.every((r) => !r.ok), '全部应 badParam');
    assert.equal(calls.length, 0, '非法入参不得发出任何请求');
  });

  await check('服务端错误原样透传，不伪造空列表、不重试', async () => {
    const { deps, calls } = harness({ ok: false, error: '无权访问该员工' });
    const result = await listMyEmployees({}, deps);
    assert.deepEqual(result, { ok: false, error: '无权访问该员工' });
    assert.equal(calls.length, 1);
  });

  await check('request 抛异常 → 错误包络，不向上抛', async () => {
    const deps: EmployeeDeskDeps = {
      request: async () => {
        throw new Error('network down');
      },
    };
    const result = await getEmployeeSessionDetail(SESSION_ID, deps);
    assert.deepEqual(result, { ok: false, error: 'network down' });
  });

  console.log(`employee-desk selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
