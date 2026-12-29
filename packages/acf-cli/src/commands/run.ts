// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1035 > 900、executeRunSop@L724 函数体 373 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 CLI-1 — `acf run <sopIdOrName>`: Headless CI SOP execution runner.
 *
 * Designed for non-interactive CI/CD pipelines and automated runbooks:
 *   - Resolves an SOP by UUID (`GET /sop/:id`), exact slug (`GET /sop/by-slug/:slug`),
 *     or case-insensitive title/slug match via `GET /sop`.
 *   - Accepts repeatable `--param key=val` overrides and `--params-file <path>` JSON.
 *   - Triggers SOP execution via `POST /run-presets/run` (when parameters are supplied)
 *     or `POST /sop/:id/assign` (auto-selecting an online SOP-capable executor from
 *     `GET /sop/assignable-executors` when `--executor` is omitted).
 *   - Polls `GET /sop/assignments/:assignmentId` until a terminal state, timeout,
 *     or human-approval block (with `--fail-on-approval`).
 *   - Supports `--wait` (default true for CI) / `--no-wait`, `--json`, and `--ndjson`.
 *
 * Deterministic CI exit codes:
 *   0   succeeded (`completed` / `succeeded` / `success`)
 *   1   failed (`failed` / `cancelled` / `aborted` / `stalled` / `budget_exceeded` / server error)
 *   2   usage / argument / parameter-file validation error
 *   3   timeout (`--timeout` budget elapsed or execution timed out)
 *   4   awaiting human approval (when `--fail-on-approval` is active)
 *   130 interrupted (`SIGINT`)
 */
import { Command, InvalidArgumentError } from 'commander';
import * as fs from 'node:fs/promises';
import chalk from 'chalk';
import ora from 'ora';
import axios from 'axios';
import { get, post } from '../client.js';
import { encodePathParam } from '../args.js';
import { extractApiErrorInfo } from '../error-code.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitErrorJson, emitUsageError, statusColor, UsageError } from '../ui.js';

export const RUN_ADMIN_JWT_HINT =
  'SOP runs via POST /run-presets/run and POST /sop/:id/assign require an ADMIN JWT (`acf login` or `ACF_TOKEN`), not a scoped `acf_*` API key.';

export function formatRunAuthHint(err: unknown): string | null {
  const info = extractApiErrorInfo(err);
  if (
    info.status === 401 ||
    info.status === 403 ||
    info.errorCode === 'API_KEY_JWT_ONLY_SURFACE' ||
    info.errorCode === 'API_KEY_SCOPE_DENIED'
  ) {
    return RUN_ADMIN_JWT_HINT;
  }
  return null;
}

export function buildRunErrorScope(err: unknown): string {
  const hint = formatRunAuthHint(err);
  return hint ? `Failed to run SOP — ${hint}` : 'Failed to run SOP';
}

export const RUN_EXIT_CODES = {
  SUCCEEDED: 0,
  FAILED: 1,
  USAGE: 2,
  TIMEOUT: 3,
  AWAITING_APPROVAL: 4,
  INTERRUPTED: 130,
} as const;

export const RUN_DEFAULT_TIMEOUT_SEC = 600;
export const RUN_MAX_TIMEOUT_SEC = 86_400;
export const RUN_DEFAULT_INTERVAL_MS = 1500;
export const RUN_MIN_INTERVAL_MS = 200;
export const RUN_MAX_INTERVAL_MS = 30_000;
const MAX_PARAMS_FILE_BYTES = 1024 * 1024;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESET_PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;

export const RUN_SUCCESS_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'succeeded',
  'success',
]);

export const RUN_FAILURE_STATUSES: ReadonlySet<string> = new Set([
  'failed',
  'cancelled',
  'canceled',
  'aborted',
  'stalled',
  'budget_exceeded',
  'killed',
]);

export const RUN_TIMEOUT_STATUSES: ReadonlySet<string> = new Set([
  'timeout',
  'timed_out',
]);

export const RUN_APPROVAL_BLOCKED_STATUSES: ReadonlySet<string> = new Set([
  'blocked',
  'waiting_input',
  'awaiting_approval',
  'pending_approval',
]);

export interface SopRecord {
  id: string;
  slug: string;
  title: string;
  currentVersion?: string | null;
  status?: string;
}

export interface AssignableExecutorRecord {
  id: string;
  appName?: string;
  name?: string;
  address?: string;
  status?: string;
  agentCapabilities?: string[];
}

export interface SopClarificationRecord {
  id: string;
  round?: number;
  question?: string;
  resolution?: string | null;
  answer?: string | null;
}

