// ALLOW: Wave 44–58 功能与测试集中本文件（deliveryCommand@L258 函数体 332 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 51 — `acf delivery`: Unified outbound delivery diagnostics & dead-letter replay.
 *
 * Routes (verified against apps/admin-api/src/modules/delivery-diagnostics/):
 *   GET  /delivery-diagnostics/summary    (DeliveryDiagnosticsSummaryQueryDto)
 *   GET  /delivery-diagnostics/failures   (DeliveryDiagnosticsFailuresQueryDto)
 *   GET  /delivery-diagnostics/endpoints  (DeliveryDiagnosticsEndpointsQueryDto)
 *   POST /delivery-diagnostics/replay     (DeliveryDiagnosticsReplayDto)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { intOption } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError } from '../ui.js';

export const DELIVERY_SOURCES = [
  'event_subscription',
  'event_outbox',
  'notification',
  'approval_im',
  'a2a_callback',
] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

export const DELIVERY_HEALTH_STATUSES = ['healthy', 'degraded', 'failing'] as const;
export type DeliveryHealthStatus = (typeof DELIVERY_HEALTH_STATUSES)[number];

const MAX_REPLAY_BATCH_SIZE = 50;
const REPLAY_REASON_MAX = 256;

export interface DeliverySummaryResponse {
  generatedAt: string;
  windowHours: number;
  windowStart?: string;
  degraded: boolean;
  degradedSources: string[];
  totals: {
    attempted: number;
    succeeded: number;
    failed: number;
    successRate: number | null;
    inFlightPending: number;
    inFlightRetrying: number;
  };
  latencyMs: {
    p50: number | null;
    p95: number | null;
    sampleCount: number;
    basis: string;
  };
  deadLetterBacklog: {
    total: number;
    eventSubscriptionDeadLetters: number;
    eventOutboxDeadLetters: number;
    a2aDeadDeliveries: number;
    oldestDeadLetterAt: string | null;
  };
  bySource: Array<{
    source: string;
    succeeded: number;
    failed: number;
    pending: number;
    deadLetters: number;
    successRate: number | null;
    degraded: boolean;
  }>;
  topFailingEndpoints: Array<{
    source: string;
    targetId: string;
    channel: string;
    endpoint: string;
    failureCount: number;
    consecutiveFailures: number;
    lastStatusCode: number | null;
    lastError: string | null;
    lastFailureAt: string | null;
  }>;
}

export interface DeliveryFailureItem {
  id: string;
  source: string;
  replayable: boolean;
  targetId: string | null;
  channel: string;
  endpoint: string | null;
  eventType: string | null;
  statusCode: number | null;
  errorCategory: string;
  error: string | null;
  attempts: number;
  durationMs: number | null;
  failedAt: string;
}

export interface DeliveryFailuresResponse {
  items: DeliveryFailureItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  windowHours: number;
  degraded: boolean;
  degradedSources: string[];
}

export interface DeliveryEndpointScorecard {
  source: string;
  targetId: string;
  channel: string;
  endpoint: string;
  enabled: boolean;
  status: string;
  recommendedAction: string;
  recommendation: string;
  successRate: number | null;
  deliveredInWindow: number;
  failedInWindow: number;
  deadLetterCount: number;
  consecutiveFailures: number;
  p95LatencyMs: number | null;
  lastFailureAt: string | null;
  lastError: string | null;
  lastErrorCategory: string | null;
}

export interface DeliveryEndpointsResponse {
  generatedAt: string;
  windowHours: number;
  degraded: boolean;
  degradedSources: string[];
  summary: {
    total: number;
    healthy: number;
    degraded: number;
    failing: number;
  };
  items: DeliveryEndpointScorecard[];
}

export interface DeliveryReplayItem {
  deliveryId: string;
  subscriptionId: string | null;
  eventType: string | null;
  endpoint: string | null;
  subscriptionEnabled: boolean | null;
  status: string;
  error: string | null;
  warnings: string[];
}

export interface DeliveryReplayResponse {
  dryRun: boolean;
  requested: number;
  attempted: number;
  succeeded: number;
  failed: number;
  notFound: number;
  skipped: number;
  results: DeliveryReplayItem[];
}

