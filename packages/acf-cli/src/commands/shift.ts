// ALLOW: Wave 44–58 功能与测试集中本文件（shiftCommand@L238 函数体 314 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 CLI-1 — `acf shift`: On-Call Shift Coverage & Handoff Brief CLI.
 *
 * Aligned with BE-3 (`apps/admin-api/src/modules/shift-roster/`):
 *   - `GET  /shift-roster/coverage`               -> `acf shift coverage`
 *   - `POST /shift-roster/handoff-briefs/generate` -> `acf shift handoff` (verifies `contentSha256` via constant-time `timingSafeEqual`)
 */
import { Command, InvalidArgumentError } from 'commander';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { intOption } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

export const SHIFT_ROLE_SLOTS = [
  'primary_oncall',
  'secondary_backup',
  'release_watch',
  'security_watch',
  'night_ops',
] as const;

export type ShiftRoleSlot = (typeof SHIFT_ROLE_SLOTS)[number];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface ShiftCoverageShiftSummaryDto {
  id: string;
  name: string;
  employeeId: string;
  employeeName?: string | null;
  roleSlot: string;
  timezone?: string;
}

export interface ShiftCoverageCellDto {
  slotIndex: number;
  dayOfWeek: number;
  hour: number;
  status: 'uncovered' | 'covered' | 'overlap' | string;
  shiftCount: number;
  shifts: ShiftCoverageShiftSummaryDto[];
}

export interface ShiftCoverageRangeDto {
  startSlot?: number;
  endSlot?: number;
  dayOfWeek?: number;
  startDay?: number;
  endDay?: number;
  startHour?: number;
  endHour?: number;
  hours?: number;
  label?: string;
  [key: string]: unknown;
}

export interface ShiftEmployeeLoadDto {
  employeeId: string;
  employeeName: string | null;
  hoursPerWeek: number;
  shiftCount: number;
  roleSlots: string[];
  overloadWarning: boolean;
}

export interface ShiftCoverageResponseDto {
  targetTimezone: string;
  roleSlotFilter: string | null;
  projectId: string | null;
  referenceWeekStartIso: string;
  totalHours: number;
  coveredHours: number;
  uncoveredHours: number;
  overlapHours: number;
  coveragePct: number;
  activeShiftCount: number;
  cells: ShiftCoverageCellDto[];
  gapRanges: ShiftCoverageRangeDto[];
  overlapRanges: ShiftCoverageRangeDto[];
  employeeLoads: ShiftEmployeeLoadDto[];
  overloadedEmployeeIds: string[];
  generatedAt: string;
}

export interface ShiftHandoffBriefJsonDto {
  schemaVersion: string;
  generatedAt: string;
  windowHours: number;
  roleSlot?: string | null;
  projectId?: string | null;
  outgoingEmployee?: { id: string; name?: string | null } | null;
  incomingEmployee?: { id: string; name?: string | null } | null;
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | string;
  openIncidents?: unknown[];
  pendingApprovals?: unknown[];
  failedRuns?: unknown[];
  recentDutyItems?: unknown[];
  actionChecklist?: unknown[];
  outgoingNote?: string | null;
  degradedSources?: string[];
}

export interface ShiftHandoffBriefDto {
  id: string | null;
  persisted: boolean;
  projectId: string | null;
  outgoingEmployeeId: string | null;
  outgoingEmployeeName: string | null;
  incomingEmployeeId: string;
  incomingEmployeeName: string | null;
  windowHours: number;
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | string;
  summaryMarkdown: string;
  briefJson: ShiftHandoffBriefJsonDto;
  contentSha256: string;
  createdBy: number | null;
  createdAt: string;
}

export interface ShiftHandoffChecksumVerification {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
}

/**
 * Compute deterministic UTF-8 SHA-256 hex digest of Shift Handoff Brief Markdown.
 */
