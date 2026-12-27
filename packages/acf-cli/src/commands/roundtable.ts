// ALLOW: Wave 44–58 功能与测试集中本文件（roundtableCommand@L265 函数体 371 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 CLI-1 — `acf roundtable`: Multi-Employee Roundtable Collaboration CLI.
 *
 * Aligned with BE-2 (`apps/admin-api/src/modules/roundtables/`):
 *   - `GET  /roundtables`              -> `acf roundtable list`
 *   - `GET  /roundtables/:id`          -> `acf roundtable show <id>`
 *   - `POST /roundtables/:id/conclude` -> `acf roundtable conclude <id>` (verifies `contentSha256` & writes Markdown Decision Minutes)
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

export const ROUNDTABLE_STATUSES = ['active', 'concluded', 'archived'] as const;
export type RoundtableStatus = (typeof ROUNDTABLE_STATUSES)[number];

export const ROUNDTABLE_MODERATOR_MODES = [
  'mention',
  'round_robin',
  'debate',
] as const;
export type RoundtableModeratorMode =
  (typeof ROUNDTABLE_MODERATOR_MODES)[number];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface RoundtableParticipantDto {
  id: string;
  roomId: string;
  employeeId: string;
  roleLabel: string;
  displayName: string;
  dispatchStatus: 'idle' | 'queued' | 'speaking' | 'replied' | 'failed' | string;
  lastLatencyMs: number | null;
  turnCount: number;
  sortOrder: number;
  createdAt: string;
}

export interface RoundtableRoomSummaryDto {
  id: string;
  projectId: string | null;
  title: string;
  topic: string;
  moderatorMode: RoundtableModeratorMode | string;
  maxRounds: number;
  currentRound: number;
  status: RoundtableStatus | string;
  minutesSha256: string | null;
  createdBy: number | null;
  concludedAt: string | null;
  createdAt: string;
  updatedAt: string;
  participantCount: number;
  turnCount: number;
  participants: RoundtableParticipantDto[];
}

export interface RoundtableListResponse {
  items: RoundtableRoomSummaryDto[];
  total: number;
}

export interface RoundtableTurnDto {
  id: string;
  roomId: string;
  roundNo: number;
  speakerType: 'human' | 'employee' | 'moderator' | string;
  speakerUserId: number | null;
  employeeId: string | null;
  speakerLabel: string;
  content: string;
  mentionedEmployeeIds: string[];
  stance: 'support' | 'concern' | 'proposal' | 'neutral' | string | null;
  createdAt: string;
}

export interface RoundtableActionItemDto {
  id: string;
  title: string;
  ownerEmployeeId: string | null;
  ownerLabel: string;
  priority: 'high' | 'medium' | 'low' | string;
  sourceTurnId: string | null;
}

export interface RoundtableParticipantStatsDto {
  employeeId: string;
  displayName: string;
  roleLabel: string;
  turnCount: number;
  dispatchStatus: string;
  lastLatencyMs: number | null;
  stances: {
    support: number;
    concern: number;
    proposal: number;
    neutral: number;
  };
}

export interface RoundtableMinutesDto {
  schemaVersion: string;
  roomId: string;
  title: string;
  topic: string;
  moderatorMode: string;
  roundsCompleted: number;
  generatedAt: string;
  summary: string;
  consensus: string[];
  dissents: string[];
  risks: string[];
  actionItems: RoundtableActionItemDto[];
  participantStats: RoundtableParticipantStatsDto[];
  markdown: string;
  contentSha256: string;
  scrubbed: boolean;
}

export interface RoundtableRoomDetailDto extends RoundtableRoomSummaryDto {
  turns: RoundtableTurnDto[];
  minutes: RoundtableMinutesDto | null;
}

export interface RoundtableConcludeResponse {
  room: RoundtableRoomDetailDto;
  minutes: RoundtableMinutesDto;
  minutesSha256: string;
}

export interface RoundtableChecksumVerification {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
}

/**
 * Compute deterministic UTF-8 SHA-256 hex digest of Roundtable Decision Minutes Markdown.
 */
