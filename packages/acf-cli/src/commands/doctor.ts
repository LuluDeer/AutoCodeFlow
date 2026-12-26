/**
 * `acf doctor` — zero-cost, read-only control-plane self-check across 7
 * diagnostic domains (ADMIN).
 *
 * Route:
 *   GET /health/doctor[?checks=csv]
 *
 * Deterministic CI exit codes:
 *   0 — overallState is `ok` or `warn` (or non-problem)
 *   1 — overallState is `problem` (or non-network server error)
 *   2 — invalid CLI usage
 *   3 — authentication failure (401)
 *   4 — connection / network failure (cannot reach control plane; EXIT_CODES.NETWORK)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { classifyApiError, get } from '../client.js';
import { emitError } from '../ui.js';

export const DOCTOR_CHECK_IDS = [
  'infra',
  'key_pools',
  'route_coverage',
  'pricing_coverage',
  'credentials',
  'mcp',
  'encryption',
] as const;

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];
export type DoctorState = 'ok' | 'warn' | 'problem' | 'unknown';

const DOCTOR_CHECK_ID_SET: ReadonlySet<string> = new Set(DOCTOR_CHECK_IDS);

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

export function doctorCommand(): Command {
  return new Command('doctor')
    .description(
      'Zero-cost read-only control-plane self-check across 7 domains (exit 0 ok/warn, 1 problem, 4 network unreachable)',
    )
    .option(
      '--checks <csv>',
      `Comma-separated checks to run (${DOCTOR_CHECK_IDS.join(',')})`,
      parseChecksCsv,
    )
    .option('--json', 'Emit raw JSON report (CI-consumable, no table)')
    .action(async (opts: { checks?: string; json?: boolean }) => {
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
    });
}
