/**
 * ALLOW: 三源聚合 / 已读水位 / 员工归属收口共用同一份磁盘与桥替身夹具，拆分需先抽共享夹具，属独立测试重构任务。
 * C6（Wave 26）通知中心渲染层 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/notification-center.selftest.mjs
 * 覆盖：
 *  ① 归一：kind 标签 / 汇报状态 / 审批副标题 / 待生效副标题（consumeFailure 人话）；
 *     坏行丢弃、坏信封 null、scope / stalledTotal 保守归一（未知不当 0）；
 *  ② 合并排序：同一 ISO 时钟倒序、缺失时间排最后、同 key 去重（保留有时间的）；
 *  ③ 计数摘要与降级展示：未知 ≠ 0、skipped 不算降级、摘要行只在「计数已知但列表
 *    读不到」时合成；员工视图的 counts / stalledTotal 标「全平台」，不冒充员工计数；
 *  ④ 已读水位：storage key 命名、JSON 解析、try/catch 内存兜底、按员工隔离、
 *    上限淘汰、markAllSeen / markSeen / unread / 未读计数；
 *  ⑤ IPC 包络三态：坏数据/错误给错误态，绝不用空列表冒充「没有通知」；
 *  ⑥ 组件护栏：active 门禁、切员工作废在途、未读点、全部已读只写本地、点条目
 *    跳转（含待生效行；无 sessionId / 无 onOpenSession 时不跳）、降级文案、空态、错误重试；
 *  ⑦ 静态：组件/纯函数不直连 channel，抽屉已挂载。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`notification-center selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'notification-center-view.ts'), {
  '../i18n': { formatLocaleDateTime: (value) => new Date(value).toISOString() },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** main 载荷一行（对齐 employee-notification-feed 的 item 形状）。 */
function row(overrides = {}) {
  return {
    source: 'approval',
    key: 'approval:apr-1',
    sessionId: 's-1',
    employeeId: null,
    title: '整理会议纪要',
    label: 'bash',
    detail: '需要写文件权限',
    createdAt: '2026-12-25T09:00:00.000Z',
    ...overrides,
  };
}

