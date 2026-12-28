/**
 * Wave 56 CLI-1 — `acf chaos`: LLM Failover Chaos Simulator & CI Resilience Gate.
 *
 * Route (aligned with `apps/admin-api/src/modules/llm-gateway/fallback-simulator/`):
 *   POST /admin/llm-gateway/fallback-simulator/run
 *
 * 100% read-only chaos simulation: never mutates provider configs, never sends
 * upstream inference traffic, and never deducts budgets.
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { post } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { emitError } from '../ui.js';

export type FallbackWorkloadStatus =
  | 'healthy_primary'
  | 'degraded_failover'
  | 'outage_503';

export interface FallbackTargetSummary {
  providerId: string;
  model: string;
  vendor?: string;
  estimatedCostPer1M?: number;
  estimatedLatencyMs?: number;
  effectiveLatencyMs?: number;
  capabilityTierScore?: number;
}

export interface FallbackWorkloadResult {
  id: string;
  name: string;
  kind: string;
  status: FallbackWorkloadStatus | string;
  critical?: boolean;
  trafficWeight?: number;
  strategy?: string;
  isSpof?: boolean;
  singleVendorRisk?: boolean;
  primaryTarget?: FallbackTargetSummary | null;
  selectedTarget?: FallbackTargetSummary | null;
  latencyDeltaMs?: number;
  costDeltaPct?: number;
  hops?: unknown[];
  remediationHint?: string | null;
}

export interface FallbackSimulatorScenario {
  disabledProviders: string[];
  rateLimitedModels: string[];
  latencyPenaltyByProviderMs?: Record<string, number>;
  budgetMode?: string;
}

export interface FallbackSimulatorRequestBody {
  disabledProviders?: string[];
  rateLimitedModels?: string[];
  includeLiveWorkloads?: boolean;
}

export interface FallbackSimulatorResponse {
  readOnly: boolean;
  configSource: string;
  budgetMode: string;
  resilienceScore: number;
  survivingPct: number;
  totalWorkloads: number;
  survivingCount: number;
  healthyPrimaryCount: number;
  degradedFailoverCount: number;
  outageCount: number;
  spofCount: number;
  projectedLatencyDeltaMs: number;
  projectedCostDeltaPct: number;
  workloads: FallbackWorkloadResult[];
  remediationHints: string[];
  providers?: unknown[];
  scenario?: FallbackSimulatorScenario;
  simulatedAt: string;
}

/**
 * Parse repeatable or comma-separated string list options (`--disable-provider`, `--rate-limit-model`).
 */
export function collectChaosListOption(
  flag: string,
): (raw: string, previous: string[]) => string[] {
  return (raw: string, previous: string[] = []): string[] => {
    const parts = String(raw)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      throw new InvalidArgumentError(`${flag} cannot be blank`);
    }
    const next = [...previous];
    for (const item of parts) {
      if (!next.includes(item)) next.push(item);
    }
    return next;
  };
}

/**
 * Resolve effective 503 outage count from the simulator response.
 */
export function resolveOutageCount(res: FallbackSimulatorResponse): number {
  if (typeof res.outageCount === 'number' && Number.isFinite(res.outageCount)) {
    return res.outageCount;
  }
  const workloads = Array.isArray(res.workloads) ? res.workloads : [];
  return workloads.filter((w) => w.status === 'outage_503').length;
}

/**
 * Compute CI exit code for `acf chaos llm-failover`.
 * Exits `1` when `--fail-on-outage` is set and `outageCount > 0`; otherwise `0`.
 */
export function evaluateChaosExitCode(
  res: FallbackSimulatorResponse,
  failOnOutage: boolean,
): 0 | 1 {
  if (!failOnOutage) return 0;
  return resolveOutageCount(res) > 0 ? 1 : 0;
}

