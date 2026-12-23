/**
 * R40-W2 统一审批中心 · English keys (100% key parity with approvalCenter.zh.ts).
 */
export default {
  'approvalCenter.title': 'Approval Center',
  'approvalCenter.subtitle':
    'Cross-source pending approvals, batch approve/deny, SLA escalation',
  'approvalCenter.tab.pending': 'Pending Approvals',
  'approvalCenter.tab.rules': 'SLA Escalation Rules',

  'approvalCenter.filter.keywordPlaceholder': 'Search title / summary',
  'approvalCenter.filter.minAgeMinutes': 'Waiting ≥ (min)',
  'approvalCenter.filter.minAgePlaceholder': 'Any',

  'approvalCenter.column.source': 'Source',
  'approvalCenter.column.title': 'Title',
  'approvalCenter.column.summary': 'Summary',
  'approvalCenter.column.requester': 'Requester',
  'approvalCenter.column.waited': 'Waiting',
  'approvalCenter.column.escalation': 'Escalated',
  'approvalCenter.column.createdAt': 'Created',
  'approvalCenter.column.actions': 'Actions',

  'approvalCenter.source.all': 'All sources',
  'approvalCenter.source.agent_approval': 'Agent Tool Approval',
  'approvalCenter.source.employee_grant_request': 'Employee Grant Request',

  'approvalCenter.batch.selected': '{{count}} selected',
  'approvalCenter.batch.approve': 'Batch Approve',
  'approvalCenter.batch.deny': 'Batch Deny',
  'approvalCenter.batch.approveConfirm':
    'Approve the selected {{count}} items? This grant applies to this decision only (once).',
  'approvalCenter.batch.denyTitle': 'Batch Deny',
  'approvalCenter.batch.denyReasonPlaceholder':
    'Deny reason (optional, passed through to the underlying service)',
  'approvalCenter.batch.denyReasonRequired': 'Deny reason is required',
  'approvalCenter.batch.resultTitle': 'Batch Decision Result',
  'approvalCenter.batch.resultSucceeded': '{{succeeded}} succeeded',
  'approvalCenter.batch.resultFailed': '{{failed}} failed',
  'approvalCenter.batch.resultDetail': 'Failure details',

  'approvalCenter.drawer.title': 'Approval Detail',
  'approvalCenter.drawer.summary': 'Summary',
  'approvalCenter.drawer.requester': 'Requester',
  'approvalCenter.drawer.employee': 'Target employee',
  'approvalCenter.drawer.createdAt': 'Created',
  'approvalCenter.drawer.expiresAt': 'Expires at',
  'approvalCenter.drawer.openOrigin': 'Open on original page',

  'approvalCenter.rules.add': 'New Rule',
  'approvalCenter.rules.edit': 'Edit',
  'approvalCenter.rules.delete': 'Delete',
  'approvalCenter.rules.deleteConfirm':
    'Delete rule "{{name}}"? Historical escalation ledger is kept.',
  'approvalCenter.rules.name': 'Rule name',
  'approvalCenter.rules.source': 'Source',
  'approvalCenter.rules.minAgeMinutes': 'First escalation threshold (min)',
  'approvalCenter.rules.remindAgainMinutes': 'Repeat interval (min)',
  'approvalCenter.rules.enabled': 'Enabled',
  'approvalCenter.rules.formName': 'Rule name',
  'approvalCenter.rules.formSource': 'Source',
  'approvalCenter.rules.formMinAge': 'First escalation threshold (min)',
  'approvalCenter.rules.formRemind': 'Repeat interval (min, 0 = remind once)',
  'approvalCenter.rules.formEnabled': 'Enable rule',
  'approvalCenter.rules.formSubmit': 'Save',
  'approvalCenter.rules.formNameRequired': 'Rule name is required',
  'approvalCenter.rules.deleteSuccess': 'Rule deleted',

  'approvalCenter.escalation.badge': 'Escalated {{count}} times',
  'approvalCenter.waited.minutes': '{{count}} min',
  'approvalCenter.waited.hours': '{{count}} h',

  'approvalCenter.common.reload': 'Refresh',
};