function feed(overrides = {}) {
  return {
    items: [row()],
    sources: { approvals: 'ok', proactive: 'ok', counts: 'ok' },
    counts: { pendingApprovals: 1, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    fetchedAt: '2026-12-25T12:00:00.000Z',
    ...overrides,
  };
}

test('kind / 状态 / 副标题文案：未知状态显示原始码，不假装已知', () => {
  assert.equal(view.notificationKindLabel('approval'), '待审批');
  assert.equal(view.notificationKindLabel('stalled'), '待生效');
  assert.equal(view.notificationKindLabel('proactive'), '汇报');
  assert.equal(view.notificationKindLabel('summary'), '摘要');
  assert.equal(view.notificationProactiveStatusLabel('sent'), '已送达');
  assert.equal(view.notificationProactiveStatusLabel('suppressed_rate_limited'), '限流抑制');
  assert.equal(view.notificationProactiveStatusLabel('suppressed_muted'), '静音抑制');
  assert.equal(view.notificationProactiveStatusLabel(null), '汇报');
  assert.equal(view.notificationProactiveStatusLabel('weird'), 'weird');
  assert.equal(view.notificationApprovalSubtitle('bash', '需要写文件权限'), '工具 bash · 需要写文件权限');
  assert.equal(view.notificationApprovalSubtitle(null, '需要写文件权限'), '需要写文件权限');
  assert.equal(view.notificationApprovalSubtitle('bash', null), '工具 bash');
  assert.equal(view.notificationApprovalSubtitle(null, null), '');
  assert.equal(view.notificationStalledFailureLabel('policy_changed'), '审批策略已变更，需重新审批');
  assert.equal(view.notificationStalledFailureLabel('not_granted'), '审批已失效（不再处于可生效状态）');
  assert.equal(view.notificationStalledFailureLabel('missing'), '审批记录已不存在（可能已过期或被清理）');
  assert.equal(view.notificationStalledFailureLabel('weird_code'), 'weird_code', '未知码保守显示原文');
  assert.equal(view.notificationStalledFailureLabel(null), '审批已通过但尚未生效');
  assert.equal(
    view.notificationStalledSubtitle('bash', '审批策略已变更，需重新审批'),
    '审批已通过待生效（工具 bash）：审批策略已变更，需重新审批',
  );
  assert.equal(view.notificationStalledSubtitle(null, null), '审批已通过待生效');
});

test('行归一：审批/汇报标题兜底、坏行丢弃、坏时间归 null', () => {
  const approval = view.normalizeNotificationRow(row());
  assert.equal(approval.kind, 'approval');
  assert.equal(approval.kindLabel, '待审批');
  assert.equal(approval.title, '整理会议纪要');
  assert.equal(approval.subtitle, '工具 bash · 需要写文件权限');
  assert.equal(approval.createdAt, '2026-12-25T09:00:00.000Z');
  assert.equal(approval.sessionId, 's-1');

  const noTitle = view.normalizeNotificationRow(row({ title: null }));
  assert.equal(noTitle.title, '待审批（会话无标题）', '无标题不退回 sessionId');

  const proactive = view.normalizeNotificationRow(
    row({ source: 'proactive', key: 'proactive:r-1', title: null, label: 'sent', sessionId: null }),
  );
  assert.equal(proactive.kind, 'proactive');
  assert.equal(proactive.title, '员工汇报');
  assert.equal(proactive.subtitle, '已送达');
  assert.equal(proactive.sessionId, null);

  const stalled = view.normalizeNotificationRow(
    row({
      source: 'stalled',
      key: 'stalled:apr-1',
      title: '整理会议纪要',
      label: 'bash',
      detail: 'policy_changed',
      createdAt: '2026-12-25T09:30:00.000Z',
    }),
  );
  assert.equal(stalled.kind, 'stalled');
  assert.equal(stalled.kindLabel, '待生效');
  assert.equal(stalled.title, '整理会议纪要');
  assert.equal(
    stalled.subtitle,
    '审批已通过待生效（工具 bash）：审批策略已变更，需重新审批',
    '原始 consumeFailure 码在渲染层也翻成人话',
  );
  assert.equal(stalled.sessionId, 's-1');
  assert.equal(stalled.createdAt, '2026-12-25T09:30:00.000Z');

  const stalledNoTitle = view.normalizeNotificationRow(
    row({ source: 'stalled', title: null, label: null, detail: null }),
  );
  assert.equal(stalledNoTitle.title, '审批已通过待生效', '无标题用固定文案，不退回 sessionId');
  assert.equal(stalledNoTitle.subtitle, '审批已通过待生效：审批已通过但尚未生效');

  assert.equal(view.normalizeNotificationRow(row({ createdAt: 'bad' })).createdAt, null);
  assert.equal(view.normalizeNotificationRow(row({ key: '   ' })), null, '缺 key 的坏行丢弃');
  assert.equal(view.normalizeNotificationRow(null), null);
  assert.equal(view.normalizeNotificationRow('nope'), null);
});

test('载荷解析：坏信封 null；sources/counts 保守归一（未知不当 ok）', () => {
  assert.equal(view.notificationFeedDataOf({ items: 'nope' }), null);
  assert.equal(view.notificationFeedDataOf(null), null);
  assert.equal(view.notificationFeedDataOf({}), null);

  const data = view.notificationFeedDataOf(feed());
  assert.ok(data);
  assert.deepEqual(data.sources, { approvals: 'ok', proactive: 'ok', counts: 'ok' });
  assert.deepEqual(data.counts, { pendingApprovals: 1, degraded: false }); // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
  assert.equal(data.fetchedAt, '2026-12-25T12:00:00.000Z');
  assert.equal(data.scope, 'global', 'main 没给 scope ⇒ 保守按未收口');
  assert.equal(data.stalledTotal, null, 'stalledTotal 缺失 ⇒ 未知（不是 0）');

  const scoped = view.notificationFeedDataOf(
    feed({ scope: 'employee', employeeScope: 'ok', stalledTotal: 2 }),
  );
  assert.equal(scoped.scope, 'employee');
  assert.equal(scoped.employeeScope, 'ok');
  assert.equal(scoped.stalledTotal, 2);
  assert.equal(
    view.notificationFeedDataOf(feed({ scope: 'employee' })).employeeScope,
    'degraded',
    'main 没给 employeeScope（但已收口）⇒ 保守按归属不可知',
  );
  assert.equal(
    view.notificationFeedDataOf(feed()).employeeScope,
    'skipped',
    '未收口 ⇒ skipped',
  );
  assert.equal(
    view.notificationFeedDataOf(feed({ scope: 'weird', stalledTotal: -1 })).stalledTotal,
    null,
    '坏计数 ⇒ 未知',
  );
  assert.equal(
    view.notificationFeedDataOf(feed({ scope: 'weird' })).scope,
    'global',
    '未知 scope 保守按全局',
  );
  assert.equal(
    view.notificationFeedDataOf(feed({ scope: 'weird' })).employeeScope,
    'skipped',
  );

  const loose = view.notificationFeedDataOf({
    items: [],
    sources: { approvals: 'weird', proactive: 'skipped', counts: 'weird' },
    counts: { pendingApprovals: -3, degraded: 'yes' },
    scope: 'employee',
    stalledTotal: 'nope',
  });
  assert.deepEqual(loose.sources, { approvals: 'degraded', proactive: 'skipped', counts: 'degraded' });
  assert.deepEqual(loose.counts, { pendingApprovals: null, degraded: false }, '负数坏值 ⇒ null'); // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
  assert.equal(loose.stalledTotal, null, 'stalledTotal 坏值 ⇒ null');

  const noCounts = view.notificationFeedDataOf({ items: [], sources: {}, counts: null });
  assert.equal(noCounts.counts, null);
});

test('合并排序：ISO 时钟倒序、缺时间排最后、同 key 去重保留有时间的', () => {
  const old = view.normalizeNotificationRow(row({ key: 'approval:a', createdAt: '2026-12-24T09:00:00.000Z' }));
  const newItem = view.normalizeNotificationRow(row({ key: 'proactive:b', source: 'proactive', createdAt: '2026-12-25T10:00:00.000Z' }));
  const noTime = view.normalizeNotificationRow(row({ key: 'approval:c', createdAt: null }));
  const merged = view.mergeNotificationItems([old, noTime, newItem]);
  assert.deepEqual(merged.map((item) => item.key), ['proactive:b', 'approval:a', 'approval:c']);

  const withoutTime = view.normalizeNotificationRow(row({ key: 'approval:d', createdAt: null }));
  const withTime = view.normalizeNotificationRow(
    row({ key: 'approval:d', createdAt: '2026-12-23T00:00:00.000Z' }),
  );
  const deduped = view.mergeNotificationItems([withoutTime, withTime]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].createdAt, '2026-12-23T00:00:00.000Z', '去重保留有时间的那个');

  const same = view.normalizeNotificationRow(row({ key: 'approval:e' }));
  const same2 = view.normalizeNotificationRow(
    row({ key: 'approval:e', createdAt: '2026-12-25T09:00:00.000Z' }),
  );
  assert.equal(view.mergeNotificationItems([same, same2]).length, 1);

  // 同一时刻：待审批 → 待生效 → 汇报 → 摘要（kind 稳定排序）
  const sameTime = '2026-12-25T09:00:00.000Z';
  const tie = view.mergeNotificationItems([
    view.normalizeNotificationRow(
      row({ source: 'proactive', key: 'proactive:tie', createdAt: sameTime }),
    ),
    view.normalizeNotificationRow(
      row({ source: 'stalled', key: 'stalled:tie', createdAt: sameTime }),
    ),
    view.normalizeNotificationRow(row({ key: 'approval:tie', createdAt: sameTime })),
  ]);
  assert.deepEqual(
    tie.map((item) => item.kind),
    ['approval', 'stalled', 'proactive'],
    '同一时刻按 kind 稳定排序（审批优先，待生效其次）',
  );

  assert.deepEqual(view.mergeNotificationItems([]), []);
});

