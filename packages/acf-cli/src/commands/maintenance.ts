/**
 * Wave 51 — `acf maintenance`: Enterprise maintenance windows & release-freeze calendar.
 *
 * Routes (verified against apps/admin-api/src/modules/maintenance-windows/):
 *   GET /maintenance-windows           (ListMaintenanceWindowsQueryDto)
 *   GET /maintenance-windows/active    (EvaluateActiveWindowQueryDto)
 *   GET /maintenance-windows/calendar  (MaintenanceCalendarQueryDto)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get } from '../client.js';
import { intOption, pageOption } from '../args.js';
import { emitError, emitUsageError } from '../ui.js';

export const MAINTENANCE_MODES = ['freeze_block', 'require_approval', 'advisory'] as const;
export type MaintenanceMode = (typeof MAINTENANCE_MODES)[number];

export const MAINTENANCE_SCHEDULE_TYPES = ['one_time', 'recurring'] as const;
export type MaintenanceScheduleType = (typeof MAINTENANCE_SCHEDULE_TYPES)[number];

export interface MaintenanceWindowItem {
  id: string;
  name: string;
  description?: string | null;
  mode: MaintenanceMode | string;
  scheduleType: MaintenanceScheduleType | string;
  enabled: boolean;
  timezone: string;
  startsAt?: string | null;
  endsAt?: string | null;
  cronExpr?: string | null;
  durationMinutes?: number | null;
  projectId?: string | null;
  taskTags?: string[];
  allowEmergencyOverride?: boolean;
}

export interface MaintenanceWindowListResponse {
  items: MaintenanceWindowItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ActiveMatchedWindow {
  id: string;
  name: string;
  mode: MaintenanceMode | string;
  scheduleType: MaintenanceScheduleType | string;
  timezone: string;
  projectId: string | null;
  taskTags: string[];
  allowEmergencyOverride: boolean;
  activeStartsAt: string;
  activeEndsAt: string;
}

export interface ActiveWindowEvaluation {
  evaluatedAt: string;
  projectId: string | null;
  tags: string[];
  active: boolean;
  effectiveMode: MaintenanceMode | string | null;
  blocked: boolean;
  requiresApproval: boolean;
  allowEmergencyOverride: boolean;
  nextClearAt: string | null;
  matchedWindows: ActiveMatchedWindow[];
}

export interface CalendarWindowOccurrence {
  windowId: string;
  name: string;
  mode: MaintenanceMode | string;
  scheduleType: MaintenanceScheduleType | string;
  enabled: boolean;
  timezone: string;
  projectId: string | null;
  occurrenceStartsAt?: string;
  occurrenceEndsAt: string;
  collidingTaskCount: number;
  collidingExecutionCount: number;
}

export interface CalendarDayBucket {
  date: string;
  activeWindowCount: number;
  collidingTaskCount: number;
  collidingExecutionCount: number;
  modes: Array<MaintenanceMode | string>;
}

export interface MaintenanceCalendarSummary {
  totalWindows: number;
  totalOccurrences: number;
  totalScheduledTasksScanned: number;
  collidingTaskCount: number;
  totalCollidingExecutions: number;
  blockedExecutions: number;
  approvalRequiredExecutions: number;
  advisoryExecutions: number;
  truncatedTasks: boolean;
}

export interface MaintenanceCalendarResponse {
  rangeStart: string;
  rangeEnd: string;
  rangeDays: number;
  projectId: string | null;
  summary: MaintenanceCalendarSummary;
  windows: CalendarWindowOccurrence[];
  collidingTasks: Array<{
    taskId: string;
    taskName: string;
    collidingRunsCount: number;
    blockedRunsCount: number;
    approvalRequiredRunsCount: number;
  }>;
  dailyBuckets: CalendarDayBucket[];
}

function parseMode(raw: string): MaintenanceMode {
  const normalized = raw.trim().toLowerCase();
  if (!(MAINTENANCE_MODES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--mode must be one of: ${MAINTENANCE_MODES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as MaintenanceMode;
}

function parseScheduleType(raw: string): MaintenanceScheduleType {
  const normalized = raw.trim().toLowerCase();
  if (!(MAINTENANCE_SCHEDULE_TYPES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--schedule-type must be one of: ${MAINTENANCE_SCHEDULE_TYPES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as MaintenanceScheduleType;
}

function parseIsoDate(raw: string, flag: string): Date {
  const d = new Date(raw.trim());
  if (Number.isNaN(d.getTime())) {
    emitUsageError(`${flag} must be a valid ISO 8601 timestamp (got "${raw}")`);
  }
  return d;
}

function formatMode(mode: string | null | undefined): string {
  if (!mode) return chalk.green('none');
  if (mode === 'freeze_block') return chalk.red('freeze_block');
  if (mode === 'require_approval') return chalk.yellow('require_approval');
  if (mode === 'advisory') return chalk.cyan('advisory');
  return chalk.gray(mode);
}

function formatSchedule(w: MaintenanceWindowItem): string {
  if (w.scheduleType === 'recurring') {
    const dur = typeof w.durationMinutes === 'number' ? ` (${w.durationMinutes}m)` : '';
    return `${w.cronExpr ?? '-'}${dur}`;
  }
  const start = w.startsAt ? w.startsAt.slice(0, 16) : '?';
  const end = w.endsAt ? w.endsAt.slice(0, 16) : '?';
  return `${start} → ${end}`;
}

export function maintenanceCommand(): Command {
  const cmd = new Command('maintenance').description(
    'Inspect enterprise maintenance windows, active release freezes, and calendar collisions',
  );

  // acf maintenance list
  cmd
    .command('list')
    .description('List configured maintenance windows and release-freeze rules')
    .option('--project <projectId>', 'Filter by project UUID (includes global windows by default)')
    .option('--no-global', 'Exclude global maintenance windows when --project is specified')
    .option(
      '--mode <mode>',
      `Filter by policy mode: ${MAINTENANCE_MODES.join(' | ')}`,
      parseMode,
    )
    .option(
      '--schedule-type <type>',
      `Filter by schedule type: ${MAINTENANCE_SCHEDULE_TYPES.join(' | ')}`,
      parseScheduleType,
    )
    .option('--enabled', 'Only show enabled windows')
    .option('--disabled', 'Only show disabled windows')
    .option('-q, --search <text>', 'Search by name or description (max 100 chars)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Items per page (1..200)', intOption('--page-size', 1, 200), 50)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        project?: string;
        global?: boolean;
        mode?: MaintenanceMode;
        scheduleType?: MaintenanceScheduleType;
        enabled?: boolean;
        disabled?: boolean;
        search?: string;
        page: number;
        pageSize: number;
        json?: boolean;
      }) => {
        if (opts.enabled && opts.disabled) {
          emitUsageError('Choose either --enabled or --disabled (not both)');
        }
        if (opts.search && opts.search.length > 100) {
          emitUsageError(`--search is limited to 100 characters (got ${opts.search.length})`);
        }
        const spinner = ora('Fetching maintenance windows…').start();
        try {
          const data = await get<MaintenanceWindowListResponse>('/maintenance-windows', {
            projectId: opts.project,
            includeGlobal: opts.global === false ? false : undefined,
            mode: opts.mode,
            scheduleType: opts.scheduleType,
            enabled: opts.enabled ? true : opts.disabled ? false : undefined,
            search: opts.search,
            page: opts.page,
            pageSize: opts.pageSize,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const items = data.items ?? [];
          if (items.length === 0) {
            console.log(chalk.gray('No maintenance windows matched.'));
            return;
          }
          const table = new Table({
            head: ['Name', 'Mode', 'Schedule', 'Enabled', 'Scope', 'TZ', 'ID'],
            style: { head: ['cyan'] },
          });
          for (const w of items) {
            table.push([
              w.name,
              formatMode(w.mode),
              formatSchedule(w),
              w.enabled ? chalk.green('yes') : chalk.gray('no'),
              w.projectId ?? 'global',
              w.timezone ?? 'UTC',
              w.id,
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(`Total: ${data.total ?? items.length}  page ${data.page ?? opts.page}`),
          );
        } catch (e: unknown) {
          emitError('Failed to list maintenance windows', e, { spinner, json: opts.json });
        }
      },
    );

  // acf maintenance active
  cmd
    .command('active')
    .description('Evaluate active maintenance windows and effective release policy right now (or at --at)')
    .option('--project <projectId>', 'Project UUID to evaluate (omit for global windows only)')
    .option('--tags <csv>', 'Comma-separated task tags for OR-intersection matching (e.g. prod,billing)')
    .option('--at <iso>', 'Evaluation timestamp in ISO 8601 (default: now)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        project?: string;
        tags?: string;
        at?: string;
        json?: boolean;
      }) => {
        const atIso = opts.at ? parseIsoDate(opts.at, '--at').toISOString() : undefined;
        const tags = opts.tags
          ? opts.tags
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .join(',')
          : undefined;
        const spinner = ora('Evaluating active maintenance windows…').start();
        try {
          const data = await get<ActiveWindowEvaluation>('/maintenance-windows/active', {
            projectId: opts.project,
            tags,
            at: atIso,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const banner = data.active
            ? `${chalk.bold('ACTIVE')} (${formatMode(data.effectiveMode)})`
            : chalk.green('CLEAR (no active maintenance window)');
          console.log(`${chalk.bold('Maintenance Status :')} ${banner}`);
          console.log(chalk.gray(`  Evaluated At       : ${data.evaluatedAt}`));
          console.log(
            `  Blocked            : ${data.blocked ? chalk.red('yes') : chalk.green('no')}   ` +
              `Approval Required: ${data.requiresApproval ? chalk.yellow('yes') : chalk.gray('no')}   ` +
              `Emergency Override: ${data.allowEmergencyOverride ? chalk.green('allowed') : chalk.red('disallowed')}`,
          );
          if (data.nextClearAt) {
            console.log(chalk.gray(`  Next Clear At      : ${data.nextClearAt}`));
          }
          const matched = data.matchedWindows ?? [];
          if (matched.length > 0) {
            const table = new Table({
              head: ['Window', 'Mode', 'Starts At', 'Ends At', 'Override', 'ID'],
              style: { head: ['cyan'] },
            });
            for (const m of matched) {
              table.push([
                m.name,
                formatMode(m.mode),
                m.activeStartsAt,
                m.activeEndsAt,
                m.allowEmergencyOverride ? chalk.green('yes') : chalk.red('no'),
                m.id,
              ]);
            }
            console.log(table.toString());
          }
        } catch (e: unknown) {
          emitError('Failed to evaluate active maintenance windows', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf maintenance calendar [--days 14]
  cmd
    .command('calendar')
    .description('Show maintenance window calendar timeline and scheduled-task collisions (up to 31 days)')
    .option('--days <n>', 'Calendar horizon in days (1..31, default: 7)', intOption('--days', 1, 31), 7)
    .option('--start <iso>', 'Calendar start timestamp in ISO 8601 (default: now)')
    .option('--project <projectId>', 'Optional project UUID scope filter (includes global windows)')
    .option('--include-disabled', 'Include disabled windows in timeline output')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        days: number;
        start?: string;
        project?: string;
        includeDisabled?: boolean;
        json?: boolean;
      }) => {
        const startDate = opts.start ? parseIsoDate(opts.start, '--start') : new Date();
        const endDate = new Date(startDate.getTime() + opts.days * 24 * 60 * 60 * 1000);
        const spinner = ora(`Fetching ${opts.days}-day maintenance calendar…`).start();
        try {
          const data = await get<MaintenanceCalendarResponse>('/maintenance-windows/calendar', {
            start: startDate.toISOString(),
            end: endDate.toISOString(),
            projectId: opts.project,
            includeDisabled: opts.includeDisabled ? true : undefined,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const s = data.summary;
          console.log(
            `${chalk.bold('Maintenance Calendar')} (${data.rangeStart} → ${data.rangeEnd}, ${data.rangeDays}d)`,
          );
          if (s) {
            console.log(
              `  Windows: ${s.totalWindows} (${s.totalOccurrences} occurrences)  ` +
                `Colliding Tasks: ${s.collidingTaskCount}/${s.totalScheduledTasksScanned}  ` +
                `Blocked Runs: ${s.blockedExecutions > 0 ? chalk.red(String(s.blockedExecutions)) : chalk.gray('0')}  ` +
                `Approval Runs: ${s.approvalRequiredExecutions > 0 ? chalk.yellow(String(s.approvalRequiredExecutions)) : chalk.gray('0')}`,
            );
          }

          const buckets = (data.dailyBuckets ?? []).filter(
            (b) => b.activeWindowCount > 0 || b.collidingExecutionCount > 0,
          );
          if (buckets.length > 0) {
            const table = new Table({
              head: ['Date (UTC)', 'Windows', 'Colliding Tasks', 'Colliding Runs', 'Modes'],
              style: { head: ['cyan'] },
            });
            for (const b of buckets) {
              table.push([
                b.date,
                String(b.activeWindowCount),
                String(b.collidingTaskCount),
                String(b.collidingExecutionCount),
                b.modes.map((m) => formatMode(m)).join(', ') || '-',
              ]);
            }
            console.log(table.toString());
          } else {
            console.log(chalk.gray('No active maintenance occurrences in this horizon.'));
          }

          const colliding = data.collidingTasks ?? [];
          if (colliding.length > 0) {
            console.log(chalk.bold(`Colliding Tasks (${colliding.length})`));
            const taskTable = new Table({
              head: ['Task', 'Colliding', 'Blocked', 'Approval', 'Task ID'],
              style: { head: ['cyan'] },
            });
            for (const t of colliding) {
              taskTable.push([
                t.taskName,
                String(t.collidingRunsCount),
                String(t.blockedRunsCount),
                String(t.approvalRequiredRunsCount),
                t.taskId,
              ]);
            }
            console.log(taskTable.toString());
          }
        } catch (e: unknown) {
          emitError('Failed to fetch maintenance calendar', e, { spinner, json: opts.json });
        }
      },
    );

  return cmd;
}
