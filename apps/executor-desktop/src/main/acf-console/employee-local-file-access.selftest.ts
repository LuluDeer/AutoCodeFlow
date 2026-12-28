/**
 * employee-local-file-access.selftest.ts — C5 原生员工模块本地文件问答（纯逻辑）自检。
 *
 * 无 electron / 无真网 / 无 DOM：真接线（dialog/powerMonitor/BrowserWindow）不在本
 * 文件覆盖范围，这里钉住可裸 Node 驱动的判据：
 *   ① 字面量 channel 与常量；
 *   ② 入参形状（UUID / 1..4000 / trim / 非字符串）；
 *   ③ 票据响应解析（UUID、ISO、已过期、超出上界一律拒绝）；
 *   ④ isCurrent 事实判据（逐字段单点失效，全部 fail-closed）；
 *   ⑤ 结果归一（只认 6 个状态，空 answer / 未知状态不冒充成功）；
 *   ⑥ 编排顺序（守卫 → 票据 → 校验 → run），守卫不过不发票据请求；
 *   ⑦ 真接线源码护栏（独立 handler 实例、原生 dialog、不写日志/不碰路径）。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-local-file-access.selftest.js
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  EMPLOYEE_LOCAL_FILE_ASK_CHANNEL,
  EMPLOYEE_LOCAL_FILE_ERRORS,
  EMPLOYEE_LOCAL_FILE_QUESTION_MAX,
  EMPLOYEE_LOCAL_FILE_SESSIONS_PATH,
  EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS,
  evaluateEmployeeFileAccessCurrent,
  isEmployeeLocalFileUuid,
  normalizeEmployeeFileAccessResult,
  parseEmployeeLocalFileAskInput,
  parseEmployeeLocalFileTicket,
  runEmployeeLocalFileAsk,
  type EmployeeFileAccessCurrentFacts,
  type EmployeeLocalFileTicketOutcome,
} from './employee-local-file-access-pure';
import type { EmployeeFileAccessRequest, EmployeeFileAccessResult } from '../workbench-local-file-access';

const PKG_ROOT = resolve(__dirname, '..', '..');
const SESSION_ID = 'bc310d07-0953-4d12-8abe-46366820d81b';
const REQUEST_ID = '3be212e8-7a29-4b68-9478-a29d8125195d';
const NOW = Date.UTC(2026, 11, 25, 9, 0, 0);

let cases = 0;

function ok(name: string) {
  cases += 1;
  console.log(`ok - ${name}`);
}

function currentFacts(overrides: Partial<EmployeeFileAccessCurrentFacts> = {}): EmployeeFileAccessCurrentFacts {
  return {
    sameWindow: true,
    sameMainFrame: true,
    documentUrl: 'file:///Applications/acf/out/renderer/index.html#/acf',
    expectedDocumentUrl: 'file:///Applications/acf/out/renderer/index.html#/acf',
    baseUrlStillConfigured: true,
    sameContext: true,
    sessionExpiresAt: NOW + 30 * 60_000,
    ticketExpiresAt: NOW + 5 * 60_000,
    now: NOW,
    sameManager: true,
    nodeState: 'online',
    nodeStatusNodeId: 'adb27c51-2c77-4e09-a759-8fcc88dabb99',
    bindingNodeId: 'adb27c51-2c77-4e09-a759-8fcc88dabb99',
    bindingUserId: '42',
    expectedUserId: '42',
    bindingMachineTokenEnc: 'enc:ss:fixture-handle',
    expectedMachineTokenEnc: 'enc:ss:fixture-handle',
    ...overrides,
  };
}

function verifiedTicket() {
  const parsed = parseEmployeeLocalFileTicket(
    { requestId: REQUEST_ID, expiresAt: new Date(NOW + 60_000).toISOString() },
    NOW,
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('fixture ticket must parse');
  return parsed.ticket;
}

async function run() {
  // ① 常量与字面量 channel（渲染层/主进程/桥三处必须同名）
  assert.equal(EMPLOYEE_LOCAL_FILE_ASK_CHANNEL, 'acfConsole:employeeLocalFileAsk');
  assert.equal(EMPLOYEE_LOCAL_FILE_SESSIONS_PATH, '/api/employee-desk/local-file-access/sessions');
  assert.equal(EMPLOYEE_LOCAL_FILE_QUESTION_MAX, 4_000);
  assert.equal(EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS, 10 * 60_000);
  const pureSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-file-access-pure.ts'),
    'utf8',
  );
  assert.ok(pureSource.includes(`'${EMPLOYEE_LOCAL_FILE_ASK_CHANNEL}'`), 'channel 必须是字面量');
  assert.ok(!/from ['"]electron['"]/.test(pureSource), '纯模块不得 import electron');
  assert.ok(!pureSource.includes('console.'), '纯模块不得静默打印');
  assert.ok(!pureSource.includes('readFile'), '纯模块不得读文件');
  ok('常量和字面量 channel 与纯模块无 electron 依赖');

  // ② 入参形状
  assert.equal(isEmployeeLocalFileUuid(SESSION_ID), true);
  assert.equal(isEmployeeLocalFileUuid('not-a-uuid'), false);
  assert.equal(isEmployeeLocalFileUuid('bc310d07-0953-4d12-8abe-46366820d81'), false);
  assert.equal(isEmployeeLocalFileUuid(42), false);

  const parsedOk = parseEmployeeLocalFileAskInput({
    sessionId: `  ${SESSION_ID}  `,
    question: '  这份日报讲了什么？  ',
  });
  assert.deepEqual(parsedOk, { ok: true, value: { sessionId: SESSION_ID, question: '这份日报讲了什么？' } });
  for (const bad of [
    null,
    undefined,
    'junk',
    [],
    [SESSION_ID, 'q'],
    {},
    { sessionId: SESSION_ID },
    { question: 'q' },
    { sessionId: '../etc/passwd', question: 'q' },
    { sessionId: 7, question: 'q' },
    { sessionId: SESSION_ID, question: '' },
    { sessionId: SESSION_ID, question: '   ' },
    { sessionId: SESSION_ID, question: 7 },
    { sessionId: SESSION_ID, question: 'x'.repeat(EMPLOYEE_LOCAL_FILE_QUESTION_MAX + 1) },
  ]) {
    const parsed = parseEmployeeLocalFileAskInput(bad);
    assert.equal(parsed.ok, false, `非法入参必须拒绝：${JSON.stringify(bad)}`);
    assert.equal(parsed.ok ? '' : parsed.error, EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput);
  }
  const boundary = parseEmployeeLocalFileAskInput({
    sessionId: SESSION_ID,
    question: 'x'.repeat(EMPLOYEE_LOCAL_FILE_QUESTION_MAX),
  });
  assert.equal(boundary.ok, true, '4000 字边界应放行');
  ok('入参：UUID 形状、trim、1..4000 边界与非法形状一律拒绝');

  // ③ 票据响应解析
  const good = parseEmployeeLocalFileTicket(
    { requestId: REQUEST_ID, expiresAt: new Date(NOW + 60_000).toISOString() },
    NOW,
  );
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.ticket.requestId, REQUEST_ID);
    assert.equal(good.ticket.expiresAt, NOW + 60_000);
    assert.equal(good.ticket.expiresAtIso, new Date(NOW + 60_000).toISOString());
  }
  const badTickets: Array<[unknown, string]> = [
    [null, '非对象'],
    [{}, '空对象'],
    [{ requestId: REQUEST_ID }, '缺 expiresAt'],
    [{ expiresAt: new Date(NOW + 60_000).toISOString() }, '缺 requestId'],
    [{ requestId: 'request-1', expiresAt: new Date(NOW + 60_000).toISOString() }, 'requestId 非 UUID'],
    [{ requestId: REQUEST_ID, expiresAt: 1735110000000 }, 'expiresAt 非 ISO 字符串'],
    [{ requestId: REQUEST_ID, expiresAt: 'not-a-date' }, 'expiresAt 不可解析'],
    [{ requestId: REQUEST_ID, expiresAt: new Date(NOW - 1_000).toISOString() }, '已过期'],
    [{ requestId: REQUEST_ID, expiresAt: new Date(NOW).toISOString() }, '刚好到期（不宽限）'],
    [
      { requestId: REQUEST_ID, expiresAt: new Date(NOW + EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS + 1).toISOString() },
      '超出客户端上界',
    ],
  ];
  for (const [data, why] of badTickets) {
    const parsed = parseEmployeeLocalFileTicket(data, NOW);
    assert.equal(parsed.ok, false, `非法票据必须拒绝：${why}`);
    assert.equal(parsed.ok ? '' : parsed.error, EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape);
  }
  const maxBoundary = parseEmployeeLocalFileTicket(
    { requestId: REQUEST_ID, expiresAt: new Date(NOW + EMPLOYEE_LOCAL_FILE_TICKET_MAX_MS).toISOString() },
    NOW,
  );
  assert.equal(maxBoundary.ok, true, '上界本身应放行');
  ok('票据：UUID/ISO/过期/上界，形状不合法不进入选文件');

  // ④ isCurrent 判据：全真为真，任一单点失效即失效
  assert.equal(evaluateEmployeeFileAccessCurrent(currentFacts()), true);
  const singleFailures: Array<Partial<EmployeeFileAccessCurrentFacts>> = [
    { sameWindow: false },
    { sameMainFrame: false },
    { documentUrl: null },
    { documentUrl: 'file:///Applications/acf/out/renderer/index.html#/settings' },
    { baseUrlStillConfigured: false },
    { sameContext: false },
    { sessionExpiresAt: NOW },
    { sessionExpiresAt: Number.NaN },
    { ticketExpiresAt: NOW - 1 },
    { sameManager: false },
    { nodeState: 'offline' },
    { nodeState: null },
    { nodeStatusNodeId: 'another-node' },
    { bindingNodeId: null },
    { bindingUserId: '7' },
    { bindingMachineTokenEnc: 'enc:ss:rotated' },
    { expectedMachineTokenEnc: '' },
  ];
  for (const overrides of singleFailures) {
    assert.equal(
      evaluateEmployeeFileAccessCurrent(currentFacts(overrides)),
      false,
      `单点失效必须 fail-closed：${JSON.stringify(overrides)}`,
    );
  }
  ok('isCurrent：窗口/帧/页面/地址/上下文/登录到期/票据/节点/归属/令牌句柄逐项 fail-closed');

  // ⑤ 结果归一
  assert.deepEqual(normalizeEmployeeFileAccessResult({ status: 'answered', answer: '  摘要  ' }), {
    status: 'answered',
    answer: '摘要',
  });
  for (const status of ['denied', 'cancelled', 'unavailable', 'failed', 'unsupported'] as const) {
    assert.deepEqual(normalizeEmployeeFileAccessResult({ status, extra: 'dropped' }), { status });
  }
  assert.deepEqual(normalizeEmployeeFileAccessResult({ status: 'answered', answer: '   ' }), { status: 'failed' });
  assert.deepEqual(normalizeEmployeeFileAccessResult({ status: 'answered' }), { status: 'failed' });
  assert.deepEqual(normalizeEmployeeFileAccessResult({ status: 'approved' }), { status: 'failed' });
  assert.deepEqual(normalizeEmployeeFileAccessResult(null), { status: 'failed' });
  assert.deepEqual(normalizeEmployeeFileAccessResult('answered'), { status: 'failed' });
  assert.equal(
    (normalizeEmployeeFileAccessResult({ status: 'answered', answer: 'a'.repeat(9_000) }) as {
      answer: string;
    }).answer.length,
    8_000,
    'answer 超出上限应截断而不是丢弃',
  );
  ok('结果归一：只认 6 个状态，空 answer / 未知状态收敛为 failed');

  // ⑥ 编排顺序与失败语义
  const calls: string[] = [];
  const makeRuntime = (overrides: {
    canOpen?: () => boolean;
    createTicket?: (sessionId: string) => Promise<EmployeeLocalFileTicketOutcome>;
    open?: (ticket: ReturnType<typeof verifiedTicket>) => EmployeeFileAccessRequest | null;
    handle?: (
      requestId: string,
      question: string,
      open: () => EmployeeFileAccessRequest | null,
    ) => Promise<EmployeeFileAccessResult>;
  } = {}) => {
    const ticket = verifiedTicket();
    return {
      canOpen: () => true,
      createTicket: async (sessionId: string) => {
        calls.push(`ticket:${sessionId}`);
        return { ok: true as const, data: { requestId: REQUEST_ID, expiresAt: ticket.expiresAtIso } };
      },
      open: (received: ReturnType<typeof verifiedTicket>) => {
        calls.push(`open:${received.requestId}:${received.expiresAt}`);
        return null;
      },
      handle: async (requestId: string, question: string) => {
        calls.push(`handle:${requestId}:${question}`);
        return { status: 'answered', answer: '模型回答' } as EmployeeFileAccessResult;
      },
      now: () => NOW,
      ...overrides,
    };
  };

  const happy = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: '  这份日报讲了什么？ ' },
    makeRuntime(),
  );
  assert.deepEqual(happy, { ok: true, data: { status: 'answered', answer: '模型回答' } });
  assert.deepEqual(calls, [
    `ticket:${SESSION_ID}`,
    `handle:${REQUEST_ID}:这份日报讲了什么？`,
  ]);
  calls.length = 0;

  // 守卫不过：不发票据请求、不进 run
  const guarded = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({ canOpen: () => false }),
  );
  assert.deepEqual(guarded, { ok: true, data: { status: 'unavailable' } });
  assert.deepEqual(calls, [], 'sender/窗口守卫不过不得触碰凭据');

  // 入参非法：连守卫都不进
  const invalid = await runEmployeeLocalFileAsk({ sessionId: '../x', question: 'q' }, makeRuntime());
  assert.deepEqual(invalid, { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.invalidInput });
  assert.deepEqual(calls, []);

  // 票据被拒（含「绑定不接受 console 会话」这一类）：显式 unavailable，不伪装成失败
  const rejectedTicket = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({
      createTicket: async () => ({
        ok: false,
        error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketRejected,
        unavailable: true,
      }),
    }),
  );
  assert.deepEqual(rejectedTicket, { ok: true, data: { status: 'unavailable' } });
  assert.deepEqual(calls, [], '票据被拒不得触碰选择器/凭据');

  // 非可用性问题仍走 error 包络（形状错误、调用方 bug）
  const failedTicket = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({ createTicket: async () => ({ ok: false, error: 'ticket transport failed' }) }),
  );
  assert.deepEqual(failedTicket, { ok: false, error: 'ticket transport failed' });

  // 票据形状异常：不进入原生选择
  const badTicket = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({ createTicket: async () => ({ ok: true, data: { requestId: 'nope' } }) }),
  );
  assert.deepEqual(badTicket, { ok: false, error: EMPLOYEE_LOCAL_FILE_ERRORS.ticketShape });
  assert.deepEqual(calls, []);

  // run 侧返回拒绝状态：原样透传（不美化）
  const denied = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({ handle: async () => ({ status: 'denied' }) }),
  );
  assert.deepEqual(denied, { ok: true, data: { status: 'denied' } });

  // run 抛异常：failed 而不是伪成功
  const thrown = await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({
      handle: async () => {
        throw new Error('boom');
      },
    }),
  );
  assert.deepEqual(thrown, { ok: true, data: { status: 'failed' } });

  // open 收到的票据时效被带进闭包（供 isCurrent 使用）
  const openCalls: Array<[number, number]> = [];
  await runEmployeeLocalFileAsk(
    { sessionId: SESSION_ID, question: 'q' },
    makeRuntime({
      open: (received) => {
        openCalls.push([received.expiresAt, NOW]);
        return null;
      },
      // run 只在 handler 内部按需 open（与真接线一致：bind 之前才 open）。
      handle: async (_requestId, _question, open) => {
        open();
        return { status: 'cancelled' };
      },
    }),
  );
  assert.deepEqual(openCalls, [[NOW + 60_000, NOW]]);
  ok('编排：守卫→票据→形状校验→run 的顺序与 fail-closed 文案');

  // ⑦ 真接线源码护栏（不能导入 electron，只能静态钉住关键接线）
  const wiringSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-file-access.ts'),
    'utf8',
  );
  assert.ok(wiringSource.includes('EMPLOYEE_LOCAL_FILE_ASK_CHANNEL'), '必须用纯模块导出的字面量 channel');
  assert.ok(
    wiringSource.includes('createEmployeeFileAccessHandler()'),
    '必须复用 workbench 的 handler 工厂（不复制协议）',
  );
  assert.ok(
    wiringSource.includes('const branch = createEmployeeFileAccessHandler()'),
    '必须是独立实例（与 workbench 单例隔离）',
  );
  assert.ok(wiringSource.includes('showOpenDialog'), '原生文件选择');
  assert.ok(wiringSource.includes('noResolveAliases'), '选择器必须禁用别名解析');
  assert.ok(wiringSource.includes('captureSelectedEmployeeFile'), '只捕获元数据，批准后才读正文');
  assert.ok(wiringSource.includes('showMessageBox'), '原生确认框');
  assert.ok(wiringSource.includes('powerMonitor'), '锁屏/休眠必须失效在途请求');
  assert.ok(wiringSource.includes('supportsSecureEmployeeFileReads'), '平台不支持安全只读时不得读取');
  assert.ok(wiringSource.includes('getActiveContext'), '登录上下文同一性校验');
  assert.ok(wiringSource.includes('getPersonalNodeManager'), '个人节点在线/绑定校验');
  assert.ok(wiringSource.includes('employeeFileAccessBaseUrl'), 'baseUrl 走同一口径');
  assert.ok(!wiringSource.includes('console.'), '接线不写日志（路径/正文/凭据不进日志面）');
  assert.ok(!wiringSource.includes('log.warn'), '接线不写日志（同上）');
  assert.ok(!/\bwriteFile\b/.test(wiringSource), '接线不得落盘任何内容');
  assert.ok(!wiringSource.includes('localStorage'), '原生侧不存储');
  ok('真接线：channel/独立 handler 实例/原生选择与确认/失效观察/无日志无落盘');

  console.log(`employee-local-file-access selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