test('计数摘要条：未知就明说未知，永不回落 0', () => {
  assert.equal(view.notificationCountsLabel(null), '待办计数暂不可用');
  assert.equal(
    view.notificationCountsLabel({ pendingApprovals: null, degraded: false }), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    '待审批数量未知',
  );
  assert.equal(
    view.notificationCountsLabel({ pendingApprovals: null, degraded: true }), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    '待审批数量未知（部分子查询读失败）',
  );
  assert.equal(view.notificationCountsLabel({ pendingApprovals: 3, degraded: false }), '待审批 3 条'); // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
  assert.equal(
    view.notificationCountsLabel({ pendingApprovals: 0, degraded: true }), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    '待审批 0 条（部分子查询读失败）',
  );
  // 员工视图：counts / stalledTotal 是全平台口径 ⇒ 必须标注，不冒充该员工
  assert.equal(
    view.notificationCountsLabel({ pendingApprovals: 3, degraded: false }, 'employee'), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    '全平台待审批 3 条',
  );
  assert.equal(
    view.notificationCountsLabel(
      { pendingApprovals: 3, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      'employee',
      2,
    ),
    '全平台待审批 3 条 · 待生效 2 条',
  );
  assert.equal(
    view.notificationCountsLabel({ pendingApprovals: null, degraded: false }, 'employee', null), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    '全平台待审批数量未知',
    'stalledTotal 未知 ⇒ 不追加数字（绝不写 0）',
  );
  assert.equal(
    view.notificationCountsLabel(null, 'employee', null),
    '全平台待办计数暂不可用',
  );
});

test('降级文案：skipped 不算降级；无降级 ⇒ null；读不到不写成 0', () => {
  assert.deepEqual(
    view.degradedNotificationSources({ approvals: 'ok', proactive: 'ok', counts: 'ok' }),
    [],
  );
  assert.equal(view.notificationDegradedLabel({ approvals: 'ok', proactive: 'ok', counts: 'ok' }), null);
  assert.deepEqual(
    view.degradedNotificationSources({ approvals: 'degraded', proactive: 'skipped', counts: 'degraded' }),
    ['approvals', 'counts'],
  );
  assert.equal(
    view.notificationDegradedLabel({ approvals: 'degraded', proactive: 'skipped', counts: 'degraded' }),
    '部分来源暂不可用（审批列表、待办计数）',
  );
  assert.equal(
    view.notificationDegradedLabel({ approvals: 'ok', proactive: 'degraded', counts: 'ok' }),
    '部分来源暂不可用（汇报）',
  );
});

test('摘要行：只在「审批列表读不到 + 计数已知 > 0」时合成，不强行造条目', () => {
  const degradedFeed = view.notificationFeedDataOf(
    feed({
      items: [],
      sources: { approvals: 'degraded', proactive: 'ok', counts: 'ok' },
      counts: { pendingApprovals: 3, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    }),
  );
  const built = view.buildNotificationCenterView(degradedFeed);
  assert.equal(built.items.length, 1);
  assert.equal(built.items[0].kind, 'summary');
  assert.equal(built.items[0].title, '3 条待审批');
  assert.equal(built.items[0].createdAt, null);

  // 列表 ok ⇒ 不合成（列表自己就有行）
  const okFeed = view.notificationFeedDataOf(feed());
  assert.equal(view.buildNotificationCenterView(okFeed).items.length, 1);
  assert.equal(view.summaryNotificationItem(okFeed, []), null);

  // 计数未知 ⇒ 不合成（不能编出数量）
  const unknownCount = view.notificationFeedDataOf(
    feed({ items: [], sources: { approvals: 'degraded', proactive: 'ok', counts: 'degraded' }, counts: null }),
  );
  assert.equal(view.summaryNotificationItem(unknownCount, []), null);

  // 计数 0 ⇒ 不合成
  const zero = view.notificationFeedDataOf(
    feed({ items: [], sources: { approvals: 'degraded', proactive: 'ok', counts: 'ok' }, counts: { pendingApprovals: 0, degraded: false } }), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
  );
  assert.equal(view.summaryNotificationItem(zero, []), null);

  // 列表已有审批行（DTO degraded 但行是真数据）⇒ 不合成
  const withRows = view.notificationFeedDataOf(
    feed({ sources: { approvals: 'degraded', proactive: 'ok', counts: 'ok' } }),
  );
  const nodes = view.buildNotificationCenterView(withRows).items;
  assert.equal(nodes.filter((item) => item.kind === 'summary').length, 0);

  // 员工视图：合成的摘要行也必须说清是全平台计数，不冒充该员工
  const employeeFeed = view.notificationFeedDataOf(
    feed({
      items: [],
      scope: 'employee',
      sources: { approvals: 'degraded', proactive: 'ok', counts: 'ok' },
      counts: { pendingApprovals: 3, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
    }),
  );
  const employeeSummary = view.summaryNotificationItem(employeeFeed, []);
  assert.equal(employeeSummary.title, '全平台 3 条待审批');
  assert.equal(employeeSummary.subtitle, '全平台审批列表暂不可用，仅显示全平台计数');
});

test('合并视图：三源合并顺序 + sources/counts 透传 + 时间标签', () => {
  const data = view.notificationFeedDataOf(
    feed({
      items: [
        row({ key: 'approval:a', createdAt: '2026-12-25T08:00:00.000Z' }),
        row({ source: 'proactive', key: 'proactive:r1', title: '任务失败', label: 'sent', sessionId: null, createdAt: '2026-12-25T10:00:00.000Z' }),
        row({ key: 'approval:c', createdAt: null }),
      ],
      sources: { approvals: 'ok', proactive: 'ok', counts: 'ok' },
    }),
  );
  const built = view.buildNotificationCenterView(data);
  assert.deepEqual(built.items.map((item) => item.key), ['proactive:r1', 'approval:a', 'approval:c']);
  assert.equal(built.sources.proactive, 'ok');
  assert.equal(built.counts.pendingApprovals, 1);
  assert.equal(view.notificationTimeLabel('2026-12-25T10:00:00.000Z'), '2026-12-25T10:00:00.000Z');
  assert.equal(view.notificationTimeLabel(null), '');
  assert.equal(view.notificationTimeLabel('bad'), '');
});

test('合并视图：待生效行同列，scope / stalledTotal 透传且未知不显示 0', () => {
  const data = view.notificationFeedDataOf(
    feed({
      scope: 'employee',
      employeeScope: 'ok',
      stalledTotal: 2,
      items: [
        row({ key: 'approval:a', createdAt: '2026-12-25T08:00:00.000Z' }),
        row({
          source: 'stalled',
          key: 'stalled:st-1',
          title: '部署上线',
          label: 'bash',
          detail: 'not_granted',
          createdAt: '2026-12-25T09:30:00.000Z',
        }),
      ],
    }),
  );
  const built = view.buildNotificationCenterView(data);
  assert.deepEqual(built.items.map((item) => item.key), ['stalled:st-1', 'approval:a'], '新到旧');
  assert.equal(built.items[0].kind, 'stalled');
  assert.equal(built.scope, 'employee', 'scope 透传到视图');
  assert.equal(built.stalledTotal, 2);
  assert.equal(
    built.items[0].subtitle,
    '审批已通过待生效（工具 bash）：审批已失效（不再处于可生效状态）',
  );

  const unknownStalled = view.buildNotificationCenterView(
    view.notificationFeedDataOf(feed({ scope: 'employee', employeeScope: 'ok', stalledTotal: null })),
  );
  assert.equal(unknownStalled.stalledTotal, null, '未知保持 null');
  assert.ok(
    !view.notificationCountsLabel(unknownStalled.counts, unknownStalled.scope, unknownStalled.stalledTotal).includes(
      '待生效 0 条',
    ),
    '未知卡点数不得渲染成 0',
  );
});

test('归属边界说明：只有「已收口但会话集合不可知」才出现，且说明 500 条上限', () => {
  assert.equal(view.notificationScopeLabel('global', 'skipped'), null, '未收口不提示');
  assert.equal(view.notificationScopeLabel('employee', 'ok'), null, '收口成功不提示');
  const label = view.notificationScopeLabel('employee', 'degraded');
  assert.ok(label.includes('审批归属暂不可确认'));
  assert.ok(label.includes('500 条上限'));
  assert.ok(label.includes('已隐藏审批/待生效行'));
  assert.ok(label.includes('全平台'), '计数口径必须说清');
});

test('水位 key 命名与集合归一：按员工分键、坏项丢弃、超上限保留最近', () => {
  assert.equal(
    view.notificationSeenStorageKey('emp-1'),
    'acf.employee.notifications.seen.emp-1',
  );
  assert.equal(view.NOTIFICATION_SEEN_KEY_PREFIX, 'acf.employee.notifications.seen.');
  assert.deepEqual(view.normalizeSeenKeys(null), []);
  assert.deepEqual(view.normalizeSeenKeys(undefined), []);
  assert.deepEqual(view.normalizeSeenKeys('nope'), []);
  assert.deepEqual(view.normalizeSeenKeys(['a', ' a ', '', 42, 'b']), ['a', 'b']);
  const long = 'x'.repeat(300);
  assert.deepEqual(view.normalizeSeenKeys([long]), [], '超长 key 丢弃');
  assert.deepEqual(view.normalizeSeenKeys(['a', 'b', 'c'], 2), ['b', 'c'], '超上限保留最近');
});

test('水位：markAllSeen / markSeen / unread / 未读计数', () => {
  const items = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  assert.deepEqual(view.markAllSeen([], items), ['a', 'b', 'c']);
  assert.deepEqual(view.markAllSeen(['x'], items), ['x', 'a', 'b', 'c']);
  assert.deepEqual(view.markAllSeen(['b'], items), ['b', 'a', 'c']);
  assert.deepEqual(view.markSeen([], 'a'), ['a']);
  assert.deepEqual(view.unreadNotificationKeys(items, ['a']), ['b', 'c']);
  assert.deepEqual(view.unreadNotificationKeys(items, new Set(['a', 'c'])), ['b']);
  assert.deepEqual(view.unreadNotificationKeys(items, []), ['a', 'b', 'c']);
  assert.deepEqual(view.unreadNotificationKeys(items, null), ['a', 'b', 'c']);
  assert.equal(view.newNotificationCount(items, ['a', 'c']), 1);
  assert.equal(view.newNotificationCount(items, null), 3);
  assert.equal(view.newNotificationCount([], null), 0);
  const capped = view.markAllSeen([], items, 2);
  assert.deepEqual(capped, ['b', 'c'], '超上限淘汰最旧的');
});

test('水位 JSON：坏 JSON / 非数组一律安全退回空集合', () => {
  assert.deepEqual(view.parseSeenKeys('["a","b"]'), ['a', 'b']);
  assert.deepEqual(view.parseSeenKeys('["a","a","b"]'), ['a', 'b']);
  assert.deepEqual(view.parseSeenKeys('not-json'), []);
  assert.deepEqual(view.parseSeenKeys('{"a":1}'), []);
  assert.deepEqual(view.parseSeenKeys(''), []);
  assert.deepEqual(view.parseSeenKeys('   '), []);
  assert.deepEqual(view.parseSeenKeys(null), []);
});

test('水位存储：写读一致、按员工分键、异常静默降级内存、空 id 不落盘', () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
  };
  assert.deepEqual(view.readNotificationSeenKeys('emp-a', storage), [], '没写过 ⇒ 空（未读全保留）');
  assert.equal(view.writeNotificationSeenKeys('emp-a', ['a', 'b'], storage), true);
  assert.equal(
    map.get('acf.employee.notifications.seen.emp-a'),
    '["a","b"]',
  );
  assert.deepEqual(view.readNotificationSeenKeys('emp-a', storage), ['a', 'b']);
  assert.deepEqual(view.readNotificationSeenKeys('emp-b', storage), [], '按员工分键，不串号');
  assert.equal(view.writeNotificationSeenKeys('', ['a'], storage), false, '空员工 id 不落盘');
  assert.equal(view.writeNotificationSeenKeys('emp-a', null, storage), true);
  assert.deepEqual(view.readNotificationSeenKeys('emp-a', storage), []);

  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.equal(view.writeNotificationSeenKeys('emp-c', ['c1'], throwing), false, '写异常返回 false');
  assert.deepEqual(view.readNotificationSeenKeys('emp-c', throwing), ['c1'], '写失败仍落内存，本进程可读');
  assert.deepEqual(view.readNotificationSeenKeys('emp-c', null), ['c1'], 'null storage 走内存兜底');
});

test('IPC 包络：ok / 错误透传 / 坏形状报错，绝不用空列表冒充没有通知', () => {
  const ok = view.notificationFeedOutcome({ ok: true, data: feed() });
  assert.equal(ok.kind, 'ok');
  assert.equal(ok.view.items.length, 1);

  const error = view.notificationFeedOutcome({ ok: false, error: '  中台 500  ' });
  assert.equal(error.kind, 'error');
  assert.equal(error.message, '中台 500');

  const emptyMessage = view.notificationFeedOutcome({ ok: false, error: '   ' });
  assert.equal(emptyMessage.message, '加载通知中心失败');

  const bad = view.notificationFeedOutcome({ ok: true, data: { nope: true } });
  assert.equal(bad.kind, 'error');
  assert.equal(bad.message, '通知中心数据形状异常');

  const raw = view.notificationFeedOutcome(null);
  assert.equal(raw.kind, 'error');
  assert.equal(raw.message, '通知中心返回格式异常');

  const noMarker = view.notificationFeedOutcome({ data: feed() });
  assert.equal(noMarker.kind, 'error');
});

// ── 组件护栏（hook harness + 最小 tree 遍历）──────────────────────────────

function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

const runner = makeHookRunner();
const reactStub = {
  ...React,
  __esModule: true,
  default: React,
  useState: (...args) => runner.hooks.useState(...args),
  useEffect: (...args) => runner.hooks.useEffect(...args),
  useMemo: (...args) => runner.hooks.useMemo(...args),
  useCallback: (...args) => runner.hooks.useCallback(...args),
  useRef: (...args) => runner.hooks.useRef(...args),
};

const centerModule = loadTsModule(resolve(here, 'EmployeeNotificationCenter.tsx'), {
  react: reactStub,
  'lucide-react': createLucideStub(React.createElement),
  '../ui': createUiStub(React.createElement),
  './shared': {
    InlineError: ({ message, onRetry }) =>
      message
        ? React.createElement(
            'div',
            { 'data-testid': 'inline-error', onClick: onRetry },
            message,
          )
        : null,
  },
  './texts': { tEmployee: (key) => key },
  './notification-center-view': view,
});
const Center = centerModule.default;

function seenStorage(initial) {
  const map = new Map(initial);
  return {
    map,
    storage: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, value),
    },
  };
}

