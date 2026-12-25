// i18n 分组词条（zh）——单元 `costAttribution`（W16-10 成本按项目/团队分摊）。
// 单一事实源：本文件；新增词条写在这里，勿写回 shell/zh.ts（barrel 只做合并）。
export default {
  'nav.costAttribution': '成本分摊',
  'palette.pageNav.costAttributionDesc': '按项目、团队或员工归因 LLM 网关调用成本',
  'costAttribution.title': '成本分摊',
  'costAttribution.description':
    '基于 LLM 网关成功调用台账与既有项目/成员归属关系做只读查询时归因。成本按微美元整数计算；未命中单价的调用金额记 0 并单独统计，不编造金额。',
  'costAttribution.groupBy.project': '按项目',
  'costAttribution.groupBy.team': '按团队',
  'costAttribution.groupBy.employee': '按员工',
  'costAttribution.action.refresh': '刷新',
  'costAttribution.action.retry': '重试',
  'costAttribution.summary.totalCost': '总成本（USD）',
  'costAttribution.summary.totalCalls': '成功调用次数',
  'costAttribution.summary.unpricedCoverage': '未计价覆盖率',
  'costAttribution.column.label': '归属对象',
  'costAttribution.column.calls': '调用次数',
  'costAttribution.column.promptTokens': '输入 Tokens',
  'costAttribution.column.completionTokens': '输出 Tokens',
  'costAttribution.column.costMicroUsd': '成本（USD）',
  'costAttribution.column.unpricedCalls': '未计价/总调用',
  'costAttribution.tag.unpriced': '含未计价',
  'costAttribution.error.load': '成本分摊加载失败',
  'costAttribution.export.button': '导出 CSV',
  'costAttribution.export.ok': '已导出 CSV',
  'costAttribution.export.failed': '导出失败',
};
