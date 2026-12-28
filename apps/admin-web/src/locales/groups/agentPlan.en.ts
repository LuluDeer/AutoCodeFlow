// i18n 分组词条（en）——单元 `agentPlan`。
// 单元由 `npm run i18n:units` 从 bundle 目录自动登记；新增词条写进本文件。

export default {
  'agentPlan.common.cancel': 'Cancel',

  'agentPlan.panel.title': 'Plan Card & Grant Scope',
  'agentPlan.panel.enterButton': 'Enter Plan Mode',
  'agentPlan.panel.noCard': 'No active plan card for this session',
  'agentPlan.panel.grantActiveTip': 'Current write operations are constrained by this scope',

  'agentPlan.card.status.proposed': 'Proposed',
  'agentPlan.card.status.approved': 'Approved',
  'agentPlan.card.status.exited': 'Exited',
  'agentPlan.card.status.rejected': 'Rejected',
  'agentPlan.card.baseMode': 'Original mode',
  'agentPlan.card.digest': 'Digest',
  'agentPlan.card.steps': 'Steps',
  'agentPlan.card.resources': 'Resources',
  'agentPlan.card.sideEffects': 'Expected side effects',
  'agentPlan.card.scope': 'Grant scope',
  'agentPlan.card.scopeTools': 'Allowed tools',
  'agentPlan.card.scopePrefixes': 'Path prefixes',
  'agentPlan.card.emptyScope': 'No scope declared',
  'agentPlan.card.approveButton': 'Approve plan and scope',
  'agentPlan.card.rejectButton': 'Reject',
  'agentPlan.card.exitButton': 'Exit plan mode',
  'agentPlan.card.exitConfirm': 'The original mode will be restored and the old grant revoked immediately. Confirm exit?',

  'agentPlan.enter.modalTitle': 'Enter Plan Mode',
  'agentPlan.enter.goalPlaceholder': 'Briefly describe what this plan should accomplish',
  'agentPlan.enter.submit': 'Create plan card',

  'agentPlan.approve.modalTitle': 'Approve Plan and Scope',
  'agentPlan.approve.toolsLabel': 'Allowed tools (comma-separated)',
  'agentPlan.approve.toolsPlaceholder': 'filesystem.write, notes.create',
  'agentPlan.approve.prefixesLabel': 'Allowed path prefixes (comma-separated)',
  'agentPlan.approve.prefixesPlaceholder': '/tmp/plan',
  'agentPlan.approve.digestNote': 'Approval carries the current card digest; reload after the plan changes',
  'agentPlan.approve.submit': 'Approve',
};