const settle = () => new Promise((res) => setTimeout(res, 0));

async function componentTests() {
  const storageBox = seenStorage();
  const calls = [];
  const feedRaw = {
    ok: true,
    data: feed({
      items: [
        row({ key: 'approval:a1', sessionId: 's-9', title: '整理会议纪要' }),
        row({
          source: 'proactive',
          key: 'proactive:r1',
          sessionId: null,
          title: '任务失败',
          label: 'sent',
          createdAt: '2026-12-25T07:00:00.000Z',
        }),
      ],
    }),
  };
  const api = {
    loadFeed: async (employeeId) => {
      calls.push(employeeId);
      return feedRaw;
    },
  };
  const opened = [];
  const props = {
    employeeId: 'emp-1',
    active: false,
    api,
    storage: storageBox.storage,
    onOpenSession: (sessionId) => opened.push(sessionId),
  };
  const render = () => runner.render(() => Center({ ...props }));

  await testAsync('组件：active=false 不发请求；active=true 后按员工拉取并渲染二源', async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls.length, 0, 'active=false 不得请求');
    assert.equal(
      walk(tree).filter((node) => node.props?.['data-testid'] === 'notification-item').length,
      0,
    );

    props.active = true;
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'emp-1');
    const items = walk(tree).filter(
      (node) => node.props?.['data-testid'] === 'notification-item',
    );
    assert.equal(items.length, 2);
    assert.equal(items[0].props['data-kind'], 'approval', '时间新的在前（09:00 的审批在 07:00 的汇报前）');
    assert.equal(items[1].props['data-kind'], 'proactive', '两源确实合并成一条列表');
    assert.equal(items[0].props['data-unread'], 'true');
    const unread = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-unread',
    );
    assert.equal(unread.props['aria-label'], '2 条未读');
    const counts = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-counts',
    );
    assert.equal(textOf(counts), '待审批 1 条');
    const text = textOf(tree);
    assert.ok(text.includes('待审批') && text.includes('汇报'), '应显示 kind 标签');
    assert.ok(text.includes('任务失败') && text.includes('整理会议纪要'));
    assert.ok(text.includes('工具 bash · 需要写文件权限'), '审批副标题');
    assert.ok(
      walk(tree).some((node) => node.props?.['data-testid'] === 'notification-unread-dot'),
      '未读点',
    );
  });

  await testAsync('组件：全部已读只写本地水位 → 未读清零、按钮禁用、无审批写按钮', async () => {
    let tree = render();
    const button = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-mark-all-read',
    );
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    tree = render();
    const stored = storageBox.map.get(view.notificationSeenStorageKey('emp-1'));
    assert.deepEqual(
      JSON.parse(stored),
      ['approval:a1', 'proactive:r1'],
      '水位按列表顺序记录全部 key（只写本机）',
    );
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'notification-unread'),
      '已读后未读角标消失',
    );
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'notification-unread-dot'),
      '已读后未读点消失',
    );
    const after = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-mark-all-read',
    );
    assert.equal(after.props.disabled, true, '全部已读后按钮禁用');
    assert.ok(!textOf(tree).includes('批准'), '只读：不得出现审批处置按钮');
  });

  await testAsync('组件：点有 sessionId 的条目跳转并记已读；无 sessionId / 无回调不跳', async () => {
    let tree = render();
    const openBtn = walk(tree).find(
      (node) => node.props?.['aria-label'] === '打开通知：整理会议纪要',
    );
    assert.ok(openBtn, '有 sessionId 的条目应是可点击按钮');
    assert.equal(typeof openBtn.props.onClick, 'function');
    openBtn.props.onClick();
    assert.deepEqual(opened, ['s-9']);
    tree = render();
    assert.deepEqual(
      JSON.parse(storageBox.map.get(view.notificationSeenStorageKey('emp-1'))),
      ['approval:a1', 'proactive:r1'],
      '点击后水位仍覆盖该条目（已读集合不重复）',
    );
    assert.ok(
      !walk(tree).some((node) => node.props?.['aria-label'] === '打开通知：任务失败'),
      '无 sessionId 的条目不跳转',
    );

    props.employeeId = 'emp-2';
    delete props.onOpenSession;
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.ok(
      !walk(tree).some(
        (node) =>
          typeof node.props?.['aria-label'] === 'string' &&
          node.props['aria-label'].startsWith('打开通知'),
      ),
      '没有打开能力时不得伪造可点击',
    );
    props.employeeId = 'emp-1';
    props.onOpenSession = (sessionId) => opened.push(sessionId);
  });
}