export function computeRoundtableMinutesSha256(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

/**
 * Constant-time verification of `contentSha256` against `markdown`.
 */
export function verifyRoundtableMinutesChecksum(
  markdown: string,
  providedSha256: string | null | undefined,
  secondarySha256?: string | null | undefined,
): RoundtableChecksumVerification {
  const actualSha256 = computeRoundtableMinutesSha256(markdown);
  const expectedSha256 = String(providedSha256 ?? '').trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha256)) {
    return { valid: false, expectedSha256, actualSha256 };
  }
  const primaryMatch = timingSafeEqual(
    Buffer.from(expectedSha256, 'utf8'),
    Buffer.from(actualSha256, 'utf8'),
  );
  if (!primaryMatch) {
    return { valid: false, expectedSha256, actualSha256 };
  }
  if (secondarySha256 !== undefined && secondarySha256 !== null && String(secondarySha256).trim() !== '') {
    const normalizedSecondary = String(secondarySha256).trim().toLowerCase();
    if (
      !SHA256_HEX_RE.test(normalizedSecondary) ||
      !timingSafeEqual(
        Buffer.from(normalizedSecondary, 'utf8'),
        Buffer.from(actualSha256, 'utf8'),
      )
    ) {
      return { valid: false, expectedSha256: normalizedSecondary, actualSha256 };
    }
  }
  return { valid: true, expectedSha256, actualSha256 };
}

