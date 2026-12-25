/**
 * employee-notification-feed.selftest.ts — C6 通知中心 main 侧自检。
 *
 * 无 electron / 无真网：request / loadProactiveReports 注入假实现。
 * 断言：入参校验（非法零请求）、三源独立容错、ISO 时间归一、坏行丢弃、
 * DTO degraded（部分失败）保留真行、计数读不到 ⇒ null（不是 0）、
 * 整包恒 {ok:true,data}（一路降级不升级成整页失败）。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-notification-feed.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_NOTIFICATION_APPROVALS_LIMIT,
  EMPLOYEE_NOTIFICATION_FEED_CHANNEL,
  approvalFeedItemsOf,
  buildEmployeeNotificationFeed,
  countsOf,
  fetchEmployeeNotificationFeed,
  notificationIsoOrNull,
  parseEmployeeNotificationFeedInput,
  proactiveFeedItemsOf,
  registerEmployeeNotificationFeedIpcHandlers,
} from './employee-notification-feed';
import type { AcfResult } from './types';

const EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';
const FIXED_NOW = new Date('2026-12-25T12:00:00.000Z');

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

/** 一次审批单原始行（对齐 AgentPendingApprovalItemDto）。 */
function approvalRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    approvalKey: 'apr-s1-abc',
    sessionId: 's-1',
    sessionTitle: '整理会议纪要',
    toolName: 'bash',
    reason: '需要写文件权限',
    preview: 'echo hello',
    createdAt: '2026-12-25T09:00:00.000Z',
    ...overrides,
  };
}

/** 一次汇报原始行（对齐 employee-proactive reports DTO）。 */
function reportRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'r-1',
    signal: 'work_item_failed',
    reportClass: 'exception',
    subjectId: null,
    title: '任务失败',
    body: '执行失败',
    status: 'sent',
    suppressReason: null,
    createdAt: '2026-12-25T10:00:00.000Z',
    ...overrides,
  };
}

/** 固定路径的假请求通道：按 path 前缀回包。 */
function makeRequest(
  replies: Record<string, AcfResult<unknown>>,
  calls: string[] = [],
): (path: string) => Promise<AcfResult<unknown>> {
  return async (path: string) => {
    calls.push(path);
    for (const [prefix, reply] of Object.entries(replies)) {
      if (path.startsWith(prefix)) return reply;
    }
    return { ok: false, error: 'unexpected path' };
  };
}