async function stalledComponentTests() {
  const storageBox = seenStorage();
  const opened = [];
  const props = {
    employeeId: 'emp-stalled',
    active: true,
    storage: storageBox.storage,
    api: {
      loadFeed: async () => ({
        ok: true,
        data: feed({
          scope: 'employee',
          employeeScope: 'ok',
          stalledTotal: 2,
          counts: { pendingApprovals: 4, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
          items: [
            row({
              key: 'approval:a1',
              sessionId: 's-a',
              title: '整理会议纪要',
              createdAt: '2026-12-25T09:00:00.000Z',
            }),
            row({
              source: 'stalled',
              key: 'stalled:st-1',
              sessionId: 's-b',
              title: '部署上线',
              label: 'bash',
              detail: 'not_granted',
              createdAt: '2026-12-25T09:30:00.000Z',
            }),
            row({
              source: 'proactive',
              key: 'proactive:r1',
              sessionId: null,
              title: '任务失败',
              label: 'sent',
              createdAt: '2026-12-25T07:00:00.000Z',
            }),
          ],
        }),
      }),
    },
    onOpenSession: (sessionId) => opened.push(sessionId),
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('组件：待生效行渲染（标签/原因/时间）+ 全平台计数 + 点击跳会话', async () => {
    const items = walk(tree).filter(
      (node) => node.props?.['data-testid'] === 'notification-item',
    );
    assert.deepEqual(
      items.map((node) => node.props['data-kind']),
      ['stalled', 'approval', 'proactive'],
      '待生效行按 decidedAt 排在待审批之前',
    );
    const text = textOf(tree);
    assert.ok(text.includes('待生效'), 'kind 标签');
    assert.ok(
      text.includes('审批已通过待生效（工具 bash）：审批已失效（不再处于可生效状态）'),
      '待生效行显示原因人话',
    );
    const counts = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-counts',
    );
    assert.equal(
      textOf(counts),
      '全平台待审批 4 条 · 待生效 2 条',
      '员工视图的计数标注全平台（不冒充该员工）',
    );
    assert.ok(
      !text.includes('待生效 0 条'),
      'stalledTotal 已知 2，不出现 0',
    );
    const openStalled = walk(tree).find(
      (node) => node.props?.['aria-label'] === '打开通知：部署上线',
    );
    assert.ok(openStalled, '有 sessionId 的待生效行应可点击');
    openStalled.props.onClick();
    assert.deepEqual(opened, ['s-b'], '点击待生效行打开对应会话');
    tree = render();
    assert.equal(
      walk(tree).filter(
        (node) =>
          node.props?.['data-testid'] === 'notification-item' &&
          node.props['data-kind'] === 'stalled',
      )[0].props['data-unread'],
      'false',
      '点击后该行记为已读（水位兼容新 kind）',
    );
    const allRead = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-mark-all-read',
    );
    assert.equal(allRead.props.disabled, false, '仍有未读（审批/汇报）');
  });
}

