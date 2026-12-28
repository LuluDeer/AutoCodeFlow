// i18n 分组词条（zh）——单元 `triggerRuns`。
// R40-S2 值守运行记录区块 + 熔断徽标；新增词条只写本文件，勿写回 zh.ts。

export default {
  'triggerRuns.sectionTitle': '触发运行记录',
  'triggerRuns.filter.status': '状态',

  'triggerRuns.col.startedAt': '开始时间',
  'triggerRuns.col.source': '来源',
  'triggerRuns.col.status': '状态',
  'triggerRuns.col.durationMs': '耗时',
  'triggerRuns.col.reason': '跳过 / 失败原因',
  'triggerRuns.col.summary': '产出摘要',
  'triggerRuns.col.breaker': '熔断状态',

  'triggerRuns.status.running': '进行中',
  'triggerRuns.status.succeeded': '成功',
  'triggerRuns.status.failed': '失败',
  'triggerRuns.status.skipped': '跳过',

  'triggerRuns.source.cron': '定时',
  'triggerRuns.source.manual': '手动',
  'triggerRuns.source.event': '事件',

  'triggerRuns.empty': '该计划暂无运行记录',
  'triggerRuns.total': '共 {{total}} 条',

  'triggerRuns.badge.failures': '连续失败 {{count}} 次',
  'triggerRuns.badge.autoPaused': '已自动暂停',

  'triggerRuns.detail.title': '运行记录详情',
  'triggerRuns.detail.status': '状态',
  'triggerRuns.detail.source': '来源',
  'triggerRuns.detail.endedAt': '结束时间',
  'triggerRuns.detail.resultRef': '关联会话',
  'triggerRuns.detail.skipReason': '跳过原因',
  'triggerRuns.detail.errorSummary': '失败摘要',
  'triggerRuns.detail.summaryText': '产出摘要',
} as const;