export interface SopAssignmentRecord {
  id: string;
  sopId?: string;
  sopVersion?: string | null;
  targetExecutorId?: string | null;
  targetAgentSessionId?: string | null;
  status: string;
  clarificationRound?: number;
  maxRounds?: number;
  resultJson?: Record<string, unknown> | null;
  progressJson?: Record<string, unknown> | null;
  verificationStatus?: string | null;
  failureReason?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface SopAssignmentEnvelope {
  assignment?: SopAssignmentRecord;
  clarifications?: SopClarificationRecord[];
  // Also tolerate flat assignment/execution responses from simplified control planes.
  id?: string;
  sopId?: string;
  sopVersion?: string | null;
  targetExecutorId?: string | null;
  targetAgentSessionId?: string | null;
  status?: string;
  clarificationRound?: number;
  maxRounds?: number;
  resultJson?: Record<string, unknown> | null;
  progressJson?: Record<string, unknown> | null;
  failureReason?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  steps?: unknown;
  completedSteps?: number;
  totalSteps?: number;
  failedSteps?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface RunStepCounts {
  total: number | null;
  completed: number | null;
  failed: number | null;
}

export interface RunSummary {
  ok: boolean;
  executionId: string;
  sopId: string;
  sopSlug: string;
  sopTitle: string;
  sopVersion: string | null;
  executorId: string | null;
  status: string;
  durationMs: number;
  steps: RunStepCounts;
  clarificationRounds: number;
  approvalRequired: boolean;
  approvalReason: string | null;
  failureReason: string | null;
  timedOut: boolean;
  waited: boolean;
  exitCode: number;
  paramsCount: number;
}

export interface RunCommandOptions {
  param: string[];
  paramsFile?: string;
  executor?: string;
  version?: string;
  wait: boolean;
  timeout: number;
  interval: number;
  json?: boolean;
  ndjson?: boolean;
  failOnApproval?: boolean;
}

export interface RunSopDeps {
  getSopById?: (encodedId: string) => Promise<SopRecord>;
  getSopBySlug?: (encodedSlug: string) => Promise<SopRecord>;
  listSops?: () => Promise<{ items?: SopRecord[] } | SopRecord[]>;
  listAssignableExecutors?: () => Promise<AssignableExecutorRecord[]>;
  triggerAdhocPreset?: (body: Record<string, unknown>) => Promise<{ kind?: string; id: string }>;
  assignSop?: (encodedSopId: string, body: Record<string, unknown>) => Promise<SopAssignmentRecord>;
  fetchAssignment?: (encodedId: string, signal: AbortSignal) => Promise<SopAssignmentEnvelope>;
  readFile?: (filePath: string) => Promise<string>;
  statFile?: (filePath: string) => Promise<{ size: number }>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  writeStdout?: (chunk: string) => void;
  writeStderr?: (chunk: string) => void;
  signal?: AbortSignal;
  onWaitStart?: () => void;
  onFatalPollReadError?: (executionId: string) => void;
  maxTransientErrors?: number;
}

export function collectParamOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function parseRunTimeoutSec(raw: string): number {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new InvalidArgumentError(
      `--timeout must be a positive number of seconds up to ${RUN_MAX_TIMEOUT_SEC} (got "${raw}")`,
    );
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0 || n > RUN_MAX_TIMEOUT_SEC) {
    throw new InvalidArgumentError(
      `--timeout must be > 0 and <= ${RUN_MAX_TIMEOUT_SEC} seconds (got "${raw}")`,
    );
  }
  return n;
}

export function parseRunIntervalMs(raw: string): number {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidArgumentError(
      `--interval must be an integer between ${RUN_MIN_INTERVAL_MS} and ${RUN_MAX_INTERVAL_MS} ms (got "${raw}")`,
    );
  }
  const n = Number(trimmed);
  if (
    !Number.isSafeInteger(n) ||
    n < RUN_MIN_INTERVAL_MS ||
    n > RUN_MAX_INTERVAL_MS
  ) {
    throw new InvalidArgumentError(
      `--interval must be between ${RUN_MIN_INTERVAL_MS} and ${RUN_MAX_INTERVAL_MS} ms (got "${raw}")`,
    );
  }
  return n;
}

/**
 * Parse repeatable `--param key=value` entries into a key-value map.
 * Splits on the first `=` so values may contain `=` characters.
 */
export function parseParamPairs(entries: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of entries) {
    const idx = raw.indexOf('=');
    if (idx <= 0) {
      throw new UsageError(
        `Invalid --param "${raw}" — expected key=value format with a non-empty key`,
      );
    }
    const key = raw.slice(0, idx).trim();
    const val = raw.slice(idx + 1);
    if (!key) {
      throw new UsageError(
        `Invalid --param "${raw}" — parameter key cannot be blank`,
      );
    }
    out[key] = val;
  }
  return out;
}

/**
 * Load a JSON parameter object from disk (bounded to 1 MiB) and merge CLI `--param` overrides.
 */