async function scopeComponentTests() {
  const storageBox = seenStorage();
  const props = {
    employeeId: 'emp-scope',
    active: true,
    storage: storageBox.storage,
    api: {
      loadFeed: async () => ({
        ok: true,
        data: feed({
          items: [],
          scope: 'employee',
          employeeScope: 'degraded',
          sources: { approvals: 'degraded', proactive: 'skipped', counts: 'ok' },
          counts: { pendingApprovals: 2, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
          stalledTotal: 1,
        }),
      }),
    },
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('组件：归属不可知 → 明说已隐藏审批行 + 计数标全平台，不当空态', async () => {
    const scope = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-scope',
    );
    assert.ok(scope, '归属不可知必须给用户说明');
    const scopeText = textOf(scope);
    assert.ok(scopeText.includes('500 条上限'), '注明上限边界');
    assert.ok(scopeText.includes('已隐藏审批/待生效行'));
    const counts = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-counts',
    );
    assert.equal(textOf(counts), '全平台待审批 2 条 · 待生效 1 条');
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'notification-empty'),
      '降级时不得用「暂无通知」冒充空',
    );
    const summary = walk(tree).filter(
      (node) => node.props?.['data-testid'] === 'notification-item',
    );
    assert.equal(summary.length, 1);
    assert.equal(summary[0].props['data-kind'], 'summary', '全平台计数合成行');
    assert.ok(textOf(tree).includes('全平台 2 条待审批'));
  });
}

