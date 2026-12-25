// i18n 分组词条（zh）——单元 `approvalCosign`。
// W16-4 审批双人复核 / 会签面板文案；flat dotted keys，键集合与 approvalCosign.en.ts 一致。

export default {
  'approvalCosign.panel.title': '双人复核 / 会签',
  'approvalCosign.panel.subtitle': '查看逐人审批轨迹与待第二人进度',
  'approvalCosign.panel.approvalKey': '审批单键',
  'approvalCosign.panel.load': '查询会签',
  'approvalCosign.panel.refresh': '刷新',
  'approvalCosign.panel.progress': '{{approved}}/{{required}} 已批准',
  'approvalCosign.panel.status.none': '单人 / 未开始会签',
  'approvalCosign.panel.status.pending_second': '待第二人复核',
  'approvalCosign.panel.status.complete': '会签完成',
  'approvalCosign.panel.approvedBy': '已批准人',
  'approvalCosign.panel.emptyApproved': '尚无批准人',
  'approvalCosign.panel.waitSecond':
    '已记录 {{approved}} 位批准人，仍需 {{remaining}} 位不同审批人（且非会话创建人）复核后才会放行',
  'approvalCosign.panel.completeHint': '会签已达成，审批单已按最终结果裁决',
  'approvalCosign.panel.trail.title': '决策轨迹',
  'approvalCosign.panel.trail.empty': '暂无决策记录',
  'approvalCosign.panel.trail.decision.approve': '批准',
  'approvalCosign.panel.trail.decision.reject': '拒绝',
  'approvalCosign.panel.trail.note': '意见',
  'approvalCosign.panel.notePlaceholder': '审批意见（可选）',
  'approvalCosign.panel.approve': '批准',
  'approvalCosign.panel.deny': '拒绝',
  'approvalCosign.panel.require.button': '设置所需人数',
  'approvalCosign.panel.require.success': '已设为 {{required}} 人会签',
  'approvalCosign.panel.firstRecorded': '首票已记录，等待第二位审批人',
  'approvalCosign.panel.decided': '决策已提交',
  'approvalCosign.panel.actionFailed': '会签操作失败',
  'approvalCosign.panel.keyRequired': '请输入审批单键',
};