export async function loadMergedRunParams(
  opts: { param?: readonly string[]; paramsFile?: string },
  deps: Pick<RunSopDeps, 'readFile' | 'statFile'> = {},
): Promise<Record<string, unknown>> {
  let fileParams: Record<string, unknown> = {};
  if (opts.paramsFile !== undefined) {
    const filePath = opts.paramsFile.trim();
    if (!filePath) {
      throw new UsageError('--params-file cannot be blank');
    }
    const statFn = deps.statFile ?? ((p: string) => fs.stat(p));
    const readFn = deps.readFile ?? ((p: string) => fs.readFile(p, 'utf-8'));

    let size = 0;
    try {
      const st = await statFn(filePath);
      size = st.size;
    } catch (err: unknown) {
      throw new UsageError(
        `Cannot read --params-file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (size > MAX_PARAMS_FILE_BYTES) {
      throw new UsageError(
        `--params-file "${filePath}" exceeds maximum allowed size of ${MAX_PARAMS_FILE_BYTES} bytes`,
      );
    }

    let rawText: string;
    try {
      rawText = await readFn(filePath);
    } catch (err: unknown) {
      throw new UsageError(
        `Cannot read --params-file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err: unknown) {
      throw new UsageError(
        `Invalid JSON in --params-file "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UsageError(
        `--params-file "${filePath}" must contain a top-level JSON object (key-value map)`,
      );
    }
    fileParams = parsed as Record<string, unknown>;
  }

  const cliParams = parseParamPairs(opts.param ?? []);
  return { ...fileParams, ...cliParams };
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readFiniteNonNegInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
    return Math.floor(v);
  }
  return null;
}

function isHttpStatus(err: unknown, code: number): boolean {
  return axios.isAxiosError(err) && err.response?.status === code;
}

function isDeterministic4xx(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = err.response?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 408;
}

function cancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Stop waiting even if an injected dependency or an HTTP interceptor has yet to settle. */
async function waitForWithSignal<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([
      aborted,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function normalizeAssignmentSnapshot(raw: SopAssignmentEnvelope): {
  assignment: SopAssignmentRecord;
  clarifications: SopClarificationRecord[];
} {
  if (raw && typeof raw === 'object' && raw.assignment && typeof raw.assignment === 'object') {
    return {
      assignment: raw.assignment,
      clarifications: Array.isArray(raw.clarifications) ? raw.clarifications : [],
    };
  }
  return {
    assignment: {
      id: raw?.id ?? '',
      sopId: raw?.sopId,
      sopVersion: raw?.sopVersion ?? null,
      targetExecutorId: raw?.targetExecutorId ?? null,
      targetAgentSessionId: raw?.targetAgentSessionId ?? null,
      status: raw?.status ?? 'unknown',
      clarificationRound: raw?.clarificationRound ?? 0,
      maxRounds: raw?.maxRounds,
      resultJson: raw?.resultJson ?? null,
      progressJson:
        raw?.progressJson ??
        (raw?.steps !== undefined ||
        raw?.completedSteps !== undefined ||
        raw?.totalSteps !== undefined ||
        raw?.failedSteps !== undefined
          ? {
              steps: raw.steps,
              completedSteps: raw.completedSteps,
              totalSteps: raw.totalSteps,
              failedSteps: raw.failedSteps,
            }
          : null),
      failureReason: raw?.failureReason ?? null,
      errorMessage: raw?.errorMessage ?? null,
      durationMs: raw?.durationMs ?? null,
      createdAt: raw?.createdAt,
      updatedAt: raw?.updatedAt,
    },
    clarifications: Array.isArray(raw?.clarifications) ? raw.clarifications : [],
  };
}

/**
 * Extract step counters from assignment progress/result payloads without inventing numbers.
 */
export function extractStepCounts(assignment: SopAssignmentRecord): RunStepCounts {
  const progress = isPlainRecord(assignment.progressJson) ? assignment.progressJson : null;
  const result = isPlainRecord(assignment.resultJson) ? assignment.resultJson : null;

  let total =
    readFiniteNonNegInt(result?.totalSteps) ??
    readFiniteNonNegInt(result?.stepsTotal) ??
    readFiniteNonNegInt(progress?.totalSteps) ??
    readFiniteNonNegInt(progress?.stepsTotal);

  let completed =
    readFiniteNonNegInt(result?.completedSteps) ??
    readFiniteNonNegInt(result?.stepsCompleted) ??
    readFiniteNonNegInt(progress?.completedSteps) ??
    readFiniteNonNegInt(progress?.stepsCompleted) ??
    readFiniteNonNegInt(progress?.currentStep);

  let failed =
    readFiniteNonNegInt(result?.failedSteps) ??
    readFiniteNonNegInt(progress?.failedSteps);

  const stepsArr = Array.isArray(result?.steps)
    ? result.steps
    : Array.isArray(progress?.steps)
      ? progress.steps
      : null;

  if (stepsArr) {
    if (total === null) total = stepsArr.length;
    let doneCount = 0;
    let failCount = 0;
    for (const s of stepsArr) {
      if (!isPlainRecord(s)) continue;
      const st = String(s.status ?? '').toLowerCase();
      if (st === 'completed' || st === 'succeeded' || st === 'success' || st === 'passed') {
        doneCount += 1;
      } else if (st === 'failed' || st === 'error') {
        failCount += 1;
      }
    }
    if (completed === null) completed = doneCount;
    if (failed === null) failed = failCount;
  }

  const acceptanceArr = Array.isArray(result?.acceptanceResults)
    ? result.acceptanceResults
    : null;
  if (acceptanceArr && total === null) {
    total = acceptanceArr.length;
    let passCount = 0;
    let failCount = 0;
    for (const item of acceptanceArr) {
      if (!isPlainRecord(item)) continue;
      if (item.passed === true || item.status === 'passed') passCount += 1;
      else if (item.passed === false || item.status === 'failed') failCount += 1;
    }
    if (completed === null) completed = passCount;
    if (failed === null) failed = failCount;
  }

  return { total, completed, failed };
}

/**
 * Determine whether the assignment is currently blocked awaiting human approval / input.
 */
export function detectApprovalBlock(
  assignment: SopAssignmentRecord,
  clarifications: readonly SopClarificationRecord[],
): { blocked: boolean; reason: string | null } {
  const normalizedStatus = String(assignment.status ?? '').trim().toLowerCase();
  const progress = isPlainRecord(assignment.progressJson) ? assignment.progressJson : null;
  const result = isPlainRecord(assignment.resultJson) ? assignment.resultJson : null;

  if (
    progress?.awaitingApproval === true ||
    progress?.waitingKind === 'approval' ||
    typeof progress?.approvalKey === 'string'
  ) {
    const rawReason =
      typeof progress?.reason === 'string'
        ? progress.reason
        : typeof progress?.approvalKey === 'string'
          ? `Awaiting approval for key ${progress.approvalKey}`
          : 'Execution paused awaiting human approval';
    return { blocked: true, reason: redactCredentialText(rawReason) };
  }

  const escalated = clarifications.find(
    (c) =>
      c.resolution === 'escalated_to_human' ||
      (!c.resolution && normalizedStatus === 'blocked'),
  );
  if (escalated) {
    const detail = escalated.question
      ? `Human clarification/approval required (round ${escalated.round ?? 1}): ${escalated.question}`
      : 'Execution blocked awaiting human clarification/approval';
    return { blocked: true, reason: redactCredentialText(detail) };
  }

  if (RUN_APPROVAL_BLOCKED_STATUSES.has(normalizedStatus)) {
    const rawReason =
      (typeof progress?.reason === 'string' && progress.reason) ||
      (typeof result?.reason === 'string' && result.reason) ||
      `Execution entered "${normalizedStatus}" state awaiting human approval/intervention`;
    return { blocked: true, reason: redactCredentialText(rawReason) };
  }

  return { blocked: false, reason: null };
}

export function extractFailureReason(assignment: SopAssignmentRecord): string | null {
  const result = isPlainRecord(assignment.resultJson) ? assignment.resultJson : null;
  const progress = isPlainRecord(assignment.progressJson) ? assignment.progressJson : null;

  const candidates = [
    assignment.failureReason,
    assignment.errorMessage,
    result?.failureReason,
    result?.errorMessage,
    result?.error,
    result?.reason,
    progress?.failureReason,
    progress?.errorMessage,
    progress?.error,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return redactCredentialText(c.trim());
    }
  }
  const normalized = String(assignment.status ?? '').trim().toLowerCase();
  if (RUN_FAILURE_STATUSES.has(normalized)) {
    return `Execution ended with status "${normalized}"`;
  }
  return null;
}

/**
 * Resolve an SOP identifier (UUID, exact slug, or name/title) against the control plane.
 */
export async function resolveSopTarget(
  sopIdOrName: string,
  deps: Pick<RunSopDeps, 'getSopById' | 'getSopBySlug' | 'listSops'> = {},
): Promise<SopRecord> {
  const target = sopIdOrName.trim();
  if (!target) {
    throw new UsageError('SOP id, slug, or name cannot be blank');
  }

  const getSopById = deps.getSopById ?? ((id: string) => get<SopRecord>(`/sop/${id}`));
  const getSopBySlug =
    deps.getSopBySlug ?? ((slug: string) => get<SopRecord>(`/sop/by-slug/${slug}`));
  const listSops =
    deps.listSops ?? (() => get<{ items?: SopRecord[] }>('/sop', { page: 1, pageSize: 100 }));

  if (UUID_SHAPE_RE.test(target)) {
    return getSopById(encodePathParam(target, 'sopIdOrName'));
  }

  // Try exact slug lookup first unless input contains whitespace or characters invalid for slugs.
  if (/^[a-z0-9][a-z0-9._-]*$/i.test(target) && target !== '.' && target !== '..') {
    try {
      const bySlug = await getSopBySlug(encodePathParam(target, 'sopIdOrName'));
      if (bySlug && bySlug.id) return bySlug;
    } catch (err: unknown) {
      if (!isHttpStatus(err, 404)) {
        throw err;
      }
    }
  }

  // Fall back to searching the SOP catalog by slug or title (case-insensitive).
  const rawList = await listSops();
  const items = Array.isArray(rawList) ? rawList : (rawList?.items ?? []);
  const lower = target.toLowerCase();
  const exactMatches = items.filter(
    (s) =>
      String(s.slug ?? '').toLowerCase() === lower ||
      String(s.title ?? '').toLowerCase() === lower,
  );
  if (exactMatches.length === 1) {
    return exactMatches[0];
  }
  if (exactMatches.length > 1) {
    const labels = exactMatches.map((s) => `${s.slug} (${s.id})`).join(', ');
    throw new UsageError(
      `Multiple SOPs match "${target}": ${labels} — specify the SOP UUID or exact slug`,
    );
  }
  throw new Error(`SOP "${target}" not found (checked slug and SOP catalog)`);
}

function buildAdhocPresetSchema(
  params: Record<string, unknown>,
): Array<{ name: string; label: string; type: 'text' | 'number' | 'boolean'; required: false }> {
  const schema: Array<{
    name: string;
    label: string;
    type: 'text' | 'number' | 'boolean';
    required: false;
  }> = [];
  for (const [name, value] of Object.entries(params)) {
    if (!PRESET_PARAM_NAME_RE.test(name)) {
      throw new UsageError(
        `Invalid parameter key "${name}" — keys must start with a letter and contain only ASCII letters, digits, or underscores (max 50 chars)`,
      );
    }
    const type: 'text' | 'number' | 'boolean' =
      typeof value === 'boolean'
        ? 'boolean'
        : typeof value === 'number'
          ? 'number'
          : 'text';
    schema.push({ name, label: name, type, required: false });
  }
  return schema;
}

function colorRunStatus(status: string): string {
  const s = status.trim().toLowerCase();
  const mapped =
    s === 'completed' || s === 'succeeded'
      ? 'success'
      : s === 'in_progress'
        ? 'running'
        : s === 'assigned'
          ? 'pending'
          : s === 'blocked' || s === 'waiting_input' || s === 'awaiting_approval' || s === 'pending_approval'
            ? 'waiting'
            : s === 'stalled' || s === 'budget_exceeded'
              ? 'failed'
              : s === 'aborted' || s === 'canceled'
                ? 'cancelled'
                : s;
  return statusColor('execution', mapped)(status);
}

function renderHumanSummary(summary: RunSummary, writeStdout: (s: string) => void): void {
  const statusColored = colorRunStatus(summary.status);
  const stepText =
    summary.steps.total !== null
      ? `${summary.steps.completed ?? 0}/${summary.steps.total}` +
        (summary.steps.failed ? ` (${summary.steps.failed} failed)` : '')
      : summary.steps.completed !== null
        ? `${summary.steps.completed} completed`
        : '-';

  const lines: string[] = [
    chalk.bold('Run Summary'),
    `  Execution ID : ${summary.executionId}`,
    `  SOP          : ${summary.sopTitle} (${summary.sopSlug})`,
    `  Version      : ${summary.sopVersion ?? '-'}`,
    `  Executor     : ${summary.executorId ?? '-'}`,
    `  Status       : ${statusColored}`,
    `  Duration     : ${summary.durationMs}ms`,
    `  Steps        : ${stepText}`,
  ];
  if (summary.clarificationRounds > 0) {
    lines.push(`  Clarifications: ${summary.clarificationRounds}`);
  }
  if (summary.approvalRequired) {
    lines.push(
      `  Approval     : ${chalk.yellow(summary.approvalReason ?? 'Awaiting human approval')}`,
    );
    lines.push(
      chalk.gray('  Next step    : Run `acf approval watch` or `acf approval list` to review pending approvals'),
    );
  }
  if (summary.failureReason) {
    lines.push(`  Failure      : ${chalk.red(summary.failureReason)}`);
  }
  lines.push(`  Exit Code    : ${summary.exitCode}`);
  writeStdout(lines.join('\n') + '\n');
}

/**
 * Core headless CI execution engine (exported for deterministic unit testing).
 */
export async function executeRunSop(
  sopIdOrName: string,
  options: RunCommandOptions,
  deps: RunSopDeps = {},
): Promise<RunSummary> {
  const now = deps.now ?? (() => Date.now());
  const budgetNow = deps.now ?? (() => performance.now());
  const sleep = deps.sleep ?? cancellableSleep;
  const writeStdout = deps.writeStdout ?? ((s: string) => { process.stdout.write(s); });
  const writeStderr = deps.writeStderr ?? ((s: string) => { process.stderr.write(s); });
  const maxTransientErrors = deps.maxTransientErrors ?? 5;
  const isNdjson = Boolean(options.ndjson);
  const isJson = Boolean(options.json) && !isNdjson;
  const startedAt = now();
  // Preserve the original budget start, but never impose it on setup calls or the trigger POST.
  const deadlineMs = budgetNow() + options.timeout * 1000;

  const emitNdjson = (event: Record<string, unknown>): void => {
    if (!isNdjson) return;
    writeStdout(JSON.stringify({ ...event, timestamp: new Date(now()).toISOString() }) + '\n');
  };

  // 1. Parse and merge parameters before making network calls.
  const mergedParams = await loadMergedRunParams(
    { param: options.param, paramsFile: options.paramsFile },
    deps,
  );
  const paramKeys = Object.keys(mergedParams);
  if (paramKeys.length > 0 && options.version) {
    throw new UsageError(
      '--version cannot be combined with --param / --params-file (parameterized ad-hoc runs execute the published currentVersion)',
    );
  }

  // 2. Resolve SOP by UUID / slug / title.
  const sop = await resolveSopTarget(sopIdOrName, deps);

  // 3. Resolve target executor (explicit --executor or auto-discover online agent:sop executor).
  let executorId: string | undefined;
  let executorAddress: string | undefined;
  if (options.executor !== undefined) {
    const rawExec = options.executor.trim();
    if (!rawExec) {
      throw new UsageError('--executor cannot be blank');
    }
    if (UUID_SHAPE_RE.test(rawExec)) {
      executorId = rawExec;
    } else {
      executorAddress = rawExec;
    }
  } else {
    const listExecutors =
      deps.listAssignableExecutors ??
      (() => get<AssignableExecutorRecord[]>('/sop/assignable-executors'));
    const candidates = await listExecutors();
    const list = Array.isArray(candidates) ? candidates : [];
    const chosen =
      list.find((e) => String(e.status ?? '').toLowerCase() === 'online') ?? list[0];
    if (!chosen?.id) {
      throw new Error(
        'No online SOP-capable executor found via GET /sop/assignable-executors — pass --executor <id|address> or start an agent:sop executor',
      );
    }
    executorId = chosen.id;
  }

  // 4. Trigger SOP execution (run-presets/run when params are passed, else sop/:id/assign).
  let executionId: string;
  let sopVersion: string | null = options.version ?? sop.currentVersion ?? null;
  let initialStatus = 'assigned';
  let resolvedExecutorId: string | null = executorId ?? null;

  if (paramKeys.length > 0 && !options.version) {
    const paramsSchema = buildAdhocPresetSchema(mergedParams);
    const triggerAdhoc =
      deps.triggerAdhocPreset ??
      ((body: Record<string, unknown>) =>
        post<{ kind?: string; id: string }>('/run-presets/run', body));
    const triggerBody: Record<string, unknown> = {
      targetKind: 'sop',
      targetId: sop.id,
      paramsSchema,
      values: mergedParams,
    };
    if (executorId) triggerBody.executorId = executorId;
    if (executorAddress) triggerBody.executorAddress = executorAddress;
    const triggered = await triggerAdhoc(triggerBody);
    executionId = triggered.id;
  } else {
    const assignSop =
      deps.assignSop ??
      ((id: string, body: Record<string, unknown>) =>
        post<SopAssignmentRecord>(`/sop/${id}/assign`, body));
    const assignBody: Record<string, unknown> = {};
    if (executorId) assignBody.executorId = executorId;
    if (executorAddress) assignBody.executorAddress = executorAddress;
    if (options.version) assignBody.version = options.version;
    const assigned = await assignSop(encodePathParam(sop.id, 'sopId'), assignBody);
    executionId = assigned.id;
    sopVersion = assigned.sopVersion ?? sopVersion;
    initialStatus = String(assigned.status ?? 'assigned').trim().toLowerCase() || 'assigned';
    resolvedExecutorId = assigned.targetExecutorId ?? resolvedExecutorId;
  }

  if (!executionId) {
    throw new Error('Control plane did not return an execution/assignment ID');
  }

  emitNdjson({
    type: 'triggered',
    executionId,
    sopId: sop.id,
    sopSlug: sop.slug,
    sopTitle: sop.title,
    sopVersion,
    executorId: resolvedExecutorId,
    status: initialStatus,
    paramsCount: paramKeys.length,
  });

  if (!options.wait) {
    const summary: RunSummary = {
      ok: true,
      executionId,
      sopId: sop.id,
      sopSlug: sop.slug,
      sopTitle: sop.title,
      sopVersion,
      executorId: resolvedExecutorId,
      status: initialStatus,
      durationMs: Math.max(0, now() - startedAt),
      steps: { total: null, completed: null, failed: null },
      clarificationRounds: 0,
      approvalRequired: false,
      approvalReason: null,
      failureReason: null,
      timedOut: false,
      waited: false,
      exitCode: RUN_EXIT_CODES.SUCCEEDED,
      paramsCount: paramKeys.length,
    };
    if (isJson) {
      writeStdout(JSON.stringify(summary, null, 2) + '\n');
    } else if (isNdjson) {
      emitNdjson({ type: 'summary', ...summary });
    } else {
      renderHumanSummary(summary, writeStdout);
    }
    return summary;
  }

  // 5. Poll assignment status until terminal state, approval block, timeout, or signal abort.
  const fetchAssignment =
    deps.fetchAssignment ??
    ((encodedId: string, signal: AbortSignal) =>
      get<SopAssignmentEnvelope>(`/sop/assignments/${encodedId}`, undefined, { signal }));
  const encodedExecId = encodePathParam(executionId, 'executionId');

  let lastStatus: string | null = null;
  let lastStepsSig = '';
  let lastSnapshot: SopAssignmentRecord = {
    id: executionId,
    sopId: sop.id,
    sopVersion,
    targetExecutorId: resolvedExecutorId,
    status: initialStatus,
  };
  let lastClarifications: SopClarificationRecord[] = [];
  let consecutiveErrors = 0;
  let approvalNotified = false;

  const buildSummary = (overrides: Partial<RunSummary>): RunSummary => ({
    ok: overrides.exitCode === RUN_EXIT_CODES.SUCCEEDED,
    executionId,
    sopId: sop.id,
    sopSlug: sop.slug,
    sopTitle: sop.title,
    sopVersion: lastSnapshot.sopVersion ?? sopVersion,
    executorId: lastSnapshot.targetExecutorId ?? resolvedExecutorId,
    status: String(lastSnapshot.status ?? initialStatus).toLowerCase(),
    durationMs:
      typeof lastSnapshot.durationMs === 'number' && Number.isFinite(lastSnapshot.durationMs)
        ? lastSnapshot.durationMs
        : Math.max(0, now() - startedAt),
    steps: extractStepCounts(lastSnapshot),
    clarificationRounds:
      lastSnapshot.clarificationRound ?? lastClarifications.length ?? 0,
    approvalRequired: false,
    approvalReason: null,
    failureReason: null,
    timedOut: false,
    waited: true,
    exitCode: RUN_EXIT_CODES.SUCCEEDED,
    paramsCount: paramKeys.length,
    ...overrides,
  });

  const finalize = (summary: RunSummary): RunSummary => {
    if (isJson) {
      writeStdout(JSON.stringify(summary, null, 2) + '\n');
    } else if (isNdjson) {
      emitNdjson({ type: 'summary', ...summary });
    } else {
      renderHumanSummary(summary, writeStdout);
    }
    return summary;
  };

  const waitController = new AbortController();
  const waitSignal = waitController.signal;
  const stopWaiting = () => waitController.abort();
  const stoppedSummary = (): RunSummary | undefined => {
    // When both are visible at a decision point, prefer user interruption. Once a
    // summary is emitted, a later signal or late HTTP result cannot change it.
    if (deps.signal?.aborted) {
      return buildSummary({
        failureReason: 'Interrupted by signal',
        exitCode: RUN_EXIT_CODES.INTERRUPTED,
      });
    }
    if (waitSignal.aborted || budgetNow() >= deadlineMs) {
      stopWaiting();
      return buildSummary({
        timedOut: true,
        failureReason: `Timed out after ${options.timeout}s while execution was "${lastStatus ?? initialStatus}"`,
        exitCode: RUN_EXIT_CODES.TIMEOUT,
      });
    }
    return undefined;
  };

  const waitForNextPoll = async (): Promise<void> => {
    const remaining = deadlineMs - budgetNow();
    if (remaining <= 0 || waitSignal.aborted) return;
    try {
      await waitForWithSignal(waitSignal, () => sleep(Math.min(options.interval, remaining), waitSignal));
    } catch (err: unknown) {
      if (!waitSignal.aborted) throw err;
    }
  };

  deps.onWaitStart?.();
  if (deps.signal?.aborted) stopWaiting();
  else deps.signal?.addEventListener('abort', stopWaiting, { once: true });
  const remaining = deadlineMs - budgetNow();
  const deadlineTimer = !waitSignal.aborted && remaining > 0
    ? setTimeout(stopWaiting, Math.ceil(remaining))
    : undefined;

  try {
    while (true) {
      const stoppedBeforeFetch = stoppedSummary();
      if (stoppedBeforeFetch) return finalize(stoppedBeforeFetch);

      let snapshot: ReturnType<typeof normalizeAssignmentSnapshot>;
      let status: string;
      let steps: RunStepCounts;
      let fetched = false;
      try {
        const raw = await waitForWithSignal(waitSignal, () => fetchAssignment(encodedExecId, waitSignal));
        fetched = true;
        snapshot = normalizeAssignmentSnapshot(raw);
        status = String(snapshot.assignment.status ?? 'unknown').trim().toLowerCase() || 'unknown';
        steps = extractStepCounts(snapshot.assignment);
      } catch (err: unknown) {
        const stoppedAfterError = stoppedSummary();
        if (stoppedAfterError) return finalize(stoppedAfterError);
        if (isDeterministic4xx(err) || ++consecutiveErrors >= maxTransientErrors) {
          if (!fetched) deps.onFatalPollReadError?.(executionId);
          throw err;
        }
        if (isNdjson) {
          emitErrorJson('Transient poll error (retrying)', err);
        } else if (!isJson) {
          writeStderr(
            chalk.yellow(
              `[run] transient poll error (${consecutiveErrors}/${maxTransientErrors}) — retrying…\n`,
            ),
          );
        }
        await waitForNextPoll();
        continue;
      }

      // Timer callbacks can be delayed by response processing; inspect the clock
      // before accepting or printing the new snapshot, not just before the GET.
      const stoppedAfterFetch = stoppedSummary();
      if (stoppedAfterFetch) return finalize(stoppedAfterFetch);
      consecutiveErrors = 0;
      lastSnapshot = snapshot.assignment;
      lastClarifications = snapshot.clarifications;
      const stepsSig = `${steps.completed ?? '-'}/${steps.total ?? '-'}/${steps.failed ?? '-'}`;

      if (status !== lastStatus || stepsSig !== lastStepsSig) {
        const previousStatus = lastStatus;
        lastStatus = status;
        lastStepsSig = stepsSig;
        if (isNdjson) {
          emitNdjson({
            type: 'status',
            executionId,
            previousStatus,
            status,
            steps,
            clarificationRounds: lastSnapshot.clarificationRound ?? lastClarifications.length,
          });
        } else if (!isJson) {
          const colored = colorRunStatus(status);
          const transition = previousStatus ? `${previousStatus} → ${colored}` : colored;
          const stepPart = steps.total !== null ? ` [steps ${steps.completed ?? 0}/${steps.total}]` : '';
          writeStderr(
            chalk.gray(`[run] ${executionId} (${sop.slug}) status: `) +
              `${transition}${chalk.gray(stepPart)}\n`,
          );
        }
      }

      // Check terminal states first.
      if (RUN_SUCCESS_STATUSES.has(status)) {
        return finalize(buildSummary({ status, exitCode: RUN_EXIT_CODES.SUCCEEDED }));
      }

      if (RUN_TIMEOUT_STATUSES.has(status)) {
        return finalize(buildSummary({
          status,
          timedOut: true,
          failureReason: extractFailureReason(lastSnapshot) ?? 'Execution timed out on executor',
          exitCode: RUN_EXIT_CODES.TIMEOUT,
        }));
      }

      if (RUN_FAILURE_STATUSES.has(status)) {
        return finalize(buildSummary({
          status,
          failureReason: extractFailureReason(lastSnapshot),
          exitCode: RUN_EXIT_CODES.FAILED,
        }));
      }

      // Check approval / human-intervention gate.
      const approval = detectApprovalBlock(lastSnapshot, lastClarifications);
      if (approval.blocked) {
        if (!approvalNotified) {
          approvalNotified = true;
          emitNdjson({
            type: 'approval_blocked',
            executionId,
            status,
            reason: approval.reason,
          });
          if (!isJson && !isNdjson) {
            writeStderr(
              chalk.yellow(
                `[run] ${executionId} awaiting human approval: ${approval.reason ?? 'blocked'}\n`,
              ),
            );
          }
        }
        if (options.failOnApproval) {
          return finalize(buildSummary({
            status,
            approvalRequired: true,
            approvalReason: approval.reason,
            failureReason: approval.reason ?? 'Blocked awaiting human approval',
            exitCode: RUN_EXIT_CODES.AWAITING_APPROVAL,
          }));
        }
      } else {
        approvalNotified = false;
      }

      await waitForNextPoll();
    }
  } finally {
    clearTimeout(deadlineTimer);
    deps.signal?.removeEventListener('abort', stopWaiting);
  }
}

let activeRunWaits = 0;

/** Only the post-trigger wait owns process signals and can report an execution ID. */
export function hasActiveRunWait(): boolean {
  return activeRunWaits > 0;
}

export function runCommand(): Command {
  return new Command('run')
    .argument('<sopIdOrName>', 'SOP UUID, slug, or display title to execute')
    .description(
      'Headless CI runner for SOPs: trigger with params, wait for completion, and exit with deterministic CI codes (0=ok, 1=failed, 2=usage, 3=timeout, 4=awaiting approval). Requires an ADMIN JWT (`acf login` / `ACF_TOKEN`) for /run-presets/run & /sop/:id/assign, not a scoped `acf_*` API key',
    )
    .addHelpText(
      'after',
      `\nAuth:\n  ${RUN_ADMIN_JWT_HINT}`,
    )
    .option(
      '-P, --param <key=val>',
      'Parameter override in key=value format (repeatable; overrides --params-file)',
      collectParamOption,
      [],
    )
    .option('--params-file <path>', 'Load parameter key-value map from a JSON file (max 1 MiB)')
    .option(
      '--executor <idOrAddress>',
      'Target executor UUID or address (auto-discovers an online agent:sop executor if omitted)',
    )
    .option('--version <ver>', 'Pin a specific published SOP version (default: currentVersion)')
    .option('--wait', 'Wait and poll until execution reaches a terminal state (default: true)', true)
    .option('--no-wait', 'Fire-and-forget: trigger execution and exit immediately with executionId')
    .option(
      '--timeout <sec>',
      `Time budget in seconds for waiting (measured from run start; does not cancel the trigger; default: ${RUN_DEFAULT_TIMEOUT_SEC})`,
      parseRunTimeoutSec,
      RUN_DEFAULT_TIMEOUT_SEC,
    )
    .option(
      '--interval <ms>',
      `Polling interval in ms (${RUN_MIN_INTERVAL_MS}-${RUN_MAX_INTERVAL_MS}, default: ${RUN_DEFAULT_INTERVAL_MS})`,
      parseRunIntervalMs,
      RUN_DEFAULT_INTERVAL_MS,
    )
    .option(
      '--fail-on-approval',
      'Exit immediately with code 4 if execution blocks awaiting human approval (non-interactive CI)',
      false,
    )
    .option('--json', 'Emit a single structured JSON summary on stdout (CI-consumable)')
    .option('--ndjson', 'Stream newline-delimited JSON lifecycle events on stdout')
    .action(async (sopIdOrName: string, opts: RunCommandOptions) => {
      if (opts.json && opts.ndjson) {
        emitUsageError('--json and --ndjson are mutually exclusive — choose one machine-readable output mode');
      }
      const structured = Boolean(opts.json || opts.ndjson);
      const spinner = structured ? undefined : ora(`Starting SOP "${sopIdOrName}"…`).start();
      const abortController = new AbortController();
      const onSignal = () => abortController.abort();
      let waiting = false;
      let pollFailureExecutionId: string | undefined;
      try {
        spinner?.stop();
        const summary = await executeRunSop(sopIdOrName, opts, {
          signal: abortController.signal,
          onWaitStart: () => {
            // Before an ID is known, keep normal process interruption; a trigger
            // already sent may have been accepted even if we never get its reply.
            waiting = true;
            activeRunWaits += 1;
            process.on('SIGINT', onSignal);
            process.on('SIGTERM', onSignal);
          },
          onFatalPollReadError: (id) => {
            // NDJSON already carries the receipt in its triggered event. Only
            // add server-issued UUIDs to the new human and JSON error output.
            if (!opts.ndjson && typeof id === 'string' && id.length === 36 && UUID_SHAPE_RE.test(id)) {
              pollFailureExecutionId = id;
            }
          },
        });
        process.exitCode = summary.exitCode;
      } catch (e: unknown) {
        const scope = buildRunErrorScope(e);
        if (!pollFailureExecutionId) emitError(scope, e, { json: structured });
        if (opts.json) emitError(scope, e, { json: true, executionId: pollFailureExecutionId });
        emitError(
          `${scope} — assignment ${pollFailureExecutionId} was accepted; could not read its status`,
          e,
          { json: false },
        );
      } finally {
        if (waiting) {
          activeRunWaits -= 1;
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
        }
      }
    });
}
