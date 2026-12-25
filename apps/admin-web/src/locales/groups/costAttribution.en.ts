// i18n 分组词条（en）——单元 `costAttribution`（W16-10 cost attribution by project/team）。
// 单一事实源：本文件；新增词条写在这里，勿写回 shell/en.ts（barrel 只做合并）。
export default {
  'nav.costAttribution': 'Cost Attribution',
  'palette.pageNav.costAttributionDesc':
    'Attribute LLM gateway call costs by project, team, or employee',
  'costAttribution.title': 'Cost Attribution',
  'costAttribution.description':
    'Read-only query-time attribution of successful LLM gateway calls to existing project and membership relations. Costs use integer micro-USD arithmetic; unpriced calls are recorded at 0 cost and counted separately, never fabricated.',
  'costAttribution.groupBy.project': 'By Project',
  'costAttribution.groupBy.team': 'By Team',
  'costAttribution.groupBy.employee': 'By Employee',
  'costAttribution.action.refresh': 'Refresh',
  'costAttribution.action.retry': 'Retry',
  'costAttribution.summary.totalCost': 'Total Cost (USD)',
  'costAttribution.summary.totalCalls': 'Successful Calls',
  'costAttribution.summary.unpricedCoverage': 'Unpriced Coverage',
  'costAttribution.column.label': 'Owner',
  'costAttribution.column.calls': 'Calls',
  'costAttribution.column.promptTokens': 'Prompt Tokens',
  'costAttribution.column.completionTokens': 'Completion Tokens',
  'costAttribution.column.costMicroUsd': 'Cost (USD)',
  'costAttribution.column.unpricedCalls': 'Unpriced / Calls',
  'costAttribution.tag.unpriced': 'Has unpriced',
  'costAttribution.error.load': 'Failed to load cost attribution',
  'costAttribution.export.button': 'Export CSV',
  'costAttribution.export.ok': 'CSV exported',
  'costAttribution.export.failed': 'Export failed',
};
