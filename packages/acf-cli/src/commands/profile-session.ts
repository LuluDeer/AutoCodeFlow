// ALLOW: Wave 44–58 功能与测试集中本文件（profileSessionCommand@L353 函数体 309 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 CLI-1 — `acf profile-session`: Agent Session Execution Flamegraph & Tool-Bottleneck Profiler CLI.
 *
 * Aligned with BE-10 (`apps/admin-api/src/modules/agent/` `agent/session-profiler`):
 *   - `GET /agent/session-profiler/:sessionId`        -> `acf profile-session <sessionId>` (verifies `profileSha256`)
 *   - `GET /agent/session-profiler/:sessionId/export` -> `acf profile-session <sessionId> --export` (verifies `profileSha256` + `markdownSha256` via constant-time `timingSafeEqual`)
 */
import { Command } from 'commander';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface SessionProfileMetaDto {
  sessionId: string;
  kind: string;
  status: string;
  title: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface SessionProfileSummaryDto {
  totalDurationMs: number;
  llmDurationMs: number;
  toolDurationMs: number;
  approvalWaitMs: number;
  retryGapMs: number;
  spanCount: number;
  llmTurnCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  approvalWaitCount: number;
  retryGapCount: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCacheReadTokens: number;
  overallCacheHitPct: number;
  totalCostMicroUsd: number;
  bottleneckToolName: string | null;
  bottleneckToolSharePct: number;
  usageLedgerAvailable: boolean;
}

export interface SessionProfileSpanDto {
  spanId: string;
  parentId: string | null;
  lane: 'llm_turn' | 'tool_call' | 'approval_wait' | 'retry_gap' | string;
  label: string;
  stepSeq: number | null;
  toolName?: string;
  status: string;
  offsetMs: number;
  durationMs: number;
  shareOfTotalPct: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  costMicroUsd: number;
  provider?: string | null;
  model?: string | null;
  errorSummary?: string | null;
}

export interface SessionProfileToolBottleneckDto {
  toolName: string;
  tier: string;
  callCount: number;
  errorCount: number;
  errorRatePct: number;
  totalMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  shareOfToolTimePct: number;
}

export interface SessionProfileTokenCurvePointDto {
  stepSeq: number;
  tokensIn: number;
  cumulativeTokensIn: number;
  tokensOut: number;
  cumulativeTokensOut: number;
  cacheReadTokens: number;
  cacheHitPct: number;
  costMicroUsd: number;
  cumulativeCostMicroUsd: number;
  provider: string | null;
  model: string | null;
}

export interface SessionProfileHintDto {
  code: string;
  severity: 'info' | 'warn' | 'critical' | string;
  title: string;
  detail: string;
  recommendation: string;
  evidence: Record<string, string | number | boolean | null>;
}

export interface SessionProfileResponseDto {
  schemaVersion: string;
  session: SessionProfileMetaDto;
  summary: SessionProfileSummaryDto;
  spans: SessionProfileSpanDto[];
  toolBottlenecks: SessionProfileToolBottleneckDto[];
  tokenCurve: SessionProfileTokenCurvePointDto[];
  optimizationHints: SessionProfileHintDto[];
  degradedSources: string[];
  profileSha256: string;
  generatedAt: string;
}

export interface SessionProfileExportResponseDto {
  schemaVersion: string;
  sessionId: string;
  filename: string;
  profileSha256: string;
  markdownSha256?: string;
  markdown: string;
  session: SessionProfileMetaDto;
  summary: SessionProfileSummaryDto;
  toolBottlenecks: SessionProfileToolBottleneckDto[];
  tokenCurve: SessionProfileTokenCurvePointDto[];
  optimizationHints: SessionProfileHintDto[];
  degradedSources: string[];
  exportedAt: string;
}

export interface SessionProfileChecksumVerification {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
}

export interface SessionProfileExportChecksumVerification {
  valid: boolean;
  profileShaValid: boolean;
  markdownShaValid: boolean;
  expectedProfileSha256: string;
  actualProfileSha256: string;
  expectedMarkdownSha256: string;
  actualMarkdownSha256: string;
  reason?: string;
}

/**
 * Deterministic recursively-sorted-key JSON serializer matching BE-10 (`canonicalizeJson`).
 */
export function canonicalizeProfileJson(
  value: unknown,
  ancestors: WeakSet<object> = new WeakSet(),
): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 'null' : serialized;
  }
  if (ancestors.has(value)) {
    throw new Error('Circular structure in session profile payload');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value
        .map((item) =>
          item === undefined || typeof item === 'function' || typeof item === 'symbol'
            ? 'null'
            : canonicalizeProfileJson(item, ancestors),
        )
        .join(',')}]`;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const prop = rec[key];
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') {
        continue;
      }
      parts.push(`${JSON.stringify(key)}:${canonicalizeProfileJson(prop, ancestors)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

function sha256Equal(a: string, b: string): boolean {
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Compute deterministic SHA-256 hex digest over the 8 canonical profile fields
 * (excludes `generatedAt`, `exportedAt`, `profileSha256`, `markdown`, `markdownSha256`).
 */
export function computeSessionProfileSha256(
  profile: Pick<
    SessionProfileResponseDto,
    | 'schemaVersion'
    | 'session'
    | 'summary'
    | 'spans'
    | 'toolBottlenecks'
    | 'tokenCurve'
    | 'optimizationHints'
    | 'degradedSources'
  >,
): string {
  const canonicalPayload = canonicalizeProfileJson({
    schemaVersion: profile.schemaVersion,
    session: profile.session,
    summary: profile.summary,
    spans: profile.spans,
    toolBottlenecks: profile.toolBottlenecks,
    tokenCurve: profile.tokenCurve,
    optimizationHints: profile.optimizationHints,
    degradedSources: profile.degradedSources,
  });
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

/**
 * Compute UTF-8 SHA-256 hex digest of exported session profile Markdown.
 */
export function computeSessionProfileMarkdownSha256(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex');
}

/**
 * Constant-time verification of `profileSha256` on a `SessionProfileResponseDto`.
 */
export function verifySessionProfileChecksum(
  profile: SessionProfileResponseDto,
): SessionProfileChecksumVerification {
  const actualSha256 = computeSessionProfileSha256(profile);
  const expectedSha256 = String(profile?.profileSha256 ?? '').trim().toLowerCase();
  const valid = sha256Equal(expectedSha256, actualSha256);
  return { valid, expectedSha256, actualSha256 };
}

/**
 * Constant-time verification of both `profileSha256` (recomputed from canonical profile
 * and cross-checked against `exportRes.profileSha256`) and `markdownSha256` (recomputed
 * from UTF-8 `exportRes.markdown`).
 */
export function verifySessionProfileExportChecksum(
  profile: SessionProfileResponseDto,
  exportRes: SessionProfileExportResponseDto,
): SessionProfileExportChecksumVerification {
  const actualProfileSha256 = computeSessionProfileSha256(profile);
  const expectedProfileSha256 = String(exportRes?.profileSha256 ?? '')
    .trim()
    .toLowerCase();
  const profileEndpointSha = String(profile?.profileSha256 ?? '')
    .trim()
    .toLowerCase();

  const profileShaValid =
    sha256Equal(profileEndpointSha, actualProfileSha256) &&
    sha256Equal(expectedProfileSha256, actualProfileSha256);

  const actualMarkdownSha256 = computeSessionProfileMarkdownSha256(
    exportRes.markdown,
  );
  const expectedMarkdownSha256 = String(exportRes?.markdownSha256 ?? '')
    .trim()
    .toLowerCase();

  // When markdownSha256 is present (BE-10 locked contract), verify it in constant time.
  // If absent, fail closed unless markdown still matches embedded profileSha256? No — fail closed!
  const markdownShaValid = sha256Equal(
    expectedMarkdownSha256,
    actualMarkdownSha256,
  );

  let reason: string | undefined;
  if (!profileShaValid) {
    reason = `Session profile profileSha256 verification failed (expected ${expectedProfileSha256 || '<missing>'}, computed ${actualProfileSha256})`;
  } else if (!markdownShaValid) {
    reason = `Session profile export markdownSha256 verification failed (expected ${expectedMarkdownSha256 || '<missing>'}, computed ${actualMarkdownSha256})`;
  }

  return {
    valid: profileShaValid && markdownShaValid,
    profileShaValid,
    markdownShaValid,
    expectedProfileSha256,
    actualProfileSha256,
    expectedMarkdownSha256,
    actualMarkdownSha256,
    reason,
  };
}

function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function formatCostMicroUsd(microUsd: number | null | undefined): string {
  if (typeof microUsd !== 'number' || !Number.isFinite(microUsd)) return '-';
  return `$${(microUsd / 1_000_000).toFixed(4)}`;
}

function colorHintSeverity(severity: string): string {
  switch (severity.toLowerCase()) {
    case 'critical':
      return chalk.bold(chalk.red(severity));
    case 'warn':
      return chalk.yellow(severity);
    case 'info':
    default:
      return chalk.cyan(severity);
  }
}

function colorSpanStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'ok':
      return chalk.green(status);
    case 'error':
    case 'timeout':
    case 'denied':
    case 'circuit_open':
      return chalk.red(status);
    case 'awaiting_approval':
    case 'retry':
    case 'in_flight':
      return chalk.yellow(status);
    default:
      return chalk.gray(status);
  }
}

function truncateText(text: string, maxLen: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function profileSessionCommand(): Command {
  const cmd = new Command('profile-session')
    .description(
      'Profile an agent session flamegraph, tool bottlenecks, token curve, and optimization hints',
    )
    .argument('<sessionId>', 'Agent session UUID to profile')
    .option(
      '--export',
      'Export scrubbed Markdown profiler report (verifies profileSha256 & markdownSha256)',
    )
    .option(
      '-o, --out <file>',
      'Write verified Markdown (--export) or profile JSON to a file',
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        sessionId: string,
        opts: { export?: boolean; out?: string; json?: boolean },
      ) => {
        const outPath = opts.out?.trim();
        if (opts.out !== undefined && !outPath) {
          emitUsageError('--out cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora(
              opts.export
                ? `Exporting session profile ${sessionId}…`
                : `Profiling session ${sessionId}…`,
            ).start();
        try {
          const encodedId = encodePathParam(sessionId, 'sessionId');

          if (opts.export) {
            const [profile, exportRes] = await Promise.all([
              get<SessionProfileResponseDto>(
                `/agent/session-profiler/${encodedId}`,
              ),
              get<SessionProfileExportResponseDto>(
                `/agent/session-profiler/${encodedId}/export`,
              ),
            ]);
            spinner?.stop();

            if (
              !profile ||
              typeof profile !== 'object' ||
              !exportRes ||
              typeof exportRes !== 'object' ||
              typeof exportRes.markdown !== 'string'
            ) {
              throw new Error(
                'Control plane returned an invalid session profile export payload',
              );
            }

            const verification = verifySessionProfileExportChecksum(
              profile,
              exportRes,
            );
            if (!verification.valid) {
              const failure = {
                ok: false,
                sessionId: exportRes.sessionId || sessionId,
                schemaVersion: exportRes.schemaVersion ?? null,
                checksumValid: false,
                profileShaValid: verification.profileShaValid,
                markdownShaValid: verification.markdownShaValid,
                expectedProfileSha256: verification.expectedProfileSha256 || null,
                actualProfileSha256: verification.actualProfileSha256,
                expectedMarkdownSha256: verification.expectedMarkdownSha256 || null,
                actualMarkdownSha256: verification.actualMarkdownSha256,
                message:
                  verification.reason ??
                  'Session profile export checksum verification failed',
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
                await fs.writeFile(outPath, exportRes.markdown, 'utf-8');
              } catch (err: unknown) {
                throw new UsageError(
                  `Cannot write session profile export file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
                );
              }
              const bytes = Buffer.byteLength(exportRes.markdown, 'utf-8');
              if (opts.json) {
                console.log(
                  JSON.stringify({
                    ok: true,
                    sessionId: exportRes.sessionId || sessionId,
                    schemaVersion: exportRes.schemaVersion,
                    filename: exportRes.filename,
                    profileSha256: exportRes.profileSha256,
                    markdownSha256: exportRes.markdownSha256 ?? verification.actualMarkdownSha256,
                    checksumValid: true,
                    out: outPath,
                    bytes,
                  }),
                );
                return;
              }

              console.log(
                chalk.green(
                  `✔ Wrote verified Session Profile Markdown report to ${outPath}`,
                ),
              );
              console.log(
                chalk.gray(
                  `  Session     : ${exportRes.sessionId || sessionId}\n` +
                    `  Profile SHA : ${exportRes.profileSha256} (verified)\n` +
                    `  Markdown SHA: ${exportRes.markdownSha256} (verified) · ${bytes} bytes`,
                ),
              );
              return;
            }

            if (opts.json) {
              console.log(JSON.stringify({ ...exportRes, checksumValid: true }));
              return;
            }

            const output = exportRes.markdown.endsWith('\n')
              ? exportRes.markdown
              : `${exportRes.markdown}\n`;
            process.stdout.write(output);
            process.stderr.write(
              chalk.gray(
                `✔ Session profileSha256 (${exportRes.profileSha256.slice(0, 16)}…) & markdownSha256 verified\n`,
              ),
            );
            return;
          }

          // Default mode: GET /agent/session-profiler/:sessionId
          const profile = await get<SessionProfileResponseDto>(
            `/agent/session-profiler/${encodedId}`,
          );
          spinner?.stop();

          if (!profile || typeof profile !== 'object' || !profile.summary) {
            throw new Error(
              'Control plane returned an invalid session profile payload',
            );
          }

          const verification = verifySessionProfileChecksum(profile);
          if (!verification.valid) {
            const failure = {
              ok: false,
              sessionId: profile.session?.sessionId || sessionId,
              schemaVersion: profile.schemaVersion ?? null,
              checksumValid: false,
              expectedSha256: verification.expectedSha256 || null,
              actualSha256: verification.actualSha256,
              message: `Session profile profileSha256 verification failed (expected ${verification.expectedSha256 || '<missing>'}, computed ${verification.actualSha256})`,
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
            const serialized = `${JSON.stringify(profile, null, 2)}\n`;
            try {
              const dir = path.dirname(outPath);
              if (dir && dir !== '.') {
                await fs.mkdir(dir, { recursive: true });
              }
              await fs.writeFile(outPath, serialized, 'utf-8');
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write session profile file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            const bytes = Buffer.byteLength(serialized, 'utf-8');
            if (opts.json) {
              console.log(
                JSON.stringify({
                  ok: true,
                  sessionId: profile.session?.sessionId || sessionId,
                  schemaVersion: profile.schemaVersion,
                  profileSha256: profile.profileSha256,
                  checksumValid: true,
                  out: outPath,
                  bytes,
                }),
              );
              return;
            }
            console.log(
              chalk.green(`✔ Wrote verified Session Profile JSON to ${outPath}`),
            );
            console.log(
              chalk.gray(
                `  Session     : ${profile.session?.sessionId || sessionId}\n` +
                  `  Profile SHA : ${profile.profileSha256} (verified) · ${bytes} bytes`,
              ),
            );
            return;
          }

          if (opts.json) {
            console.log(JSON.stringify({ ...profile, checksumValid: true }));
            return;
          }

          const meta = profile.session;
          const sum = profile.summary;
          console.log(
            `${chalk.bold(redactCredentialText(meta.title || `Session ${meta.sessionId}`))}  ${colorSpanStatus(meta.status || 'unknown')}`,
          );
          console.log(
            chalk.gray(
              `  Session ID  : ${meta.sessionId}  ·  Kind: ${meta.kind || '-'}\n` +
                `  Duration    : total=${formatDurationMs(sum.totalDurationMs)} (LLM=${formatDurationMs(sum.llmDurationMs)}, tools=${formatDurationMs(sum.toolDurationMs)}, approval=${formatDurationMs(sum.approvalWaitMs)}, retry=${formatDurationMs(sum.retryGapMs)})\n` +
                `  Counts      : spans=${sum.spanCount} · llmTurns=${sum.llmTurnCount} · toolCalls=${sum.toolCallCount} (errors=${sum.toolErrorCount})\n` +
                `  Tokens/Cost : in=${sum.totalTokensIn} · out=${sum.totalTokensOut} · cacheHit=${sum.overallCacheHitPct.toFixed(1)}% · cost=${formatCostMicroUsd(sum.totalCostMicroUsd)}\n` +
                `  Bottleneck  : ${sum.bottleneckToolName ? `${sum.bottleneckToolName} (${sum.bottleneckToolSharePct.toFixed(1)}% of tool time)` : 'none'}\n` +
                `  Profile SHA : ${profile.profileSha256} (verified)`,
            ),
          );

          const bottlenecks = Array.isArray(profile.toolBottlenecks)
            ? profile.toolBottlenecks
            : [];
          if (bottlenecks.length > 0) {
            console.log('');
            console.log(chalk.bold(`Tool Bottlenecks (${bottlenecks.length})`));
            const bTable = new Table({
              head: ['Tool', 'Tier', 'Calls', 'Errors', 'Total', 'Avg', 'P95', 'Share'],
              style: { head: ['cyan'] },
            });
            for (const b of bottlenecks.slice(0, 12)) {
              bTable.push([
                b.toolName,
                b.tier || '-',
                String(b.callCount ?? 0),
                b.errorCount > 0
                  ? chalk.red(`${b.errorCount} (${b.errorRatePct.toFixed(0)}%)`)
                  : '0',
                formatDurationMs(b.totalMs),
                formatDurationMs(b.avgMs),
                formatDurationMs(b.p95Ms),
                `${b.shareOfToolTimePct.toFixed(1)}%`,
              ]);
            }
            console.log(bTable.toString());
          }

          const hints = Array.isArray(profile.optimizationHints)
            ? profile.optimizationHints
            : [];
          if (hints.length > 0) {
            console.log('');
            console.log(chalk.bold(`Optimization Hints (${hints.length})`));
            for (const hint of hints) {
              console.log(
                `  [${colorHintSeverity(String(hint.severity))}] ${chalk.bold(hint.code)} — ${redactCredentialText(hint.title)}`,
              );
              console.log(
                chalk.gray(
                  `    ${truncateText(redactCredentialText(hint.recommendation || hint.detail), 120)}`,
                ),
              );
            }
          }

          if (
            Array.isArray(profile.degradedSources) &&
            profile.degradedSources.length > 0
          ) {
            console.log('');
            console.log(
              chalk.yellow(
                `⚠ Degraded sources: ${profile.degradedSources.join(', ')}`,
              ),
            );
          }
        } catch (e: unknown) {
          emitError(`Failed to profile session "${sessionId}"`, e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
