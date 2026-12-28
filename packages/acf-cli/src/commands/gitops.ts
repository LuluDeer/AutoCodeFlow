/**
 * Enterprise GitOps Promotion CLI (`acf diff` & `acf apply`) wrapping
 * AutoCodeFlow's `/api/env-promotion/*` endpoints (ADMIN).
 *
 * Routes:
 *   POST /env-promotion/import/preview
 *   POST /env-promotion/import
 *   POST /env-promotion/bundles/:id/preflight
 *   POST /env-promotion/bundles/:id/approve
 *   POST /env-promotion/bundles/:id/apply
 *   POST /env-promotion/bundles/:id/rollback
 *
 * Security & safety invariants:
 *   - Local bundle file size bounded (10 MB) and strictly validated before upload.
 *   - Only whitelisted DTO fields are forwarded to admin-api.
 *   - `acf apply` ALWAYS runs a dry-run preflight preview first, blocks on
 *     integrity mismatch or blocking dependency errors, and requires explicit
 *     confirmation (`confirmDestructive` / `-y, --yes`) on medium/high risk
 *     (and always on `--rollback`).
 *   - Respects dual-control (`requireDualControl`) separation of duties on prod
 *     bundles instead of attempting self-approval.
 *   - All rendered diff/error strings are scrubbed through `redactCredentialText`.
 */
import { Command, InvalidArgumentError } from 'commander';
import * as fs from 'node:fs/promises';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { encodePathParam } from '../args.js';
import { post } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { confirmDestructive, emitError, emitUsageError, UsageError } from '../ui.js';
import { readStdin } from './tasks.js';

export const PROMOTION_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;
export type PromotionEnvironment = (typeof PROMOTION_ENVIRONMENTS)[number];
export type PromotionRiskLevel = 'low' | 'medium' | 'high';

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const MAX_DIFF_VALUE_CHARS = 72;

export interface ImportPreviewPayload {
  schemaVersion?: string;
  bundleId?: string;
  exportedAt?: string;
  contentHash: string;
  manifest: Record<string, unknown>;
  targetEnv?: PromotionEnvironment;
}

export interface FieldDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed' | string;
  before: unknown;
  after: unknown;
}

export interface MissingDependencyWarning {
  kind: string;
  ref: string;
  severity: 'warning' | 'error' | string;
  message: string;
  requiredBy: string;
}

export interface ItemPreflightReport {
  assetType: string;
  sourceId: string;
  naturalKey: string;
  displayName: string;
  matchedTargetId: string | null;
  action: 'create' | 'update' | 'unchanged' | string;
  fieldDiffs: FieldDiffEntry[];
  changedFieldCount: number;
  missingDependencies: MissingDependencyWarning[];
  riskLevel: PromotionRiskLevel | string;
  riskReasons: string[];
}

export interface PreflightSummary {
  totalItems: number;
  toCreate: number;
  toUpdate: number;
  unchanged: number;
  totalFieldDiffs: number;
  missingDependencyCount: number;
  blockingErrorCount: number;
}

export interface PreflightReport {
  checkedAt: string;
  contentHash: string;
  integrityValid: boolean;
  sourceEnv: PromotionEnvironment | string;
  targetEnv: PromotionEnvironment | string;
  riskLevel: PromotionRiskLevel | string;
  riskReasons: string[];
  summary: PreflightSummary;
  items: ItemPreflightReport[];
  missingDependencies: MissingDependencyWarning[];
}

export interface PromotionBundleDetail {
  id: string;
  title: string;
  sourceEnv: PromotionEnvironment | string;
  targetEnv: PromotionEnvironment | string;
  status: string;
  contentHash: string;
  itemCount?: number;
  requireDualControl?: boolean;
}

export interface ApplyItemOutcome {
  assetType: string;
  naturalKey: string;
  displayName: string;
  action: string;
  targetId: string;
  warnings: string[];
}