async function degradedComponentTests() {
  const storageBox = seenStorage();
  const props = {
    employeeId: 'emp-degraded',
    active: true,
    storage: storageBox.storage,
    api: {
      loadFeed: async () => ({
        ok: true,
        data: feed({
          items: [],
          sources: { approvals: 'degraded', proactive: 'ok', counts: 'ok' },
          counts: { pendingApprovals: 3, degraded: false }, // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
        }),
      }),
    },
  };
  const render = () => runner.render(() => Center({ ...props }));

  let tree = render();
  runner.flush();
  await settle();
  tree = render();

  await testAsync('组件：审批源降级 → 「部分来源暂不可用」+ 摘要行，绝不显示 0', async () => {
    const degraded = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-degraded',
    );
    assert.ok(degraded);
    assert.equal(textOf(degraded), '部分来源暂不可用（审批列表）');
    assert.ok(!textOf(tree).includes('待审批 0 条'), '读不到不是 0');
    const items = walk(tree).filter(
      (node) => node.props?.['data-testid'] === 'notification-item',
    );
    assert.equal(items.length, 1);
    assert.equal(items[0].props['data-kind'], 'summary');
    assert.ok(textOf(tree).includes('3 条待审批'), '计数已知但列表读不到 ⇒ 摘要行');
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'notification-empty'),
      '降级时不得用「暂无通知」冒充空',
    );
  });

  await testAsync('组件：计数源降级 → 摘要条明说不可用；全源可用空列表才「暂无通知」', async () => {
    props.api = {
      loadFeed: async () => ({
        ok: true,
        data: feed({
          items: [],
          sources: { approvals: 'ok', proactive: 'skipped', counts: 'degraded' },
          counts: null,
        }),
      }),
    };
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    const counts = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-counts',
    );
    assert.equal(textOf(counts), '待办计数暂不可用');
    const degraded = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-degraded',
    );
    assert.equal(textOf(degraded), '部分来源暂不可用（待办计数）');

    props.api = {
      loadFeed: async () => ({
        ok: true,
        data: feed({ items: [], counts: { pendingApprovals: 0, degraded: false } }), // mutation-residue-ok: 测试夹具：degraded 为响应真实字段的期望值，非钉死常量
      }),
    };
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.ok(
      walk(tree).some((node) => node.props?.['data-testid'] === 'notification-empty'),
      '全源可用且空 ⇒ 暂无通知',
    );
  });

  await testAsync('组件：错误态可重试；重试成功后渲染列表', async () => {
    const storageBox = seenStorage();
    let fail = true;
    const props = {
      employeeId: 'emp-error',
      active: true,
      storage: storageBox.storage,
      api: {
        loadFeed: async () => {
          if (fail) throw new Error('网络断了');
          return { ok: true, data: feed() };
        },
      },
    };
    const render = () => runner.render(() => Center({ ...props }));
    render();
    runner.flush();
    await settle();
    let tree = render();
    const error = walk(tree).find(
      (node) => node.props?.['data-testid'] === 'notification-error',
    );
    assert.equal(textOf(error), '网络断了');
    assert.ok(
      !walk(tree).some((node) => node.props?.['data-testid'] === 'notification-empty'),
      '错误态不得显示暂无通知',
    );
    const retry = walk(tree).find(
      (node) =>
        node.props?.['data-testid'] === 'notification-retry' &&
        typeof node.props?.onClick === 'function',
    );
    assert.ok(retry, '应有重试按钮');
    assert.equal(textOf(retry), 'employee.action.retry', '重试按钮文案走 i18n');
    fail = false;
    retry.props.onClick();
    await settle();
    tree = render();
    assert.ok(
      walk(tree).some((node) => node.props?.['data-testid'] === 'notification-item'),
      '重试成功后渲染条目',
    );
  });
}

