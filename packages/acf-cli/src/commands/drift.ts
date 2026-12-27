// ALLOW: Wave 44–58 功能与测试集中本文件（driftCommand@L257 函数体 341 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 CLI-1 — `acf drift`: Control-Plane Config Drift & Executor Skew Auditor CLI.
 *
 * Aligned with BE-11 (`apps/admin-api/src/modules/health/`):
 *   - `GET  /health/config-drift/report`  -> `acf drift check`
 *   - `POST /health/config-drift/compare` -> `acf drift compare --baseline <file>`
 */
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

const MAX_DRIFT_FILE_BYTES = 10 * 1024 * 1024;

export type ConfigDriftSeverity = 'clean' | 'watch' | 'drifted';
export type ConfigDriftFindingSeverity = 'info' | 'warn' | 'critical';

export interface ConfigDriftCountsDto {
  totalFindings: number;
  critical: number;
  warn: number;
  info: number;
  cleanDimensions: number;
  watchDimensions: number;
  driftedDimensions: number;
  degradedDimensions: number;
}

export interface ConfigDriftDimensionDto {
  id: string;
  title: string;
  status: ConfigDriftSeverity | string;
  score: number;
  degraded: boolean;
  degradedReason: string | null;
  summary: string;
  findingCount: number;
  criticalCount: number;
  warnCount: number;
  metrics: Record<string, unknown>;
}

export interface ConfigDriftFindingDto {
  key: string;
  dimension: string;
  code: string;
  severity: ConfigDriftFindingSeverity | string;
  target: string;
  title: string;
  detail: string;
  remediation: string;
  metadata: Record<string, string | number | boolean | null>;
}

export interface ConfigDriftRemediationStepDto {
  id: string;
  order: number;
  priority: 'p0' | 'p1' | 'p2' | string;
  dimension: string;
  severity: ConfigDriftFindingSeverity | string;
  title: string;
  action: string;
  findingCodes: string[];
  affectedCount: number;
}

export interface ConfigDriftReportDto {
  schemaVersion: string;
  generatedAt: string;
  replicaId: string;
  fingerprintSha256: string;
  severity: ConfigDriftSeverity | string;
  driftScore: number;
  counts: ConfigDriftCountsDto;
  dimensions: ConfigDriftDimensionDto[];
  findings: ConfigDriftFindingDto[];
  remediationPlan: ConfigDriftRemediationStepDto[];
  degradedSources: string[];
  snapshot: Record<string, unknown>;
}

export interface ConfigDriftChangedFindingDto {
  key: string;
  dimension: string;
  code: string;
  target: string;
  previousSeverity: ConfigDriftFindingSeverity | string;
  currentSeverity: ConfigDriftFindingSeverity | string;
  direction: 'regressed' | 'improved' | 'modified' | string;
  before: ConfigDriftFindingDto;
  after: ConfigDriftFindingDto;
  changedFields: string[];
}

export interface ConfigDriftDimensionDeltaDto {
  id: string;
  title: string;
  baselineStatus: ConfigDriftSeverity | string;
  currentStatus: ConfigDriftSeverity | string;
  baselineScore: number;
  currentScore: number;
  scoreDelta: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

export interface ConfigDriftShapeDiffDto {
  path: string;
  baseline: string | number | boolean | null;
  current: string | number | boolean | null;
}

export interface ConfigDriftCompareResponseDto {
  schemaVersion: string;
  comparedAt: string;
  comparedAgainstLive: boolean;
  baselineLabel: string;
  currentLabel: string;
  baselineGeneratedAt: string | null;
  currentGeneratedAt: string;
  baselineFingerprintSha256: string;
  currentFingerprintSha256: string;
  fingerprintChanged: boolean;
  severity: ConfigDriftSeverity | string;
  driftScore: number;
  baselineDriftScore: number;
  currentDriftScore: number;
  scoreDelta: number;
  summary: {
    addedCount: number;
    removedCount: number;
    changedCount: number;
    unchangedCount: number;
    regressedCount: number;
    improvedCount: number;
    configShapeDiffCount: number;
  };
  addedFindings: ConfigDriftFindingDto[];
  removedFindings: ConfigDriftFindingDto[];
  changedFindings: ConfigDriftChangedFindingDto[];
  dimensionDeltas: ConfigDriftDimensionDeltaDto[];
  configShapeDiffs: ConfigDriftShapeDiffDto[];
  remediationPlan: ConfigDriftRemediationStepDto[];
  degradedSources: string[];
}

function colorDriftStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'clean':
      return chalk.green(status);
    case 'watch':
      return chalk.yellow(status);
    case 'drifted':
      return chalk.bold(chalk.red(status));
    default:
      return chalk.gray(status);
  }
}

