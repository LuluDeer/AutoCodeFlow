/**
 * `acf evidence` — compliance evidence pack archive management and SHA-256
 * integrity verification (ADMIN).
 *
 * Routes:
 *   GET  /evidence-packs
 *   POST /evidence-packs
 *   GET  /evidence-packs/:id/verify
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, intOption, pageOption } from '../args.js';
import { emitError, emitUsageError } from '../ui.js';

export type EvidenceScopeType = 'employee' | 'project' | 'user';
export type EvidencePackStatus = 'ready' | 'sealed' | 'expired';

const SCOPE_TYPES = ['employee', 'project', 'user'] as const;
const PACK_STATUSES = ['ready', 'sealed', 'expired'] as const;
const TITLE_MAX_LEN = 160;
const SCOPE_ID_MAX_LEN = 128;

export interface EvidenceSummaryCounts {
  sessions: number;
  deliverables: number;
  approvals: number;
  auditEvents: number;
}

export interface EvidencePackItem {
  id: string;
  title: string;
  scopeType: EvidenceScopeType;
  scopeId: string;
  periodStart: string;
  periodEnd: string;
  status: EvidencePackStatus;
  sha256: string;
  sizeBytes: number;
  summaryCounts: EvidenceSummaryCounts;
  retentionUntil: string | null;
  sealedAt: string | null;
  sealedBy: string | null;
  createdBy: string;
  createdAt: string;
}

export interface EvidencePackListResponse {
  items: EvidencePackItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EvidencePackDetail extends EvidencePackItem {
  bundleJson?: Record<string, unknown>;
  markdownSummary?: string;
}

export interface EvidencePackVerifyResponse {
  id: string;
  verified: boolean;
  expectedSha256: string;
  actualSha256: string;
  sha256Match: boolean;
  sizeMatch: boolean;
  expectedSizeBytes: number;
  actualSizeBytes: number;
  status: EvidencePackStatus;
  verifiedAt: string;
}

function parseScopeType(raw: string): EvidenceScopeType {
  const normalized = raw.trim().toLowerCase();
  if (!(SCOPE_TYPES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--scope must be one of: ${SCOPE_TYPES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as EvidenceScopeType;
}

function parsePackStatus(raw: string): EvidencePackStatus {
  const normalized = raw.trim().toLowerCase();
  if (!(PACK_STATUSES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--status must be one of: ${PACK_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as EvidencePackStatus;
}

function colorPackStatus(packStatus: string): string {
  switch (packStatus) {
    case 'sealed':
      return chalk.green(packStatus);
    case 'ready':
      return chalk.cyan(packStatus);
    case 'expired':
    default:
      return chalk.gray(packStatus);
  }
}

function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}

function formatCounts(c: EvidenceSummaryCounts | undefined): string {
  if (!c) return '-';
  return `S:${c.sessions} D:${c.deliverables} A:${c.approvals} E:${c.auditEvents}`;
}

function assertIsoDate(flag: string, value: string): number {
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  if (!trimmed || Number.isNaN(parsed)) {
    emitUsageError(
      `${flag} must be a valid ISO-8601 date-time string (got "${value}")`,
    );
  }
  return parsed;
}

export function evidenceCommand(): Command {
  const cmd = new Command('evidence').description(
    'Generate, list, and integrity-verify compliance evidence packs (ADMIN)',
  );

  // acf evidence list
  cmd
    .command('list')
    .description('List compliance evidence packs (ADMIN)')
    .option(
      '--scope <type>',
      'Filter by scope type: employee | project | user',
      parseScopeType,
    )
    .option('--scope-id <id>', 'Filter by exact scope ID')
    .option(
      '--status <status>',
      'Filter by lifecycle status: ready | sealed | expired',
      parsePackStatus,
    )
    .option('-q, --keyword <text>', 'Search packs by title keyword')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        scope?: EvidenceScopeType;
        scopeId?: string;
        status?: EvidencePackStatus;
        keyword?: string;
        page: number;
        pageSize: number;
        json?: boolean;
      }) => {
        const spinner = ora('Fetching evidence packs…').start();
        try {
          const data = await get<EvidencePackListResponse>('/evidence-packs', {
            scopeType: opts.scope,
            scopeId: opts.scopeId,
            status: opts.status,
            keyword: opts.keyword,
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
            console.log(chalk.gray('No evidence packs found.'));
            return;
          }

          const table = new Table({
            head: ['ID', 'Status', 'Scope', 'Title', 'Period', 'SHA-256', 'Counts'],
            style: { head: ['cyan'] },
          });
          for (const p of items) {
            const shaShort = p.sha256 ? `${p.sha256.slice(0, 12)}…` : '-';
            table.push([
              p.id,
              colorPackStatus(p.status),
              `${p.scopeType}:${p.scopeId}`,
              p.title,
              `${formatDateShort(p.periodStart)}..${formatDateShort(p.periodEnd)}`,
              shaShort,
              formatCounts(p.summaryCounts),
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(
              `Total: ${data.total ?? items.length}  page ${data.page ?? opts.page}  (Counts: S=sessions D=deliverables A=approvals E=audit)`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list evidence packs', e, { spinner });
        }
      },
    );

  // acf evidence create --scope employee|project|user --scope-id <uuid> --title <title> --from <iso> --to <iso>
  cmd
    .command('create')
    .description(
      'Generate a sanitized compliance evidence pack with canonical SHA-256 digest (ADMIN)',
    )
    .requiredOption(
      '--scope <type>',
      'Archive scope type: employee | project | user',
      parseScopeType,
    )
    .requiredOption(
      '--scope-id <id>',
      'Scope identifier (UUID for employee/project; user ID, UUID, or username for user)',
    )
    .requiredOption('--title <title>', 'Evidence pack title (1-160 chars)')
    .requiredOption('--from <iso>', 'Coverage period start (ISO-8601)')
    .requiredOption('--to <iso>', 'Coverage period end (ISO-8601, >= --from)')
    .option(
      '--retention-days <n>',
      'Optional retention window in days (1-3650)',
      intOption('--retention-days', 1, 3650),
    )
    .option(
      '--retention-until <iso>',
      'Optional retention cutoff timestamp (ISO-8601; takes precedence over --retention-days)',
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        scope: EvidenceScopeType;
        scopeId: string;
        title: string;
        from: string;
        to: string;
        retentionDays?: number;
        retentionUntil?: string;
        json?: boolean;
      }) => {
        const title = opts.title.trim();
        if (!title) emitUsageError('--title cannot be blank');
        if (title.length > TITLE_MAX_LEN) {
          emitUsageError(`--title exceeds maximum length of ${TITLE_MAX_LEN} characters`);
        }
        const scopeId = opts.scopeId.trim();
        if (!scopeId) emitUsageError('--scope-id cannot be blank');
        if (scopeId.length > SCOPE_ID_MAX_LEN) {
          emitUsageError(
            `--scope-id exceeds maximum length of ${SCOPE_ID_MAX_LEN} characters`,
          );
        }

        const fromMs = assertIsoDate('--from', opts.from);
        const toMs = assertIsoDate('--to', opts.to);
        if (toMs < fromMs) {
          emitUsageError('--to must not be earlier than --from');
        }
        if (opts.retentionUntil !== undefined) {
          assertIsoDate('--retention-until', opts.retentionUntil);
        }

        const spinner = ora('Generating evidence pack…').start();
        try {
          const body: Record<string, unknown> = {
            title,
            scopeType: opts.scope,
            scopeId,
            periodStart: opts.from.trim(),
            periodEnd: opts.to.trim(),
          };
          if (opts.retentionUntil !== undefined) {
            body.retentionUntil = opts.retentionUntil.trim();
          }
          if (opts.retentionDays !== undefined) {
            body.retentionDays = opts.retentionDays;
          }

          const pack = await post<EvidencePackDetail>('/evidence-packs', body);
          if (opts.json) {
            spinner.stop();
            console.log(JSON.stringify(pack));
            return;
          }

          spinner.succeed(`Evidence pack created: ${pack.id}`);
          console.log(`  Title   : ${pack.title}`);
          console.log(chalk.gray(`  Scope   : ${pack.scopeType}:${pack.scopeId}`));
          console.log(`  Status  : ${colorPackStatus(pack.status)}`);
          console.log(chalk.gray(`  Period  : ${pack.periodStart} .. ${pack.periodEnd}`));
          console.log(chalk.gray(`  SHA-256 : ${pack.sha256}`));
          console.log(
            chalk.gray(
              `  Size    : ${pack.sizeBytes} bytes  (${formatCounts(pack.summaryCounts)})`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to create evidence pack', e, { spinner });
        }
      },
    );

  // acf evidence verify <id>
  cmd
    .command('verify <id>')
    .description(
      'Recompute canonical SHA-256 & byte size of a stored evidence pack to detect tampering (ADMIN; exits 1 on mismatch)',
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { json?: boolean }) => {
      const spinner = ora(`Verifying evidence pack ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'id');
        const result = await get<EvidencePackVerifyResponse>(
          `/evidence-packs/${encodedId}/verify`,
        );
        if (opts.json) {
          spinner.stop();
          console.log(JSON.stringify(result));
          if (!result.verified) {
            process.exitCode = 1;
          }
          return;
        }

        if (result.verified) {
          spinner.succeed(`Evidence pack ${result.id} integrity VERIFIED`);
        } else {
          spinner.fail(
            `Evidence pack ${result.id} integrity FAILED (hash or size mismatch)`,
          );
          process.exitCode = 1;
        }
        console.log(`  Status          : ${colorPackStatus(result.status)}`);
        console.log(
          `  SHA-256 Match   : ${result.sha256Match ? chalk.green('yes') : chalk.red('NO')}`,
        );
        console.log(chalk.gray(`  Expected SHA256 : ${result.expectedSha256}`));
        console.log(chalk.gray(`  Actual SHA256   : ${result.actualSha256}`));
        console.log(
          `  Size Match      : ${result.sizeMatch ? chalk.green('yes') : chalk.red('NO')} ` +
            chalk.gray(`(${result.actualSizeBytes}/${result.expectedSizeBytes} bytes)`),
        );
        console.log(chalk.gray(`  Verified At     : ${result.verifiedAt}`));
      } catch (e: unknown) {
        emitError('Failed to verify evidence pack', e, { spinner });
      }
    });

  return cmd;
}