async function switchEmployeeTest() {
  const resolvers = [];
  const calls = [];
  const props = {
    employeeId: 'emp-b1',
    active: true,
    api: {
      loadFeed: (employeeId) => {
        calls.push(employeeId);
        return new Promise((res) => resolvers.push({ employeeId, res }));
      },
    },
  };
  const render = () => runner.render(() => Center({ ...props }));

  await testAsync('组件：切员工作废在途响应（旧员工迟到的包不得串号）', async () => {
    render();
    runner.flush();
    await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'emp-b1');

    props.employeeId = 'emp-b2';
    render();
    runner.flush();
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(calls[1], 'emp-b2', '切员工后重新拉取');

    resolvers[0].res({
      ok: true,
      data: feed({
        items: [row({ key: 'approval:old', title: '旧员工的通知' })],
      }),
    });
    await settle();
    let tree = render();
    assert.ok(!textOf(tree).includes('旧员工的通知'), '旧员工的迟到响应必须被作废');

    resolvers[1].res({
      ok: true,
      data: feed({ items: [row({ key: 'approval:new', title: '新员工的通知' })] }),
    });
    await settle();
    tree = render();
    assert.ok(textOf(tree).includes('新员工的通知'));
  });
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function staticGuards() {
  test('静态：组件/纯函数不直连 channel，抽屉已挂载，主进程只发 GET', () => {
    const componentSrc = stripComments(
      readFileSync(resolve(here, 'EmployeeNotificationCenter.tsx'), 'utf8'),
    );
    const viewSrc = stripComments(
      readFileSync(resolve(here, 'notification-center-view.ts'), 'utf8'),
    );
    const drawerSrc = stripComments(readFileSync(resolve(here, 'EmployeeDrawer.tsx'), 'utf8'));
    const mainSrc = stripComments(
      readFileSync(resolve(here, '../../main/acf-console/employee-notification-feed.ts'), 'utf8'),
    );

    assert.ok(componentSrc.includes("from './notification-center-view'"), '组件应复用纯函数');
    assert.ok(componentSrc.includes('if (!active) return'), 'active=false 不得发请求');
    assert.ok(
      !componentSrc.includes('acfConsole:employeeNotificationFeed'),
      'channel 只在主进程出现',
    );
    assert.ok(
      componentSrc.includes('markAllSeen(') &&
        componentSrc.includes('writeNotificationSeenKeys('),
      '全部已读应写本地水位',
    );
    assert.ok(componentSrc.includes('readNotificationSeenKeys('), '应读本地水位');
    assert.ok(componentSrc.includes('onOpenSession'), '跳转经 props 回调');
    assert.ok(componentSrc.includes('notificationDegradedLabel'), '降级文案');
    assert.ok(
      !componentSrc.includes('method:') && !componentSrc.includes('fetch('),
      '只读：组件不做网络/写请求',
    );
    assert.ok(
      !viewSrc.includes('window') && !viewSrc.includes('electronAPI'),
      '纯函数不得碰 DOM / IPC',
    );
    assert.ok(
      viewSrc.includes('try {') && viewSrc.includes('catch'),
      'localStorage 读写需 try/catch',
    );
    assert.ok(
      viewSrc.includes("'acf.employee.notifications.seen.'"),
      '水位 key 命名',
    );
    assert.ok(drawerSrc.includes('<EmployeeNotificationCenter'), '抽屉应挂通知中心');
    assert.ok(drawerSrc.includes('employeeId={selected.employeeId}'), '应传 employeeId');
    assert.ok(drawerSrc.includes('active={active}'), '应把 active 传下去');
    assert.ok(mainSrc.includes("'acfConsole:employeeNotificationFeed'"), 'channel 字面量');
    assert.ok(mainSrc.includes('/api/agent/approvals/pending?limit='), '审批读面');
    assert.ok(mainSrc.includes('/api/agent/inbox/counts'), '计数读面');
    assert.ok(mainSrc.includes('stalledFeedItemsOf'), '待生效行解析');
    assert.ok(mainSrc.includes('stalledTotal'), '待生效计数（未知不当 0）');
    assert.ok(mainSrc.includes('/sessions?page='), '归属收口：员工会话读面');
    assert.ok(
      mainSrc.includes("employeeId === null ? 'global' : 'employee'"),
      '聚合口径字段',
    );
    assert.ok(viewSrc.includes("'stalled'"), '渲染层有待生效 kind');
    assert.ok(viewSrc.includes('全平台'), '员工视图计数标注全平台');
    assert.ok(mainSrc.includes('employeeScope'), '归属边界状态');
    assert.ok(componentSrc.includes('notificationScopeLabel'), '归属不可知的 UI 说明');
    assert.ok(
      componentSrc.includes('view.counts, view.scope, view.stalledTotal'),
      '组件把 scope / stalledTotal 传进计数文案',
    );
    assert.ok(
      !mainSrc.includes("method: 'POST'") && !mainSrc.includes("method: 'PUT'"),
      '主进程只发 GET（只读）',
    );
  });
}

async function main() {
  await componentTests();
  await stalledComponentTests();
  await scopeComponentTests();
  await degradedComponentTests();
  await switchEmployeeTest();
  staticGuards();
  console.log(`\nnotification-center.selftest: ${passed} cases passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