function colorFindingSeverity(severity: string): string {
  switch (severity.toLowerCase()) {
    case 'critical':
      return chalk.bold(chalk.red(severity));
    case 'warn':
      return chalk.yellow(severity);
    case 'info':
      return chalk.cyan(severity);
    default:
      return chalk.gray(severity);
  }
}

function colorDirection(direction: string): string {
  switch (direction.toLowerCase()) {
    case 'regressed':
      return chalk.red(direction);
    case 'improved':
      return chalk.green(direction);
    case 'modified':
    default:
      return chalk.yellow(direction);
  }
}

function formatSignedDelta(delta: number): string {
  if (delta > 0) return chalk.red(`+${delta}`);
  if (delta < 0) return chalk.green(String(delta));
  return chalk.gray('0');
}

function formatTimestampShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  return iso.length >= 19 ? iso.slice(0, 19).replace('T', ' ') : iso;
}

function truncateText(text: string, maxLen: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, Math.max(0, maxLen - 1))}…`;
}

/**
 * Load and parse a saved JSON drift report or snapshot file from disk.
 */
export async function loadDriftJsonFile(
  filePath: string,
  flagLabel: string,
): Promise<Record<string, unknown>> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (err: unknown) {
    throw new UsageError(
      `Cannot read ${flagLabel} file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!stat.isFile()) {
    throw new UsageError(`${flagLabel} path "${filePath}" is not a regular file`);
  }
  if (stat.size > MAX_DRIFT_FILE_BYTES) {
    throw new UsageError(
      `${flagLabel} file "${filePath}" exceeds max size (${MAX_DRIFT_FILE_BYTES} bytes)`,
    );
  }

  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, 'utf-8');
  } catch (err: unknown) {
    throw new UsageError(
      `Cannot read ${flagLabel} file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: unknown) {
    throw new UsageError(
      `${flagLabel} file "${filePath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(
      `${flagLabel} file "${filePath}" must contain a JSON object (saved ConfigDriftReport or snapshot)`,
    );
  }
  return parsed as Record<string, unknown>;
}

