// ALLOW: Wave 44–58 功能与测试集中本文件（incidentCommand@L238 函数体 337 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 CLI-1 — `acf incident`: Enterprise Incident War Room & Postmortem CLI.
 *
 * Routes (aligned with `apps/admin-api/src/modules/incident-war-room/`):
 *   GET  /incident-war-room
 *   POST /incident-war-room
 *   POST /incident-war-room/:id/postmortem
 */
import { Command, InvalidArgumentError } from 'commander';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, intOption } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

export const INCIDENT_STATUSES = [
  'open',
  'mitigating',
  'monitoring',
  'resolved',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

const TITLE_MAX_LEN = 200;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface IncidentActionItem {
  id: string;
  title: string;
  kind: 'sop' | 'monitor' | 'patch' | 'config' | string;
  status: 'open' | 'done' | string;
  ownerNote?: string | null;
  targetRef?: string | null;
}

export interface IncidentWarRoomItem {
  id: string;
  projectId: string | null;
  title: string;
  severity: IncidentSeverity | string;
  status: IncidentStatus | string;
  summary: string;
  leadUserId: number;
  linkedExecutionIds: string[];
  linkedSessionIds: string[];
  linkedOrchestrationRunIds: string[];
  linkedSopIds: string[];
  participatingEmployeeIds: string[];
  actionItems: IncidentActionItem[];
  createdBy: number;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentWarRoomListResponse {
  items: IncidentWarRoomItem[];
  total: number;
}

export interface IncidentWarRoomEvent {
  id: string;
  warRoomId: string;
  kind: string;
  detail: string;
  actorUserId?: number | null;
  createdAt: string;
}

export interface IncidentWarRoomDetail extends IncidentWarRoomItem {
  events?: IncidentWarRoomEvent[];
}

export interface CreateIncidentRequestBody {
  title: string;
  severity?: IncidentSeverity;
  projectId?: string;
  summary?: string;
  linkedExecutionIds?: string[];
}

export interface IncidentPostmortemResponse {
  schemaVersion: string;
  warRoomId: string;
  filename: string;
  markdown: string;
  contentSha256: string;
  scrubbed: boolean;
  generatedAt: string;
  postmortem?: Record<string, unknown>;
}

export interface PostmortemChecksumVerification {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
}

/**
 * Compute deterministic UTF-8 SHA-256 hex digest of postmortem Markdown.
 */
export function computeMarkdownSha256(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

/**
 * Constant-time verification of `contentSha256` against `markdown`.
 */
export function verifyPostmortemChecksum(
  markdown: string,
  providedSha256: string | null | undefined,
): PostmortemChecksumVerification {
  const actualSha256 = computeMarkdownSha256(markdown);
  const expectedSha256 = String(providedSha256 ?? '').trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha256)) {
    return { valid: false, expectedSha256, actualSha256 };
  }
  const valid = timingSafeEqual(
    Buffer.from(expectedSha256, 'utf8'),
    Buffer.from(actualSha256, 'utf8'),
  );
  return { valid, expectedSha256, actualSha256 };
}

/**
 * Parse a status token (supports comma-separated lists and repeatable options).
 */
export function parseIncidentStatusToken(
  raw: string,
  previous: IncidentStatus[] = [],
): IncidentStatus[] {
  const parts = String(raw)
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new InvalidArgumentError(
      `--status must be one or more of: ${INCIDENT_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  const next = [...previous];
  for (const part of parts) {
    if (!(INCIDENT_STATUSES as readonly string[]).includes(part)) {
      throw new InvalidArgumentError(
        `--status must be one of: ${INCIDENT_STATUSES.join(' | ')} (got "${part}")`,
      );
    }
    const status = part as IncidentStatus;
    if (!next.includes(status)) next.push(status);
  }
  return next;
}

/**
 * Parse severity level (`SEV1`..`SEV4`, case-insensitive).
 */
export function parseIncidentSeverity(raw: string): IncidentSeverity {
  const normalized = String(raw).trim().toUpperCase();
  if (!(INCIDENT_SEVERITIES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--severity must be one of: ${INCIDENT_SEVERITIES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as IncidentSeverity;
}

/**
 * Collect execution IDs from repeatable or comma-separated `--execution` options.
 */
export function collectExecutionIdOption(
  raw: string,
  previous: string[] = [],
): string[] {
  const parts = String(raw)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new InvalidArgumentError('--execution cannot be blank');
  }
  const next = [...previous];
  for (const id of parts) {
    if (!next.includes(id)) next.push(id);
  }
  return next;
}

function colorSeverity(severity: string): string {
  switch (severity.toUpperCase()) {
    case 'SEV1':
      return chalk.bold(chalk.red(severity));
    case 'SEV2':
      return chalk.yellow(severity);
    case 'SEV3':
      return chalk.cyan(severity);
    case 'SEV4':
    default:
      return chalk.gray(severity);
  }
}

function colorIncidentStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'open':
      return chalk.red(status);
    case 'mitigating':
      return chalk.yellow(status);
    case 'monitoring':
      return chalk.cyan(status);
    case 'resolved':
      return chalk.green(status);
    default:
      return chalk.gray(status);
  }
}

function formatTimestampShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  return iso.length >= 19 ? iso.slice(0, 19).replace('T', ' ') : iso;
}

function formatLinkedSummary(item: IncidentWarRoomItem): string {
  const execs = item.linkedExecutionIds?.length ?? 0;
  const sessions = item.linkedSessionIds?.length ?? 0;
  const actions = item.actionItems?.length ?? 0;
  const openActions = (item.actionItems ?? []).filter((a) => a.status !== 'done').length;
  return `E:${execs} S:${sessions} A:${openActions}/${actions}`;
}

export function incidentCommand(): Command {
  const cmd = new Command('incident').description(
    'Manage enterprise incident war rooms and integrity-verified postmortems',
  );

  // acf incident list [--status <s...>] [--severity <SEV1..4>] [--project <id>] [--limit <n>] [--json]
  cmd
    .command('list')
    .description('List incident war rooms filtered by status, severity, or project')
    .option(
      '--status <statuses...>',
      `Filter by status (${INCIDENT_STATUSES.join(' | ')}); supports multiple values or comma-separated list`,
      parseIncidentStatusToken,
      [],
    )
    .option(
      '--severity <level>',
      `Filter by severity (${INCIDENT_SEVERITIES.join(' | ')})`,
      parseIncidentSeverity,
    )
    .option('--project <projectId>', 'Filter by project UUID')
    .option(
      '--limit <n>',
      'Maximum rows to display (1..200)',
      intOption('--limit', 1, 200),
      50,
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        status: IncidentStatus[];
        severity?: IncidentSeverity;
        project?: string;
        limit: number;
        json?: boolean;
      }) => {
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }
        const statuses = opts.status ?? [];
        const spinner = opts.json
          ? undefined
          : ora('Fetching incident war rooms…').start();
        try {
          const query: Record<string, string | number | boolean | undefined> = {
            severity: opts.severity,
            projectId,
            limit: statuses.length > 1 ? 200 : opts.limit,
          };
          if (statuses.length === 1) {
            query.status = statuses[0];
          }

          const raw = await get<IncidentWarRoomListResponse>(
            '/incident-war-room',
            query,
          );
          spinner?.stop();

          const rawItems = Array.isArray(raw?.items) ? raw.items : [];
          let items = rawItems;
          let total = typeof raw?.total === 'number' ? raw.total : rawItems.length;

          if (statuses.length > 1) {
            const allowed = new Set<string>(statuses);
            const filtered = rawItems.filter((item) =>
              allowed.has(String(item.status ?? '').toLowerCase()),
            );
            total = filtered.length;
            items = filtered.slice(0, opts.limit);
          }

          if (opts.json) {
            console.log(JSON.stringify({ items, total }));
            return;
          }

          if (items.length === 0) {
            console.log(chalk.gray('No incident war rooms found.'));
            return;
          }

          const table = new Table({
            head: ['ID', 'Severity', 'Status', 'Title', 'Links', 'Updated'],
            style: { head: ['cyan'] },
          });
          for (const item of items) {
            table.push([
              item.id,
              colorSeverity(String(item.severity ?? '-')),
              colorIncidentStatus(String(item.status ?? '-')),
              redactCredentialText(String(item.title ?? '')),
              formatLinkedSummary(item),
              formatTimestampShort(item.updatedAt || item.createdAt),
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(
              `Total: ${total}  (Links: E=executions S=sessions A=open/total actions)`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list incident war rooms', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf incident create --title <t> [--severity <SEV2>] [--execution <id>] [--summary <text>] [--project <id>] [--json]
  cmd
    .command('create')
    .description('Open a new incident war room')
    .requiredOption('--title <title>', 'Incident title (1..200 chars)')
    .option(
      '--severity <level>',
      `Incident severity (${INCIDENT_SEVERITIES.join(' | ')})`,
      parseIncidentSeverity,
      'SEV2' as IncidentSeverity,
    )
    .option(
      '--execution <id>',
      'Link a failing execution ID (repeatable or comma-separated)',
      collectExecutionIdOption,
      [],
    )
    .option('--summary <text>', 'Initial incident summary or impact description')
    .option('--project <projectId>', 'Optional project UUID')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        title: string;
        severity: IncidentSeverity;
        execution: string[];
        summary?: string;
        project?: string;
        json?: boolean;
      }) => {
        const title = opts.title.trim();
        if (!title) {
          emitUsageError('--title cannot be blank');
        }
        if (title.length > TITLE_MAX_LEN) {
          emitUsageError(
            `--title exceeds maximum length of ${TITLE_MAX_LEN} characters`,
          );
        }
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }

        const body: CreateIncidentRequestBody = {
          title,
          severity: opts.severity,
        };
        if (opts.summary !== undefined) body.summary = opts.summary;
        if (projectId) body.projectId = projectId;
        if (opts.execution.length > 0) {
          body.linkedExecutionIds = opts.execution;
        }

        const spinner = opts.json
          ? undefined
          : ora(`Creating ${opts.severity} incident war room…`).start();
        try {
          const created = await post<IncidentWarRoomDetail>(
            '/incident-war-room',
            body,
          );
          spinner?.stop();

          if (opts.json) {
            console.log(JSON.stringify(created));
            return;
          }

          console.log(
            `${chalk.green('✔')} Opened incident war room ${chalk.bold(created.id)}`,
          );
          console.log(`  Title      : ${redactCredentialText(created.title)}`);
          console.log(
            `  Severity   : ${colorSeverity(String(created.severity))}  Status: ${colorIncidentStatus(String(created.status))}`,
          );
          if (created.projectId) {
            console.log(`  Project    : ${created.projectId}`);
          }
          if (created.linkedExecutionIds?.length) {
            console.log(
              `  Executions : ${created.linkedExecutionIds.join(', ')}`,
            );
          }
          if (created.summary) {
            console.log(
              `  Summary    : ${redactCredentialText(created.summary)}`,
            );
          }
          console.log(
            chalk.gray(
              `  Next: acf incident postmortem ${created.id} --out postmortem.md`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to create incident war room', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf incident postmortem <id> [--out <file>] [--json]
  cmd
    .command('postmortem <id>')
    .description(
      'Generate a scrubbed incident postmortem Markdown report and verify its contentSha256 digest',
    )
    .option('-o, --out <file>', 'Write verified postmortem Markdown to a file')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { out?: string; json?: boolean }) => {
      const outPath = opts.out?.trim();
      if (opts.out !== undefined && !outPath) {
        emitUsageError('--out cannot be blank');
      }

      const spinner = opts.json
        ? undefined
        : ora(`Generating incident postmortem for ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'incidentId');
        const res = await post<IncidentPostmortemResponse>(
          `/incident-war-room/${encodedId}/postmortem`,
          {},
        );
        spinner?.stop();

        if (!res || typeof res !== 'object' || typeof res.markdown !== 'string') {
          throw new Error(
            'Control plane returned an invalid incident postmortem payload',
          );
        }

        const verification = verifyPostmortemChecksum(
          res.markdown,
          res.contentSha256,
        );
        if (!verification.valid) {
          const failure = {
            ok: false,
            warRoomId: res.warRoomId || id,
            schemaVersion: res.schemaVersion ?? null,
            checksumValid: false,
            expectedSha256: verification.expectedSha256 || null,
            actualSha256: verification.actualSha256,
            message: `Postmortem contentSha256 verification failed (expected ${verification.expectedSha256 || '<missing>'}, computed ${verification.actualSha256})`,
          };
          if (opts.json) {
            console.log(JSON.stringify(failure));
          } else {
            console.error(chalk.red(`✗ ${failure.message}`));
          }
          process.exitCode = 1;
          return;
        }

        if (outPath) {
          try {
            const dir = path.dirname(outPath);
            if (dir && dir !== '.') {
              await fs.mkdir(dir, { recursive: true });
            }
            // Write exact markdown bytes so external `sha256sum <out>` matches `contentSha256`.
            await fs.writeFile(outPath, res.markdown, 'utf-8');
          } catch (err: unknown) {
            throw new UsageError(
              `Cannot write postmortem file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          const bytes = Buffer.byteLength(res.markdown, 'utf-8');
          if (opts.json) {
            console.log(
              JSON.stringify({
                ok: true,
                warRoomId: res.warRoomId || id,
                schemaVersion: res.schemaVersion,
                filename: res.filename,
                contentSha256: res.contentSha256,
                checksumValid: true,
                scrubbed: Boolean(res.scrubbed),
                generatedAt: res.generatedAt,
                out: outPath,
                bytes,
              }),
            );
            return;
          }

          console.log(
            chalk.green(`✔ Wrote verified postmortem Markdown to ${outPath}`),
          );
          console.log(
            chalk.gray(
              `  War Room : ${res.warRoomId || id}\n` +
                `  SHA-256  : ${res.contentSha256} (verified)\n` +
                `  Scrubbed : ${res.scrubbed ? 'yes' : 'no'} · ${bytes} bytes`,
            ),
          );
          return;
        }

        if (opts.json) {
          console.log(JSON.stringify({ ...res, checksumValid: true }));
          return;
        }

        const output = res.markdown.endsWith('\n')
          ? res.markdown
          : `${res.markdown}\n`;
        process.stdout.write(output);
        process.stderr.write(
          chalk.gray(
            `✔ Postmortem contentSha256 verified (${res.contentSha256.slice(0, 16)}…) · scrubbed=${res.scrubbed ? 'true' : 'false'}\n`,
          ),
        );
      } catch (e: unknown) {
        emitError('Failed to generate incident postmortem', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  return cmd;
}