function parseSource(raw: string): DeliverySource {
  const normalized = raw.trim().toLowerCase();
  if (!(DELIVERY_SOURCES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--source must be one of: ${DELIVERY_SOURCES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as DeliverySource;
}

function parseHealthStatus(raw: string): DeliveryHealthStatus {
  const normalized = raw.trim().toLowerCase();
  if (!(DELIVERY_HEALTH_STATUSES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--status must be one of: ${DELIVERY_HEALTH_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as DeliveryHealthStatus;
}

function formatRate(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '-';
  const formatted = `${rate.toFixed(1)}%`;
  if (rate >= 95) return chalk.green(formatted);
  if (rate >= 50) return chalk.yellow(formatted);
  return chalk.red(formatted);
}

function formatHealthStatus(status: string): string {
  if (status === 'healthy') return chalk.green(status);
  if (status === 'degraded') return chalk.yellow(status);
  if (status === 'failing') return chalk.red(status);
  return chalk.gray(status);
}

function formatReplayStatus(status: string): string {
  if (status === 'replayed' || status === 'would_replay') return chalk.green(status);
  if (status === 'skipped') return chalk.yellow(status);
  if (status === 'failed' || status === 'not_found') return chalk.red(status);
  return chalk.gray(status);
}

function safeText(text: string | null | undefined, maxLen = 56): string {
  if (!text) return '-';
  const scrubbed = redactCredentialText(text);
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen - 1)}…` : scrubbed;
}

function sanitizeSummary(data: DeliverySummaryResponse): DeliverySummaryResponse {
  return {
    ...data,
    topFailingEndpoints: (data.topFailingEndpoints ?? []).map((ep) => ({
      ...ep,
      endpoint: redactCredentialText(ep.endpoint),
      lastError: ep.lastError ? redactCredentialText(ep.lastError) : ep.lastError,
    })),
  };
}

function sanitizeFailures(data: DeliveryFailuresResponse): DeliveryFailuresResponse {
  return {
    ...data,
    items: (data.items ?? []).map((item) => ({
      ...item,
      endpoint: item.endpoint ? redactCredentialText(item.endpoint) : item.endpoint,
      error: item.error ? redactCredentialText(item.error) : item.error,
    })),
  };
}

function sanitizeEndpoints(data: DeliveryEndpointsResponse): DeliveryEndpointsResponse {
  return {
    ...data,
    items: (data.items ?? []).map((item) => ({
      ...item,
      endpoint: redactCredentialText(item.endpoint),
      lastError: item.lastError ? redactCredentialText(item.lastError) : item.lastError,
    })),
  };
}

function sanitizeReplay(data: DeliveryReplayResponse): DeliveryReplayResponse {
  return {
    ...data,
    results: (data.results ?? []).map((item) => ({
      ...item,
      endpoint: item.endpoint ? redactCredentialText(item.endpoint) : item.endpoint,
      error: item.error ? redactCredentialText(item.error) : item.error,
    })),
  };
}

export function deliveryCommand(): Command {
  const cmd = new Command('delivery').description(
    'Inspect outbound delivery diagnostics, failure feeds, endpoint scorecards, and replay dead letters (ADMIN)',
  );

  // acf delivery summary [--hours 24]
  cmd
    .command('summary')
    .description('Aggregate outbound delivery health summary across all delivery subsystems')
    .option(
      '--hours <n>',
      'Lookback aggregation window in hours (1..720, default: 24)',
      intOption('--hours', 1, 720),
      24,
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (opts: { hours: number; json?: boolean }) => {
      const spinner = ora(`Fetching ${opts.hours}h delivery diagnostics summary…`).start();
      try {
        const data = sanitizeSummary(
          await get<DeliverySummaryResponse>('/delivery-diagnostics/summary', {
            windowHours: opts.hours,
          }),
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
        const t = data.totals;
        const dlq = data.deadLetterBacklog;
        const lat = data.latencyMs;
        console.log(`${chalk.bold('Delivery Diagnostics Summary')} (last ${data.windowHours}h)`);
        if (data.degraded) {
          console.log(
            chalk.yellow(`⚠ Degraded sources: ${(data.degradedSources ?? []).join(', ') || 'unknown'}`),
          );
        }
        console.log(
          `  Attempted : ${t.attempted}  Succeeded: ${chalk.green(String(t.succeeded))}  ` +
            `Failed: ${t.failed > 0 ? chalk.red(String(t.failed)) : chalk.gray('0')}  ` +
            `Success Rate: ${formatRate(t.successRate)}`,
        );
        console.log(
          `  In-Flight : pending=${t.inFlightPending}  retrying=${t.inFlightRetrying}  ` +
            `Dead Letters: ${dlq.total > 0 ? chalk.red(String(dlq.total)) : chalk.gray('0')}  ` +
            `Latency: p50=${lat.p50 ?? '-'}ms p95=${lat.p95 ?? '-'}ms`,
        );
        if ((data.bySource ?? []).length > 0) {
          const table = new Table({
            head: ['Source', 'Succeeded', 'Failed', 'Pending', 'DLQ', 'Rate'],
            style: { head: ['cyan'] },
          });
          for (const row of data.bySource) {
            table.push([
              row.source,
              String(row.succeeded),
              String(row.failed),
              String(row.pending),
              String(row.deadLetters),
              formatRate(row.successRate),
            ]);
          }
          console.log(table.toString());
        }
        if ((data.topFailingEndpoints ?? []).length > 0) {
          console.log(chalk.bold('Top Failing Endpoints'));
          const failTable = new Table({
            head: ['Source', 'Channel', 'Endpoint', 'Failures', 'Last HTTP', 'Last Error'],
            style: { head: ['cyan'] },
          });
          for (const ep of data.topFailingEndpoints) {
            failTable.push([
              ep.source,
              ep.channel,
              safeText(ep.endpoint, 40),
              String(ep.failureCount),
              ep.lastStatusCode != null ? String(ep.lastStatusCode) : '-',
              safeText(ep.lastError, 44),
            ]);
          }
          console.log(failTable.toString());
        }
      } catch (e: unknown) {
        emitError('Failed to fetch delivery summary', e, { spinner, json: opts.json });
      }
    });

  // acf delivery failures
  cmd
    .command('failures')
    .description('List recent failed outbound deliveries with sanitized error details')
    .option('--source <source>', `Filter by source: ${DELIVERY_SOURCES.join(' | ')}`, parseSource)
    .option('--channel <text>', 'Substring filter on channel name (max 200 chars)')
    .option('--endpoint <text>', 'Substring filter on destination endpoint URL (max 200 chars)')
    .option('--status-code <n>', 'Exact HTTP status code filter (100..599)', intOption('--status-code', 100, 599))
    .option('--hours <n>', 'Lookback window in hours (1..720)', intOption('--hours', 1, 720))
    .option('--start-time <iso>', 'Inclusive ISO 8601 start timestamp override')
    .option('--end-time <iso>', 'Inclusive ISO 8601 end timestamp override')
    .option('-p, --page <n>', 'Page number (1..10000)', intOption('--page', 1, 10000), 1)
    .option('-n, --page-size <n>', 'Items per page (1..100)', intOption('--page-size', 1, 100), 20)
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        source?: DeliverySource;
        channel?: string;
        endpoint?: string;
        statusCode?: number;
        hours?: number;
        startTime?: string;
        endTime?: string;
        page: number;
        pageSize: number;
        json?: boolean;
      }) => {
        const spinner = ora('Fetching delivery failures…').start();
        try {
          const data = sanitizeFailures(
            await get<DeliveryFailuresResponse>('/delivery-diagnostics/failures', {
              source: opts.source,
              channel: opts.channel,
              endpoint: opts.endpoint,
              statusCode: opts.statusCode,
              windowHours: opts.hours,
              startTime: opts.startTime,
              endTime: opts.endTime,
              page: opts.page,
              pageSize: opts.pageSize,
            }),
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const items = data.items ?? [];
          if (items.length === 0) {
            console.log(chalk.gray('No failed deliveries found in this window.'));
            return;
          }
          const table = new Table({
            head: ['ID', 'Source', 'Channel', 'HTTP', 'Category', 'Replay', 'Error'],
            style: { head: ['cyan'] },
          });
          for (const item of items) {
            table.push([
              item.id,
              item.source,
              item.channel,
              item.statusCode != null ? String(item.statusCode) : '-',
              item.errorCategory,
              item.replayable ? chalk.green('yes') : chalk.gray('no'),
              safeText(item.error, 44),
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(`Total: ${data.total}  page ${data.page}/${data.totalPages || 1}`),
          );
        } catch (e: unknown) {
          emitError('Failed to fetch delivery failures', e, { spinner, json: opts.json });
        }
      },
    );

  // acf delivery endpoints
  cmd
    .command('endpoints')
    .description('Show per-destination outbound delivery health scorecards')
    .option('--source <source>', `Filter by source: ${DELIVERY_SOURCES.join(' | ')}`, parseSource)
    .option(
      '--status <status>',
      `Filter by health status: ${DELIVERY_HEALTH_STATUSES.join(' | ')}`,
      parseHealthStatus,
    )
    .option('--hours <n>', 'Lookback window in hours (1..720)', intOption('--hours', 1, 720))
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        source?: DeliverySource;
        status?: DeliveryHealthStatus;
        hours?: number;
        json?: boolean;
      }) => {
        const spinner = ora('Fetching delivery endpoint scorecards…').start();
        try {
          const data = sanitizeEndpoints(
            await get<DeliveryEndpointsResponse>('/delivery-diagnostics/endpoints', {
              source: opts.source,
              status: opts.status,
              windowHours: opts.hours,
            }),
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const sum = data.summary;
          console.log(
            `${chalk.bold('Delivery Endpoints')} (${data.windowHours}h): ` +
              `total=${sum.total}  ` +
              `${chalk.green(`healthy=${sum.healthy}`)}  ` +
              `${chalk.yellow(`degraded=${sum.degraded}`)}  ` +
              `${sum.failing > 0 ? chalk.red(`failing=${sum.failing}`) : chalk.gray('failing=0')}`,
          );
          const items = data.items ?? [];
          if (items.length === 0) {
            console.log(chalk.gray('No matching delivery endpoints found.'));
            return;
          }
          const table = new Table({
            head: ['Source', 'Channel', 'Endpoint', 'Status', 'Rate', 'DLQ', 'p95'],
            style: { head: ['cyan'] },
          });
          for (const ep of items) {
            table.push([
              ep.source,
              ep.channel,
              safeText(ep.endpoint, 40),
              formatHealthStatus(ep.status),
              formatRate(ep.successRate),
              String(ep.deadLetterCount),
              ep.p95LatencyMs != null ? `${Math.round(ep.p95LatencyMs)}ms` : '-',
            ]);
          }
          console.log(table.toString());
        } catch (e: unknown) {
          emitError('Failed to fetch delivery endpoints', e, { spinner, json: opts.json });
        }
      },
    );

  // acf delivery replay <ids...> [--dry-run]
  cmd
    .command('replay <ids...>')
    .description('Replay up to 50 event-subscription dead-letter delivery UUIDs (or preview with --dry-run)')
    .option('--dry-run', 'Validate targets and preview sanitized payload without sending HTTP requests')
    .option('--reason <text>', `Optional operator audit reason (max ${REPLAY_REASON_MAX} chars)`)
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        ids: string[],
        opts: {
          dryRun?: boolean;
          reason?: string;
          json?: boolean;
        },
      ) => {
        const deliveryIds = Array.from(
          new Set(
            ids
              .flatMap((token) => token.split(','))
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        );
        if (deliveryIds.length === 0) {
          emitUsageError('At least one dead-letter delivery UUID is required');
        }
        if (deliveryIds.length > MAX_REPLAY_BATCH_SIZE) {
          emitUsageError(
            `At most ${MAX_REPLAY_BATCH_SIZE} delivery IDs can be replayed per batch (got ${deliveryIds.length})`,
          );
        }
        if (opts.reason !== undefined && opts.reason.trim().length > REPLAY_REASON_MAX) {
          emitUsageError(`--reason is limited to ${REPLAY_REASON_MAX} characters`);
        }

        const body: Record<string, unknown> = {
          deliveryIds,
          ...(opts.dryRun ? { dryRun: true } : {}),
          ...(opts.reason?.trim() ? { reason: opts.reason.trim() } : {}),
        };
        const spinner = ora(
          opts.dryRun
            ? `Previewing replay for ${deliveryIds.length} dead-letter delivery(s)…`
            : `Replaying ${deliveryIds.length} dead-letter delivery(s)…`,
        ).start();
        try {
          const data = sanitizeReplay(
            await post<DeliveryReplayResponse>('/delivery-diagnostics/replay', body),
          );
          const hasFailure = !data.dryRun && (data.failed > 0 || data.notFound > 0);
          if (opts.json) {
            spinner.stop();
            console.log(JSON.stringify(data));
            if (hasFailure) process.exitCode = 1;
            return;
          }
          if (data.dryRun) {
            spinner.succeed(
              `Dry-run preview complete: requested=${data.requested} skipped=${data.skipped} notFound=${data.notFound}`,
            );
          } else if (!hasFailure) {
            spinner.succeed(
              `Replayed ${data.succeeded}/${data.attempted} dead-letter delivery(s)`,
            );
          } else {
            spinner.warn(
              `Replay finished with failures: succeeded=${data.succeeded} failed=${data.failed} notFound=${data.notFound}`,
            );
            process.exitCode = 1;
          }

          if ((data.results ?? []).length > 0) {
            const table = new Table({
              head: ['Delivery ID', 'Event', 'Endpoint', 'Status', 'Detail'],
              style: { head: ['cyan'] },
            });
            for (const r of data.results) {
              const detail =
                r.error ??
                (r.warnings?.length ? r.warnings.join('; ') : '-');
              table.push([
                r.deliveryId,
                r.eventType ?? '-',
                safeText(r.endpoint, 36),
                formatReplayStatus(r.status),
                safeText(detail, 44),
              ]);
            }
            console.log(table.toString());
          }
        } catch (e: unknown) {
          emitError('Failed to replay dead-letter deliveries', e, { spinner, json: opts.json });
        }
      },
    );

  return cmd;
}