export function driftCommand(): Command {
  const cmd = new Command('drift').description(
    'Audit control-plane configuration drift, executor skew, and baseline snapshot regressions',
  );

  // acf drift check [-o|--out <file>] [--fail-on-drift] [--json]
  cmd
    .command('check')
    .description('Run live 6-dimension control-plane config drift and executor skew audit')
    .option('-o, --out <file>', 'Save the JSON drift report as a reusable baseline file')
    .option(
      '--fail-on-drift',
      'CI gate: exit with status 1 when overall severity is drifted',
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        out?: string;
        failOnDrift?: boolean;
        json?: boolean;
      }) => {
        const outPath = opts.out?.trim();
        if (opts.out !== undefined && !outPath) {
          emitUsageError('--out cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Auditing control-plane config drift…').start();
        try {
          const report = await get<ConfigDriftReportDto>(
            '/health/config-drift/report',
          );
          spinner?.stop();

          if (outPath) {
            try {
              const dir = path.dirname(outPath);
              if (dir && dir !== '.') {
                await fs.mkdir(dir, { recursive: true });
              }
              await fs.writeFile(
                outPath,
                `${JSON.stringify(report, null, 2)}\n`,
                'utf-8',
              );
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write drift report file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }

          if (opts.json) {
            console.log(JSON.stringify(report));
          } else {
            console.log(
              `${chalk.bold('Control-Plane Config Drift')}  ${colorDriftStatus(String(report.severity ?? 'unknown'))}  (score=${report.driftScore ?? 0}/100)`,
            );
            const counts = report.counts ?? {
              totalFindings: 0,
              critical: 0,
              warn: 0,
              info: 0,
              cleanDimensions: 0,
              watchDimensions: 0,
              driftedDimensions: 0,
              degradedDimensions: 0,
            };
            console.log(
              chalk.gray(
                `  Schema        : ${report.schemaVersion || 'acf-config-drift/1'}  ·  Replica: ${report.replicaId || '-'}\n` +
                  `  Fingerprint   : ${report.fingerprintSha256 || '-'}\n` +
                  `  Findings      : total=${counts.totalFindings} (critical=${counts.critical}, warn=${counts.warn}, info=${counts.info})\n` +
                  `  Dimensions    : clean=${counts.cleanDimensions} · watch=${counts.watchDimensions} · drifted=${counts.driftedDimensions} · degraded=${counts.degradedDimensions}\n` +
                  `  Generated At  : ${formatTimestampShort(report.generatedAt)}` +
                  (outPath ? `\n  Saved Baseline: ${outPath}` : ''),
              ),
            );

            const dims = Array.isArray(report.dimensions) ? report.dimensions : [];
            if (dims.length > 0) {
              console.log('');
              const dTable = new Table({
                head: ['Dimension', 'Status', 'Score', 'Findings', 'Summary'],
                style: { head: ['cyan'] },
              });
              for (const dim of dims) {
                const findingSummary =
                  dim.criticalCount > 0
                    ? `${dim.findingCount} (${chalk.red(`${dim.criticalCount} crit`)})`
                    : String(dim.findingCount ?? 0);
                dTable.push([
                  dim.title || dim.id,
                  colorDriftStatus(String(dim.status ?? 'unknown')) +
                    (dim.degraded ? chalk.yellow(' [degraded]') : ''),
                  String(dim.score ?? 0),
                  findingSummary,
                  truncateText(redactCredentialText(dim.summary || '-'), 52),
                ]);
              }
              console.log(dTable.toString());
            }

            const findings = Array.isArray(report.findings) ? report.findings : [];
            if (findings.length > 0) {
              console.log('');
              console.log(chalk.bold(`Findings (${findings.length})`));
              for (const f of findings.slice(0, 15)) {
                console.log(
                  `  [${colorFindingSeverity(String(f.severity))}] ${chalk.bold(f.code)} (${f.target}) — ${redactCredentialText(f.title)}`,
                );
                if (f.remediation) {
                  console.log(
                    chalk.gray(`    Remediation: ${redactCredentialText(f.remediation)}`),
                  );
                }
              }
              if (findings.length > 15) {
                console.log(chalk.gray(`  … and ${findings.length - 15} more finding(s)`));
              }
            }

            if (Array.isArray(report.degradedSources) && report.degradedSources.length > 0) {
              console.log('');
              console.log(
                chalk.yellow(
                  `⚠ Degraded sources (fail-open): ${report.degradedSources.join(', ')}`,
                ),
              );
            }
          }

          if (opts.failOnDrift && String(report.severity).toLowerCase() === 'drifted') {
            process.exitCode = 1;
          }
        } catch (e: unknown) {
          emitError('Failed to run config drift check', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf drift compare --baseline <file> [--current <file>] [--baseline-label <text>] [--current-label <text>] [--fail-on-regression] [--json]
  cmd
    .command('compare')
    .description(
      'Compare a saved baseline drift snapshot against live control-plane state or another snapshot file',
    )
    .requiredOption('--baseline <file>', 'Path to saved baseline drift report/snapshot JSON file')
    .option(
      '--current <file>',
      'Optional path to saved current drift report/snapshot JSON (omit to compare against LIVE control plane)',
    )
    .option('--baseline-label <label>', 'Optional display label for baseline (<= 120 chars)')
    .option('--current-label <label>', 'Optional display label for current (<= 120 chars)')
    .option(
      '--fail-on-regression',
      'CI gate: exit with status 1 when regressions or new findings are detected',
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        baseline: string;
        current?: string;
        baselineLabel?: string;
        currentLabel?: string;
        failOnRegression?: boolean;
        json?: boolean;
      }) => {
        const baselinePath = opts.baseline?.trim();
        if (!baselinePath) {
          emitUsageError('--baseline cannot be blank');
        }
        const currentPath = opts.current?.trim();
        if (opts.current !== undefined && !currentPath) {
          emitUsageError('--current cannot be blank');
        }
        const baselineLabel = opts.baselineLabel?.trim();
        if (opts.baselineLabel !== undefined && !baselineLabel) {
          emitUsageError('--baseline-label cannot be blank');
        }
        if (baselineLabel && baselineLabel.length > 120) {
          emitUsageError('--baseline-label must be at most 120 characters');
        }
        const currentLabel = opts.currentLabel?.trim();
        if (opts.currentLabel !== undefined && !currentLabel) {
          emitUsageError('--current-label cannot be blank');
        }
        if (currentLabel && currentLabel.length > 120) {
          emitUsageError('--current-label must be at most 120 characters');
        }

        let baselinePayload: Record<string, unknown>;
        let currentPayload: Record<string, unknown> | undefined;
        try {
          baselinePayload = await loadDriftJsonFile(baselinePath, '--baseline');
          if (currentPath) {
            currentPayload = await loadDriftJsonFile(currentPath, '--current');
          }
        } catch (err: unknown) {
          if (err instanceof UsageError) {
            emitUsageError(err.message);
          }
          throw err;
        }

        const spinner = opts.json
          ? undefined
          : ora(
              currentPath
                ? 'Comparing drift snapshots…'
                : 'Comparing baseline against live control plane…',
            ).start();
        try {
          const body: Record<string, unknown> = {
            baseline: baselinePayload,
          };
          if (currentPayload) body.current = currentPayload;
          if (baselineLabel) body.baselineLabel = baselineLabel;
          if (currentLabel) body.currentLabel = currentLabel;

          const res = await post<ConfigDriftCompareResponseDto>(
            '/health/config-drift/compare',
            body,
          );
          spinner?.stop();

          if (opts.json) {
            console.log(JSON.stringify(res));
          } else {
            console.log(
              `${chalk.bold('Config Drift Comparison')}  ${colorDriftStatus(String(res.severity ?? 'unknown'))}` +
                (res.comparedAgainstLive ? chalk.cyan('  [vs LIVE]') : ''),
            );
            const sum = res.summary ?? {
              addedCount: 0,
              removedCount: 0,
              changedCount: 0,
              unchangedCount: 0,
              regressedCount: 0,
              improvedCount: 0,
              configShapeDiffCount: 0,
            };
            console.log(
              chalk.gray(
                `  Baseline      : ${redactCredentialText(res.baselineLabel || baselinePath)} (${formatTimestampShort(res.baselineGeneratedAt)})\n` +
                  `  Current       : ${redactCredentialText(res.currentLabel || (currentPath ?? 'live'))} (${formatTimestampShort(res.currentGeneratedAt)})\n` +
                  `  Drift Score   : ${res.baselineDriftScore ?? 0} -> ${res.currentDriftScore ?? 0} (delta ${formatSignedDelta(res.scoreDelta ?? 0)})\n` +
                  `  Fingerprint   : ${res.fingerprintChanged ? chalk.yellow('CHANGED') : chalk.green('unchanged')} (${(res.baselineFingerprintSha256 || '').slice(0, 12)} -> ${(res.currentFingerprintSha256 || '').slice(0, 12)})\n` +
                  `  Summary       : +${sum.addedCount} added · -${sum.removedCount} removed · ~${sum.changedCount} changed · ${sum.regressedCount} regressed · ${sum.improvedCount} improved · ${sum.configShapeDiffCount} shape diff(s)`,
              ),
            );

            const deltas = Array.isArray(res.dimensionDeltas)
              ? res.dimensionDeltas
              : [];
            if (deltas.length > 0) {
              console.log('');
              const table = new Table({
                head: ['Dimension', 'Baseline', 'Current', 'Score', 'Delta', '+ / - / ~'],
                style: { head: ['cyan'] },
              });
              for (const d of deltas) {
                table.push([
                  d.title || d.id,
                  colorDriftStatus(String(d.baselineStatus ?? 'unknown')),
                  colorDriftStatus(String(d.currentStatus ?? 'unknown')),
                  `${d.baselineScore ?? 0} -> ${d.currentScore ?? 0}`,
                  formatSignedDelta(d.scoreDelta ?? 0),
                  `+${d.addedCount ?? 0} / -${d.removedCount ?? 0} / ~${d.changedCount ?? 0}`,
                ]);
              }
              console.log(table.toString());
            }

            const shapeDiffs = Array.isArray(res.configShapeDiffs)
              ? res.configShapeDiffs
              : [];
            if (shapeDiffs.length > 0) {
              console.log('');
              console.log(chalk.bold(`Config Shape Diffs (${shapeDiffs.length})`));
              const sTable = new Table({
                head: ['Path', 'Baseline', 'Current'],
                style: { head: ['cyan'] },
              });
              for (const diff of shapeDiffs.slice(0, 20)) {
                sTable.push([
                  diff.path,
                  redactCredentialText(String(diff.baseline ?? 'null')),
                  redactCredentialText(String(diff.current ?? 'null')),
                ]);
              }
              console.log(sTable.toString());
            }

            const added = Array.isArray(res.addedFindings) ? res.addedFindings : [];
            if (added.length > 0) {
              console.log('');
              console.log(chalk.bold(chalk.red(`Added Findings (${added.length})`)));
              for (const f of added.slice(0, 10)) {
                console.log(
                  `  + [${colorFindingSeverity(String(f.severity))}] ${f.code} (${f.target}) — ${redactCredentialText(f.title)}`,
                );
              }
            }

            const changed = Array.isArray(res.changedFindings)
              ? res.changedFindings
              : [];
            if (changed.length > 0) {
              console.log('');
              console.log(chalk.bold(`Changed Findings (${changed.length})`));
              for (const c of changed.slice(0, 10)) {
                console.log(
                  `  ~ ${colorDirection(String(c.direction))} ${c.code} (${c.target}): ${c.previousSeverity} -> ${c.currentSeverity}`,
                );
              }
            }
          }

          if (
            opts.failOnRegression &&
            ((res.summary?.regressedCount ?? 0) > 0 ||
              (res.summary?.addedCount ?? 0) > 0)
          ) {
            process.exitCode = 1;
          }
        } catch (e: unknown) {
          emitError('Failed to compare config drift snapshots', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
