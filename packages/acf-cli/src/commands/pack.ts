// ALLOW: Wave 44–58 功能与测试集中本文件（packCommand@L352 函数体 402 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 CLI-1 — `acf pack`: Enterprise Runbook Pack Marketplace & Safe Draft Installer CLI.
 *
 * Routes (aligned with `apps/admin-api/src/modules/runbook-packs/`):
 *   GET  /runbook-packs
 *   POST /runbook-packs/:slug/preflight   (when `--dry-run` is set; zero DB writes)
 *   POST /runbook-packs/:slug/install     (default safe draft install)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError } from '../ui.js';

export const RUNBOOK_PACK_CATEGORIES = [
  'sre',
  'release',
  'database',
  'security',
  'platform',
  'custom',
] as const;
export type RunbookPackCategory = (typeof RUNBOOK_PACK_CATEGORIES)[number];

export const RUNBOOK_PACK_COLLISION_STRATEGIES = [
  'fail',
  'suffix',
  'skip',
] as const;
export type RunbookPackCollisionStrategy =
  (typeof RUNBOOK_PACK_COLLISION_STRATEGIES)[number];

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const SLUG_PREFIX_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface RunbookPackDeclaredSurface {
  tools?: string[];
  egressHosts?: string[];
  envKeys?: string[];
  dangerousFlags?: string[];
}

export interface RunbookPackView {
  slug: string;
  name: string;
  category: RunbookPackCategory | string;
  version: string;
  description: string;
  source: 'builtin' | 'custom' | string;
  isCustom?: boolean;
  schema?: string;
  manifestSha256?: string;
  verified?: boolean;
  tags?: string[];
  requiredCapabilities?: string[];
  declaredSurface?: RunbookPackDeclaredSurface;
  sopCount?: number;
  roleSpecCount?: number;
  triggerTemplateCount?: number;
  installCount?: number;
  recentInstallCount?: number;
  lastInstalledAt?: string | null;
}

export interface RunbookPackListResponse {
  items: RunbookPackView[];
  total: number;
  categories?: string[];
}

export interface RunbookPackResourceSummary {
  id?: string | null;
  slug?: string;
  templateSlug?: string;
  targetSlug?: string;
  roleKey?: string;
  key?: string;
  name?: string;
  title?: string;
  status?: string;
  initialStatus?: string;
  enabled?: boolean;
  initialEnabled?: boolean;
  collides?: boolean;
  unresolvedParams?: string[];
  approvalGateRequired?: boolean;
  defaultPermissionProfile?: string;
  kind?: string;
  action?: string;
  [key: string]: unknown;
}

export interface RunbookPackPreflightRequestBody {
  projectId?: string;
  slugPrefix?: string;
  params?: Record<string, string>;
}

export interface RunbookPackPreflightResponse {
  packSlug: string;
  packVersion: string;
  packName?: string;
  source?: string;
  schema?: string;
  manifestSha256?: string;
  manifestVerified?: boolean;
  dryRunOnly?: boolean;
  zeroDbWrites?: boolean;
  compatible: boolean;
  canInstall: boolean;
  requiresRiskAck?: boolean;
  riskLevel?: 'low' | 'medium' | 'high' | string;
  declaredSurface?: RunbookPackDeclaredSurface;
  requiredCapabilities?: string[];
  availableCapabilities?: string[];
  missingCapabilities?: string[];
  requiredEnvKeys?: string[];
  missingEnvKeys?: string[];
  envCheckMode?: string;
  missingRequiredParams?: string[];
  sopSlugCollisions?: string[];
  surfaceWarnings?: string[];
  warnings?: string[];
  draftNotice?: string;
  plannedSops?: Array<RunbookPackResourceSummary | string>;
  plannedRoleSpecs?: Array<RunbookPackResourceSummary | string>;
  plannedTriggerTemplates?: Array<RunbookPackResourceSummary | string>;
}

export interface RunbookPackInstallRequestBody {
  projectId?: string;
  slugPrefix?: string;
  params?: Record<string, string>;
  collisionStrategy?: RunbookPackCollisionStrategy;
  acknowledgeRisk?: boolean;
}

export interface RunbookPackCreatedResources {
  sopPersistenceMode?: 'persisted' | 'plan_only' | string;
  allDraftOrDisabled?: boolean;
  sops?: Array<RunbookPackResourceSummary | string>;
  roleSpecs?: Array<RunbookPackResourceSummary | string>;
  triggerTemplates?: Array<RunbookPackResourceSummary | string>;
  warnings?: string[];
}

