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
  EMPLOYEE_NOTIFICATION_SCOPE_MAX,
  EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE,
  approvalFeedItemsOf,
  buildEmployeeNotificationFeed,
  countsOf,
  employeeSessionIdsOf,
  fetchEmployeeNotificationFeed,
  notificationIsoOrNull,
  parseEmployeeNotificationFeedInput,
  proactiveFeedItemsOf,
  registerEmployeeNotificationFeedIpcHandlers,
  stalledConsumeFailureLabel,
  stalledFeedItemsOf,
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

/** 一张卡点单（对齐 AgentStalledApprovalItemDto）。 */
function stalledRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    approvalKey: 'apr-s1-abc',
    sessionId: 's-1',
    sessionTitle: '整理会议纪要',
    toolName: 'bash',
    reason: 'Approval policy changed; re-approval is required.',
    decidedAt: '2026-12-25T09:30:00.000Z',
    consumeFailure: 'policy_changed',
    ...overrides,
  };
}

/** `GET /api/employee-desk/:id/sessions` 的一页信封。 */
function sessionsReply(
  ids: readonly string[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    data: ids.map((id) => ({
      sessionId: id,
      title: `会话 ${id}`,
      status: 'completed',
      createdAt: '2026-12-25T08:00:00.000Z',
      lastActiveAt: '2026-12-25T09:00:00.000Z',
    })),
    total: ids.length,
    page: 1,
    pageSize: EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE,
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

  await check('卡点行：key 前缀 / 标题 / 工具 / consumeFailure 人话 / decidedAt', () => {
    const parsed = stalledFeedItemsOf({ items: [], stalled: [stalledRow()], stalledTotal: 1 });
    assert.equal(parsed.items.length, 1);
    const item = parsed.items[0];
    assert.equal(item.source, 'stalled');
    assert.equal(item.key, 'stalled:apr-s1-abc', '与 approval:<key> 不撞');
    assert.equal(item.sessionId, 's-1');
    assert.equal(item.employeeId, null, '卡点 DTO 无 employeeId，不猜归属');
    assert.equal(item.title, '整理会议纪要');
    assert.equal(item.label, 'bash');
    assert.equal(item.detail, '审批策略已变更，需重新审批');
    assert.equal(item.createdAt, '2026-12-25T09:30:00.000Z', '时间取 decidedAt（批准时刻）');
    assert.equal(parsed.total, 1);

    assert.deepEqual(
      stalledFeedItemsOf({
        stalled: [
          stalledRow({ consumeFailure: 'not_granted', decidedAt: null }),
          stalledRow({ approvalKey: 'apr-x', consumeFailure: 'missing' }),
          stalledRow({ approvalKey: 'apr-unknown', consumeFailure: 'weird_code' }),
          stalledRow({ approvalKey: '' }),
          'not-a-record',
        ],
      }).items.map((entry) => [entry.key, entry.detail]),
      [
        ['stalled:apr-s1-abc', '审批已失效（不再处于可生效状态）'],
        ['stalled:apr-x', '审批记录已不存在（可能已过期或被清理）'],
        ['stalled:apr-unknown', 'weird_code'],
      ],
    );
    assert.equal(
      stalledFeedItemsOf({ stalled: [stalledRow({ decidedAt: null })] }).items[0].createdAt,
      null,
      '无 decidedAt ⇒ null（不伪造时间）',
    );
  });

  await check('卡点行：缺席/畸形不当错误；stalledTotal 缺失/null 不当 0', () => {
    assert.deepEqual(stalledFeedItemsOf(null), { items: [], total: null }); // mutation-residue-ok: 夹具里的 total/stalledTotal 字面量是「缺失即未知」的显式期望值，由被测函数推导，非钉死常量
    assert.deepEqual(stalledFeedItemsOf({}), { items: [], total: null }, '缺 stalled 字段 ⇒ 空行 + 计数未知'); // mutation-residue-ok: 夹具里的 total/stalledTotal 字面量是「缺失即未知」的显式期望值，由被测函数推导，非钉死常量
    assert.deepEqual(
      stalledFeedItemsOf({ stalled: 'nope', stalledTotal: 2 }),
      { items: [], total: 2 },
      'stalled 非数组 ⇒ 空行（不是整包错误），计数仍可读',
    );
    assert.equal(
      stalledFeedItemsOf({ stalled: [], stalledTotal: null }).total,
      null,
      'stalledTotal null ⇒ 未知（不是 0）',
    );
    assert.equal(stalledFeedItemsOf({ stalled: [] }).total, null, 'stalledTotal 缺失 ⇒ 未知');
    assert.equal(
      stalledFeedItemsOf({ stalled: [], stalledTotal: -1 }).total,
      null,
      '负数坏值 ⇒ 未知',
    );
    assert.deepEqual(stalledFeedItemsOf({ stalled: [] }).items, [], '空数组 ⇒ 没行（不合成）');

    assert.equal(stalledConsumeFailureLabel('policy_changed'), '审批策略已变更，需重新审批');
    assert.equal(stalledConsumeFailureLabel('not_granted'), '审批已失效（不再处于可生效状态）');
    assert.equal(stalledConsumeFailureLabel('missing'), '审批记录已不存在（可能已过期或被清理）');
    assert.equal(stalledConsumeFailureLabel('unknown_code'), 'unknown_code', '未知码保守显示原文');
    assert.equal(stalledConsumeFailureLabel(null), '审批已通过但尚未生效');
  });

  await check('会话集合解析：信封 data / sessionId 兼容 id / 坏形状 null / total 未知', () => {
    const parsed = employeeSessionIdsOf({
      data: [
        { sessionId: 's-1' },
        { sessionId: 's-1' },
        { id: 's-2' },
        { sessionId: '' },
        'not-a-record',
      ],
      total: 2,
    });
    assert.deepEqual(parsed, { ids: ['s-1', 's-2'], total: 2 });
    assert.deepEqual(employeeSessionIdsOf({ data: [], total: 0 }), { ids: [], total: 0 });
    assert.deepEqual(employeeSessionIdsOf({ data: [] }), { ids: [], total: null }); // mutation-residue-ok: 夹具里的 total/stalledTotal 字面量是「缺失即未知」的显式期望值，由被测函数推导，非钉死常量
    assert.equal(employeeSessionIdsOf({ data: 'nope' }), null, 'data 非数组 ⇒ 归属不可知');
    assert.equal(employeeSessionIdsOf(null), null);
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
      employeeSessionIds: null,
      fetchedAt,
    });
    assert.deepEqual(data.items, []);
    assert.deepEqual(data.sources, {
      approvals: 'degraded',
      proactive: 'degraded',
      counts: 'degraded',
    });
    assert.equal(data.counts, null);
    assert.equal(data.stalledTotal, null, '卡点计数未知（不是 0）');
    assert.equal(data.scope, 'employee');
    assert.equal(data.employeeScope, 'degraded', '会话集合缺失 ⇒ 归属不可知');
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
    assert.equal(skipped.scope, 'global', '未给员工 ⇒ 不做归属收口');
    assert.equal(skipped.employeeScope, 'skipped');

    const ok = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow()] },
      countsRaw: { pendingApprovals: 1 },
      proactiveRaw: { data: [reportRow()] },
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.equal(ok.sources.proactive, 'ok');
    assert.equal(ok.employeeScope, 'ok');
    assert.equal(ok.items.length, 2);
    assert.deepEqual(ok.items.map((item) => item.source).sort(), ['approval', 'proactive']);
  });

  await check('单路失败不牵连其它路：审批挂、计数与汇报仍 ok', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: null,
      countsRaw: { pendingApprovals: 2, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      proactiveRaw: { data: [reportRow()] },
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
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
      approvalsRaw: { items: [approvalRow()], stalled: [stalledRow({ approvalKey: 'apr-stalled' })], degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      countsRaw: { pendingApprovals: 5, degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      proactiveRaw: { data: [reportRow()], degraded: true }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.equal(data.sources.approvals, 'degraded');
    assert.equal(data.sources.counts, 'degraded');
    assert.equal(data.sources.proactive, 'degraded');
    assert.equal(data.items.length, 3, '行本身是真数据，抹掉等于丢事实（含待生效行）');
    assert.equal(data.counts?.pendingApprovals, 5);
  });

  await check('跨源同 key 再兜底去重（不会双显）', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow(), approvalRow()] },
      countsRaw: null,
      proactiveRaw: { data: [] },
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.equal(data.items.length, 1);
  });

  await check('卡点行合并：source/key/原因/时间 + stalledTotal（未知不冒充 0）', () => {
    const unknownTotal = buildEmployeeNotificationFeed({
      approvalsRaw: {
        items: [approvalRow()],
        stalled: [stalledRow({ approvalKey: 'apr-stalled' })],
      },
      countsRaw: { pendingApprovals: 2 },
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.deepEqual(
      unknownTotal.items.map((item) => item.source).sort(),
      ['approval', 'stalled'],
    );
    assert.equal(unknownTotal.scope, 'employee');
    assert.equal(unknownTotal.stalledTotal, null, 'stalledTotal 缺失 ⇒ 未知（不是 0）');
    assert.equal(unknownTotal.counts?.pendingApprovals, 2, 'counts 仍是全平台计数');
    const stalledItem = unknownTotal.items.find((item) => item.source === 'stalled');
    assert.ok(stalledItem);
    assert.equal(stalledItem.key, 'stalled:apr-stalled');
    assert.equal(stalledItem.title, '整理会议纪要');
    assert.equal(stalledItem.detail, '审批策略已变更，需重新审批');
    assert.equal(stalledItem.createdAt, '2026-12-25T09:30:00.000Z');

    const knownTotal = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [], stalled: [stalledRow()], stalledTotal: 3 },
      countsRaw: null,
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.equal(knownTotal.stalledTotal, 3);
    assert.equal(knownTotal.items.length, 1);
  });

  await check('同一 approvalKey 同时在 items 与 stalled ⇒ 以待审批为准（不双显）', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: {
        items: [approvalRow()],
        stalled: [stalledRow(), stalledRow({ approvalKey: 'apr-other' })],
        stalledTotal: 2,
      },
      countsRaw: null,
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-1'],
      fetchedAt,
    });
    assert.deepEqual(
      data.items.map((item) => item.key),
      ['approval:apr-s1-abc', 'stalled:apr-other'],
      '同一张单不同时显示「待审批」与「待生效」',
    );
    assert.equal(data.stalledTotal, 2, '计数仍是后端事实（2 条卡点）');
  });

  await check('员工 A 视图不出现员工 B 的审批/卡点；未给员工则不过滤', () => {
    const approvalsRaw = {
      items: [
        approvalRow({ approvalKey: 'apr-a', sessionId: 's-a' }),
        approvalRow({ approvalKey: 'apr-b', sessionId: 's-b' }),
        approvalRow({ approvalKey: 'apr-null', sessionId: null }),
      ],
      stalled: [
        stalledRow({ approvalKey: 'st-a', sessionId: 's-a' }),
        stalledRow({ approvalKey: 'st-b', sessionId: 's-b' }),
      ],
      stalledTotal: 2,
    };
    const employeeA = buildEmployeeNotificationFeed({
      approvalsRaw,
      countsRaw: { pendingApprovals: 3 },
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: ['s-a'],
      fetchedAt,
    });
    assert.deepEqual(
      employeeA.items.map((item) => item.key),
      ['approval:apr-a', 'stalled:st-a'],
      '只留 A 会话的审批/卡点；缺 sessionId 的行也无法证明归属 ⇒ 丢弃',
    );
    assert.equal(employeeA.scope, 'employee');
    assert.equal(employeeA.sources.approvals, 'ok');
    assert.equal(employeeA.counts?.pendingApprovals, 3, 'counts 保持全平台口径（由渲染层标注）');

    const global = buildEmployeeNotificationFeed({
      approvalsRaw,
      countsRaw: { pendingApprovals: 3 },
      proactiveRaw: null,
      employeeId: null,
      fetchedAt,
    });
    assert.equal(global.scope, 'global');
    assert.equal(global.employeeScope, 'skipped');
    assert.equal(global.items.length, 5, '未给员工 ⇒ 历史口径，不过滤');
  });

  await check('会话集合取不到 ⇒ approvals degraded 且一条审批/卡点行都不露', () => {
    for (const employeeSessionIds of [null, undefined]) {
      const data = buildEmployeeNotificationFeed({
        approvalsRaw: {
          items: [approvalRow(), approvalRow({ approvalKey: 'apr-b', sessionId: 's-b' })],
          stalled: [stalledRow()],
          stalledTotal: 1,
        },
        countsRaw: { pendingApprovals: 2 },
        proactiveRaw: { data: [reportRow()] },
        employeeId: EMPLOYEE_ID,
        employeeSessionIds,
        fetchedAt,
      });
      assert.equal(data.sources.approvals, 'degraded', '归属不可知 ⇒ 源降级（不当作没有审批）');
      assert.equal(data.employeeScope, 'degraded');
      assert.deepEqual(
        data.items.map((item) => item.source),
        ['proactive'],
        '不展示任何审批/卡点行（可能属于别的员工）',
      );
      assert.equal(data.stalledTotal, 1, '全平台卡点计数仍可读');
      assert.equal(data.counts?.pendingApprovals, 2, '全平台计数仍可读，不被当成 0');
      assert.equal(data.sources.proactive, 'ok', '汇报源不受归属收口影响');
    }
  });

  await check('空会话集合是合法事实：审批/卡点行为空但源仍 ok', () => {
    const data = buildEmployeeNotificationFeed({
      approvalsRaw: { items: [approvalRow()], stalled: [stalledRow()], stalledTotal: 1 },
      countsRaw: { pendingApprovals: 1 },
      proactiveRaw: null,
      employeeId: EMPLOYEE_ID,
      employeeSessionIds: [],
      fetchedAt,
    });
    assert.deepEqual(data.items, []);
    assert.equal(data.sources.approvals, 'ok', '0 条会话 ≠ 读不到');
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
            [`/api/employee-desk/${EMPLOYEE_ID}/sessions`]: {
              ok: true,
              data: sessionsReply(['s-1']),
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
      `/api/employee-desk/${EMPLOYEE_ID}/sessions?page=1&pageSize=${EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE}`,
    ]);
    assert.deepEqual(proactiveCalls, [EMPLOYEE_ID]);
    assert.equal(data.items.length, 2);
    assert.equal(data.sources.approvals, 'ok');
    assert.equal(data.sources.counts, 'ok');
    assert.equal(data.sources.proactive, 'ok');
    assert.equal(data.scope, 'employee');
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
    assert.equal(data.scope, 'global');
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
    assert.equal(data.scope, 'employee');
  });

  await check('归属收口：员工 A 拉取只留 A 会话的审批/卡点（B 的行不出现）', async () => {
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest({
          '/api/agent/approvals/pending': {
            ok: true,
            data: {
              items: [
                approvalRow({ approvalKey: 'apr-a', sessionId: 's-a' }),
                approvalRow({ approvalKey: 'apr-b', sessionId: 's-b' }),
              ],
              stalled: [stalledRow({ approvalKey: 'st-a', sessionId: 's-a' })],
              stalledTotal: 1,
              degraded: false, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
            },
          },
          '/api/agent/inbox/counts': {
            ok: true,
            data: { pendingApprovals: 2, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
          },
          [`/api/employee-desk/${EMPLOYEE_ID}/sessions`]: {
            ok: true,
            data: sessionsReply(['s-a']),
          },
        }),
        loadProactiveReports: async () => ({ ok: true, data: { data: [reportRow()] } }),
        now: () => FIXED_NOW,
      },
    );
    assert.deepEqual(
      data.items.map((item) => item.key).sort(),
      ['approval:apr-a', 'proactive:r-1', 'stalled:st-a'],
      'B 会话的审批/卡点不得出现在 A 的员工视图里',
    );
    assert.equal(data.scope, 'employee');
    assert.equal(data.sources.approvals, 'ok');
    assert.equal(data.sources.proactive, 'ok');
    assert.equal(data.counts?.pendingApprovals, 2, 'counts 仍是全平台数字（渲染层标注全平台）');
    assert.equal(data.stalledTotal, 1);
  });

  await check('会话集合请求失败 ⇒ 审批源 degraded、隐藏审批/卡点行（不当作没有）', async () => {
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest({
          '/api/agent/approvals/pending': {
            ok: true,
            data: {
              items: [approvalRow({ approvalKey: 'apr-a', sessionId: 's-a' })],
              stalled: [stalledRow()],
              stalledTotal: 2,
            },
          },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 5 } },
          // 会话集合读面 500 ⇒ 归属不可知
          [`/api/employee-desk/${EMPLOYEE_ID}/sessions`]: { ok: false, error: 'HTTP 500' },
        }),
        loadProactiveReports: async () => ({ ok: true, data: { data: [reportRow()] } }),
        now: () => FIXED_NOW,
      },
    );
    assert.equal(data.sources.approvals, 'degraded');
    assert.deepEqual(
      data.items.map((item) => item.source),
      ['proactive'],
      '归属不可知时一条审批/卡点行都不露',
    );
    assert.equal(data.counts?.pendingApprovals, 5, '计数仍可读（不是 0）');
    assert.equal(data.stalledTotal, 2, '卡点计数仍可读（不是 0）');
    assert.equal(data.sources.proactive, 'ok');
  });

  await check('会话集合多页：按 page/pageSize 取到第 2 页，仍按归属过滤', async () => {
    const firstPage = Array.from({ length: EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE }, (_, i) => `p1-${i}`);
    const secondPage = ['s-late'];
    const sessionCalls: Array<[number, number]> = [];
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest({
          '/api/agent/approvals/pending': {
            ok: true,
            data: {
              items: [
                approvalRow({ approvalKey: 'apr-late', sessionId: 's-late' }),
                approvalRow({ approvalKey: 'apr-out', sessionId: 's-out' }),
              ],
              stalledTotal: null,
            },
          },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 2 } },
        }),
        loadProactiveReports: async () => ({ ok: true, data: { data: [] } }),
        loadEmployeeSessions: async (_id, page, pageSize) => {
          sessionCalls.push([page, pageSize]);
          return page === 1
            ? { ok: true, data: sessionsReply(firstPage, { page: 1, total: 101 }) }
            : { ok: true, data: sessionsReply(secondPage, { page: 2, total: 101, pageSize }) };
        },
        now: () => FIXED_NOW,
      },
    );
    assert.deepEqual(sessionCalls, [
      [1, EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE],
      [2, EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE],
    ]);
    assert.deepEqual(
      data.items.map((item) => item.key),
      ['approval:apr-late'],
      '第 2 页的会话也在归属集合里；不在集合的 s-out 丢弃',
    );
    assert.equal(data.sources.approvals, 'ok');
    assert.equal(data.employeeScope, 'ok');
    assert.equal(data.stalledTotal, null);
  });

  await check('会话数超过上限（500）⇒ 归属不可知（降级 + 不露审批行）', async () => {
    const pageCalls: number[] = [];
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest({
          '/api/agent/approvals/pending': {
            ok: true,
            data: { items: [approvalRow()], stalled: [stalledRow()], stalledTotal: 1 },
          },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 1 } },
        }),
        loadProactiveReports: async () => ({ ok: true, data: { data: [] } }),
        loadEmployeeSessions: async (_id, page, pageSize) => {
          pageCalls.push(page);
          const ids = Array.from({ length: pageSize }, (_, i) => `p${page}-${i}`);
          return { ok: true, data: sessionsReply(ids, { page, total: 900, pageSize }) };
        },
        now: () => FIXED_NOW,
      },
    );
    assert.equal(
      pageCalls.length,
      EMPLOYEE_NOTIFICATION_SCOPE_MAX / EMPLOYEE_NOTIFICATION_SCOPE_PAGE_SIZE,
      '最多只取 5 页 / 500 条',
    );
    assert.equal(data.sources.approvals, 'degraded', '取不全 ⇒ 归属不可知（不拿部分冒充全量）');
    assert.equal(data.employeeScope, 'degraded', 'UI 会明说 500 条上限并隐藏审批行');
    assert.deepEqual(data.items, []);
    assert.equal(data.counts?.pendingApprovals, 1, '计数仍是全平台事实');
  });

  await check('会话集合形状畸形 ⇒ 归属不可知（降级）', async () => {
    const data = await fetchEmployeeNotificationFeed(
      { employeeId: EMPLOYEE_ID },
      {
        request: makeRequest({
          '/api/agent/approvals/pending': { ok: true, data: { items: [approvalRow()] } },
          '/api/agent/inbox/counts': { ok: true, data: { pendingApprovals: 1 } },
          [`/api/employee-desk/${EMPLOYEE_ID}/sessions`]: { ok: true, data: { data: 'nope' } },
        }),
        loadProactiveReports: async () => ({ ok: true, data: { data: [] } }),
        now: () => FIXED_NOW,
      },
    );
    assert.equal(data.sources.approvals, 'degraded');
    assert.equal(data.employeeScope, 'degraded');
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
          [`/api/employee-desk/${EMPLOYEE_ID}/sessions`]: {
            ok: true,
            data: sessionsReply(['s-1']),
          },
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
    assert.equal(ok.data?.sources.approvals, 'ok');
    assert.equal(ok.data?.sources.proactive, 'ok');

    const bad = (await handler({}, { employeeId: 'nope' })) as { ok: boolean; error?: string };
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'invalid employee id');
    assert.equal(calls.length, 3, '审批/计数/会话三路；非法入参不得发请求');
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
