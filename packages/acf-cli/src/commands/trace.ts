// ALLOW: Wave 44–58 功能与测试集中本文件（traceCommand@L296 函数体 389 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 CLI-1 — `acf trace`: GenAI OpenTelemetry Trace Explorer & OTLP Exporter CLI.
 *
 * Aligned with BE-2 (`apps/admin-api/src/modules/metrics/genai-otel.controller.ts`):
 *   - `GET  /metrics/genai-traces`             -> `acf trace list`
 *   - `GET  /metrics/genai-traces/:traceId`    -> `acf trace show <traceId>`
 *   - `POST /metrics/genai-traces/export-otlp` -> `acf trace export` (verifies `payloadSha256` via constant-time `timingSafeEqual`)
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

export const GENAI_TRACE_OPERATIONS = [
  'chat',
  'execute_tool',
  'embeddings',
  'compaction',
  'roundtable',
] as const;
export type GenAiTraceOperation = (typeof GENAI_TRACE_OPERATIONS)[number];

export const GENAI_TRACE_STATUSES = ['ok', 'error', 'unset'] as const;
export type GenAiTraceStatus = (typeof GENAI_TRACE_STATUSES)[number];

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface GenAiTraceSummaryDto {
  traceId: string;
  rootOperation: GenAiTraceOperation | string;
  rootSpanName: string;
  system: string;
  model: string | null;
  sessionId: string | null;
  employeeId: string | null;
  status: GenAiTraceStatus | string;
  totalDurationMs: number;
  spanCount: number;
  totalTokensIn: number;
  totalTokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostMicroUsd: number;
  errorCount: number;
  startedAt: string;
  endedAt: string;
}

export interface GenAiTraceListResponseDto {
  items: GenAiTraceSummaryDto[];
  total: number;
  ringSize: number;
  ringCapacity: number;
  truncated: boolean;
}

export interface GenAiWaterfallSpanDto {
  spanId: string;
  parentSpanId: string | null;
  traceId: string;
  name: string;
  operation: GenAiTraceOperation | string;
  kind: string;
  status: GenAiTraceStatus | string;
  system: string;
  requestModel: string | null;
  responseModel: string | null;
  sessionId: string | null;
  employeeId: string | null;
  toolName: string | null;
  errorMessage: string | null;
  startTimeMs: number;
  endTimeMs: number;
  startedAt: string;
  endedAt: string;
  offsetMs: number;
  durationMs: number;
  depth: number;
  selfMs: number;
  criticalPath: boolean;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costMicroUsd: number;
  attributes: Record<string, unknown>;
}

export interface GenAiWaterfallNodeDto extends GenAiWaterfallSpanDto {
  children?: GenAiWaterfallNodeDto[];
}

export interface GenAiTraceDetailResponseDto {
  traceId: string;
  rootOperation: GenAiTraceOperation | string;
  rootSpanName: string;
  system: string;
  model: string | null;
  sessionId: string | null;
  employeeId: string | null;
  status: GenAiTraceStatus | string;
  startedAt: string;
  endedAt: string;
  totalDurationMs: number;
  spanCount: number;
  maxDepth: number;
  criticalPathSpanIds: string[];
  criticalPathDurationMs: number;
  totalTokensIn: number;
  totalTokensOut: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalCostMicroUsd: number;
  errorCount: number;
  roots: GenAiWaterfallNodeDto[];
  spans: GenAiWaterfallSpanDto[];
}

export interface OtlpKeyValueDto {
  key: string;
  value: Record<string, unknown>;
}

export interface OtlpSpanDto {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number | string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: OtlpKeyValueDto[];
  status?: { code?: number | string; message?: string };
  [key: string]: unknown;
}

export interface OtlpPayloadDto {
  resourceSpans: Array<{
    resource: { attributes: OtlpKeyValueDto[] };
    scopeSpans: Array<{
      scope: { name: string; version: string };
      spans: OtlpSpanDto[];
    }>;
    schemaUrl: string;
  }>;
}

