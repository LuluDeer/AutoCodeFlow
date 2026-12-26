/**
 * `acf subscriptions` — outbound event subscription delivery health inspection
 * and dead-letter batch replay.
 *
 * Routes:
 *   GET  /event-subscriptions/health
 *   GET  /event-subscriptions/:id/health
 *   POST /event-subscriptions/:id/dead-letters/replay-all
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactUrlUserInfo } from '../redact.js';
import { emitError, emitUsageError } from '../ui.js';

export type SubscriptionHealthStatus = 'healthy' | 'degraded' | 'failing' | 'idle';

const HEALTH_STATUSES = ['healthy', 'degraded', 'failing', 'idle'] as const;

export interface SubscriptionHealthSummary {
  totalSubscriptions: number;
  enabledSubscriptions: number;
  healthyCount: number;
  degradedCount: number;
  failingCount: number;
  idleCount: number;
  totalPendingCount: number;
  totalRetryingCount: number;
  totalDeadLetterCount: number;
}

export interface SubscriptionHealthItem {
  subscriptionId: string;
  url: string;
  enabled: boolean;
  eventTypes: string[];
  status: SubscriptionHealthStatus;
  lastDeliveredAt: string | null;
  lastFailedAt: string | null;
  lastError: string | null;
  pendingCount: number;
  retryingCount: number;
  deadLetterCount: number;
  delivered24h: number;
  failed24h: number;
  successRate24h: number | null;
  consecutiveFailures: number;
}

export interface SubscriptionHealthSample {
  id: string;
  source: 'outbox' | 'dead_letter';
  eventType: string;
  eventId: string | null;
  outcome: 'delivered' | 'pending' | 'retrying' | 'dead_letter';
  attempts: number;
  occurredAt: string;
  nextAttemptAt: string | null;
  error: string | null;
}

export interface SubscriptionHealthListResponse {
  summary: SubscriptionHealthSummary;
  items: SubscriptionHealthItem[];
}

export interface SubscriptionHealthDetailResponse extends SubscriptionHealthItem {
  recentEvents: SubscriptionHealthSample[];
}

export interface ReplayAllResult {
  attempted: number;
  succeeded: number;
  failed: number;
}

function parseHealthStatus(raw: string): SubscriptionHealthStatus {
  const normalized = raw.trim().toLowerCase();
  if (!(HEALTH_STATUSES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--status must be one of: ${HEALTH_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as SubscriptionHealthStatus;
}

function colorHealth(health: string): string {
  switch (health) {
    case 'healthy':
      return chalk.green(health);
    case 'degraded':
      return chalk.yellow(health);
    case 'failing':
      return chalk.red(health);
    case 'idle':
    default:
      return chalk.gray(health);
  }
}

function colorOutcome(outcome: string): string {
  switch (outcome) {
    case 'delivered':
      return chalk.green(outcome);
    case 'pending':
    case 'retrying':
      return chalk.yellow(outcome);
    case 'dead_letter':
      return chalk.red(outcome);
    default:
      return chalk.gray(outcome);
  }
}

function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '-';
  const text = `${rate}%`;
  if (rate >= 95) return chalk.green(text);
  if (rate >= 50) return chalk.yellow(text);
  return chalk.red(text);
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function truncateText(text: string | null | undefined, maxLen = 60): string {
  if (!text) return '-';
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function sanitizeHealthSample(
  sample: SubscriptionHealthSample,
): SubscriptionHealthSample {
  return {
    ...sample,
    ...(typeof sample.error === 'string'
      ? { error: redactUrlUserInfo(sample.error) }
      : {}),
  };
}

function sanitizeHealthItem<T extends SubscriptionHealthItem>(item: T): T {
  const maybeExtra = item as T & {
    error?: string | null;
    recentEvents?: SubscriptionHealthSample[];
  };
  return {
    ...item,
    ...(typeof item.url === 'string' ? { url: redactUrlUserInfo(item.url) } : {}),
    ...(typeof item.lastError === 'string'
      ? { lastError: redactUrlUserInfo(item.lastError) }
      : {}),
    ...(typeof maybeExtra.error === 'string'
      ? { error: redactUrlUserInfo(maybeExtra.error) }
      : {}),
    ...(Array.isArray(maybeExtra.recentEvents)
      ? { recentEvents: maybeExtra.recentEvents.map(sanitizeHealthSample) }
      : {}),
  };
}

function sanitizeHealthDetail(
  detail: SubscriptionHealthDetailResponse,
): SubscriptionHealthDetailResponse {
  return sanitizeHealthItem(detail);
}

function sanitizeHealthList(
  data: SubscriptionHealthListResponse,
): SubscriptionHealthListResponse {
  return {
    ...data,
    ...(Array.isArray(data.items)
      ? { items: data.items.map(sanitizeHealthItem) }
      : {}),
  };
}

export function subscriptionsCommand(): Command {
  const cmd = new Command('subscriptions').description(
    'Inspect outbound event subscription delivery health and replay dead letters',
  );

  // acf subscriptions health [id]
  cmd
    .command('health [id]')
    .description(
      'Show delivery health overview for all visible subscriptions, or detailed health + recent samples for one subscription ID',
    )
    .option(
      '--status <status>',
      'Filter overview list by health status (healthy | degraded | failing | idle)',
      parseHealthStatus,
    )
    .option('--event-type <type>', 'Filter overview list by subscribed event type')
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (
        id: string | undefined,
        opts: {
          status?: SubscriptionHealthStatus;
          eventType?: string;
          json?: boolean;
        },
      ) => {
        if (id && (opts.status || opts.eventType)) {
          emitUsageError(
            '--status and --event-type only apply to the overview list (omit <id> to filter)',
          );
        }

        if (id) {
          const spinner = ora(`Fetching health for subscription ${id}…`).start();
          try {
            const encodedId = encodePathParam(id, 'id');
            const detail = sanitizeHealthDetail(
              await get<SubscriptionHealthDetailResponse>(
                `/event-subscriptions/${encodedId}/health`,
              ),
            );
            spinner.stop();
            if (opts.json) {
              console.log(JSON.stringify(detail));
              return;
            }

            console.log(
              `${chalk.bold('Subscription:')} ${detail.subscriptionId}  ${colorHealth(detail.status)}  ${detail.enabled ? chalk.green('enabled') : chalk.gray('disabled')}`,
            );
            console.log(chalk.gray(`  URL                 : ${detail.url}`));
            console.log(
              chalk.gray(
                `  Events              : ${(detail.eventTypes ?? []).join(', ') || '-'}`,
              ),
            );
            console.log(
              `  24h Delivery        : ${formatRate(detail.successRate24h)} ` +
                chalk.gray(
                  `(delivered ${detail.delivered24h ?? 0}, failed ${detail.failed24h ?? 0})`,
                ),
            );
            console.log(
              chalk.gray(
                `  Queue / Dead Letters: pending ${detail.pendingCount ?? 0}  retrying ${detail.retryingCount ?? 0}  dead-letters ${detail.deadLetterCount ?? 0}  consecutive-failures ${detail.consecutiveFailures ?? 0}`,
              ),
            );
            console.log(
              chalk.gray(
                `  Last Delivered      : ${formatTime(detail.lastDeliveredAt)}  |  Last Failed: ${formatTime(detail.lastFailedAt)}`,
              ),
            );
            if (detail.lastError) {
              console.log(chalk.red(`  Last Error          : ${detail.lastError}`));
            }

            const samples = detail.recentEvents ?? [];
            if (samples.length === 0) {
              console.log(chalk.gray('\nRecent events: none'));
              return;
            }
            console.log('');
            console.log(chalk.bold(`Recent Events (${samples.length})`));
            const table = new Table({
              head: ['Time', 'Event', 'Source', 'Outcome', 'Attempts', 'Error'],
              style: { head: ['cyan'] },
            });
            for (const s of samples) {
              table.push([
                formatTime(s.occurredAt),
                s.eventType,
                s.source,
                colorOutcome(s.outcome),
                String(s.attempts ?? 0),
                truncateText(s.error, 48),
              ]);
            }
            console.log(table.toString());
          } catch (e: unknown) {
            emitError('Failed to fetch subscription health', e, { spinner });
          }
          return;
        }

        const spinner = ora('Fetching event subscription health…').start();
        try {
          const data = sanitizeHealthList(
            await get<SubscriptionHealthListResponse>(
              '/event-subscriptions/health',
              {
                status: opts.status,
                eventType: opts.eventType,
              },
            ),
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }

          const s = data.summary;
          if (s) {
            console.log(
              `${chalk.bold('Subscriptions:')} ${s.totalSubscriptions} total (${s.enabledSubscriptions} enabled)  ` +
                `${chalk.green(`${s.healthyCount} healthy`)}  ` +
                `${chalk.yellow(`${s.degradedCount} degraded`)}  ` +
                `${chalk.red(`${s.failingCount} failing`)}  ` +
                `${chalk.gray(`${s.idleCount} idle`)}`,
            );
            console.log(
              chalk.gray(
                `In-flight: pending ${s.totalPendingCount}  retrying ${s.totalRetryingCount}  dead-letters ${s.totalDeadLetterCount}`,
              ),
            );
          }

          const items = data.items ?? [];
          if (items.length === 0) {
            console.log(chalk.gray('\nNo event subscriptions match the current filter.'));
            return;
          }

          console.log('');
          const table = new Table({
            head: ['ID', 'Status', 'Enabled', '24h Rate', 'Pending/Retry', 'Dead Letters', 'URL'],
            style: { head: ['cyan'] },
          });
          for (const item of items) {
            table.push([
              item.subscriptionId,
              colorHealth(item.status),
              item.enabled ? chalk.green('yes') : chalk.gray('no'),
              formatRate(item.successRate24h),
              `${item.pendingCount ?? 0}/${item.retryingCount ?? 0}`,
              item.deadLetterCount > 0
                ? chalk.red(String(item.deadLetterCount))
                : '0',
              truncateText(item.url, 48),
            ]);
          }
          console.log(table.toString());
        } catch (e: unknown) {
          emitError('Failed to fetch event subscription health', e, { spinner });
        }
      },
    );

  // acf subscriptions replay-all <id>
  cmd
    .command('replay-all <id>')
    .description('Batch-replay up to the 50 most recent dead letters for an event subscription')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { json?: boolean }) => {
      const spinner = ora(`Replaying dead letters for subscription ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'id');
        const result = await post<ReplayAllResult>(
          `/event-subscriptions/${encodedId}/dead-letters/replay-all`,
        );
        if (opts.json) {
          spinner.stop();
          console.log(JSON.stringify(result));
          if (result.failed > 0) {
            process.exitCode = 1;
          }
          return;
        }

        if (result.attempted === 0) {
          spinner.succeed('No dead letters to replay.');
          return;
        }
        if (result.failed === 0) {
          spinner.succeed(
            `Replayed ${result.succeeded}/${result.attempted} dead letter(s) successfully`,
          );
          return;
        }
        spinner.warn(
          `Replay finished with failures: ${result.succeeded} succeeded, ${result.failed} failed (${result.attempted} attempted)`,
        );
        process.exitCode = 1;
      } catch (e: unknown) {
        emitError('Failed to replay dead letters', e, { spinner });
      }
    });

  return cmd;
}
