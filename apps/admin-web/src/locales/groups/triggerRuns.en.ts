// i18n group strings (en) — unit `triggerRuns`.
// R40-S2 trigger run history block + circuit-breaker badges; keep keys in sync with triggerRuns.zh.ts.

export default {
  'triggerRuns.sectionTitle': 'Trigger run history',
  'triggerRuns.filter.status': 'Status',

  'triggerRuns.col.startedAt': 'Started at',
  'triggerRuns.col.source': 'Source',
  'triggerRuns.col.status': 'Status',
  'triggerRuns.col.durationMs': 'Duration',
  'triggerRuns.col.reason': 'Skip / failure reason',
  'triggerRuns.col.summary': 'Summary',
  'triggerRuns.col.breaker': 'Circuit breaker',

  'triggerRuns.status.running': 'Running',
  'triggerRuns.status.succeeded': 'Succeeded',
  'triggerRuns.status.failed': 'Failed',
  'triggerRuns.status.skipped': 'Skipped',

  'triggerRuns.source.cron': 'Cron',
  'triggerRuns.source.manual': 'Manual',
  'triggerRuns.source.event': 'Event',

  'triggerRuns.empty': 'No run records for this trigger',
  'triggerRuns.total': '{{total}} records',

  'triggerRuns.badge.failures': '{{count}} consecutive failures',
  'triggerRuns.badge.autoPaused': 'Auto-paused',

  'triggerRuns.detail.title': 'Run record detail',
  'triggerRuns.detail.status': 'Status',
  'triggerRuns.detail.source': 'Source',
  'triggerRuns.detail.endedAt': 'Ended at',
  'triggerRuns.detail.resultRef': 'Session ref',
  'triggerRuns.detail.skipReason': 'Skip reason',
  'triggerRuns.detail.errorSummary': 'Failure summary',
  'triggerRuns.detail.summaryText': 'Output summary',
} as const;