export interface RunbookPackInstallResponse {
  installId: string;
  packSlug: string;
  packVersion: string;
  projectId?: string | null;
  manifestSha256?: string;
  status: string;
  allDraftOrDisabled?: boolean;
  sopPersistenceMode?: 'persisted' | 'plan_only' | string;
  createdResources?: RunbookPackCreatedResources;
  surfaceWarnings?: string[];
  warnings?: string[];
  installedBy?: string | number;
  installedAt?: string;
}

/**
 * Parse & validate `--category` against the frozen Runbook Pack category enum.
 */
export function parsePackCategory(raw: string): RunbookPackCategory {
  const normalized = String(raw).trim().toLowerCase();
  if (!(RUNBOOK_PACK_CATEGORIES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--category must be one of: ${RUNBOOK_PACK_CATEGORIES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as RunbookPackCategory;
}

/**
 * Parse & validate `--collision-strategy` against the backend SOP slug collision policy enum.
 */
export function parsePackCollisionStrategy(
  raw: string,
): RunbookPackCollisionStrategy {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (
    !(RUNBOOK_PACK_COLLISION_STRATEGIES as readonly string[]).includes(
      normalized,
    )
  ) {
    throw new InvalidArgumentError(
      `--collision-strategy must be one of: ${RUNBOOK_PACK_COLLISION_STRATEGIES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as RunbookPackCollisionStrategy;
}

/**
 * Parse & validate `--slug-prefix` (aligned with backend `normalizeSlugPrefix`:
 * 1..40 lowercase alphanumeric/hyphen characters starting with a letter or digit).
 */
export function parsePackSlugPrefix(raw: string): string {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (!normalized) {
    throw new InvalidArgumentError('--slug-prefix cannot be blank');
  }
  if (!SLUG_PREFIX_RE.test(normalized)) {
    throw new InvalidArgumentError(
      `--slug-prefix must be 1..40 lowercase alphanumeric/hyphen characters starting with a letter or digit (got "${raw}")`,
    );
  }
  return normalized.replace(/-+$/, '');
}

/**
 * Parse & accumulate repeatable `--param key=val` entries into a plain key-value map.
 * Splits on the first `=` so values may contain `=` characters. Throws `InvalidArgumentError`
 * (CLI exit code 2) on malformed format, blank keys, or prototype-pollution keys.
 */
export function collectPackParam(
  raw: string,
  previous: Record<string, string>,
): Record<string, string> {
  const text = String(raw ?? '');
  const eqIdx = text.indexOf('=');
  if (eqIdx <= 0) {
    throw new InvalidArgumentError(
      `--param must be in key=value format with a non-empty key (got "${raw}")`,
    );
  }
  const key = text.slice(0, eqIdx).trim();
  const value = text.slice(eqIdx + 1);
  if (!key) {
    throw new InvalidArgumentError(
      `--param key cannot be blank (got "${raw}")`,
    );
  }
  if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
    throw new InvalidArgumentError(`--param key "${key}" is forbidden`);
  }
  return { ...previous, [key]: value };
}

/**
 * Merge and deduplicate warning strings across top-level, surface, and resource sections.
 */
export function collectUniqueWarnings(
  ...lists: Array<readonly string[] | undefined>
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const text = String(raw ?? '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      merged.push(text);
    }
  }
  return merged;
}

function colorRiskLevel(risk: string | undefined): string {
  switch ((risk ?? '').toLowerCase()) {
    case 'high':
      return chalk.bold(chalk.red(risk!));
    case 'medium':
      return chalk.yellow(risk!);
    case 'low':
      return chalk.green(risk!);
    default:
      return chalk.gray(risk || 'unknown');
  }
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function describeResourceEntry(
  entry: RunbookPackResourceSummary | string,
  defaultStatus: string,
): { name: string; status: string; id: string } {
  if (typeof entry === 'string') {
    return { name: redactCredentialText(entry), status: defaultStatus, id: '-' };
  }
  const identifier =
    nonEmptyString(entry.targetSlug) ??
    nonEmptyString(entry.slug) ??
    nonEmptyString(entry.roleKey) ??
    nonEmptyString(entry.key) ??
    '';
  const title = nonEmptyString(entry.title) ?? nonEmptyString(entry.name) ?? '';
  const baseLabel =
    identifier && title && identifier !== title
      ? `${identifier} (${title})`
      : identifier || title || nonEmptyString(entry.id) || 'unnamed';
  const collisionMark =
    entry.collides === true ? ` ${chalk.yellow('[collision]')}` : '';
  const status =
    nonEmptyString(entry.initialStatus) ??
    nonEmptyString(entry.status) ??
    (typeof entry.initialEnabled === 'boolean'
      ? entry.initialEnabled
        ? 'enabled'
        : 'disabled'
      : typeof entry.enabled === 'boolean'
        ? entry.enabled
          ? 'enabled'
          : 'disabled'
        : nonEmptyString(entry.action) ?? defaultStatus);
  const id =
    nonEmptyString(entry.id) ??
    nonEmptyString(entry.targetSlug) ??
    nonEmptyString(entry.roleKey) ??
    nonEmptyString(entry.key) ??
    '-';
  return {
    name: `${redactCredentialText(baseLabel)}${collisionMark}`,
    status,
    id: redactCredentialText(id),
  };
}

function renderResourceRows(
  kind: string,
  entries: Array<RunbookPackResourceSummary | string> | undefined,
  defaultStatus: string,
  rows: string[][],
): void {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    const info = describeResourceEntry(entry, defaultStatus);
    rows.push([kind, info.name, info.status, info.id]);
  }
}

function truncateText(text: string, maxLen: number): string {
  const clean = redactCredentialText(text.replace(/\s+/g, ' ').trim());
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function packCommand(): Command {
  const cmd = new Command('pack').description(
    'Browse, preflight, and safely install enterprise runbook packs (draft SOPs & disabled triggers)',
  );

  // acf pack list [--category <c>] [--search <q>] [--json]
  cmd
    .command('list')
    .description('List available built-in and custom enterprise runbook packs')
    .option(
      '--category <category>',
      `Filter by category (${RUNBOOK_PACK_CATEGORIES.join(' | ')})`,
      parsePackCategory,
    )
    .option('-q, --search <query>', 'Search packs by slug, name, tag, or description')
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        category?: RunbookPackCategory;
        search?: string;
        json?: boolean;
      }) => {
        const search = opts.search?.trim();
        if (opts.search !== undefined && !search) {
          emitUsageError('--search cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Fetching runbook packs…').start();
        try {
          // Strict whitelist query params (backend forbids unknown keys like `q`).
          const query: Record<string, string | undefined> = {};
          if (opts.category) query.category = opts.category;
          if (search) query.search = search;

          const data = await get<RunbookPackListResponse>(
            '/runbook-packs',
            query,
          );
          spinner?.stop();

          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }

          const items = Array.isArray(data?.items) ? data.items : [];
          if (items.length === 0) {
            console.log(chalk.gray('No runbook packs found.'));
            return;
          }

          const table = new Table({
            head: [
              'Slug',
              'Category',
              'Version',
              'Source',
              'Assets (S/R/T)',
              'Installs',
              'Description',
            ],
            style: { head: ['cyan'] },
          });
          for (const pack of items) {
            const assets = `${pack.sopCount ?? 0}/${pack.roleSpecCount ?? 0}/${pack.triggerTemplateCount ?? 0}`;
            const sourceLabel =
              pack.source === 'builtin'
                ? chalk.cyan('builtin')
                : chalk.yellow(String(pack.source || 'custom'));
            const verifiedMark = pack.verified === false ? chalk.red(' [unverified]') : '';
            table.push([
              `${chalk.bold(pack.slug)}${verifiedMark}`,
              String(pack.category ?? '-'),
              String(pack.version ?? '-'),
              sourceLabel,
              assets,
              String(pack.installCount ?? 0),
              truncateText(String(pack.description ?? ''), 56),
            ]);
          }
          console.log(table.toString());
          const cats =
            Array.isArray(data?.categories) && data.categories.length > 0
              ? `  categories: ${data.categories.join(', ')}`
              : '';
          console.log(
            chalk.gray(
              `Total: ${data?.total ?? items.length}  (Assets: S=SOPs R=RoleSpecs T=Triggers)${cats}`,
            ),
          );
          console.log(
            chalk.gray(
              'Tip: preview safely with `acf pack install <slug> --dry-run` before installing drafts.',
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list runbook packs', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf pack install <slug> [--dry-run] [--project <id>] [--acknowledge-risk] [--collision-strategy <fail|suffix|skip>] [--slug-prefix <prefix>] [-P|--param <key=val>...] [--json]
  cmd
    .command('install <slug>')
    .description(
      'Preflight (--dry-run, zero DB writes) or safely install a runbook pack as draft SOPs and disabled triggers',
    )
    .option(
      '--dry-run',
      'Run zero-write preflight via POST /runbook-packs/:slug/preflight without creating resources',
      false,
    )
    .option('--project <projectId>', 'Target project UUID to scope installed draft resources')
    .option(
      '--acknowledge-risk',
      'Acknowledge high-risk capability surface (dangerousFlags / wildcard egress) required to install high-risk packs',
      false,
    )
    .option(
      '--collision-strategy <strategy>',
      `SOP slug collision strategy (${RUNBOOK_PACK_COLLISION_STRATEGIES.join(' | ')})`,
      parsePackCollisionStrategy,
    )
    .option(
      '--slug-prefix <prefix>',
      'Optional SOP slug prefix (1..40 lowercase alphanumeric/hyphen chars) to namespace installed SOPs',
      parsePackSlugPrefix,
    )
    .option(
      '-P, --param <key=val>',
      'Template parameter in key=value format (repeatable)',
      collectPackParam,
      {} as Record<string, string>,
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        slug: string,
        opts: {
          dryRun?: boolean;
          project?: string;
          acknowledgeRisk?: boolean;
          collisionStrategy?: RunbookPackCollisionStrategy;
          slugPrefix?: string;
          param?: Record<string, string>;
          json?: boolean;
        },
      ) => {
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }
        const params =
          opts.param && Object.keys(opts.param).length > 0
            ? opts.param
            : undefined;

        const spinner = opts.json
          ? undefined
          : ora(
              opts.dryRun
                ? `Running preflight for runbook pack "${slug}"…`
                : `Installing runbook pack "${slug}" (safe draft mode)…`,
            ).start();

        try {
          const encodedSlug = encodePathParam(slug, 'packSlug');

          if (opts.dryRun) {
            const body: RunbookPackPreflightRequestBody = {};
            if (projectId) body.projectId = projectId;
            if (opts.slugPrefix) body.slugPrefix = opts.slugPrefix;
            if (params) body.params = params;

            const preflight = await post<RunbookPackPreflightResponse>(
              `/runbook-packs/${encodedSlug}/preflight`,
              body,
            );
            spinner?.stop();

            if (opts.json) {
              console.log(JSON.stringify(preflight));
              process.exitCode = preflight.canInstall === false ? 1 : 0;
              return;
            }

            const statusBadge =
              preflight.canInstall === false
                ? chalk.bold(chalk.red('BLOCKED'))
                : chalk.bold(chalk.green('READY'));
            const title = preflight.packName
              ? `${preflight.packName} (${preflight.packSlug}@${preflight.packVersion})`
              : `${preflight.packSlug || slug}@${preflight.packVersion || '-'}`;

            console.log(
              `${chalk.bold('Runbook Pack Preflight (dry-run):')} ${statusBadge}`,
            );
            console.log(`  Pack       : ${title}`);
            console.log(
              `  Risk       : ${colorRiskLevel(preflight.riskLevel)}  ` +
                `Compatible: ${preflight.compatible ? chalk.green('yes') : chalk.red('no')}  ` +
                `Manifest: ${preflight.manifestVerified === false ? chalk.red('unverified') : chalk.green('verified')}`,
            );
            if (preflight.requiresRiskAck) {
              console.log(
                `  Risk Ack   : ${chalk.yellow('required — pass --acknowledge-risk when installing')}`,
              );
            }
            if (preflight.manifestSha256) {
              console.log(`  SHA-256    : ${preflight.manifestSha256}`);
            }
            if (preflight.draftNotice) {
              console.log(
                chalk.gray(
                  `  Draft Mode : ${redactCredentialText(preflight.draftNotice)}`,
                ),
              );
            }

            const plannedRows: string[][] = [];
            renderResourceRows('sop', preflight.plannedSops, 'draft', plannedRows);
            renderResourceRows(
              'role-spec',
              preflight.plannedRoleSpecs,
              'draft',
              plannedRows,
            );
            renderResourceRows(
              'trigger',
              preflight.plannedTriggerTemplates,
              'disabled',
              plannedRows,
            );
            if (plannedRows.length > 0) {
              console.log('');
              console.log(chalk.bold(`Planned Resources (${plannedRows.length})`));
              const table = new Table({
                head: ['Kind', 'Resource', 'Initial State', 'ID'],
                style: { head: ['cyan'] },
              });
              for (const row of plannedRows) table.push(row);
              console.log(table.toString());
            }

            const blockers: Array<[string, string[]]> = [
              ['Missing capabilities', preflight.missingCapabilities ?? []],
              ['Missing env keys', preflight.missingEnvKeys ?? []],
              ['Missing params', preflight.missingRequiredParams ?? []],
              ['SOP slug collisions', preflight.sopSlugCollisions ?? []],
            ].filter(([, list]) => list.length > 0) as Array<[string, string[]]>;

            if (blockers.length > 0) {
              console.log('');
              console.log(chalk.bold(chalk.yellow('Preflight Findings:')));
              for (const [label, list] of blockers) {
                console.log(
                  `  ${chalk.yellow('•')} ${label}: ${list.map((x) => redactCredentialText(x)).join(', ')}`,
                );
              }
            }

            const surfaceWarnings = collectUniqueWarnings(
              preflight.surfaceWarnings,
            );
            const generalWarnings = collectUniqueWarnings(preflight.warnings);
            if (surfaceWarnings.length > 0) {
              console.log('');
              console.log(
                chalk.bold(chalk.yellow(`Surface Warnings (${surfaceWarnings.length}):`)),
              );
              for (const w of surfaceWarnings) {
                console.log(`  ${chalk.yellow('⚠')} ${redactCredentialText(w)}`);
              }
            }
            const extraWarnings = generalWarnings.filter(
              (w) => !surfaceWarnings.includes(w),
            );
            if (extraWarnings.length > 0) {
              console.log('');
              console.log(
                chalk.bold(chalk.yellow(`Warnings (${extraWarnings.length}):`)),
              );
              for (const w of extraWarnings) {
                console.log(`  ${chalk.yellow('⚠')} ${redactCredentialText(w)}`);
              }
            }

            process.exitCode = preflight.canInstall === false ? 1 : 0;
            return;
          }

          // Default safe draft install via POST /runbook-packs/:slug/install
          const installBody: RunbookPackInstallRequestBody = {};
          if (projectId) installBody.projectId = projectId;
          if (opts.slugPrefix) installBody.slugPrefix = opts.slugPrefix;
          if (params) installBody.params = params;
          if (opts.collisionStrategy) {
            installBody.collisionStrategy = opts.collisionStrategy;
          }
          if (opts.acknowledgeRisk) {
            installBody.acknowledgeRisk = true;
          }

          const installed = await post<RunbookPackInstallResponse>(
            `/runbook-packs/${encodedSlug}/install`,
            installBody,
          );
          spinner?.stop();

          if (opts.json) {
            console.log(JSON.stringify(installed));
            return;
          }

          console.log(
            `${chalk.green('✔')} Installed runbook pack ${chalk.bold(`${installed.packSlug || slug}@${installed.packVersion || '-'}`)}`,
          );
          console.log(`  Install ID : ${installed.installId}`);
          console.log(
            `  Status     : ${chalk.green(installed.status || 'installed')}  ` +
              `Draft/Disabled Only: ${installed.allDraftOrDisabled === false ? chalk.yellow('no') : chalk.green('yes')}  ` +
              `Mode: ${chalk.cyan(installed.sopPersistenceMode || installed.createdResources?.sopPersistenceMode || 'persisted')}`,
          );
          if (installed.projectId) {
            console.log(`  Project    : ${installed.projectId}`);
          }
          if (installed.manifestSha256) {
            console.log(`  SHA-256    : ${installed.manifestSha256}`);
          }

          const createdRows: string[][] = [];
          renderResourceRows(
            'sop',
            installed.createdResources?.sops,
            'draft',
            createdRows,
          );
          renderResourceRows(
            'role-spec',
            installed.createdResources?.roleSpecs,
            'draft',
            createdRows,
          );
          renderResourceRows(
            'trigger',
            installed.createdResources?.triggerTemplates,
            'disabled',
            createdRows,
          );

          if (createdRows.length > 0) {
            console.log('');
            console.log(
              chalk.bold(`Created Draft Resources (${createdRows.length})`),
            );
            const table = new Table({
              head: ['Kind', 'Resource', 'State', 'ID'],
              style: { head: ['cyan'] },
            });
            for (const row of createdRows) table.push(row);
            console.log(table.toString());
          } else {
            console.log(
              chalk.gray(
                '  No draft resources were returned in createdResources.',
              ),
            );
          }

          const allWarnings = collectUniqueWarnings(
            installed.surfaceWarnings,
            installed.warnings,
            installed.createdResources?.warnings,
          );
          if (allWarnings.length > 0) {
            console.log('');
            console.log(
              chalk.bold(chalk.yellow(`Surface & Install Warnings (${allWarnings.length}):`)),
            );
            for (const w of allWarnings) {
              console.log(`  ${chalk.yellow('⚠')} ${redactCredentialText(w)}`);
            }
          }
        } catch (e: unknown) {
          emitError(
            opts.dryRun
              ? 'Failed to preflight runbook pack'
              : 'Failed to install runbook pack',
            e,
            { spinner, json: opts.json },
          );
        }
      },
    );

  return cmd;
}