async function pureChecks(): Promise<void> {
  await check('时间归一：ISO 归一化 / 坏值 ⇒ null（不伪造时间）', () => {
    assert.equal(
      notificationIsoOrNull('2026-12-25T09:00:00Z'),
      '2026-12-25T09:00:00.000Z',
    );
    assert.equal(
      notificationIsoOrNull('2026-12-25T09:00:00.500Z'),
      '2026-12-25T09:00:00.500Z',
    );
    assert.equal(notificationIsoOrNull(''), null);
    assert.equal(notificationIsoOrNull('   '), null);
    assert.equal(notificationIsoOrNull('not-a-date'), null);
    assert.equal(notificationIsoOrNull(null), null);
    assert.equal(notificationIsoOrNull(1700000000000), null, '只接受可解析字符串');
  });

  await check('入参：缺省 ⇒ 未给员工；非法形状 ⇒ error（不静默吞）', () => {
    assert.deepEqual(parseEmployeeNotificationFeedInput(undefined), { employeeId: null });
    assert.deepEqual(parseEmployeeNotificationFeedInput(null), { employeeId: null });
    assert.deepEqual(parseEmployeeNotificationFeedInput({}), { employeeId: null });
    assert.deepEqual(parseEmployeeNotificationFeedInput({ employeeId: '  ' }), {
      employeeId: null,
    });
    assert.deepEqual(parseEmployeeNotificationFeedInput({ employeeId: EMPLOYEE_ID }), {
      employeeId: EMPLOYEE_ID,
    });
    assert.deepEqual(
      parseEmployeeNotificationFeedInput({ employeeId: `  ${EMPLOYEE_ID}  ` }),
      { employeeId: EMPLOYEE_ID },
    );
    assert.deepEqual(parseEmployeeNotificationFeedInput({ employeeId: 'not-a-uuid' }), {
      error: 'invalid employee id',
    });
    assert.deepEqual(parseEmployeeNotificationFeedInput({ employeeId: '../etc' }), {
      error: 'invalid employee id',
    });
    assert.deepEqual(parseEmployeeNotificationFeedInput({ employeeId: 42 }), {
      error: 'invalid employee id',
    });
    assert.deepEqual(parseEmployeeNotificationFeedInput('raw-string'), {
      error: 'invalid notification feed payload',
    });
  });

  await check('审批行归一：key / 标题 / 工具名 / reason 优先 / ISO 时间', () => {
    const parsed = approvalFeedItemsOf({ items: [approvalRow()], total: 1, degraded: false }); // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    assert.ok(parsed);
    assert.equal(parsed.items.length, 1);
    const item = parsed.items[0];
    assert.equal(item.source, 'approval');
    assert.equal(item.key, 'approval:apr-s1-abc');
    assert.equal(item.sessionId, 's-1');
    assert.equal(item.employeeId, null, '审批 DTO 无 employeeId，不猜归属');
    assert.equal(item.title, '整理会议纪要');
    assert.equal(item.label, 'bash');
    assert.equal(item.detail, '需要写文件权限', 'reason 优先');
    assert.equal(item.createdAt, '2026-12-25T09:00:00.000Z');
    assert.equal(parsed.degraded, false);

    const previewOnly = approvalFeedItemsOf({
      items: [approvalRow({ reason: null, preview: 'ls -la' })],
    });
    assert.equal(previewOnly?.items[0].detail, 'ls -la', 'reason 缺失回落 preview');

    const noTitle = approvalFeedItemsOf({ items: [approvalRow({ sessionTitle: null })] });
    assert.equal(noTitle?.items[0].title, null, '无标题就是 null（不退回 uuid）');

    const keyAlias = approvalFeedItemsOf({ items: [approvalRow({ approvalKey: undefined, key: 'apr-x' })] });
    assert.equal(keyAlias?.items[0].key, 'approval:apr-x');
  });

  await check('审批行：坏行丢弃、同 key 去重、坏形状 ⇒ null', () => {
    const parsed = approvalFeedItemsOf({
      items: [
        approvalRow(),
        approvalRow(), // 同 approvalKey 重复
        approvalRow({ approvalKey: '', key: '' }), // 缺 key
        approvalRow({ approvalKey: 'apr-2', createdAt: 'bad-date' }),
        'not-a-record',
      ],
      degraded: true, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    });
    assert.ok(parsed);
    assert.deepEqual(
      parsed.items.map((item) => item.key),
      ['approval:apr-s1-abc', 'approval:apr-2'],
    );
    assert.equal(parsed.items[1].createdAt, null, '坏时间归 null（排最后）');
    assert.equal(parsed.degraded, true);

    assert.equal(approvalFeedItemsOf({ items: 'nope' }), null, 'items 非数组 ⇒ 整包不可信');
    assert.equal(approvalFeedItemsOf(null), null);
    assert.equal(approvalFeedItemsOf({}), null);
  });

  await check('汇报行归一：id / 员工归属 / 状态 / ISO 时间 / 坏行丢弃', () => {
    const parsed = proactiveFeedItemsOf(
      {
        data: [reportRow(), reportRow({ id: '' }), reportRow({ id: 'r-2', createdAt: 'bad' })],
        total: 3,
        page: 1,
        pageSize: 10,
      },
      EMPLOYEE_ID,
    );
    assert.ok(parsed);
    assert.deepEqual(
      parsed.items.map((item) => item.key),
      ['proactive:r-1', 'proactive:r-2'],
    );
    assert.equal(parsed.items[0].employeeId, EMPLOYEE_ID, '汇报行归属当前员工');
    assert.equal(parsed.items[0].sessionId, null, 'subjectId 不是会话 id，不透传');
    assert.equal(parsed.items[0].label, 'sent');
    assert.equal(parsed.items[0].createdAt, '2026-12-25T10:00:00.000Z');
    assert.equal(parsed.items[1].createdAt, null);
    assert.equal(parsed.degraded, false);

    assert.equal(proactiveFeedItemsOf({ data: 'nope' }, EMPLOYEE_ID), null);
    assert.equal(proactiveFeedItemsOf({}, EMPLOYEE_ID), null);
    assert.equal(proactiveFeedItemsOf(null, EMPLOYEE_ID), null);
  });

  await check('counts 归一：数 / null / 负数坏值 / degraded', () => {
    assert.deepEqual(countsOf({ pendingApprovals: 3, degraded: false }), { // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      pendingApprovals: 3,
      degraded: false, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    });
    assert.deepEqual(countsOf({ pendingApprovals: null, degraded: true }), { // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      pendingApprovals: null,
      degraded: true, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    });
    assert.deepEqual(countsOf({ pendingApprovals: -1 }), {
      pendingApprovals: null,
      degraded: false, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    });
    assert.equal(countsOf(null), null);
    assert.equal(countsOf('nope'), null);
  });
}

