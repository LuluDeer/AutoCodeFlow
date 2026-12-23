/**
 * R40-W2 统一审批中心 · 中文词条（flat dotted keys，与 approvalCenter.en.ts 键集合 100% 一致）。
 */
export default {
  'approvalCenter.title': '统一审批中心',
  'approvalCenter.subtitle': '跨源待办聚合、批量批准 / 拒绝、SLA 超时催办升级',
  'approvalCenter.tab.pending': '统一待办',
  'approvalCenter.tab.rules': 'SLA 催办规则',

  'approvalCenter.filter.keywordPlaceholder': '搜索标题 / 摘要',
  'approvalCenter.filter.minAgeMinutes': '已等待 ≥（分钟）',
  'approvalCenter.filter.minAgePlaceholder': '不限',

  'approvalCenter.column.source': '来源',
  'approvalCenter.column.title': '标题',
  'approvalCenter.column.summary': '摘要',
  'approvalCenter.column.requester': '发起人',
  'approvalCenter.column.waited': '已等待',
  'approvalCenter.column.escalation': '已催',
  'approvalCenter.column.createdAt': '创建时间',
  'approvalCenter.column.actions': '操作',

  'approvalCenter.source.all': '全部来源',
  'approvalCenter.source.agent_approval': 'Agent 工具审批',
  'approvalCenter.source.employee_grant_request': '员工授权申请',

  'approvalCenter.batch.selected': '已选 {{count}} 条',
  'approvalCenter.batch.approve': '批量批准',
  'approvalCenter.batch.deny': '批量拒绝',
  'approvalCenter.batch.approveConfirm':
    '确认批准选中的 {{count}} 条待办？本次授权仅对该条决策生效（once）。',
  'approvalCenter.batch.denyTitle': '批量拒绝',
  'approvalCenter.batch.denyReasonPlaceholder':
    '拒绝原因（可选，随备注透传底层服务）',
  'approvalCenter.batch.denyReasonRequired': '拒绝原因必填',
  'approvalCenter.batch.resultTitle': '批量处置结果',
  'approvalCenter.batch.resultSucceeded': '成功 {{succeeded}} 条',
  'approvalCenter.batch.resultFailed': '失败 {{failed}} 条',
  'approvalCenter.batch.resultDetail': '失败明细',

  'approvalCenter.drawer.title': '待办详情',
  'approvalCenter.drawer.summary': '摘要',
  'approvalCenter.drawer.requester': '发起人',
  'approvalCenter.drawer.employee': '目标员工',
  'approvalCenter.drawer.createdAt': '创建时间',
  'approvalCenter.drawer.expiresAt': '过期时间',
  'approvalCenter.drawer.openOrigin': '前往原页面处理',

  'approvalCenter.rules.add': '新建规则',
  'approvalCenter.rules.edit': '编辑',
  'approvalCenter.rules.delete': '删除',
  'approvalCenter.rules.deleteConfirm':
    '确认删除规则「{{name}}」？历史催办账本不受影响。',
  'approvalCenter.rules.name': '规则名称',
  'approvalCenter.rules.source': '适用来源',
  'approvalCenter.rules.minAgeMinutes': '首次催办阈值（分钟）',
  'approvalCenter.rules.remindAgainMinutes': '重复催办间隔（分钟）',
  'approvalCenter.rules.enabled': '启用',
  'approvalCenter.rules.formName': '规则名称',
  'approvalCenter.rules.formSource': '适用来源',
  'approvalCenter.rules.formMinAge': '首次催办阈值（分钟）',
  'approvalCenter.rules.formRemind': '重复催办间隔（分钟，0 = 只催一次）',
  'approvalCenter.rules.formEnabled': '启用规则',
  'approvalCenter.rules.formSubmit': '保存',
  'approvalCenter.rules.formNameRequired': '请输入规则名称',
  'approvalCenter.rules.deleteSuccess': '规则已删除',

  'approvalCenter.escalation.badge': '已催 {{count}} 次',
  'approvalCenter.waited.minutes': '{{count}} 分钟',
  'approvalCenter.waited.hours': '{{count}} 小时',

  'approvalCenter.common.reload': '刷新',
};
