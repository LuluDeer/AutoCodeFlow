// i18n 分组词条（en）——单元 `employeeDigests`：employee digests (daily/weekly) & subscriptions (R40-W2)。
// 扁平点分键；zh 文件键集合必须与本文件 100% 一致。

export default {
  'employeeDigests.title': 'Employee Period Digests',
  'employeeDigests.subtitle':
    'Daily / weekly recap: what was done, completion, blockers (daily pushes yesterday; weekly pushes last full week)',

  'employeeDigests.tab.digests': 'Period Digests',
  'employeeDigests.tab.subscriptions': 'Subscriptions',

  'employeeDigests.filter.employee': 'Employee',
  'employeeDigests.filter.periodType': 'Period type',
  'employeeDigests.filter.reload': 'Reload',

  'employeeDigests.periodType.daily': 'Daily',
  'employeeDigests.periodType.weekly': 'Weekly',

  'employeeDigests.source.cron': 'Scheduled',
  'employeeDigests.source.manual': 'Manual',

  'employeeDigests.column.label': 'Period',
  'employeeDigests.column.employee': 'Employee',
  'employeeDigests.column.periodType': 'Period type',
  'employeeDigests.column.source': 'Source',
  'employeeDigests.column.metrics': 'Done / Failed / Success rate',
  'employeeDigests.column.reports': 'Proactive reports',
  'employeeDigests.column.deliveredAt': 'Delivered at',
  'employeeDigests.column.pushTime': 'Push time',
  'employeeDigests.column.notify': 'Notify',
  'employeeDigests.column.enabled': 'Enabled',
  'employeeDigests.column.lastLabel': 'Last delivered',
  'employeeDigests.column.actions': 'Actions',

  'employeeDigests.metrics.created': 'Created',
  'employeeDigests.metrics.completed': 'Done',
  'employeeDigests.metrics.failed': 'Failed',
  'employeeDigests.metrics.active': 'Active',
  'employeeDigests.metrics.successRate': 'Success rate',
  'employeeDigests.metrics.reports': 'Reports',
  'employeeDigests.metrics.urgentParen': '{{total}} (urgent {{urgent}})',

  'employeeDigests.digest.highlights': 'Highlights',
  'employeeDigests.digest.blockers': 'Risks & blockers',
  'employeeDigests.digest.body': 'Digest body',
  'employeeDigests.digest.noBody': 'No body yet',

  'employeeDigests.action.generate': 'Generate now',
  'employeeDigests.action.newSubscription': 'New subscription',
  'employeeDigests.action.edit': 'Edit',
  'employeeDigests.action.delete': 'Delete',
  'employeeDigests.action.view': 'View',
  'employeeDigests.action.save': 'Save',
  'employeeDigests.action.close': 'Close',
  'employeeDigests.action.copy': 'Copy',
  'employeeDigests.action.download': 'Download .md',
  'employeeDigests.action.copySuccess': 'Copied to clipboard',
  'employeeDigests.action.copyFail': 'Copy failed, please copy manually',

  'employeeDigests.generate.title': 'Generate period digest',
  'employeeDigests.generate.employee': 'Select employee',
  'employeeDigests.generate.periodType': 'Period type',
  'employeeDigests.generate.label': 'Period label (optional)',
  'employeeDigests.generate.labelHint':
    'Defaults to yesterday / last full week; daily YYYY-MM-DD, weekly YYYY-Www',
  'employeeDigests.generate.submit': 'Generate',
  'employeeDigests.generate.success': 'Digest generated',

  'employeeDigests.subscription.titleNew': 'New subscription',
  'employeeDigests.subscription.titleEdit': 'Edit subscription',
  'employeeDigests.subscription.employee': 'Select employee',
  'employeeDigests.subscription.periodType': 'Period type',
  'employeeDigests.subscription.time': 'Push time (local timezone)',
  'employeeDigests.subscription.weekday': 'Push weekday',
  'employeeDigests.subscription.notify': 'Notify after generation',
  'employeeDigests.subscription.enabled': 'Subscription enabled',
  'employeeDigests.subscription.saved': 'Subscription saved',
  'employeeDigests.subscription.deleted': 'Subscription deleted',
  'employeeDigests.subscription.deleteConfirm': 'Delete this subscription?',
  'employeeDigests.subscription.empty': 'No subscriptions yet',

  'employeeDigests.state.loading': 'Loading…',
  'employeeDigests.state.loadFailed': 'Failed to load',
  'employeeDigests.state.empty': 'No period digests yet',

  'employeeDigests.weekday.0': 'Sunday',
  'employeeDigests.weekday.1': 'Monday',
  'employeeDigests.weekday.2': 'Tuesday',
  'employeeDigests.weekday.3': 'Wednesday',
  'employeeDigests.weekday.4': 'Thursday',
  'employeeDigests.weekday.5': 'Friday',
  'employeeDigests.weekday.6': 'Saturday',
};