function colorResilienceScore(score: number): string {
  const label = `${score}/100`;
  if (score >= 85) return chalk.bold(chalk.green(label));
  if (score >= 60) return chalk.bold(chalk.yellow(label));
  return chalk.bold(chalk.red(label));
}

function colorWorkloadStatus(status: string): string {
  switch (status) {
    case 'healthy_primary':
      return chalk.green('healthy_primary');
    case 'degraded_failover':
      return chalk.yellow('degraded_failover');
    case 'outage_503':
      return chalk.bold(chalk.red('outage_503'));
    default:
      return chalk.gray(status);
  }
}

function formatTarget(target: FallbackTargetSummary | null | undefined): string {
  if (!target) return chalk.red('NONE (503)');
  const provider = target.providerId || target.vendor || '?';
  const model = target.model || '?';
  return `${provider}/${model}`;
}

function formatLatencyDelta(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms === 0) return '0ms';
  const sign = ms > 0 ? '+' : '';
  const text = `${sign}${Math.round(ms)}ms`;
  return ms > 0 ? chalk.yellow(text) : chalk.green(text);
}

function formatCostDelta(pct: number | null | undefined): string {
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct === 0) return '0%';
  const sign = pct > 0 ? '+' : '';
  const text = `${sign}${pct.toFixed(1)}%`;
  return pct > 0 ? chalk.yellow(text) : chalk.green(text);
}

