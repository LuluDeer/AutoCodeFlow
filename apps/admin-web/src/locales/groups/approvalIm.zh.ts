// i18n 分组词条（zh）——单元 `approvalIm`：IM 审批交互卡片投递记录与推送。
//
// 来源 / 渠道 / 状态枚举由后端封闭收口，前端只做展示映射，不另造词表。

export default {
  'approvalIm.title': 'IM 审批卡片',
  'approvalIm.panel.send': '推送卡片',
  'approvalIm.panel.column.source': '来源',
  'approvalIm.panel.column.approvalId': '审批单号',
  'approvalIm.panel.column.channel': '渠道',
  'approvalIm.panel.column.recipient': '收件人',
  'approvalIm.panel.column.status': '状态',
  'approvalIm.panel.column.decision': '决策结果',
  'approvalIm.panel.column.expiresAt': '过期时间',
  'approvalIm.panel.column.createdAt': '投递时间',
  'approvalIm.form.source': '审批来源',
  'approvalIm.form.approvalId': '审批单号',
  'approvalIm.form.channel': '投递渠道',
  'approvalIm.form.recipient': '收件人标识（可选）',
  'approvalIm.form.submit': '推送',
  'approvalIm.source.agent_approval': 'Agent 审批',
  'approvalIm.source.employee_grant_request': '员工授权申请',
  'approvalIm.channel.dingtalk': '钉钉',
  'approvalIm.channel.feishu': '飞书',
  'approvalIm.channel.webhook': 'Webhook',
  'approvalIm.status.pending': '待处理',
  'approvalIm.status.approved': '已批准',
  'approvalIm.status.denied': '已驳回',
  'approvalIm.status.failed': '决策失败',
  'approvalIm.status.expired': '已过期',
  'approvalIm.button.send': '推送审批卡片',
  'approvalIm.button.success': '卡片已推送',
};