async function buildChecks(): Promise<void> {
  const fetchedAt = FIXED_NOW.toISOString();

  await check('三源全失败 ⇒ 各自 degraded；items 空、counts null（不把失败当 0）', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: null,
      countsRaw: null,
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      fetchedAt,
    });
    assert.deepEqual(data.items, []);
    assert.deepEqual(data.sources, {
      approvals: 'degraded',
      proactive: 'degraded',
      counts: 'degraded',
    });
    assert.equal(data.counts, null);
    assert.equal(data.fetchedAt, fetchedAt);
  });

  await check('给 employeeId 才聚合汇报；未给 ⇒ skipped（不是空/失败）', () => {
    const skipped = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [] },
      countsRaw: { pendingApprovals: 0 },
      proactiveRaw: null,
      employeeId: null,
      fetchedAt,
    });
    assert.equal(skipped.sources.proactive, 'skipped');
    assert.equal(skipped.sources.approvals, 'ok');
    assert.equal(skipped.sources.counts, 'ok');
    assert.equal(skipped.counts?.pendingApprovals, 0);

    const ok = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow()] },
      countsRaw: { pendingApprovals: 1 },
      proactiveRaw: { data: [reportRow()] },
      employeeId: EMPLOYEE_ID,
      fetchedAt,
    });
    assert.equal(ok.sources.proactive, 'ok');
    assert.equal(ok.items.length, 2);
    assert.deepEqual(ok.items.map((item) => item.source).sort(), ['approval', 'proactive']);
  });

  await check('单路失败不牵连其它路：审批挂、计数与汇报仍 ok', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: null,
      countsRaw: { pendingApprovals: 2, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      proactiveRaw: { data: [reportRow()] },
      employeeId: EMPLOYEE_ID,
      fetchedAt,
    });
    assert.equal(data.sources.approvals, 'degraded');
    assert.equal(data.sources.counts, 'ok');
    assert.equal(data.sources.proactive, 'ok');
    assert.equal(data.counts?.pendingApprovals, 2, '计数仍可用（真值不是 0）');
    assert.equal(data.items.length, 1);
  });

  await check('DTO degraded（部分子查询失败）⇒ 源标 degraded 但保留真行', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow()], degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      countsRaw: { pendingApprovals: 5, degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      proactiveRaw: { data: [reportRow()], degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      employeeId: EMPLOYEE_ID,
      fetchedAt,
    });
    assert.equal(data.sources.approvals, 'degraded');
    assert.equal(data.sources.counts, 'degraded');
    assert.equal(data.sources.proactive, 'degraded');
    assert.equal(data.items.length, 2, '行本身是真数据，抹掉等于丢事实');
    assert.equal(data.counts?.pendingApprovals, 5);
  });

  await check('跨源同 key 再兜底去重（不会双显）', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow(), approvalRow()] },
      countsRaw: null,
      proactiveRaw: { data: [] },
      employeeId: EMPLOYEE_ID,
      fetchedAt,
    });
    assert.equal(data.items.length, 1);
  });
}