export function parseRoundtableStatus(raw: string): RoundtableStatus {
  const normalized = String(raw).trim().toLowerCase();
  if (!(ROUNDTABLE_STATUSES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--status must be one of: ${ROUNDTABLE_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as RoundtableStatus;
}

export function parseRoundtableMode(raw: string): RoundtableModeratorMode {
  const normalized = String(raw).trim().toLowerCase();
  if (!(ROUNDTABLE_MODERATOR_MODES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--mode must be one of: ${ROUNDTABLE_MODERATOR_MODES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as RoundtableModeratorMode;
}

function colorRoundtableStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'active':
      return chalk.cyan(status);
    case 'concluded':
      return chalk.green(status);
    case 'archived':
    default:
      return chalk.gray(status);
  }
}

function colorDispatchStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'replied':
      return chalk.green(status);
    case 'speaking':
    case 'queued':
      return chalk.yellow(status);
    case 'failed':
      return chalk.red(status);
    case 'idle':
    default:
      return chalk.gray(status);
  }
}

function colorStance(stance: string | null | undefined): string {
  if (!stance) return '';
  switch (stance.toLowerCase()) {
    case 'support':
      return chalk.green(`[${stance}]`);
    case 'concern':
      return chalk.yellow(`[${stance}]`);
    case 'proposal':
      return chalk.cyan(`[${stance}]`);
    case 'neutral':
    default:
      return chalk.gray(`[${stance}]`);
  }
}

function formatTimestampShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  return iso.length >= 19 ? iso.slice(0, 19).replace('T', ' ') : iso;
}

function formatLatency(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-';
  return `${Math.round(ms)}ms`;
}

function truncateText(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function roundtableCommand(): Command {
  const cmd = new Command('roundtable').description(
    'Manage multi-employee roundtable discussions and integrity-verified decision minutes',
  );

  // acf roundtable list [--status <active|concluded|archived>] [--project <id>] [--mode <mode>] [--limit <n>] [--json]
  cmd
    .command('list')
    .description('List multi-employee roundtable rooms')
    .option(
      '--status <status>',
      `Filter by room status (${ROUNDTABLE_STATUSES.join(' | ')})`,
      parseRoundtableStatus,
    )
    .option('--project <projectId>', 'Filter by project UUID')
    .option(
      '--mode <mode>',
      `Filter by moderator mode (${ROUNDTABLE_MODERATOR_MODES.join(' | ')})`,
      parseRoundtableMode,
    )
    .option(
      '--limit <n>',
      'Maximum rows to return (1..200)',
      intOption('--limit', 1, 200),
      50,
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        status?: RoundtableStatus;
        project?: string;
        mode?: RoundtableModeratorMode;
        limit: number;
        json?: boolean;
      }) => {
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Fetching roundtables…').start();
        try {
          const query: Record<string, string | number | boolean | undefined> = {
            limit: opts.limit,
          };
          if (opts.status) query.status = opts.status;
          if (projectId) query.projectId = projectId;
          if (opts.mode) query.moderatorMode = opts.mode;

          const raw = await get<RoundtableListResponse | RoundtableRoomSummaryDto[]>(
            '/roundtables',
            query,
          );
          spinner?.stop();

          const items = Array.isArray(raw)
            ? raw
            : Array.isArray(raw?.items)
              ? raw.items
              : [];
          const total = Array.isArray(raw)
            ? raw.length
            : typeof raw?.total === 'number'
              ? raw.total
              : items.length;

          if (opts.json) {
            console.log(JSON.stringify({ items, total }));
            return;
          }

          if (items.length === 0) {
            console.log(chalk.gray('No roundtable rooms found.'));
            return;
          }

          const table = new Table({
            head: [
              'ID',
              'Status',
              'Mode',
              'Rounds',
              'Members',
              'Turns',
              'Title',
              'Updated',
            ],
            style: { head: ['cyan'] },
          });
          for (const room of items) {
            const memberCount =
              typeof room.participantCount === 'number'
                ? room.participantCount
                : Array.isArray(room.participants)
                  ? room.participants.length
                  : 0;
            const turnCount = typeof room.turnCount === 'number' ? room.turnCount : 0;
            table.push([
              room.id,
              colorRoundtableStatus(String(room.status ?? '-')),
              String(room.moderatorMode ?? '-'),
              `${room.currentRound ?? 0}/${room.maxRounds ?? 0}`,
              String(memberCount),
              String(turnCount),
              truncateText(redactCredentialText(room.title || room.topic || '-'), 42),
              formatTimestampShort(room.updatedAt),
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(`Showing ${items.length} of ${total} roundtable(s)`),
          );
        } catch (e: unknown) {
          emitError('Failed to list roundtables', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf roundtable show <id> [--json]
  cmd
    .command('show <id>')
    .description('Show roundtable room details, participants, transcript turns, and decision minutes')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { json?: boolean }) => {
      const spinner = opts.json
        ? undefined
        : ora(`Loading roundtable ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'roundtableId');
        const room = await get<RoundtableRoomDetailDto>(
          `/roundtables/${encodedId}`,
        );
        spinner?.stop();

        if (opts.json) {
          console.log(JSON.stringify(room));
          return;
        }

        console.log(
          `${chalk.bold(redactCredentialText(room.title || 'Roundtable'))}  ${colorRoundtableStatus(String(room.status ?? '-'))}`,
        );
        console.log(
          chalk.gray(
            `  ID         : ${room.id}\n` +
              `  Topic      : ${redactCredentialText(room.topic || '-')}\n` +
              `  Mode       : ${room.moderatorMode || '-'}  ·  Rounds: ${room.currentRound ?? 0}/${room.maxRounds ?? 0}\n` +
              `  Created    : ${formatTimestampShort(room.createdAt)}` +
              (room.concludedAt
                ? `  ·  Concluded: ${formatTimestampShort(room.concludedAt)}`
                : '') +
              (room.minutesSha256 ? `\n  MinutesSHA : ${room.minutesSha256}` : ''),
          ),
        );

        const participants = Array.isArray(room.participants) ? room.participants : [];
        if (participants.length > 0) {
          console.log('');
          console.log(chalk.bold(`Participants (${participants.length})`));
          const pTable = new Table({
            head: ['Role', 'Display Name', 'Employee', 'Dispatch', 'Turns', 'Latency'],
            style: { head: ['cyan'] },
          });
          for (const p of participants) {
            pTable.push([
              p.roleLabel || '-',
              redactCredentialText(p.displayName || '-'),
              p.employeeId || '-',
              colorDispatchStatus(String(p.dispatchStatus ?? 'idle')),
              String(p.turnCount ?? 0),
              formatLatency(p.lastLatencyMs),
            ]);
          }
          console.log(pTable.toString());
        }

        const turns = Array.isArray(room.turns) ? room.turns : [];
        if (turns.length > 0) {
          console.log('');
          console.log(chalk.bold(`Transcript (${turns.length} turn(s))`));
          for (const turn of turns) {
            const stance = colorStance(turn.stance);
            const prefix = `  [R${turn.roundNo ?? 0}] ${chalk.bold(redactCredentialText(turn.speakerLabel || turn.speakerType))}`;
            const suffix = stance ? ` ${stance}` : '';
            const timestamp = chalk.gray(` (${formatTimestampShort(turn.createdAt)})`);
            console.log(`${prefix}${suffix}${timestamp}`);
            console.log(`    ${redactCredentialText(turn.content || '')}`);
          }
        } else {
          console.log(chalk.gray('\nNo discussion turns recorded yet.'));
        }

        if (room.minutes) {
          const m = room.minutes;
          console.log('');
          console.log(chalk.bold('Decision Minutes'));
          console.log(
            chalk.gray(
              `  Schema     : ${m.schemaVersion || '-'}  ·  SHA-256: ${m.contentSha256 || '-'}\n` +
                `  Consensus  : ${m.consensus?.length ?? 0}  ·  Dissents: ${m.dissents?.length ?? 0}  ·  Risks: ${m.risks?.length ?? 0}  ·  Actions: ${m.actionItems?.length ?? 0}`,
            ),
          );
          if (m.summary) {
            console.log(`  Summary    : ${redactCredentialText(m.summary)}`);
          }
        }
      } catch (e: unknown) {
        emitError('Failed to fetch roundtable details', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  // acf roundtable conclude <id> [--out <file>] [--note <text>] [--json]
  cmd
    .command('conclude <id>')
    .description(
      'Conclude a roundtable room, verify Decision Minutes contentSha256, and emit or write scrubbed Markdown',
    )
    .option('-o, --out <file>', 'Write verified Decision Minutes Markdown to a file')
    .option('--note <text>', 'Optional closing note recorded with the concluded minutes')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        id: string,
        opts: { out?: string; note?: string; json?: boolean },
      ) => {
        const outPath = opts.out?.trim();
        if (opts.out !== undefined && !outPath) {
          emitUsageError('--out cannot be blank');
        }
        const closingNote = opts.note?.trim();
        if (opts.note !== undefined && !closingNote) {
          emitUsageError('--note cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora(`Concluding roundtable ${id}…`).start();
        try {
          const encodedId = encodePathParam(id, 'roundtableId');
          const body = closingNote ? { closingNote } : {};
          const res = await post<RoundtableConcludeResponse>(
            `/roundtables/${encodedId}/conclude`,
            body,
          );
          spinner?.stop();

          const minutes = res?.minutes;
          if (
            !res ||
            typeof res !== 'object' ||
            !minutes ||
            typeof minutes !== 'object' ||
            typeof minutes.markdown !== 'string'
          ) {
            throw new Error(
              'Control plane returned an invalid roundtable conclude payload',
            );
          }

          const verification = verifyRoundtableMinutesChecksum(
            minutes.markdown,
            minutes.contentSha256,
            res.minutesSha256,
          );
          if (!verification.valid) {
            const failure = {
              ok: false,
              roomId: res.room?.id || minutes.roomId || id,
              schemaVersion: minutes.schemaVersion ?? null,
              checksumValid: false,
              expectedSha256: verification.expectedSha256 || null,
              actualSha256: verification.actualSha256,
              message: `Roundtable minutes contentSha256 verification failed (expected ${verification.expectedSha256 || '<missing>'}, computed ${verification.actualSha256})`,
            };
            if (opts.json) {
              console.log(JSON.stringify(failure));
            } else {
              console.error(chalk.red(`✗ ${failure.message}`));
            }
            process.exitCode = 1;
            return;
          }

          const roomId = res.room?.id || minutes.roomId || id;
          if (outPath) {
            try {
              const dir = path.dirname(outPath);
              if (dir && dir !== '.') {
                await fs.mkdir(dir, { recursive: true });
              }
              // Write exact markdown bytes so `sha256sum <out>` matches `contentSha256`.
              await fs.writeFile(outPath, minutes.markdown, 'utf-8');
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write roundtable minutes file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            const bytes = Buffer.byteLength(minutes.markdown, 'utf-8');
            if (opts.json) {
              console.log(
                JSON.stringify({
                  ok: true,
                  roomId,
                  title: minutes.title || res.room?.title || '',
                  status: res.room?.status || 'concluded',
                  schemaVersion: minutes.schemaVersion,
                  contentSha256: minutes.contentSha256,
                  minutesSha256: res.minutesSha256 || minutes.contentSha256,
                  checksumValid: true,
                  scrubbed: Boolean(minutes.scrubbed),
                  generatedAt: minutes.generatedAt,
                  consensusCount: minutes.consensus?.length ?? 0,
                  dissentCount: minutes.dissents?.length ?? 0,
                  riskCount: minutes.risks?.length ?? 0,
                  actionItemCount: minutes.actionItems?.length ?? 0,
                  out: outPath,
                  bytes,
                }),
              );
              return;
            }

            console.log(
              chalk.green(
                `✔ Wrote verified Roundtable Decision Minutes to ${outPath}`,
              ),
            );
            console.log(
              chalk.gray(
                `  Room     : ${roomId}\n` +
                  `  SHA-256  : ${minutes.contentSha256} (verified)\n` +
                  `  Summary  : consensus=${minutes.consensus?.length ?? 0} · dissents=${minutes.dissents?.length ?? 0} · risks=${minutes.risks?.length ?? 0} · actions=${minutes.actionItems?.length ?? 0}\n` +
                  `  Scrubbed : ${minutes.scrubbed ? 'yes' : 'no'} · ${bytes} bytes`,
              ),
            );
            return;
          }

          if (opts.json) {
            console.log(JSON.stringify({ ...res, checksumValid: true }));
            return;
          }

          const output = minutes.markdown.endsWith('\n')
            ? minutes.markdown
            : `${minutes.markdown}\n`;
          process.stdout.write(output);
          process.stderr.write(
            chalk.gray(
              `✔ Roundtable minutes contentSha256 verified (${minutes.contentSha256.slice(0, 16)}…) · scrubbed=${minutes.scrubbed ? 'true' : 'false'}\n`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to conclude roundtable', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