export interface GenAiOtlpExportResponseDto {
  format: 'otlp/json' | string;
  specVersion: string;
  exportedAt: string;
  traceCount: number;
  spanCount: number;
  synthesizedSample: boolean;
  payloadSha256: string;
  payload: OtlpPayloadDto;
}

export interface TracePayloadChecksumVerification {
  valid: boolean;
  expectedSha256: string;
  actualSha256: string;
  canonicalPayload: string;
}

/**
 * Deterministic recursively-sorted-key JSON serialization matching BE-2's `canonicalJson`
 * (no whitespace, ASCII code-unit sort, omitting `undefined` object properties,
 * serializing `undefined` array elements as `null`).
 */
export function canonicalizeTraceJson(
  value: unknown,
  ancestors: WeakSet<object> = new WeakSet(),
): string {
  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 'null' : serialized;
  }
  if (ancestors.has(value)) {
    throw new Error('Circular structure in OTLP trace payload');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value
        .map((item) =>
          item === undefined || typeof item === 'function' || typeof item === 'symbol'
            ? 'null'
            : canonicalizeTraceJson(item, ancestors),
        )
        .join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== 'function' && typeof v !== 'symbol')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeTraceJson(v, ancestors)}`)
      .join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Compute deterministic UTF-8 SHA-256 hex digest of a canonical OTLP trace payload.
 */
export function computeTracePayloadSha256(payload: unknown): string {
  return createHash('sha256')
    .update(canonicalizeTraceJson(payload), 'utf8')
    .digest('hex');
}

/**
 * Constant-time verification of `payloadSha256` against canonical JSON of `payload`.
 */
export function verifyTracePayloadChecksum(
  payload: unknown,
  providedSha256: string | null | undefined,
): TracePayloadChecksumVerification {
  const canonicalPayload = canonicalizeTraceJson(payload);
  const actualSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');
  const expectedSha256 = String(providedSha256 ?? '').trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expectedSha256)) {
    return { valid: false, expectedSha256, actualSha256, canonicalPayload };
  }
  const valid = timingSafeEqual(
    Buffer.from(expectedSha256, 'utf8'),
    Buffer.from(actualSha256, 'utf8'),
  );
  return { valid, expectedSha256, actualSha256, canonicalPayload };
}

export function parseTraceOperation(raw: string): GenAiTraceOperation {
  const normalized = String(raw).trim().toLowerCase();
  if (!(GENAI_TRACE_OPERATIONS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--operation must be one of: ${GENAI_TRACE_OPERATIONS.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as GenAiTraceOperation;
}

export function parseTraceStatus(raw: string): GenAiTraceStatus {
  const normalized = String(raw).trim().toLowerCase();
  if (!(GENAI_TRACE_STATUSES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--status must be one of: ${GENAI_TRACE_STATUSES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as GenAiTraceStatus;
}

function colorTraceStatus(status: string): string {
  switch (status.toLowerCase()) {
    case 'ok':
      return chalk.green(status);
    case 'error':
      return chalk.red(status);
    case 'unset':
    default:
      return chalk.gray(status);
  }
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

function formatTimestampShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  return iso.length >= 19 ? iso.slice(0, 19).replace('T', ' ') : iso;
}

function truncateText(text: string, maxLen: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function traceCommand(): Command {
  const cmd = new Command('trace').description(
    'Inspect GenAI OpenTelemetry traces, span waterfalls, and verified OTLP/JSON exports',
  );

  // acf trace list [--model <m>] [--system <s>] [--operation <op>] [--status <st>] [--session <id>] [--limit <n>] [--json]
  cmd
    .command('list')
    .description('List recorded GenAI traces from the control-plane telemetry ring')
    .option('--model <model>', 'Filter traces by model name')
    .option('--system <system>', 'Filter traces by GenAI system (e.g. openai, anthropic)')
    .option(
      '--operation <op>',
      `Filter by root operation (${GENAI_TRACE_OPERATIONS.join(' | ')})`,
      parseTraceOperation,
    )
    .option(
      '--status <status>',
      `Filter by trace status (${GENAI_TRACE_STATUSES.join(' | ')})`,
      parseTraceStatus,
    )
    .option('--session <sessionId>', 'Filter traces by agent session UUID')
    .option(
      '--limit <n>',
      'Maximum traces to return (1..200, default: 50)',
      intOption('--limit', 1, 200),
      50,
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        model?: string;
        system?: string;
        operation?: GenAiTraceOperation;
        status?: GenAiTraceStatus;
        session?: string;
        limit: number;
        json?: boolean;
      }) => {
        const model = opts.model?.trim();
        if (opts.model !== undefined && !model) {
          emitUsageError('--model cannot be blank');
        }
        const system = opts.system?.trim();
        if (opts.system !== undefined && !system) {
          emitUsageError('--system cannot be blank');
        }
        const sessionId = opts.session?.trim();
        if (opts.session !== undefined && !sessionId) {
          emitUsageError('--session cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Fetching GenAI traces…').start();
        try {
          const query: Record<string, string | number | boolean | undefined> = {
            limit: opts.limit,
          };
          if (model) query.model = model;
          if (system) query.system = system;
          if (opts.operation) query.operation = opts.operation;
          if (opts.status) query.status = opts.status;
          if (sessionId) query.sessionId = sessionId;

          const res = await get<GenAiTraceListResponseDto>(
            '/metrics/genai-traces',
            query,
          );
          spinner?.stop();

          const items = Array.isArray(res?.items) ? res.items : [];
          const total = typeof res?.total === 'number' ? res.total : items.length;

          if (opts.json) {
            console.log(JSON.stringify(res));
            return;
          }

          if (items.length === 0) {
            console.log(chalk.gray('No GenAI traces found in the telemetry ring.'));
            return;
          }

          const table = new Table({
            head: [
              'Trace ID',
              'Op',
              'Status',
              'System',
              'Model',
              'Spans',
              'Duration',
              'Tokens (in/out)',
              'Cost',
              'Started',
            ],
            style: { head: ['cyan'] },
          });
          for (const item of items) {
            table.push([
              item.traceId,
              String(item.rootOperation ?? '-'),
              colorTraceStatus(String(item.status ?? 'unset')),
              item.system || '-',
              truncateText(item.model || '-', 24),
              String(item.spanCount ?? 0),
              formatDurationMs(item.totalDurationMs),
              `${item.totalTokensIn ?? 0}/${item.totalTokensOut ?? 0}`,
              formatCostMicroUsd(item.totalCostMicroUsd),
              formatTimestampShort(item.startedAt),
            ]);
          }
          console.log(table.toString());
          const ringInfo =
            typeof res?.ringSize === 'number' && typeof res?.ringCapacity === 'number'
              ? ` · ring ${res.ringSize}/${res.ringCapacity}`
              : '';
          const truncatedNote = res?.truncated ? ' (truncated)' : '';
          console.log(
            chalk.gray(
              `Showing ${items.length} of ${total} trace(s)${ringInfo}${truncatedNote}`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list GenAI traces', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf trace show <traceId> [--json]
  cmd
    .command('show <traceId>')
    .description('Show GenAI trace waterfall, critical path, token breakdown, and span timings')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (traceId: string, opts: { json?: boolean }) => {
      const spinner = opts.json
        ? undefined
        : ora(`Loading trace ${traceId}…`).start();
      try {
        const encodedTraceId = encodePathParam(traceId, 'traceId');
        const detail = await get<GenAiTraceDetailResponseDto>(
          `/metrics/genai-traces/${encodedTraceId}`,
        );
        spinner?.stop();

        if (opts.json) {
          console.log(JSON.stringify(detail));
          return;
        }

        console.log(
          `${chalk.bold(redactCredentialText(detail.rootSpanName || detail.rootOperation || 'GenAI Trace'))}  ${colorTraceStatus(String(detail.status ?? 'unset'))}`,
        );
        console.log(
          chalk.gray(
            `  Trace ID      : ${detail.traceId}\n` +
              `  Operation     : ${detail.rootOperation || '-'}  ·  System: ${detail.system || '-'}  ·  Model: ${detail.model || '-'}\n` +
              `  Duration      : ${formatDurationMs(detail.totalDurationMs)}  ·  Critical Path: ${formatDurationMs(detail.criticalPathDurationMs)} (${detail.criticalPathSpanIds?.length ?? 0} spans)\n` +
              `  Spans         : ${detail.spanCount ?? 0} (max depth ${detail.maxDepth ?? 0})  ·  Errors: ${detail.errorCount ?? 0}\n` +
              `  Tokens        : in=${detail.totalTokensIn ?? 0} · out=${detail.totalTokensOut ?? 0} · cacheRead=${detail.cacheReadTokens ?? 0} · cacheCreate=${detail.cacheCreationTokens ?? 0}\n` +
              `  Cost          : ${formatCostMicroUsd(detail.totalCostMicroUsd)}  ·  Started: ${formatTimestampShort(detail.startedAt)}` +
              (detail.sessionId ? `\n  Session ID    : ${detail.sessionId}` : '') +
              (detail.employeeId ? `  ·  Employee: ${detail.employeeId}` : ''),
          ),
        );

        const spans = Array.isArray(detail.spans) ? detail.spans : [];
        if (spans.length > 0) {
          console.log('');
          console.log(chalk.bold(`Span Waterfall (${spans.length} span(s))`));
          const table = new Table({
            head: [
              'Span',
              'Op',
              'Status',
              'Offset',
              'Duration',
              'Self',
              'Tokens',
              'Crit',
            ],
            style: { head: ['cyan'] },
          });
          for (const span of spans) {
            const indent = '  '.repeat(Math.min(Math.max(0, span.depth ?? 0), 8));
            const label = span.toolName
              ? `${span.name} [${span.toolName}]`
              : span.name;
            table.push([
              `${indent}${truncateText(redactCredentialText(label || span.spanId), 42)}`,
              String(span.operation ?? '-'),
              colorTraceStatus(String(span.status ?? 'unset')),
              `+${formatDurationMs(span.offsetMs)}`,
              formatDurationMs(span.durationMs),
              formatDurationMs(span.selfMs),
              `${span.tokensIn ?? 0}/${span.tokensOut ?? 0}`,
              span.criticalPath ? chalk.yellow('★') : '',
            ]);
          }
          console.log(table.toString());

          const errorSpans = spans.filter((s) => s.errorMessage);
          if (errorSpans.length > 0) {
            console.log('');
            console.log(chalk.bold(chalk.red(`Span Errors (${errorSpans.length})`)));
            for (const errSpan of errorSpans) {
              console.log(
                `  - [${errSpan.spanId}] ${redactCredentialText(errSpan.errorMessage || '')}`,
              );
            }
          }
        }
      } catch (e: unknown) {
        emitError('Failed to fetch GenAI trace details', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  // acf trace export [-o|--out <file>] [--trace <id>] [--limit <n>] [--include-sample] [--json]
  cmd
    .command('export')
    .description(
      'Export OTLP/JSON traces, verify payloadSha256 in constant time, and optionally write to a file',
    )
    .option('-o, --out <file>', 'Write verified OTLP/JSON payload to a file')
    .option('--trace <traceId>', 'Export a single W3C 32-hex trace ID')
    .option(
      '--limit <n>',
      'Maximum traces to export when --trace is omitted (1..100, default: 20)',
      intOption('--limit', 1, 100),
      20,
    )
    .option(
      '--include-sample',
      'Synthesize a sample GenAI trace when the telemetry ring is empty',
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        out?: string;
        trace?: string;
        limit: number;
        includeSample?: boolean;
        json?: boolean;
      }) => {
        const outPath = opts.out?.trim();
        if (opts.out !== undefined && !outPath) {
          emitUsageError('--out cannot be blank');
        }
        const traceId = opts.trace?.trim();
        if (opts.trace !== undefined && !traceId) {
          emitUsageError('--trace cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Exporting OTLP/JSON traces…').start();
        try {
          const body: Record<string, unknown> = {
            limit: opts.limit,
          };
          if (traceId) body.traceId = traceId;
          if (opts.includeSample) body.includeSampleWhenEmpty = true;

          const res = await post<GenAiOtlpExportResponseDto>(
            '/metrics/genai-traces/export-otlp',
            body,
          );
          spinner?.stop();

          if (
            !res ||
            typeof res !== 'object' ||
            !res.payload ||
            typeof res.payload !== 'object'
          ) {
            throw new Error(
              'Control plane returned an invalid OTLP trace export payload',
            );
          }

          const verification = verifyTracePayloadChecksum(
            res.payload,
            res.payloadSha256,
          );
          if (!verification.valid) {
            const failure = {
              ok: false,
              format: res.format ?? 'otlp/json',
              specVersion: res.specVersion ?? null,
              checksumValid: false,
              expectedSha256: verification.expectedSha256 || null,
              actualSha256: verification.actualSha256,
              message: `OTLP export payloadSha256 verification failed (expected ${verification.expectedSha256 || '<missing>'}, computed ${verification.actualSha256})`,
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
              // Write exact canonical JSON bytes so `sha256sum <out>` matches `payloadSha256`.
              await fs.writeFile(outPath, verification.canonicalPayload, 'utf-8');
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write OTLP trace export file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            const bytes = Buffer.byteLength(verification.canonicalPayload, 'utf-8');
            if (opts.json) {
              console.log(
                JSON.stringify({
                  ok: true,
                  format: res.format,
                  specVersion: res.specVersion,
                  exportedAt: res.exportedAt,
                  traceCount: res.traceCount,
                  spanCount: res.spanCount,
                  synthesizedSample: Boolean(res.synthesizedSample),
                  payloadSha256: res.payloadSha256,
                  checksumValid: true,
                  out: outPath,
                  bytes,
                }),
              );
              return;
            }

            console.log(
              chalk.green(`✔ Wrote verified OTLP/JSON trace export to ${outPath}`),
            );
            console.log(
              chalk.gray(
                `  Format      : ${res.format || 'otlp/json'} (GenAI semconv ${res.specVersion || '-'})\n` +
                  `  Exported    : ${res.traceCount ?? 0} trace(s) · ${res.spanCount ?? 0} span(s)` +
                  (res.synthesizedSample ? ' (synthesized sample)' : '') +
                  `\n  Payload SHA : ${res.payloadSha256} (verified) · ${bytes} bytes`,
              ),
            );
            return;
          }

          if (opts.json) {
            console.log(JSON.stringify({ ...res, checksumValid: true }));
            return;
          }

          console.log(chalk.bold('OTLP/JSON GenAI Trace Export'));
          console.log(
            chalk.gray(
              `  Format        : ${res.format || 'otlp/json'} (semconv ${res.specVersion || '-'})\n` +
                `  Exported At   : ${formatTimestampShort(res.exportedAt)}\n` +
                `  Traces/Spans  : ${res.traceCount ?? 0} trace(s) · ${res.spanCount ?? 0} span(s)` +
                (res.synthesizedSample ? ' (synthesized sample)' : '') +
                `\n  Payload SHA   : ${res.payloadSha256} (verified)\n` +
                `  ResourceSpans : ${Array.isArray(res.payload.resourceSpans) ? res.payload.resourceSpans.length : 0}`,
            ),
          );
          console.log(
            chalk.gray(
              '\nTip: pass --out ./traces.otlp.json to write the verified OTLP file, or --json for raw stdout.',
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to export OTLP traces', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