export function chaosCommand(): Command {
  const cmd = new Command('chaos').description(
    'Run read-only resilience and failover chaos simulations for CI gates',
  );

  // acf chaos llm-failover [--disable-provider <p>] [--rate-limit-model <m>] [--fail-on-outage] [--json]
  cmd
    .command('llm-failover')
    .description(
      'Simulate LLM provider outages and model rate-limits via POST /admin/llm-gateway/fallback-simulator/run (exits 1 with --fail-on-outage when outageCount > 0)',
    )
    .option(
      '--disable-provider <provider>',
      'Simulate full outage of a provider ID or vendor (repeatable or comma-separated)',
      collectChaosListOption('--disable-provider'),
      [],
    )
    .option(
      '--rate-limit-model <model>',
      'Simulate HTTP 429 rate-limit on a model name or glob pattern (e.g. gpt-4o*; repeatable or comma-separated)',
      collectChaosListOption('--rate-limit-model'),
      [],
    )
    .option(
      '--fail-on-outage',
      'Exit with status 1 if any workload suffers a 503 outage (CI chaos gate)',
      false,
    )
    .option('--json', 'Emit raw JSON simulation report (CI-consumable, no table)')
    .action(
      async (opts: {
        disableProvider: string[];
        rateLimitModel: string[];
        failOnOutage?: boolean;
        json?: boolean;
      }) => {
        const body: FallbackSimulatorRequestBody = {
          includeLiveWorkloads: true,
        };
        if (opts.disableProvider.length > 0) {
          body.disabledProviders = opts.disableProvider;
        }
        if (opts.rateLimitModel.length > 0) {
          body.rateLimitedModels = opts.rateLimitModel;
        }

        const spinner = opts.json
          ? undefined
          : ora('Running LLM failover chaos simulation…').start();
        try {
          const result = await post<FallbackSimulatorResponse>(
            '/admin/llm-gateway/fallback-simulator/run',
            body,
          );
          spinner?.stop();

          const outageCount = resolveOutageCount(result);
          const exitCode = evaluateChaosExitCode(
            result,
            Boolean(opts.failOnOutage),
          );

          if (opts.json) {
            console.log(JSON.stringify(result));
            process.exitCode = exitCode;
            return;
          }

          const score =
            typeof result.resilienceScore === 'number'
              ? result.resilienceScore
              : 0;
          const total = result.totalWorkloads ?? result.workloads?.length ?? 0;
          const surviving = result.survivingCount ?? Math.max(0, total - outageCount);
          const spofCount = result.spofCount ?? 0;

          console.log(
            `${chalk.bold('LLM Failover Chaos Simulation')}  Resilience: ${colorResilienceScore(score)}`,
          );
          console.log(
            `  Survival   : ${chalk.green(String(surviving))}/${total} workloads (${result.survivingPct ?? 0}%)  ` +
              `primary=${result.healthyPrimaryCount ?? 0}  failover=${result.degradedFailoverCount ?? 0}  ` +
              `outage_503=${outageCount > 0 ? chalk.bold(chalk.red(String(outageCount))) : chalk.green('0')}  ` +
              `SPOF=${spofCount > 0 ? chalk.yellow(String(spofCount)) : chalk.gray('0')}`,
          );
          console.log(
            `  Impact     : latency ${formatLatencyDelta(result.projectedLatencyDeltaMs)}  cost ${formatCostDelta(result.projectedCostDeltaPct)}  ` +
              `mode=${chalk.cyan(result.budgetMode || 'balanced')}  source=${result.configSource || 'live'}`,
          );
          const disabledList =
            result.scenario?.disabledProviders ?? opts.disableProvider;
          const limitedList =
            result.scenario?.rateLimitedModels ?? opts.rateLimitModel;
          if (disabledList.length > 0 || limitedList.length > 0) {
            console.log(
              chalk.gray(
                `  Faults     : disabledProviders=[${disabledList.join(', ')}]  rateLimitedModels=[${limitedList.join(', ')}]`,
              ),
            );
          }

          const workloads = Array.isArray(result.workloads)
            ? result.workloads
            : [];
          if (workloads.length > 0) {
            console.log('');
            const table = new Table({
              head: [
                'Workload',
                'Kind',
                'Status',
                'SPOF',
                'Primary',
                'Selected',
                'Latency Δ',
                'Cost Δ',
              ],
              style: { head: ['cyan'] },
            });
            for (const w of workloads) {
              const spofBadge = w.isSpof
                ? chalk.bold(chalk.red('YES'))
                : w.singleVendorRisk
                  ? chalk.yellow('1-vendor')
                  : chalk.gray('no');
              table.push([
                redactCredentialText(w.name || w.id),
                w.kind || '-',
                colorWorkloadStatus(String(w.status)),
                spofBadge,
                formatTarget(w.primaryTarget),
                formatTarget(w.selectedTarget),
                formatLatencyDelta(w.latencyDeltaMs),
                formatCostDelta(w.costDeltaPct),
              ]);
            }
            console.log(table.toString());
          } else {
            console.log(chalk.gray('No workloads found in simulation scope.'));
          }

          const outageWorkloads = workloads.filter(
            (w) => w.status === 'outage_503',
          );
          if (outageWorkloads.length > 0) {
            console.log('');
            console.log(
              chalk.bold(
                chalk.red(
                  `503 Outage / SPOF Workloads (${outageWorkloads.length}):`,
                ),
              ),
            );
            for (const w of outageWorkloads) {
              const spofTag = w.isSpof ? ' [SPOF]' : '';
              const hint = w.remediationHint
                ? ` — ${redactCredentialText(w.remediationHint)}`
                : '';
              console.log(
                `  ${chalk.red('•')} ${chalk.bold(redactCredentialText(w.name || w.id))}${chalk.red(spofTag)}${hint}`,
              );
            }
          }

          const hints = Array.isArray(result.remediationHints)
            ? result.remediationHints
            : [];
          if (hints.length > 0) {
            console.log('');
            console.log(chalk.bold('Remediation Hints:'));
            for (const hint of hints) {
              console.log(
                `  ${chalk.yellow('→')} ${redactCredentialText(hint)}`,
              );
            }
          }

          if (exitCode !== 0) {
            console.error(
              chalk.red(
                `\n✗ Chaos gate failed (--fail-on-outage): ${outageCount} workload(s) suffered 503 outage.`,
              ),
            );
          }

          process.exitCode = exitCode;
        } catch (e: unknown) {
          emitError('Failed to run LLM failover chaos simulation', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
