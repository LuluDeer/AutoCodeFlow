/**
 * `acf doctor` — zero-cost, read-only control-plane self-check across 7
 * diagnostic domains, plus idempotent auto-remediation via `--fix` (ADMIN).
 *
 * Routes:
 *   GET  /health/doctor[?checks=csv]
 *   POST /health/doctor/fix
 *
 * Deterministic CI exit codes:
 *   0 — overallState is `ok` or `warn` (or `--fix` succeeded / dry-run completed)
 *   1 — overallState is `problem` (or non-network server error)
 *   2 — invalid CLI usage (or missing `--yes` in non-interactive `--fix`)
 *   3 — authentication failure (401)
 *   4 — connection / network failure (cannot reach control plane; EXIT_CODES.NETWORK)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { intOption } from '../args.js';
import { classifyApiError, get, post } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { confirmDestructive, emitError, emitUsageError } from '../ui.js';

export const DOCTOR_CHECK_IDS = [
  'infra',
  'key_pools',
  'route_coverage',
  'pricing_coverage',
  'credentials',
  'mcp',
  'encryption',
] as const;

export const DOCTOR_FIX_ACTION_IDS = [
  'expire_stale_im_pairings',
  'expire_stale_node_pairings',
  'clear_stale_resume_markers',
  'prune_expired_durable_approvals',
] as const;

export const MIN_RESUME_MARKER_TTL_HOURS = 1;
export const MAX_RESUME_MARKER_TTL_HOURS = 8760;

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];
export type DoctorFixActionId = (typeof DOCTOR_FIX_ACTION_IDS)[number];
export type DoctorFixActionStatus = 'would_fix' | 'fixed' | 'noop' | 'skipped' | string;
export type DoctorState = 'ok' | 'warn' | 'problem' | 'unknown';

const DOCTOR_CHECK_ID_SET: ReadonlySet<string> = new Set(DOCTOR_CHECK_IDS);
const DOCTOR_FIX_ACTION_ID_SET: ReadonlySet<string> = new Set(DOCTOR_FIX_ACTION_IDS);

export interface DoctorFixActionResult {
  actionId: DoctorFixActionId | string;
  status: DoctorFixActionStatus;
  affectedCount: number;
  summary: string;
}

export interface DoctorFixReport {
  dryRun: boolean;
  executedAt: string;
  actions: DoctorFixActionResult[];
}

export interface DoctorCheckItem {
  id: DoctorCheckId | string;
  title: string;
  state: DoctorState;
  summary: string;
  remediation?: string;
  durationMs: number;
  metrics?: Record<string, unknown>;
}

export interface DoctorCounts {
  total: number;
  ok: number;
  warn: number;
  problem: number;
  unknown: number;
}

export interface DoctorReport {
  generatedAt: string;
  overallState: DoctorState;
  readOnly: boolean;
  configFingerprint: string;
  checksExecuted: string[];
  counts: DoctorCounts;
  checks: DoctorCheckItem[];
  summaryMarkdown?: string;
}

function parseChecksCsv(raw: string): string {
  const parts = raw
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  if (parts.length === 0) {
    throw new InvalidArgumentError(
      `--checks must specify at least one check ID (${DOCTOR_CHECK_IDS.join(', ')})`,
    );
  }
  const unknown = parts.filter((token) => !DOCTOR_CHECK_ID_SET.has(token));
  if (unknown.length > 0) {
    throw new InvalidArgumentError(
      `Unknown --checks ID(s): ${unknown.join(', ')} — valid: ${DOCTOR_CHECK_IDS.join(', ')}`,
    );
  }
  const picked = new Set(parts);
  return DOCTOR_CHECK_IDS.filter((id) => picked.has(id)).join(',');
}

function colorDoctorState(state: string): string {
  switch (state) {
    case 'ok':
      return chalk.green(state);
    case 'warn':
      return chalk.yellow(state);
    case 'problem':
      return chalk.bold(chalk.red(state));
    case 'unknown':
    default:
      return chalk.gray(state);
  }
}

function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-';
  return `${Math.round(ms)}ms`;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function parseFixActionsCsv(raw: string): DoctorFixActionId[] {
  const parts = raw
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  if (parts.length === 0) {
    throw new InvalidArgumentError(
      `--actions must specify at least one fix action ID (${DOCTOR_FIX_ACTION_IDS.join(', ')})`,
    );
  }
  const unknown = parts.filter((token) => !DOCTOR_FIX_ACTION_ID_SET.has(token));
  if (unknown.length > 0) {
    throw new InvalidArgumentError(
      `Unknown --actions ID(s): ${unknown.join(', ')} — valid: ${DOCTOR_FIX_ACTION_IDS.join(', ')}`,
    );
  }
  const picked = new Set(parts);
  return DOCTOR_FIX_ACTION_IDS.filter((id) => picked.has(id));
}

function colorFixStatus(status: string): string {
  switch (status) {
    case 'fixed':
      return chalk.green(status);
    case 'would_fix':
      return chalk.yellow(status);
    case 'noop':
    case 'skipped':
    default:
      return chalk.gray(status);
  }
}

function renderDoctorFixReport(report: DoctorFixReport, heading: string): void {
  const actions = report.actions ?? [];
  const totalAffected = actions.reduce(
    (sum, item) => sum + (typeof item.affectedCount === 'number' ? item.affectedCount : 0),
    0,
  );
  console.log(
    `${chalk.bold(heading)} ${report.dryRun ? chalk.yellow('[DRY RUN]') : chalk.green('[APPLIED]')}`,
  );
  console.log(
    chalk.gray(
      `  Executed At : ${formatTimestamp(report.executedAt)}  Total Affected: ${totalAffected}`,
    ),
  );
  if (actions.length > 0) {
    console.log('');
    const table = new Table({
      head: ['Action', 'Status', 'Affected', 'Summary'],
      style: { head: ['cyan'] },
    });
    for (const item of actions) {
      table.push([
        item.actionId,
        colorFixStatus(item.status),
        String(item.affectedCount ?? 0),
        redactCredentialText(item.summary || '-'),
      ]);
    }
    console.log(table.toString());
  } else {
    console.log(chalk.gray('\nNo fix actions were returned.'));
  }
}

export function doctorCommand(): Command {
  return new Command('doctor')
    .description(
      'Zero-cost read-only control-plane self-check across 7 domains, or idempotent auto-remediation with --fix (exit 0 ok/warn, 1 problem, 4 network unreachable)',
    )
    .option(
      '--checks <csv>',
      `Comma-separated checks to run (${DOCTOR_CHECK_IDS.join(',')})`,
      parseChecksCsv,
    )
    .option(
      '--fix',
      'Run idempotent control-plane auto-remediation (previews with dry-run first, confirms before writing)',
    )
    .option(
      '--actions <csv>',
      `Comma-separated fix actions for --fix (${DOCTOR_FIX_ACTION_IDS.join(',')})`,
      parseFixActionsCsv,
    )
    .option(
      '--ttl-hours <n>',
      `Retention window in hours for clear_stale_resume_markers (${MIN_RESUME_MARKER_TTL_HOURS}..${MAX_RESUME_MARKER_TTL_HOURS}, default 168)`,
      intOption('--ttl-hours', MIN_RESUME_MARKER_TTL_HOURS, MAX_RESUME_MARKER_TTL_HOURS),
    )
    .option('--dry-run', 'With --fix, preview impacted rows only without writing to the database')
    .option('-y, --yes', 'Skip interactive confirmation prompt when running --fix', false)
    .option('--json', 'Emit raw JSON report (CI-consumable, no table)')
    .action(
      async (opts: {
        checks?: string;
        fix?: boolean;
        actions?: DoctorFixActionId[];
        ttlHours?: number;
        dryRun?: boolean;
        yes?: boolean;
        json?: boolean;
      }) => {
        if (!opts.fix) {
          if (opts.actions !== undefined || opts.ttlHours !== undefined || opts.dryRun) {
            emitUsageError(
              '--actions, --ttl-hours, and --dry-run can only be used together with --fix',
            );
          }
        } else {
          if (opts.checks !== undefined) {
            emitUsageError(
              '--checks cannot be combined with --fix (use --actions <csv> to select fix actions)',
            );
          }

          const baseBody: {
            actions?: DoctorFixActionId[];
            resumeMarkerTtlHours?: number;
          } = {};
          if (opts.actions && opts.actions.length > 0) baseBody.actions = opts.actions;
          if (opts.ttlHours !== undefined) baseBody.resumeMarkerTtlHours = opts.ttlHours;

          const previewSpinner = ora('Previewing control-plane doctor fixes (dry-run)…').start();
          let preview: DoctorFixReport;
          try {
            preview = await post<DoctorFixReport>('/health/doctor/fix', {
              ...baseBody,
              dryRun: true,
            });
            previewSpinner.stop();
          } catch (e: unknown) {
            const scope =
              classifyApiError(e) === 'network'
                ? 'Failed to connect to control plane'
                : 'Failed to preview control-plane doctor fixes';
            emitError(scope, e, { spinner: previewSpinner, json: opts.json });
          }

          if (opts.dryRun) {
            if (opts.json) {
              console.log(JSON.stringify(preview));
              process.exitCode = 0;
              return;
            }
            renderDoctorFixReport(preview, 'Control-Plane Doctor Fix');
            console.log(
              chalk.gray('\nDry run complete — re-run without --dry-run to apply these fixes.'),
            );
            process.exitCode = 0;
            return;
          }

          const previewActions = preview.actions ?? [];
          const actionableActions = previewActions.filter(
            (a) => a.status === 'would_fix' || (typeof a.affectedCount === 'number' && a.affectedCount > 0),
          );
          const totalWouldFix = actionableActions.reduce(
            (sum, a) => sum + (typeof a.affectedCount === 'number' ? a.affectedCount : 0),
            0,
          );

          if (!opts.json) {
            renderDoctorFixReport(preview, 'Control-Plane Doctor Fix Preview');
            console.log('');
          }

          const confirmed = await confirmDestructive(
            `Apply control-plane doctor fix(es) (${totalWouldFix} row(s) across ${actionableActions.length} actionable item(s))?`,
            { yes: opts.yes },
          );
          if (!confirmed) return;

          const applySpinner = ora('Applying control-plane doctor fixes…').start();
          try {
            const applied = await post<DoctorFixReport>('/health/doctor/fix', {
              ...baseBody,
              dryRun: false,
            });
            applySpinner.stop();

            if (opts.json) {
              console.log(JSON.stringify(applied));
              process.exitCode = 0;
              return;
            }
            renderDoctorFixReport(applied, 'Control-Plane Doctor Fix');
            process.exitCode = 0;
            return;
          } catch (e: unknown) {
            const scope =
              classifyApiError(e) === 'network'
                ? 'Failed to connect to control plane'
                : 'Failed to apply control-plane doctor fixes';
            emitError(scope, e, { spinner: applySpinner, json: opts.json });
          }
        }

        const spinner = ora('Running control-plane doctor…').start();
        try {
          const report = opts.checks
            ? await get<DoctorReport>('/health/doctor', { checks: opts.checks })
            : await get<DoctorReport>('/health/doctor');
          spinner.stop();

          if (opts.json) {
            console.log(JSON.stringify(report));
            process.exitCode = report.overallState === 'problem' ? 1 : 0;
            return;
          }

          const checks = report.checks ?? [];
          const counts = report.counts ?? {
            total: checks.length,
            ok: checks.filter((c) => c.state === 'ok').length,
            warn: checks.filter((c) => c.state === 'warn').length,
            problem: checks.filter((c) => c.state === 'problem').length,
            unknown: checks.filter((c) => c.state === 'unknown').length,
          };

          console.log(
            `${chalk.bold('Control-Plane Doctor:')} ${colorDoctorState(report.overallState)}`,
          );
          console.log(
            chalk.gray(
              `  Config Fingerprint : ${report.configFingerprint || '-'}  (redacted SHA-256 prefix)`,
            ),
          );
          console.log(
            chalk.gray(
              `  Generated At       : ${formatTimestamp(report.generatedAt)}  (read-only, zero token cost)`,
            ),
          );
          console.log(
            `  Summary            : total=${counts.total}  ` +
              `${chalk.green(`ok=${counts.ok}`)}  ` +
              `${counts.warn > 0 ? chalk.yellow(`warn=${counts.warn}`) : chalk.gray(`warn=${counts.warn}`)}  ` +
              `${counts.problem > 0 ? chalk.red(`problem=${counts.problem}`) : chalk.gray(`problem=${counts.problem}`)}  ` +
              `${chalk.gray(`unknown=${counts.unknown}`)}`,
          );

          if (checks.length > 0) {
            console.log('');
            const table = new Table({
              head: ['Check', 'Title', 'State', 'Duration', 'Summary'],
              style: { head: ['cyan'] },
            });
            for (const item of checks) {
              table.push([
                item.id,
                item.title,
                colorDoctorState(item.state),
                formatDurationMs(item.durationMs),
                item.summary || '-',
              ]);
            }
            console.log(table.toString());
          } else {
            console.log(chalk.gray('\nNo diagnostic checks were returned.'));
          }

          const remediations = checks.filter(
            (c) => typeof c.remediation === 'string' && c.remediation.trim().length > 0,
          );
          if (remediations.length > 0) {
            console.log('');
            console.log(chalk.bold('Remediation'));
            for (const item of remediations) {
              console.log(`  ${chalk.yellow(`• [${item.id}]`)} ${item.remediation!.trim()}`);
            }
          }

          process.exitCode = report.overallState === 'problem' ? 1 : 0;
        } catch (e: unknown) {
          const scope =
            classifyApiError(e) === 'network'
              ? 'Failed to connect to control plane'
              : 'Failed to run control-plane doctor';
          emitError(scope, e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );
}
