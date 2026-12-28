// i18n 分组词条（en）——单元 `aiOps`。扁平 dotted key，与 zh 键集合一致。
export default {
  'aiOps.title': 'AI Ops (Quota · Key Pool · Health Dashboard)',
  'aiOps.description':
    'Pre-call quota gate and usage ledger, per-provider multi-key rotation, health cooldown and recent-window usage aggregation. The admin surface shows only key fingerprints and masks, never plaintext.',
  'aiOps.tab.health': 'Health Dashboard',
  'aiOps.tab.keys': 'Key Pool',
  'aiOps.tab.quota': 'Quota & Ledger',

  'aiOps.refresh': 'Refresh',
  'aiOps.probe': 'Probe',
  'aiOps.probeDone': 'Probe finished; health state recorded',
  'aiOps.loadFailed': 'Failed to load',
  'aiOps.empty': 'No data',

  'aiOps.purposes.analysis': 'Analysis',
  'aiOps.purposes.agent': 'Agent',
  'aiOps.purposes.video': 'Video',

  // ── Health dashboard ─────────────────────────────────────────────────
  'aiOps.health.col.provider': 'Provider',
  'aiOps.health.col.health': 'Cooldown',
  'aiOps.health.col.keyPool': 'Keys (healthy/total · cooled)',
  'aiOps.health.col.usage': 'Last 1h usage',
  'aiOps.health.calls': 'Calls',
  'aiOps.health.successRate': 'Succeeded',
  'aiOps.health.avgTokens': 'Avg tokens',
  'aiOps.health.avgLatency': 'Avg latency',
  'aiOps.health.cooled': 'cooled',

  'aiOps.keys.status.healthy': 'Healthy',
  'aiOps.keys.status.cooled': 'Cooled',

  // ── Key pool ─────────────────────────────────────────────────────────
  'aiOps.keys.selectProvider': 'Select provider',
  'aiOps.keys.col.fingerprint': 'Fingerprint',
  'aiOps.keys.col.mask': 'Mask',
  'aiOps.keys.col.status': 'Status',
  'aiOps.keys.col.calls': 'Calls / Failures',
  'aiOps.keys.col.lastSuccess': 'Last success',
  'aiOps.keys.col.actions': 'Actions',
  'aiOps.keys.addDraft': 'Add keys (one per line, or comma-separated; saving replaces the whole pool)',
  'aiOps.keys.save': 'Save key pool',
  'aiOps.keys.saved': 'Key pool saved',
  'aiOps.keys.reset': 'Reset cooldown',
  'aiOps.keys.resetAll': 'Reset all cooldowns',
  'aiOps.keys.empty': 'No keys for this provider',
  'aiOps.keys.removeConfirm': 'Delete this key?',

  // ── Quota rules ──────────────────────────────────────────────────────
  'aiOps.quota.col.purpose': 'Purpose',
  'aiOps.quota.col.scope': 'Scope',
  'aiOps.quota.col.period': 'Period',
  'aiOps.quota.col.tokenBudget': 'Used / token budget',
  'aiOps.quota.col.remaining': 'Tokens left',
  'aiOps.quota.col.enabled': 'Enabled',
  'aiOps.quota.col.actions': 'Actions',
  'aiOps.quota.add': 'Add rule',
  'aiOps.quota.edit': 'Edit',
  'aiOps.quota.deleteConfirm': 'Delete this quota rule?',
  'aiOps.quota.ruleSaved': 'Quota rule saved',
  'aiOps.quota.ruleDeleted': 'Quota rule deleted',

  'aiOps.quota.scope.purpose': 'Purpose global',
  'aiOps.quota.scope.user': 'Caller',
  'aiOps.quota.scope.provider': 'Endpoint',

  'aiOps.quota.period.day': 'Daily',
  'aiOps.quota.period.month': 'Monthly',

  'aiOps.quota.form.title': 'Quota rule',
  'aiOps.quota.form.targetId': 'Target id (caller id or provider id)',
  'aiOps.quota.form.tokenBudget': 'Token budget (>0)',
  'aiOps.quota.form.callBudgetOptional': 'Call budget (optional, >0)',
  'aiOps.quota.form.enabled': 'Enabled',
  'aiOps.quota.form.ok': 'Save',
  'aiOps.quota.form.cancel': 'Cancel',

  // ── Ledger ──────────────────────────────────────────────────────────
  'aiOps.ledger.title': 'Recent usage ledger',
  'aiOps.ledger.col.time': 'Time',
  'aiOps.ledger.col.purpose': 'Purpose',
  'aiOps.ledger.col.provider': 'Provider',
  'aiOps.ledger.col.model': 'Model',
  'aiOps.ledger.col.status': 'Status',
  'aiOps.ledger.col.tokens': 'In+Out (cached)',
  'aiOps.ledger.col.latency': 'Latency',
  'aiOps.ledger.col.errorKind': 'Error kind',
  'aiOps.ledger.status.succeeded': 'Succeeded',
  'aiOps.ledger.status.failed': 'Failed',
  'aiOps.ledger.status.quota_rejected': 'Quota rejected',

  // ── Probe results ────────────────────────────────────────────────────
  'aiOps.probe.title': 'Probe results',
  'aiOps.probe.col.provider': 'Provider',
  'aiOps.probe.col.ok': 'Result',
  'aiOps.probe.col.message': 'Message',
  'aiOps.probe.col.latency': 'Latency',
};