export function computeShiftHandoffSha256(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

/**
 * Constant-time verification of `contentSha256` against `summaryMarkdown`.
 */
export function verifyShiftHandoffChecksum(
  markdown: string,
  providedSha256: string | null | undefined,
): ShiftHandoffChecksumVerification {
  const actualSha256 = computeShiftHandoffSha256(markdown);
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

export function parseShiftRoleSlot(raw: string): ShiftRoleSlot {
  const normalized = String(raw).trim().toLowerCase();
  if (!(SHIFT_ROLE_SLOTS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--role-slot must be one of: ${SHIFT_ROLE_SLOTS.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as ShiftRoleSlot;
}

function colorCoveragePct(pct: number): string {
  const formatted = `${pct.toFixed(1)}%`;
  if (pct >= 95) return chalk.green(formatted);
  if (pct >= 70) return chalk.yellow(formatted);
  return chalk.red(formatted);
}

function colorRiskLevel(risk: string): string {
  switch (risk.toLowerCase()) {
    case 'low':
      return chalk.green(risk);
    case 'medium':
      return chalk.yellow(risk);
    case 'high':
      return chalk.red(risk);
    case 'critical':
      return chalk.bold(chalk.red(risk));
    default:
      return chalk.gray(risk);
  }
}

function formatRangeLabel(range: ShiftCoverageRangeDto): string {
  if (typeof range.label === 'string' && range.label.trim()) {
    return range.label.trim();
  }
  if (typeof range.startSlot === 'number' && typeof range.endSlot === 'number') {
    const startDay = DAY_LABELS[Math.floor(range.startSlot / 24) % 7] ?? 'Day';
    const startHour = String(range.startSlot % 24).padStart(2, '0');
    const endDay = DAY_LABELS[Math.floor(range.endSlot / 24) % 7] ?? 'Day';
    const endHour = String(range.endSlot % 24).padStart(2, '0');
    const hours =
      typeof range.hours === 'number'
        ? range.hours
        : Math.max(1, range.endSlot - range.startSlot + 1);
    return `${startDay} ${startHour}:00 -> ${endDay} ${endHour}:59 (${hours}h)`;
  }
  return JSON.stringify(range);
}

function renderCoverageMatrix(cells: ShiftCoverageCellDto[]): string[] {
  const byDayHour = new Map<string, string>();
  for (const cell of cells) {
    byDayHour.set(`${cell.dayOfWeek}:${cell.hour}`, cell.status);
  }
  const lines: string[] = [];
  lines.push(chalk.gray('      00  04  08  12  16  20'));
  for (let day = 0; day < 7; day += 1) {
    const chars: string[] = [];
    for (let hour = 0; hour < 24; hour += 1) {
      const status = byDayHour.get(`${day}:${hour}`) ?? 'uncovered';
      if (status === 'overlap') {
        chars.push(chalk.cyan('+'));
      } else if (status === 'covered') {
        chars.push(chalk.green('#'));
      } else {
        chars.push(chalk.red('.'));
      }
    }
    lines.push(`  ${DAY_LABELS[day]} ${chars.join('')}`);
  }
  lines.push(
    chalk.gray(
      `  Legend: ${chalk.green('#')} covered  ${chalk.cyan('+')} overlap  ${chalk.red('.')} uncovered`,
    ),
  );
  return lines;
}

export function shiftCommand(): Command {
  const cmd = new Command('shift').description(
    'Inspect on-call shift coverage and generate integrity-verified shift handoff briefs',
  );

  // acf shift coverage [--project <id>] [--timezone <tz>] [--role-slot <slot>] [--json]
  cmd
    .command('coverage')
    .description('Inspect 7x24 weekly on-call coverage matrix, gaps, overlaps, and employee load')
    .option('--project <projectId>', 'Filter coverage by project UUID')
    .option('--timezone <tz>', 'IANA timezone for coverage projection (default: UTC)')
    .option(
      '--role-slot <slot>',
      `Filter by role slot (${SHIFT_ROLE_SLOTS.join(' | ')})`,
      parseShiftRoleSlot,
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        project?: string;
        timezone?: string;
        roleSlot?: ShiftRoleSlot;
        json?: boolean;
      }) => {
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }
        const timezone = opts.timezone?.trim();
        if (opts.timezone !== undefined && !timezone) {
          emitUsageError('--timezone cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Loading shift coverage matrix…').start();
        try {
          const query: Record<string, string | number | boolean | undefined> = {};
          if (projectId) query.projectId = projectId;
          if (timezone) query.timezone = timezone;
          if (opts.roleSlot) query.roleSlot = opts.roleSlot;

          const report = await get<ShiftCoverageResponseDto>(
            '/shift-roster/coverage',
            query,
          );
          spinner?.stop();

          if (opts.json) {
            console.log(JSON.stringify(report));
            return;
          }

          const pct =
            typeof report.coveragePct === 'number' ? report.coveragePct : 0;
          console.log(
            `${chalk.bold('Shift Coverage')}  ${colorCoveragePct(pct)} (${report.coveredHours ?? 0}/${report.totalHours ?? 168}h)`,
          );
          console.log(
            chalk.gray(
              `  Timezone      : ${report.targetTimezone || 'UTC'}` +
                (report.projectId ? `  ·  Project: ${report.projectId}` : '') +
                (report.roleSlotFilter ? `  ·  Role: ${report.roleSlotFilter}` : '') +
                `\n  Week Start    : ${report.referenceWeekStartIso || '-'}` +
                `  ·  Active Shifts: ${report.activeShiftCount ?? 0}` +
                `\n  Breakdown     : covered=${report.coveredHours ?? 0}h · uncovered=${report.uncoveredHours ?? 0}h · overlap=${report.overlapHours ?? 0}h`,
            ),
          );

          if (Array.isArray(report.cells) && report.cells.length > 0) {
            console.log('');
            console.log(chalk.bold('Weekly 7x24 Coverage Matrix'));
            for (const line of renderCoverageMatrix(report.cells)) {
              console.log(line);
            }
          }

          const gaps = Array.isArray(report.gapRanges) ? report.gapRanges : [];
          if (gaps.length > 0) {
            console.log('');
            console.log(chalk.bold(chalk.yellow(`Coverage Gaps (${gaps.length})`)));
            for (const gap of gaps.slice(0, 10)) {
              console.log(`  - ${redactCredentialText(formatRangeLabel(gap))}`);
            }
            if (gaps.length > 10) {
              console.log(chalk.gray(`  … and ${gaps.length - 10} more gap range(s)`));
            }
          }

          const loads = Array.isArray(report.employeeLoads)
            ? report.employeeLoads
            : [];
          if (loads.length > 0) {
            console.log('');
            console.log(chalk.bold(`Employee Weekly Load (${loads.length})`));
            const table = new Table({
              head: ['Employee', 'ID', 'Shifts', 'Hours/wk', 'Role Slots', 'Status'],
              style: { head: ['cyan'] },
            });
            for (const load of loads) {
              table.push([
                redactCredentialText(load.employeeName || '-'),
                load.employeeId,
                String(load.shiftCount ?? 0),
                String(load.hoursPerWeek ?? 0),
                Array.isArray(load.roleSlots) && load.roleSlots.length > 0
                  ? load.roleSlots.join(', ')
                  : '-',
                load.overloadWarning
                  ? chalk.red('OVERLOAD')
                  : chalk.green('ok'),
              ]);
            }
            console.log(table.toString());
          }
        } catch (e: unknown) {
          emitError('Failed to load shift coverage', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf shift handoff --incoming <employeeId> [--outgoing <employeeId>] [--project <id>] [--hours <n>] [--role-slot <slot>] [--note <text>] [-o|--out <file>] [--persist] [--json]
  cmd
    .command('handoff')
    .description(
      'Generate an integrity-verified shift handoff brief (verifies contentSha256 before writing)',
    )
    .requiredOption('--incoming <employeeId>', 'Incoming on-call employee UUID')
    .option('--outgoing <employeeId>', 'Outgoing on-call employee UUID')
    .option('--project <projectId>', 'Scope handoff brief to a project UUID')
    .option(
      '--hours <n>',
      'Lookback window in hours (1..168, default: 12)',
      intOption('--hours', 1, 168),
      12,
    )
    .option(
      '--role-slot <slot>',
      `Filter by role slot (${SHIFT_ROLE_SLOTS.join(' | ')})`,
      parseShiftRoleSlot,
    )
    .option('--note <text>', 'Optional outgoing handover note')
    .option('-o, --out <file>', 'Write verified Markdown handoff brief to a file')
    .option('--persist', 'Persist the generated handoff brief in the control plane')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        incoming: string;
        outgoing?: string;
        project?: string;
        hours: number;
        roleSlot?: ShiftRoleSlot;
        note?: string;
        out?: string;
        persist?: boolean;
        json?: boolean;
      }) => {
        const incomingEmployeeId = opts.incoming?.trim();
        if (!incomingEmployeeId) {
          emitUsageError('--incoming cannot be blank');
        }
        const outgoingEmployeeId = opts.outgoing?.trim();
        if (opts.outgoing !== undefined && !outgoingEmployeeId) {
          emitUsageError('--outgoing cannot be blank');
        }
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }
        const outgoingNote = opts.note?.trim();
        if (opts.note !== undefined && !outgoingNote) {
          emitUsageError('--note cannot be blank');
        }
        const outPath = opts.out?.trim();
        if (opts.out !== undefined && !outPath) {
          emitUsageError('--out cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Generating shift handoff brief…').start();
        try {
          const body: Record<string, unknown> = {
            incomingEmployeeId,
            windowHours: opts.hours,
            persist: Boolean(opts.persist),
          };
          if (outgoingEmployeeId) body.outgoingEmployeeId = outgoingEmployeeId;
          if (projectId) body.projectId = projectId;
          if (opts.roleSlot) body.roleSlot = opts.roleSlot;
          if (outgoingNote) body.outgoingNote = outgoingNote;

          const brief = await post<ShiftHandoffBriefDto>(
            '/shift-roster/handoff-briefs/generate',
            body,
          );
          spinner?.stop();

          if (
            !brief ||
            typeof brief !== 'object' ||
            typeof brief.summaryMarkdown !== 'string'
          ) {
            throw new Error(
              'Control plane returned an invalid shift handoff brief payload',
            );
          }

          const verification = verifyShiftHandoffChecksum(
            brief.summaryMarkdown,
            brief.contentSha256,
          );
          if (!verification.valid) {
            const failure = {
              ok: false,
              id: brief.id ?? null,
              incomingEmployeeId: brief.incomingEmployeeId || incomingEmployeeId,
              outgoingEmployeeId: brief.outgoingEmployeeId ?? outgoingEmployeeId ?? null,
              checksumValid: false,
              expectedSha256: verification.expectedSha256 || null,
              actualSha256: verification.actualSha256,
              message: `Shift handoff brief contentSha256 verification failed (expected ${verification.expectedSha256 || '<missing>'}, computed ${verification.actualSha256})`,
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
              // Write exact UTF-8 markdown bytes so `sha256sum <out>` matches `contentSha256`.
              await fs.writeFile(outPath, brief.summaryMarkdown, 'utf-8');
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write shift handoff file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            const bytes = Buffer.byteLength(brief.summaryMarkdown, 'utf-8');
            if (opts.json) {
              console.log(
                JSON.stringify({
                  ok: true,
                  id: brief.id,
                  persisted: Boolean(brief.persisted),
                  projectId: brief.projectId,
                  incomingEmployeeId: brief.incomingEmployeeId,
                  incomingEmployeeName: brief.incomingEmployeeName,
                  outgoingEmployeeId: brief.outgoingEmployeeId,
                  outgoingEmployeeName: brief.outgoingEmployeeName,
                  windowHours: brief.windowHours,
                  riskLevel: brief.riskLevel,
                  contentSha256: brief.contentSha256,
                  checksumValid: true,
                  out: outPath,
                  bytes,
                }),
              );
              return;
            }

            console.log(
              chalk.green(
                `✔ Wrote verified Shift Handoff Brief to ${outPath}`,
              ),
            );
            console.log(
              chalk.gray(
                `  Incoming  : ${redactCredentialText(brief.incomingEmployeeName || brief.incomingEmployeeId)}` +
                  (brief.outgoingEmployeeId
                    ? `  <-  Outgoing: ${redactCredentialText(brief.outgoingEmployeeName || brief.outgoingEmployeeId)}`
                    : '') +
                  `\n  Risk      : ${colorRiskLevel(String(brief.riskLevel ?? 'unknown'))}  ·  Window: ${brief.windowHours ?? opts.hours}h  ·  Persisted: ${brief.persisted ? `yes (${brief.id})` : 'no'}` +
                  `\n  SHA-256   : ${brief.contentSha256} (verified) · ${bytes} bytes`,
              ),
            );
            return;
          }

          if (opts.json) {
            console.log(JSON.stringify({ ...brief, checksumValid: true }));
            return;
          }

          const output = brief.summaryMarkdown.endsWith('\n')
            ? brief.summaryMarkdown
            : `${brief.summaryMarkdown}\n`;
          process.stdout.write(output);
          process.stderr.write(
            chalk.gray(
              `✔ Shift handoff contentSha256 verified (${brief.contentSha256.slice(0, 16)}…) · risk=${brief.riskLevel || 'unknown'} · persisted=${brief.persisted ? 'true' : 'false'}\n`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to generate shift handoff brief', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