export interface ApplyResult {
  appliedAt: string;
  contentHash: string;
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  warnings: string[];
  items: ApplyItemOutcome[];
}

export interface ApplyPromotionResponse {
  bundle: PromotionBundleDetail;
  applyResult: ApplyResult;
  preflight: PreflightReport;
}

export interface RollbackItemOutcome {
  assetType: string;
  naturalKey: string;
  displayName: string;
  rollbackAction: string;
  targetId: string;
  warnings: string[];
}

export interface RollbackResult {
  rolledBackAt: string;
  restoredCount: number;
  revertedCreateCount: number;
  noopCount: number;
  warnings: string[];
  items: RollbackItemOutcome[];
}

export interface RollbackPromotionResponse {
  bundle: PromotionBundleDetail;
  rollbackResult: RollbackResult;
}

export function parsePromotionEnv(raw: string): PromotionEnvironment {
  const normalized = raw.trim().toLowerCase();
  if (!(PROMOTION_ENVIRONMENTS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--target-env must be one of: ${PROMOTION_ENVIRONMENTS.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as PromotionEnvironment;
}

/**
 * Load and validate a portable env-promotion export envelope JSON from disk
 * (or `-` stdin). Extracts only whitelisted `ImportPreviewDto` fields.
 */
export async function loadBundleEnvelope(
  filePath: string,
  targetEnv?: PromotionEnvironment,
): Promise<ImportPreviewPayload> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new UsageError('-f/--file cannot be blank');
  }

  let rawText: string;
  if (trimmed === '-') {
    rawText = await readStdin();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_BUNDLE_BYTES) {
      throw new UsageError(`Bundle payload from stdin exceeds maximum size of 10 MB`);
    }
  } else {
    let stat;
    try {
      stat = await fs.stat(trimmed);
    } catch {
      throw new UsageError(`Cannot read bundle file "${trimmed}": file not found`);
    }
    if (!stat.isFile()) {
      throw new UsageError(`Bundle path "${trimmed}" is not a regular file`);
    }
    if (stat.size > MAX_BUNDLE_BYTES) {
      throw new UsageError(
        `Bundle file "${trimmed}" is ${stat.size} bytes — maximum supported size is ${MAX_BUNDLE_BYTES} bytes (10 MB)`,
      );
    }
    try {
      rawText = await fs.readFile(trimmed, 'utf-8');
    } catch (err: unknown) {
      throw new UsageError(
        `Cannot read bundle file "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: unknown) {
    throw new UsageError(
      `Invalid bundle JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError('Bundle JSON must be an exported promotion envelope object');
  }

  const obj = parsed as Record<string, unknown>;
  const contentHash = typeof obj.contentHash === 'string' ? obj.contentHash.trim() : '';
  if (!SHA256_HEX_RE.test(contentHash)) {
    throw new UsageError(
      'Bundle envelope is missing a valid 64-character hex SHA-256 `contentHash`',
    );
  }

  if (!obj.manifest || typeof obj.manifest !== 'object' || Array.isArray(obj.manifest)) {
    throw new UsageError('Bundle envelope is missing a valid `manifest` object');
  }

  const payload: ImportPreviewPayload = {
    contentHash,
    manifest: obj.manifest as Record<string, unknown>,
  };
  if (typeof obj.schemaVersion === 'string' && obj.schemaVersion.trim()) {
    payload.schemaVersion = obj.schemaVersion.trim();
  }
  if (typeof obj.bundleId === 'string' && obj.bundleId.trim()) {
    payload.bundleId = obj.bundleId.trim();
  }
  if (typeof obj.exportedAt === 'string' && obj.exportedAt.trim()) {
    payload.exportedAt = obj.exportedAt.trim();
  }
  if (targetEnv) {
    payload.targetEnv = targetEnv;
  }
  return payload;
}

function colorRiskLevel(level: string): string {
  switch (level) {
    case 'low':
      return chalk.green('LOW');
    case 'medium':
      return chalk.yellow('MEDIUM');
    case 'high':
      return chalk.bold(chalk.red('HIGH'));
    default:
      return chalk.gray(level.toUpperCase());
  }
}

function colorItemAction(action: string): string {
  switch (action) {
    case 'create':
      return chalk.green('+ create');
    case 'update':
      return chalk.yellow('~ update');
    case 'unchanged':
      return chalk.gray('= unchanged');
    default:
      return chalk.cyan(action);
  }
}

function formatDiffVal(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  const safe = redactCredentialText(raw).replace(/\s+/g, ' ');
  return safe.length > MAX_DIFF_VALUE_CHARS
    ? `${safe.slice(0, MAX_DIFF_VALUE_CHARS - 1)}…`
    : safe;
}

export function renderPreflightReport(
  report: PreflightReport,
  opts: { heading?: string } = {},
): void {
  const heading = opts.heading ?? 'Env Promotion Diff';
  const summary = report.summary ?? {
    totalItems: report.items?.length ?? 0,
    toCreate: 0,
    toUpdate: 0,
    unchanged: 0,
    totalFieldDiffs: 0,
    missingDependencyCount: report.missingDependencies?.length ?? 0,
    blockingErrorCount: 0,
  };
  const hashPreview = report.contentHash ? report.contentHash.slice(0, 12) : '-';
  const integrityBadge =
    report.integrityValid === false
      ? chalk.bold(chalk.red('INVALID'))
      : chalk.green('valid');

  console.log(
    `${chalk.bold(`${heading}:`)} ${chalk.cyan(report.sourceEnv)} ${chalk.gray('->')} ${chalk.cyan(report.targetEnv)}  ` +
      `risk=${colorRiskLevel(report.riskLevel)}  integrity=${integrityBadge}`,
  );
  console.log(
    chalk.gray(
      `  SHA-256 : ${hashPreview}  Checked At: ${report.checkedAt || '-'}`,
    ),
  );
  console.log(
    `  Summary : total=${summary.totalItems}  ` +
      `${chalk.green(`+${summary.toCreate} create`)}  ` +
      `${chalk.yellow(`~${summary.toUpdate} update`)}  ` +
      `${chalk.gray(`=${summary.unchanged} unchanged`)}  ` +
      `fieldDiffs=${summary.totalFieldDiffs}  ` +
      `${summary.missingDependencyCount > 0 ? chalk.yellow(`missingDeps=${summary.missingDependencyCount}`) : chalk.gray('missingDeps=0')}  ` +
      `${summary.blockingErrorCount > 0 ? chalk.bold(chalk.red(`blocking=${summary.blockingErrorCount}`)) : chalk.green('blocking=0')}`,
  );

  const reasons = report.riskReasons ?? [];
  if (reasons.length > 0) {
    console.log('');
    console.log(chalk.bold('Risk Factors'));
    for (const r of reasons) {
      console.log(`  ${chalk.yellow('•')} ${redactCredentialText(r)}`);
    }
  }

  const items = report.items ?? [];
  if (items.length > 0) {
    console.log('');
    const table = new Table({
      head: ['Asset Type', 'Name / Key', 'Action', 'Field Diffs', 'Risk'],
      style: { head: ['cyan'] },
    });
    for (const item of items) {
      const label = item.displayName
        ? `${item.displayName} (${item.naturalKey})`
        : item.naturalKey;
      table.push([
        item.assetType,
        redactCredentialText(label),
        colorItemAction(item.action),
        String(item.changedFieldCount ?? item.fieldDiffs?.length ?? 0),
        colorRiskLevel(item.riskLevel),
      ]);
    }
    console.log(table.toString());

    const itemsWithDiffs = items.filter((i) => Array.isArray(i.fieldDiffs) && i.fieldDiffs.length > 0);
    if (itemsWithDiffs.length > 0) {
      console.log('');
      console.log(chalk.bold('Field Diffs'));
      for (const item of itemsWithDiffs) {
        console.log(
          `  ${chalk.cyan(`[${item.assetType}]`)} ${chalk.bold(redactCredentialText(item.displayName || item.naturalKey))}`,
        );
        for (const diff of item.fieldDiffs) {
          if (diff.kind === 'added') {
            console.log(
              `    ${chalk.green('+')} ${diff.path}: ${chalk.green(formatDiffVal(diff.after))}`,
            );
          } else if (diff.kind === 'removed') {
            console.log(
              `    ${chalk.red('-')} ${diff.path}: ${chalk.red(formatDiffVal(diff.before))}`,
            );
          } else {
            console.log(
              `    ${chalk.yellow('~')} ${diff.path}: ${chalk.red(formatDiffVal(diff.before))} ${chalk.gray('->')} ${chalk.green(formatDiffVal(diff.after))}`,
            );
          }
        }
      }
    }
  } else {
    console.log(chalk.gray('\nNo assets in bundle.'));
  }

  const deps = report.missingDependencies ?? [];
  if (deps.length > 0) {
    console.log('');
    console.log(chalk.bold(`Missing Dependencies (${deps.length})`));
    const depTable = new Table({
      head: ['Severity', 'Kind', 'Ref', 'Required By', 'Message'],
      style: { head: ['cyan'] },
    });
    for (const dep of deps) {
      const sev =
        dep.severity === 'error'
          ? chalk.bold(chalk.red('ERROR'))
          : chalk.yellow('WARN');
      depTable.push([
        sev,
        dep.kind,
        redactCredentialText(dep.ref),
        redactCredentialText(dep.requiredBy),
        redactCredentialText(dep.message),
      ]);
    }
    console.log(depTable.toString());
  }
}

function preflightHasBlockers(report: PreflightReport): string | null {
  if (report.integrityValid === false) {
    return 'Bundle SHA-256 integrity verification failed — refusing to apply.';
  }
  const blockingCount = report.summary?.blockingErrorCount ?? 0;
  if (blockingCount > 0) {
    const blockingRefs = (report.missingDependencies ?? [])
      .filter((d) => d.severity === 'error')
      .map((d) => `${d.kind}:${d.ref}`)
      .slice(0, 6)
      .join(', ');
    return `Preflight detected ${blockingCount} blocking missing dependency(ies)${blockingRefs ? `: ${blockingRefs}` : ''}.`;
  }
  return null;
}

function renderApplyResponse(res: ApplyPromotionResponse): void {
  const { bundle, applyResult } = res;
  console.log(
    chalk.green(`✔ Applied promotion bundle ${bundle.id} (${bundle.sourceEnv} -> ${bundle.targetEnv})`),
  );
  console.log(
    `  Changes : ${chalk.green(`+${applyResult.createdCount} created`)}  ` +
      `${chalk.yellow(`~${applyResult.updatedCount} updated`)}  ` +
      `${chalk.gray(`=${applyResult.unchangedCount} unchanged`)}`,
  );
  if (applyResult.items?.length) {
    console.log('');
    const table = new Table({
      head: ['Asset Type', 'Name / Key', 'Action', 'Target ID'],
      style: { head: ['cyan'] },
    });
    for (const item of applyResult.items) {
      table.push([
        item.assetType,
        redactCredentialText(item.displayName || item.naturalKey),
        colorItemAction(item.action),
        item.targetId,
      ]);
    }
    console.log(table.toString());
  }
  for (const w of applyResult.warnings ?? []) {
    console.log(`  ${chalk.yellow('⚠')} ${redactCredentialText(w)}`);
  }
  console.log(
    chalk.gray(`  Rollback: acf apply --rollback ${bundle.id} --yes`),
  );
}

function renderRollbackResponse(res: RollbackPromotionResponse): void {
  const { bundle, rollbackResult } = res;
  console.log(
    chalk.green(`✔ Rolled back promotion bundle ${bundle.id} (status: ${bundle.status})`),
  );
  console.log(
    `  Changes : ${chalk.cyan(`${rollbackResult.restoredCount} restored`)}  ` +
      `${chalk.yellow(`${rollbackResult.revertedCreateCount} reverted creates`)}  ` +
      `${chalk.gray(`${rollbackResult.noopCount} noop`)}`,
  );
  if (rollbackResult.items?.length) {
    console.log('');
    const table = new Table({
      head: ['Asset Type', 'Name / Key', 'Rollback Action', 'Target ID'],
      style: { head: ['cyan'] },
    });
    for (const item of rollbackResult.items) {
      table.push([
        item.assetType,
        redactCredentialText(item.displayName || item.naturalKey),
        item.rollbackAction,
        item.targetId,
      ]);
    }
    console.log(table.toString());
  }
  for (const w of rollbackResult.warnings ?? []) {
    console.log(`  ${chalk.yellow('⚠')} ${redactCredentialText(w)}`);
  }
}

export function diffCommand(): Command {
  return new Command('diff')
    .description(
      'Preview a portable env-promotion bundle against the target control plane (colorized diff, risk & missing dependencies; ADMIN)',
    )
    .requiredOption('-f, --file <path>', 'Path to exported env-promotion bundle JSON (or "-" for stdin)')
    .option(
      '--target-env <env>',
      `Override target environment for risk assessment (${PROMOTION_ENVIRONMENTS.join(' | ')})`,
      parsePromotionEnv,
    )
    .option('--json', 'Emit raw JSON preflight report (CI-consumable)')
    .action(
      async (opts: {
        file: string;
        targetEnv?: PromotionEnvironment;
        json?: boolean;
      }) => {
        let payload: ImportPreviewPayload;
        try {
          payload = await loadBundleEnvelope(opts.file, opts.targetEnv);
        } catch (e: unknown) {
          if (e instanceof UsageError) emitUsageError(e.message);
          throw e;
        }

        const spinner = ora('Running env-promotion import preview…').start();
        try {
          const report = await post<PreflightReport>(
            '/env-promotion/import/preview',
            payload,
          );
          spinner.stop();

          if (opts.json) {
            console.log(JSON.stringify(report));
          } else {
            renderPreflightReport(report);
          }

          const blocker = preflightHasBlockers(report);
          process.exitCode = blocker ? 1 : 0;
        } catch (e: unknown) {
          emitError('Failed to preview promotion bundle diff', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );
}

export function applyCommand(): Command {
  return new Command('apply')
    .description(
      'Preview, import, and apply an env-promotion bundle (or roll back an applied bundle with --rollback <bundleId>; ADMIN)',
    )
    .option('-f, --file <path>', 'Path to exported env-promotion bundle JSON (or "-" for stdin)')
    .option('--bundle <bundleId>', 'Apply an existing already-approved promotion bundle by ID')
    .option('--rollback <bundleId>', 'Roll back an applied promotion bundle by ID')
    .option('--dry-run', 'Preview diff and risk assessment only without importing or applying')
    .option(
      '--target-env <env>',
      `Override target environment (${PROMOTION_ENVIRONMENTS.join(' | ')})`,
      parsePromotionEnv,
    )
    .option('--comment <text>', 'Optional apply/approval comment')
    .option('--reason <text>', 'Optional rollback reason (with --rollback)')
    .option('--force', 'Acknowledge non-blocking high-risk warnings when applying to prod')
    .option('-y, --yes', 'Skip interactive confirmation prompt for medium/high risk or rollback', false)
    .option('--json', 'Emit raw JSON result (CI-consumable)')
    .action(
      async (opts: {
        file?: string;
        bundle?: string;
        rollback?: string;
        dryRun?: boolean;
        targetEnv?: PromotionEnvironment;
        comment?: string;
        reason?: string;
        force?: boolean;
        yes?: boolean;
        json?: boolean;
      }) => {
        const modeCount = [opts.file, opts.bundle, opts.rollback].filter(
          (v) => v !== undefined,
        ).length;
        if (modeCount === 0) {
          emitUsageError(
            'Specify -f <bundle.json> to apply a bundle, --bundle <bundleId> to apply an approved bundle, or --rollback <bundleId> to roll back',
          );
        }
        if (modeCount > 1) {
          emitUsageError('Cannot combine -f/--file, --bundle, and --rollback in the same invocation');
        }

        // ── Rollback path ──────────────────────────────────────────────────
        if (opts.rollback !== undefined) {
          if (opts.dryRun) {
            emitUsageError('--dry-run is not supported with --rollback');
          }
          const bundleId = opts.rollback.trim();
          const encodedId = encodePathParam(bundleId, '--rollback');
          const confirmed = await confirmDestructive(
            `Roll back applied promotion bundle ${bundleId}? Target assets will be restored to their pre-apply snapshot.`,
            { yes: opts.yes },
          );
          if (!confirmed) return;

          const spinner = ora(`Rolling back promotion bundle ${bundleId}…`).start();
          try {
            const body = opts.reason?.trim() ? { reason: opts.reason.trim() } : {};
            const res = await post<RollbackPromotionResponse>(
              `/env-promotion/bundles/${encodedId}/rollback`,
              body,
            );
            spinner.stop();
            if (opts.json) {
              console.log(JSON.stringify(res));
              return;
            }
            renderRollbackResponse(res);
          } catch (e: unknown) {
            emitError('Failed to roll back promotion bundle', e, {
              spinner,
              json: opts.json,
            });
          }
          return;
        }

        // ── Existing approved bundle path ─────────────────────────────────
        if (opts.bundle !== undefined) {
          const bundleId = opts.bundle.trim();
          const encodedId = encodePathParam(bundleId, '--bundle');
          const previewSpinner = ora(`Running preflight for promotion bundle ${bundleId}…`).start();
          let preview: PreflightReport;
          try {
            const preflightBody = opts.targetEnv ? { targetEnv: opts.targetEnv } : {};
            preview = await post<PreflightReport>(
              `/env-promotion/bundles/${encodedId}/preflight`,
              preflightBody,
            );
            previewSpinner.stop();
          } catch (e: unknown) {
            emitError('Failed to preflight promotion bundle', e, {
              spinner: previewSpinner,
              json: opts.json,
            });
          }

          if (!opts.json) {
            renderPreflightReport(preview, { heading: `Bundle ${bundleId} Preflight` });
          }

          const blocker = preflightHasBlockers(preview);
          if (opts.dryRun) {
            if (opts.json) {
              console.log(JSON.stringify({ dryRun: true, bundleId, preflight: preview }));
            } else {
              console.log(chalk.gray('\nDry run complete — bundle was not applied.'));
            }
            process.exitCode = blocker ? 1 : 0;
            return;
          }
          if (blocker) {
            emitError('Preflight blocked apply', new Error(blocker), { json: opts.json });
          }

          if (preview.riskLevel === 'medium' || preview.riskLevel === 'high') {
            if (!opts.json) console.log('');
            const confirmed = await confirmDestructive(
              `Apply ${String(preview.riskLevel).toUpperCase()}-risk promotion bundle ${bundleId} (${preview.sourceEnv} -> ${preview.targetEnv})?`,
              { yes: opts.yes },
            );
            if (!confirmed) return;
          }

          const applySpinner = ora(`Applying promotion bundle ${bundleId}…`).start();
          try {
            const applyBody: { force?: boolean; comment?: string } = {};
            if (opts.force) applyBody.force = true;
            if (opts.comment?.trim()) applyBody.comment = opts.comment.trim();
            const applied = await post<ApplyPromotionResponse>(
              `/env-promotion/bundles/${encodedId}/apply`,
              applyBody,
            );
            applySpinner.stop();
            if (opts.json) {
              console.log(JSON.stringify(applied));
              return;
            }
            console.log('');
            renderApplyResponse(applied);
          } catch (e: unknown) {
            emitError('Failed to apply promotion bundle', e, {
              spinner: applySpinner,
              json: opts.json,
            });
          }
          return;
        }

        // ── Bundle file path (-f <bundle.json>) ───────────────────────────
        let payload: ImportPreviewPayload;
        try {
          payload = await loadBundleEnvelope(opts.file!, opts.targetEnv);
        } catch (e: unknown) {
          if (e instanceof UsageError) emitUsageError(e.message);
          throw e;
        }

        const previewSpinner = ora('Previewing env-promotion bundle…').start();
        let preview: PreflightReport;
        try {
          preview = await post<PreflightReport>(
            '/env-promotion/import/preview',
            payload,
          );
          previewSpinner.stop();
        } catch (e: unknown) {
          emitError('Failed to preview promotion bundle', e, {
            spinner: previewSpinner,
            json: opts.json,
          });
        }

        if (!opts.json) {
          renderPreflightReport(preview);
        }

        const blocker = preflightHasBlockers(preview);
        if (opts.dryRun) {
          if (opts.json) {
            console.log(JSON.stringify({ dryRun: true, preflight: preview }));
          } else {
            console.log(
              chalk.gray('\nDry run complete — bundle was not imported or applied.'),
            );
          }
          process.exitCode = blocker ? 1 : 0;
          return;
        }

        if (blocker) {
          emitError('Preflight blocked apply', new Error(blocker), { json: opts.json });
        }

        const risk = String(preview.riskLevel || 'high').toLowerCase();
        if (risk === 'medium' || risk === 'high') {
          if (!opts.json) console.log('');
          const title =
            typeof payload.manifest.title === 'string' && payload.manifest.title
              ? `"${payload.manifest.title}" `
              : '';
          const confirmed = await confirmDestructive(
            `Apply ${risk.toUpperCase()}-risk promotion bundle ${title}(${preview.sourceEnv} -> ${preview.targetEnv}; +${preview.summary?.toCreate ?? 0} create, ~${preview.summary?.toUpdate ?? 0} update)?`,
            { yes: opts.yes },
          );
          if (!confirmed) return;
        }

        const applySpinner = ora('Importing and applying promotion bundle…').start();
        try {
          const imported = await post<PromotionBundleDetail>(
            '/env-promotion/import',
            payload,
          );
          const encodedId = encodePathParam(imported.id, 'bundleId');

          if (imported.status !== 'approved') {
            if (imported.requireDualControl) {
              applySpinner.stop();
              if (opts.json) {
                console.log(
                  JSON.stringify({
                    pendingApproval: true,
                    bundle: imported,
                    preflight: preview,
                  }),
                );
                return;
              }
              console.log('');
              console.log(
                chalk.yellow(
                  `⚠ Bundle ${imported.id} was imported as ${imported.status} (dual-control separation of duties is enabled for ${imported.targetEnv}).`,
                ),
              );
              console.log(
                chalk.gray(
                  `  Next: have a second ADMIN approve bundle ${imported.id}, then run \`acf apply --bundle ${imported.id}\`.`,
                ),
              );
              return;
            }
            const approveBody = opts.comment?.trim() ? { comment: opts.comment.trim() } : {};
            await post<PromotionBundleDetail>(
              `/env-promotion/bundles/${encodedId}/approve`,
              approveBody,
            );
          }

          const applyBody: { force?: boolean; comment?: string } = {};
          if (opts.force) applyBody.force = true;
          if (opts.comment?.trim()) applyBody.comment = opts.comment.trim();
          const applied = await post<ApplyPromotionResponse>(
            `/env-promotion/bundles/${encodedId}/apply`,
            applyBody,
          );
          applySpinner.stop();

          if (opts.json) {
            console.log(JSON.stringify(applied));
            return;
          }
          console.log('');
          renderApplyResponse(applied);
        } catch (e: unknown) {
          emitError('Failed to apply promotion bundle', e, {
            spinner: applySpinner,
            json: opts.json,
          });
        }
      },
    );
}
