// i18n 分组词条（zh）——单元 `agentPlan`。
// 单元由 `npm run i18n:units` 从 bundle 目录自动登记；新增词条写进本文件。

export default {
  'agentPlan.common.cancel': '取消',

  'agentPlan.panel.title': '计划卡与授权范围',
  'agentPlan.panel.enterButton': '进入计划模式',
  'agentPlan.panel.noCard': '当前会话无活跃计划卡',
  'agentPlan.panel.grantActiveTip': '当前工具写操作受此范围约束',

  'agentPlan.card.status.proposed': '提议中',
  'agentPlan.card.status.approved': '已批准',
  'agentPlan.card.status.exited': '已退出',
  'agentPlan.card.status.rejected': '已驳回',
  'agentPlan.card.baseMode': '原模式',
  'agentPlan.card.digest': '摘要指纹',
  'agentPlan.card.steps': '计划步骤',
  'agentPlan.card.resources': '涉及资源',
  'agentPlan.card.sideEffects': '预期副作用',
  'agentPlan.card.scope': '授权范围',
  'agentPlan.card.scopeTools': '工具白名单',
  'agentPlan.card.scopePrefixes': '路径前缀',
  'agentPlan.card.emptyScope': '未声明范围',
  'agentPlan.card.approveButton': '批准此计划与权限范围',
  'agentPlan.card.rejectButton': '驳回',
  'agentPlan.card.exitButton': '退出计划模式恢复',
  'agentPlan.card.exitConfirm': '退出后将恢复原模式，旧授权立即失效，确认退出？',

  'agentPlan.enter.modalTitle': '进入计划模式',
  'agentPlan.enter.goalPlaceholder': '简要描述本次计划要完成的事',
  'agentPlan.enter.submit': '创建计划卡',

  'agentPlan.approve.modalTitle': '批准计划与授权范围',
  'agentPlan.approve.toolsLabel': '允许工具（逗号分隔）',
  'agentPlan.approve.toolsPlaceholder': 'filesystem.write, notes.create',
  'agentPlan.approve.prefixesLabel': '允许路径前缀（逗号分隔）',
  'agentPlan.approve.prefixesPlaceholder': '/tmp/plan',
  'agentPlan.approve.digestNote': '批准将携带当前卡摘要指纹，计划变更后需重新加载',
  'agentPlan.approve.submit': '批准',
};