async function fetchChecks(): Promise<void> {
  await check('真实拉取：两条固定路径 + limit=20 + 汇报 page/pageSize', async () => {
    const calls: string[] = [];
    const proactiveCalls: string[] = [];
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest(
          {
            '/api/agent/approvals/pending': {
              ok: true,
              data: { items: [approvalRow()], total: 1, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
            },
            '/api/agent/inbox/counts': {
              ok: true,
              data: { pendingApprovals: 1, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
            },
          },
          calls,
        ),
        loadProactiveReports: async (id: string) => {
          proactiveCalls.push(id);
          return { ok: true, data: { data: [reportRow()], total: 1 } };
        },
        now: () => FIXED_NOW,
      },
    );
    assert.deepEqual(calls.sort(), [
      `/api/agent/approvals/pending?limit=${EMPLOYEE_NOTIFICATION_APPROVALS_LIMIT}`,
      '/api/agent/inbox/counts',
    ]);
    assert.deepEqual(proactiveCalls, [EMPLOYEE_ID]);
    assert.equal(data.items.length, 2);
    assert.equal(data.sources.approvals, 'ok');
    assert.equal(data.sources.counts, 'ok');
    assert.equal(data.sources.proactive, 'ok');
    assert.equal(data.fetchedAt, FIXED_NOW.toISOString());
  });

  await check('未给 employeeId ⇒ 不调用汇报读面', async () => {
    const proactiveCalls: string[] = [];
    const data = await fetchEmployeeNotificationFeed(
      {},
      {
        request: makeRequest({
          '/api/agent/approvals/pending': { ok: true, data: { items: [] } },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 0 } },
        }),
        loadProactiveReports: async (id: string) => {
          proactiveCalls.push(id);
          return { ok: true, data: { data: [] } };
        },
        now: () => FIXED_NOW,
      },
    );
    assert.deepEqual(proactiveCalls, []);
    assert.equal(data.sources.proactive, 'skipped');
  });

  await check('请求抛异常 / 汇报读面抛异常 ⇒ 该源 degraded，不冒泡', async () => {
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: async () => {
          throw new Error('socket hang up');
        },
        loadProactiveReports: async () => {
          throw new Error('boom');
        },
        now: () => FIXED_NOW,
      },
    );
    assert.equal(data.sources.approvals, 'degraded');
    assert.equal(data.sources.counts, 'degraded');
    assert.equal(data.sources.proactive, 'degraded');
    assert.equal(data.counts, null);
    assert.deepEqual(data.items, []);
  });
}

async function registrationChecks(): Promise<void> {
  await check('注册：channel 字面量 + 合法入参透传 + 非法入参零请求', async () => {
    const { handlers, ipc } = fakeIpc();
    const calls: string[] = [];
    registerEmployeeNotificationFeedIpcHandlers(ipc, {
      request: makeRequest(
        {
          '/api/agent/approvals/pending': { ok: true, data: { items: [approvalRow()] } },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 1 } },
        },
        calls,
      ),
      loadProactiveReports: async () => ({ ok: true, data: { data: [reportRow()] } }),
      now: () => FIXED_NOW,
    });
    assert.equal(handlers.has(EMPLOYEE_NOTIFICATION_FEED_CHANNEL), true);
    assert.equal(EMPLOYEE_NOTIFICATION_FEED_CHANNEL, 'acfConsole:employeeNotificationFeed');
    const handler = handlers.get(EMPLOYEE_NOTIFICATION_FEED_CHANNEL)!;

    const ok = (await handler({}, { employeeId: EMPLOYEE_ID })) as {
      ok: boolean;
      data?: { items: unknown[]; sources: Record<string, string> };
    };
    assert.equal(ok.ok, true);
    assert.equal(ok.data?.items.length, 2);
    assert.equal(ok.data?.sources.proactive, 'ok');

    const bad = (await handler({}, { employeeId: 'nope' })) as { ok: boolean; error?: string };
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'invalid employee id');
    assert.equal(calls.length, 2, '非法入参不得发请求');
  });

  await check('注册：请求全挂仍是 {ok:true,data}（部分不可用由 sources 表达）', async () => {
    const { handlers, ipc } = fakeIpc();
    registerEmployeeNotificationFeedIpcHandlers(ipc, {
      request: async () => ({ ok: false, error: 'HTTP 500' }),
      now: () => FIXED_NOW,
    });
    const out = (await handlers.get(EMPLOYEE_NOTIFICATION_FEED_CHANNEL)!({}, {})) as {
      ok: boolean;
      data?: { items: unknown[]; counts: unknown; sources: Record<string, string> };
    };
    assert.equal(out.ok, true, '一路/多路降级不升级成整页失败');
    assert.deepEqual(out.data?.items, []);
    assert.equal(out.data?.counts, null);
    assert.equal(out.data?.sources.approvals, 'degraded');
    assert.equal(out.data?.sources.proactive, 'skipped');
    assert.equal(out.data?.sources.counts, 'degraded');
  });
}

async function main(): Promise<void> {
  console.log('employee-notification-feed selftest');
  await pureChecks();
  await buildChecks();
  await fetchChecks();
  await registrationChecks();
  console.log(`\nemployee-notification-feed.selftest: ${cases} cases passed`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
