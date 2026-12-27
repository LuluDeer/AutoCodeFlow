// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1522 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 48 — Enterprise productivity CLI commands:
 *
 *   1. `acf briefing [--hours 24] [--markdown] [--lang zh|en] [--json]`
 *      GET /ops-briefing/summary | GET /ops-briefing/markdown
 *   2. `acf exec-diff <baseId> <targetId>`
 *      `acf exec-diff --last-success <taskId> <executionId>`
 *      GET /tasks/executions/compare
 *      GET /tasks/:taskId/executions/:executionId/compare-last-success
 *   3. `acf arena <prompt> --models <m1,m2[,m3]> [--temperature 0.3] [--max-tokens 1024] [--json]`
 *      POST /agent/arena/compare
 *   4. `acf session-share create <sessionId> [--expires-hours 24] [--note "..."]`
 *      `acf session-share list <sessionId>`
 *      `acf session-share revoke <shareId>`
 *      POST/GET /agent/sessions/:sessionId/shares | DELETE /agent/sessions/shares/:shareId
 *   5. `acf employee-preflight <employeeId> [--version <id>] [--project <id>] [--strict] [--json]`
 *      POST /employees/:employeeId/preflight
 *      Exit codes: ready -> 0, warnings -> 0 (--strict -> 1), blocked -> 10 (dedicated gate code; avoids colliding with EXIT_CODES.USAGE = 2)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { ANALYZE_TIMEOUT_MS, del, get, post } from '../client.js';
import { intOption } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, statusColor } from '../ui.js';

// ---------------------------------------------------------------------------
// 1. Ops Briefing types & parsers
// ---------------------------------------------------------------------------

export const OPS_BRIEFING_LANGS = ['zh', 'en'] as const;
export type OpsBriefingLang = (typeof OPS_BRIEFING_LANGS)[number];
export type OpsBriefingHealthLevel = 'healthy' | 'attention' | 'critical';
export type OpsBriefingActionSeverity = 'critical' | 'high' | 'medium' | 'info';

export interface OpsBriefingTopFailingTask {
  taskId: string;
  taskName: string;
  failCount: number;
  lastError?: string | null;
}

export interface OpsBriefingExecutions {
  total: number;
  succeeded: number;
  failed: number;
  running: number;
  passRatePct: number;
  topFailingTasks: OpsBriefingTopFailingTask[];
}

export interface OpsBriefingApprovals {
  pendingCount: number;
  oldestPendingMinutes: number | null;
}

export interface OpsBriefingSessions {
  totalInWindow: number;
  runningCount: number;
  waitingApprovalCount: number;
  failedCount: number;
}

export interface OpsBriefingIntegrations {
  unhealthyMcpCount: number;
  failingSubscriptionsCount: number;
  deadLetterCount: number;
  expiringCredentialsCount: number;
}

export interface OpsBriefingActionItem {
  severity: OpsBriefingActionSeverity | string;
  category: string;
  titleZh: string;
  titleEn: string;
  detailZh?: string;
  detailEn?: string;
  route: string;
  count?: number;
}

export interface OpsBriefingSummary {
  generatedAt: string;
  windowHours: number;
  healthScore: number;
  healthLevel: OpsBriefingHealthLevel | string;
  executions: OpsBriefingExecutions;
  approvals: OpsBriefingApprovals;
  sessions: OpsBriefingSessions;
  integrations: OpsBriefingIntegrations;
  actionItems: OpsBriefingActionItem[];
  degradedSections: string[];
}

export interface OpsBriefingMarkdownResponse {
  markdown: string;
  generatedAt?: string;
  healthScore?: number;
  windowHours?: number;
  lang?: OpsBriefingLang;
  filename?: string;
}

// ---------------------------------------------------------------------------
// 2. Execution Diff types
// ---------------------------------------------------------------------------

export interface ExecutionDiffSummary {
  id: string;
  taskId: string;
  taskName: string;
  status: string;
  exitCode: number | null;
  durationMs: number | null;
  executorId: string | null;
  executorAddress: string | null;
  triggerType: string | null;
  taskVersion: string | null;
  failureReason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  errorMessage: string | null;
}

export interface ExecutionDiffDeltas {
  durationDeltaMs: number | null;
  durationDeltaPct: number | null;
  durationRatio: number | null;
  statusChanged: boolean;
  exitCodeChanged: boolean;
  executorChanged: boolean;
  taskVersionChanged: boolean;
  sameTask: boolean;
}

export interface ParamDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed' | string;
  baseValue: unknown;
  targetValue: unknown;
  redacted: boolean;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove' | string;
  baseLineNumber: number | null;
  targetLineNumber: number | null;
  content: string;
}

export interface FirstDivergence {
  baseLineNumber: number | null;
  targetLineNumber: number | null;
  baseLine: string | null;
  targetLine: string | null;
  contextBefore: DiffLine[];
  divergedLines: DiffLine[];
  contextAfter: DiffLine[];
}

export interface LogDiffHunk {
  header: string;
  baseStart: number;
  baseCount: number;
  targetStart: number;
  targetCount: number;
  lines: DiffLine[];
}

export interface ExecutionLogDiff {
  normalized: boolean;
  maxLinesApplied: number;
  baseTotalLines: number;
  targetTotalLines: number;
  baseTruncated: boolean;
  targetTruncated: boolean;
  baseLogsPurged: boolean | null;
  targetLogsPurged: boolean | null;
  addedLines: number;
  removedLines: number;
  unchangedCount: number;
  firstDivergence: FirstDivergence | null;
  hunks: LogDiffHunk[];
}

export interface DiffSummaryBullet {
  code: string;
  category: string;
  severity: 'critical' | 'warning' | 'info' | string;
  zh: string;
  en: string;
  evidence?: Record<string, unknown>;
}

export interface ExecutionDiffResponse {
  base: ExecutionDiffSummary;
  target: ExecutionDiffSummary;
  deltas: ExecutionDiffDeltas;
  paramDiffs: ParamDiffEntry[];
  logDiff: ExecutionLogDiff;
  summaryBullets: DiffSummaryBullet[];
}

export interface CompareLastSuccessResponse {
  hasBaseline: boolean;
  target: ExecutionDiffSummary;
  message?: string;
  messageEn?: string;
  base?: ExecutionDiffSummary;
  deltas?: ExecutionDiffDeltas;
  paramDiffs?: ParamDiffEntry[];
  logDiff?: ExecutionLogDiff;
  summaryBullets?: DiffSummaryBullet[];
}

// ---------------------------------------------------------------------------
// 3. Multi-Model Arena types
// ---------------------------------------------------------------------------

export interface ArenaCompareRequestBody {
  prompt: string;
  modelRefs: string[];
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  sessionId?: string;
}

export interface ArenaModelResult {
  modelRef: string;
  resolvedProvider?: string;
  resolvedModel?: string;
  status: 'ok' | 'error' | string;
  content: string;
  errorMessage?: string;
  latencyMs: number;
  ttftMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  estimatedCostMicroUsd?: number;
  finishReason?: string;
}

export interface ArenaCompareSummary {
  fastestModelRef?: string;
  cheapestModelRef?: string;
  succeededCount: number;
  failedCount: number;
  totalWallMs: number;
  sideEffects?: {
    toolsDisabled: boolean;
    sessionMutated: boolean;
  };
}

export interface ArenaCompareResponse {
  results: ArenaModelResult[];
  summary: ArenaCompareSummary;
  sessionId?: string;
  contextMessageCount?: number;
}

// ---------------------------------------------------------------------------
// 4. Session Share types
// ---------------------------------------------------------------------------

export const SESSION_SHARE_VISIBILITIES = ['authenticated_team', 'private_link'] as const;
export type SessionShareVisibility = (typeof SESSION_SHARE_VISIBILITIES)[number];

export interface CreateSessionShareRequestBody {
  expiresInHours?: number;
  note?: string;
  title?: string;
  includeToolOutputs?: boolean;
  visibility?: SessionShareVisibility;
}

export interface SessionShareMeta {
  id: string;
  sessionId: string;
  tokenPrefix: string;
  createdBy: number;
  title: string;
  note: string | null;
  visibility: SessionShareVisibility | string;
  status: 'active' | 'expired' | 'revoked' | string;
  snapshotSha256: string;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
}

export interface CreateSessionShareResponse {
  share: SessionShareMeta;
  shareToken: string;
  sharePath: string;
  snapshotSha256: string;
}

export interface SessionShareListResponse {
  sessionId: string;
  items: SessionShareMeta[];
  total: number;
}

export interface RevokeSessionShareResponse {
  id: string;
  sessionId: string;
  status: string;
  revokedAt: string;
  alreadyRevoked: boolean;
}

// ---------------------------------------------------------------------------
// 5. Employee Preflight types
// ---------------------------------------------------------------------------

export type PreflightReadiness = 'ready' | 'warnings' | 'blocked';

export interface PreflightIssueItem {
  code: string;
  messageZh?: string;
  messageEn?: string;
  message?: string;
}

export interface PreflightToolMatrixRow {
  toolName: string;
  tier?: string;
  decision: 'allow' | 'require_approval' | 'deny' | string;
  reason?: string;
}

export interface PreflightEnvCheckRow {
  key: string;
  kind?: string;
  status: 'ok' | 'expiring' | 'missing' | 'revoked' | string;
  detail?: string;
}

export interface PreflightInputValidation {
  hasSchema: boolean;
  valid: boolean;
  errors?: Array<{ field: string; message: string }>;
}

export interface PreflightSandboxPreview {
  mode?: string;
  networkMode?: string;
  failClosedWhenUnavailable?: boolean;
  matchedPolicyCount?: number;
}

export interface EmployeePreflightRequestBody {
  versionId?: string;
  projectId?: string;
  sampleInputs?: Record<string, unknown>;
  samplePrompt?: string;
}

export interface EmployeePreflightResponse {
  readiness: PreflightReadiness | string;
  score: number;
  blockers: PreflightIssueItem[];
  warnings: PreflightIssueItem[];
  toolMatrix: PreflightToolMatrixRow[];
  envChecks: PreflightEnvCheckRow[];
  inputValidation?: PreflightInputValidation;
  sandboxPreview?: PreflightSandboxPreview | null;
  renderedPromptPreview?: string;
}

// ---------------------------------------------------------------------------
// Shared validation & formatting helpers
// ---------------------------------------------------------------------------

const MAX_ARENA_PROMPT_CHARS = 16_000;
const MAX_ARENA_SYSTEM_PROMPT_CHARS = 8_000;
const MAX_ARENA_MODEL_REF_CHARS = 160;
const MIN_ARENA_MODELS = 2;
const MAX_ARENA_MODELS = 4;
const MAX_SHARE_NOTE_CHARS = 2_000;
const MAX_SHARE_TITLE_CHARS = 200;
const MAX_INLINE_PREVIEW_CHARS = 120;
const MAX_PROMPT_PREVIEW_CHARS = 480;

export function parseBriefingLang(raw: string): OpsBriefingLang {
  const normalized = raw.trim().toLowerCase();
  if (!(OPS_BRIEFING_LANGS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--lang must be one of: ${OPS_BRIEFING_LANGS.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as OpsBriefingLang;
}

export function parseModelRefsCsv(raw: string): string[] {
  const seen = new Set<string>();
  const models: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_ARENA_MODEL_REF_CHARS) {
      throw new InvalidArgumentError(
        `Model ref exceeds ${MAX_ARENA_MODEL_REF_CHARS} characters: "${trimmed.slice(0, 32)}…"`,
      );
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      models.push(trimmed);
    }
  }
  if (models.length < MIN_ARENA_MODELS || models.length > MAX_ARENA_MODELS) {
    throw new InvalidArgumentError(
      `--models must specify between ${MIN_ARENA_MODELS} and ${MAX_ARENA_MODELS} distinct model refs (got ${models.length})`,
    );
  }
  return models;
}

export function parseTemperatureOption(raw: string): number {
  const trimmed = raw.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    throw new InvalidArgumentError(
      `--temperature must be a number between 0 and 2 (got "${raw}")`,
    );
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 2) {
    throw new InvalidArgumentError(
      `--temperature must be a number between 0 and 2 (got "${raw}")`,
    );
  }
  return n;
}

export function parseShareVisibility(raw: string): SessionShareVisibility {
  const normalized = raw.trim().toLowerCase();
  if (!(SESSION_SHARE_VISIBILITIES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--visibility must be one of: ${SESSION_SHARE_VISIBILITIES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as SessionShareVisibility;
}

export function parseSampleInputsJson(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    throw new InvalidArgumentError(
      `--sample-inputs must be valid JSON object (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new InvalidArgumentError(
      '--sample-inputs must be a JSON object (e.g. \'{"env":"staging"}\')',
    );
  }
  return parsed as Record<string, unknown>;
}

/** Dedicated exit code when employee preflight readiness is `blocked` (avoids EXIT_CODES.USAGE = 2). */
export const PREFLIGHT_BLOCKED_EXIT_CODE = 10;

/**
 * Deterministic CI/CD exit code mapping for `acf employee-preflight`:
 *   ready    -> 0
 *   warnings -> 0 (or 1 with --strict)
 *   blocked  -> 10 (dedicated gate code; does not collide with EXIT_CODES.USAGE = 2)
 */
export function preflightExitCode(
  readiness: PreflightReadiness | string,
  strict = false,
): number {
  if (readiness === 'ready') return 0;
  if (readiness === 'warnings') return strict ? 1 : 0;
  if (readiness === 'blocked') return PREFLIGHT_BLOCKED_EXIT_CODE;
  return 1;
}

function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-';
  if (ms >= 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatMicroUsd(microUsd: number | null | undefined): string {
  if (typeof microUsd !== 'number' || !Number.isFinite(microUsd)) return '-';
  return `$${(microUsd / 1_000_000).toFixed(6)}`;
}

function truncateLine(text: string | null | undefined, maxLen = MAX_INLINE_PREVIEW_CHARS): string {
  if (!text) return '-';
  const cleaned = redactCredentialText(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function stringifyParamValue(value: unknown, redacted: boolean): string {
  if (redacted) return '[REDACTED]';
  if (value === undefined || value === null) return '-';
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return truncateLine(raw, 64);
}

function colorHealthLevel(level: string, score: number): string {
  const label = `${Math.round(score)}/100 (${level})`;
  switch (level) {
    case 'healthy':
      return chalk.green(label);
    case 'attention':
      return chalk.yellow(label);
    case 'critical':
      return chalk.bold(chalk.red(label));
    default:
      return chalk.cyan(label);
  }
}

function colorSeverityBadge(severity: string): string {
  const tag = `[${severity.toUpperCase()}]`;
  switch (severity) {
    case 'critical':
      return chalk.bold(chalk.red(tag));
    case 'high':
      return chalk.red(tag);
    case 'warning':
    case 'medium':
      return chalk.yellow(tag);
    case 'info':
      return chalk.cyan(tag);
    default:
      return chalk.gray(tag);
  }
}

function colorShareStatus(status: string): string {
  switch (status) {
    case 'active':
      return chalk.green(status);
    case 'expired':
      return chalk.yellow(status);
    case 'revoked':
      return chalk.red(status);
    default:
      return chalk.gray(status);
  }
}

function colorReadiness(readiness: string): string {
  switch (readiness) {
    case 'ready':
      return chalk.bold(chalk.green('READY'));
    case 'warnings':
      return chalk.bold(chalk.yellow('WARNINGS'));
    case 'blocked':
      return chalk.bold(chalk.red('BLOCKED'));
    default:
      return chalk.gray(readiness.toUpperCase());
  }
}

function colorToolDecision(decision: string): string {
  switch (decision) {
    case 'allow':
      return chalk.green(decision);
    case 'require_approval':
      return chalk.yellow(decision);
    case 'deny':
      return chalk.red(decision);
    default:
      return chalk.gray(decision);
  }
}

function colorEnvStatus(status: string): string {
  switch (status) {
    case 'ok':
      return chalk.green(status);
    case 'expiring':
      return chalk.yellow(status);
    case 'missing':
    case 'revoked':
      return chalk.red(status);
    default:
      return chalk.gray(status);
  }
}

function requireNonBlank(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    emitUsageError(`${label} cannot be blank`);
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Command 1: acf briefing
// ---------------------------------------------------------------------------

function renderBriefingSummary(data: OpsBriefingSummary, lang: OpsBriefingLang): void {
  const execs = data.executions ?? {
    total: 0,
    succeeded: 0,
    failed: 0,
    running: 0,
    passRatePct: 100,
    topFailingTasks: [],
  };
  const approvals = data.approvals ?? { pendingCount: 0, oldestPendingMinutes: null };
  const sessions = data.sessions ?? {
    totalInWindow: 0,
    runningCount: 0,
    waitingApprovalCount: 0,
    failedCount: 0,
  };
  const integrations = data.integrations ?? {
    unhealthyMcpCount: 0,
    failingSubscriptionsCount: 0,
    deadLetterCount: 0,
    expiringCredentialsCount: 0,
  };

  console.log(
    `${chalk.bold('Enterprise Ops Briefing:')} ${colorHealthLevel(data.healthLevel ?? 'unknown', data.healthScore ?? 0)}`,
  );
  console.log(
    chalk.gray(
      `  Window: last ${data.windowHours ?? 24}h   Generated At: ${formatTimestamp(data.generatedAt)}`,
    ),
  );

  if (data.degradedSections?.length) {
    console.log(chalk.yellow(`  ⚠ Degraded sections: ${data.degradedSections.join(', ')}`));
  }

  const passRate = typeof execs.passRatePct === 'number' ? execs.passRatePct : 100;
  const passRateStr =
    passRate >= 95
      ? chalk.green(`${passRate.toFixed(1)}%`)
      : passRate >= 80
        ? chalk.yellow(`${passRate.toFixed(1)}%`)
        : chalk.red(`${passRate.toFixed(1)}%`);

  console.log('');
  const kpiTable = new Table({
    head: ['Domain', 'Summary'],
    style: { head: ['cyan'] },
  });
  kpiTable.push([
    'Task Executions',
    `pass=${passRateStr}  total=${execs.total}  ` +
      `${chalk.green(`ok=${execs.succeeded}`)}  ` +
      `${execs.failed > 0 ? chalk.red(`failed=${execs.failed}`) : chalk.gray('failed=0')}  ` +
      `${chalk.cyan(`running=${execs.running}`)}`,
  ]);
  kpiTable.push([
    'Approvals',
    `${approvals.pendingCount > 0 ? chalk.yellow(`pending=${approvals.pendingCount}`) : chalk.green('pending=0')}` +
      (approvals.oldestPendingMinutes !== null && approvals.oldestPendingMinutes !== undefined
        ? chalk.gray(`  oldest=${approvals.oldestPendingMinutes}m`)
        : ''),
  ]);
  kpiTable.push([
    'Agent Sessions',
    `total=${sessions.totalInWindow}  running=${sessions.runningCount}  ` +
      `${sessions.waitingApprovalCount > 0 ? chalk.yellow(`waiting=${sessions.waitingApprovalCount}`) : chalk.gray('waiting=0')}  ` +
      `${sessions.failedCount > 0 ? chalk.red(`failed=${sessions.failedCount}`) : chalk.gray('failed=0')}`,
  ]);
  kpiTable.push([
    'Integrations',
    `${integrations.unhealthyMcpCount > 0 ? chalk.red(`unhealthyMcp=${integrations.unhealthyMcpCount}`) : chalk.green('unhealthyMcp=0')}  ` +
      `${integrations.failingSubscriptionsCount > 0 ? chalk.yellow(`failingSubs=${integrations.failingSubscriptionsCount}`) : chalk.gray('failingSubs=0')}  ` +
      `${integrations.deadLetterCount > 0 ? chalk.yellow(`deadLetters=${integrations.deadLetterCount}`) : chalk.gray('deadLetters=0')}  ` +
      `${integrations.expiringCredentialsCount > 0 ? chalk.yellow(`expiringCreds=${integrations.expiringCredentialsCount}`) : chalk.gray('expiringCreds=0')}`,
  ]);
  console.log(kpiTable.toString());

  const failingTasks = execs.topFailingTasks ?? [];
  if (failingTasks.length > 0) {
    console.log('');
    console.log(chalk.bold(`Top Failing Tasks (${failingTasks.length})`));
    const failTable = new Table({
      head: ['Task', 'Failures', 'Last Error', 'Task ID'],
      style: { head: ['cyan'] },
    });
    for (const task of failingTasks) {
      failTable.push([
        task.taskName || '-',
        chalk.red(String(task.failCount ?? 0)),
        truncateLine(task.lastError, 72),
        task.taskId,
      ]);
    }
    console.log(failTable.toString());
  }

  const actions = data.actionItems ?? [];
  console.log('');
  console.log(chalk.bold(`Action Items (${actions.length})`));
  if (actions.length === 0) {
    console.log(chalk.gray('  No action items — all operational signals look healthy.'));
    return;
  }
  const severityOrder: Record<string, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    info: 3,
  };
  const sorted = [...actions].sort(
    (a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9),
  );
  for (const item of sorted) {
    const title =
      lang === 'en'
        ? item.titleEn || item.titleZh
        : item.titleZh || item.titleEn;
    const detail =
      lang === 'en'
        ? item.detailEn || item.detailZh
        : item.detailZh || item.detailEn;
    const countSuffix =
      typeof item.count === 'number' ? chalk.gray(` (${item.count})`) : '';
    const routeSuffix = item.route ? chalk.gray(` -> ${item.route}`) : '';
    console.log(
      `  ${colorSeverityBadge(item.severity)} ${chalk.cyan(item.category)}: ${title}${countSuffix}${routeSuffix}`,
    );
    if (detail) {
      console.log(chalk.gray(`      ${truncateLine(detail, 140)}`));
    }
  }
}

export function briefingCommand(): Command {
  return new Command('briefing')
    .description(
      'Enterprise ops briefing dashboard and handover Markdown generator (health score, pass rate, approvals, action items)',
    )
    .option(
      '--hours <n>',
      'Lookback window in hours (1-168, default: 24)',
      intOption('--hours', 1, 168),
      24,
    )
    .option(
      '--markdown',
      'Output raw handover Markdown to stdout (pipe-friendly, e.g. acf briefing --markdown > handover.md)',
    )
    .option(
      '--lang <lang>',
      'Language for Markdown briefing or action items: zh | en (default: zh)',
      parseBriefingLang,
      'zh',
    )
    .option('--json', 'Emit raw JSON response (CI-consumable, no table)')
    .action(
      async (opts: {
        hours: number;
        markdown?: boolean;
        lang: OpsBriefingLang;
        json?: boolean;
      }) => {
        const spinner = ora(
          opts.markdown
            ? `Generating ${opts.hours}h ops briefing Markdown (${opts.lang})…`
            : `Fetching ${opts.hours}h ops briefing summary…`,
        ).start();
        try {
          if (opts.markdown) {
            const data = await get<OpsBriefingMarkdownResponse | string>(
              '/ops-briefing/markdown',
              { windowHours: opts.hours, lang: opts.lang },
            );
            spinner.stop();
            if (opts.json) {
              console.log(JSON.stringify(data));
              return;
            }
            const markdown = typeof data === 'string' ? data : (data.markdown ?? '');
            process.stdout.write(markdown);
            if (markdown.length > 0 && !markdown.endsWith('\n')) {
              process.stdout.write('\n');
            }
            return;
          }

          const summary = await get<OpsBriefingSummary>('/ops-briefing/summary', {
            windowHours: opts.hours,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(summary));
            return;
          }
          renderBriefingSummary(summary, opts.lang);
        } catch (e: unknown) {
          emitError('Failed to fetch ops briefing', e, { spinner, json: opts.json });
        }
      },
    );
}

// ---------------------------------------------------------------------------
// Command 2: acf exec-diff
// ---------------------------------------------------------------------------

function formatDurationDelta(deltas: ExecutionDiffDeltas): string {
  if (deltas.durationDeltaMs === null || deltas.durationDeltaMs === undefined) {
    return '-';
  }
  const sign = deltas.durationDeltaMs > 0 ? '+' : '';
  const deltaStr = `${sign}${Math.round(deltas.durationDeltaMs)}ms`;
  const extras: string[] = [];
  if (typeof deltas.durationDeltaPct === 'number' && Number.isFinite(deltas.durationDeltaPct)) {
    const pctSign = deltas.durationDeltaPct > 0 ? '+' : '';
    extras.push(`${pctSign}${deltas.durationDeltaPct.toFixed(1)}%`);
  }
  if (typeof deltas.durationRatio === 'number' && Number.isFinite(deltas.durationRatio)) {
    extras.push(`${deltas.durationRatio.toFixed(2)}x`);
  }
  const combined = extras.length > 0 ? `${deltaStr} (${extras.join(', ')})` : deltaStr;
  if (deltas.durationDeltaMs > 0) return chalk.red(combined);
  if (deltas.durationDeltaMs < 0) return chalk.green(combined);
  return chalk.gray(combined);
}

function renderExecutionDiff(
  report: ExecutionDiffResponse,
  lang: OpsBriefingLang,
): void {
  const { base, target, deltas, paramDiffs, logDiff, summaryBullets } = report;

  console.log(
    `${chalk.bold('Execution Diff:')} ${chalk.cyan(base.id)} ${chalk.gray('->')} ${chalk.cyan(target.id)}`,
  );
  if (deltas && !deltas.sameTask) {
    console.log(chalk.yellow('  ⚠ Cross-task comparison (base and target belong to different tasks)'));
  }

  console.log('');
  const overview = new Table({
    head: ['Dimension', 'Base', 'Target', 'Change'],
    style: { head: ['cyan'] },
  });
  overview.push([
    'Task',
    base.taskName || base.taskId,
    target.taskName || target.taskId,
    deltas?.sameTask === false ? chalk.yellow('DIFFERENT') : chalk.gray('same'),
  ]);
  overview.push([
    'Status',
    statusColor('execution', base.status)(base.status),
    statusColor('execution', target.status)(target.status),
    deltas?.statusChanged ? chalk.yellow('CHANGED') : chalk.gray('unchanged'),
  ]);
  overview.push([
    'Exit Code',
    base.exitCode !== null && base.exitCode !== undefined ? String(base.exitCode) : '-',
    target.exitCode !== null && target.exitCode !== undefined ? String(target.exitCode) : '-',
    deltas?.exitCodeChanged ? chalk.yellow('CHANGED') : chalk.gray('unchanged'),
  ]);
  overview.push([
    'Duration',
    formatDurationMs(base.durationMs),
    formatDurationMs(target.durationMs),
    deltas ? formatDurationDelta(deltas) : '-',
  ]);
  overview.push([
    'Executor',
    base.executorAddress || base.executorId || '-',
    target.executorAddress || target.executorId || '-',
    deltas?.executorChanged ? chalk.yellow('CHANGED') : chalk.gray('unchanged'),
  ]);
  overview.push([
    'Task Version',
    base.taskVersion || '-',
    target.taskVersion || '-',
    deltas?.taskVersionChanged ? chalk.yellow('CHANGED') : chalk.gray('unchanged'),
  ]);
  if (base.failureReason || target.failureReason) {
    overview.push([
      'Failure Reason',
      base.failureReason || '-',
      target.failureReason ? chalk.red(target.failureReason) : '-',
      base.failureReason !== target.failureReason ? chalk.yellow('CHANGED') : chalk.gray('unchanged'),
    ]);
  }
  if (base.errorMessage || target.errorMessage) {
    overview.push([
      'Error',
      truncateLine(base.errorMessage, 48),
      target.errorMessage ? chalk.red(truncateLine(target.errorMessage, 48)) : '-',
      '-',
    ]);
  }
  console.log(overview.toString());

  // Root-cause clues
  const bullets = summaryBullets ?? [];
  if (bullets.length > 0) {
    console.log('');
    console.log(chalk.bold(`Root-Cause Clues (${bullets.length})`));
    for (const bullet of bullets) {
      const text = lang === 'en' ? bullet.en || bullet.zh : bullet.zh || bullet.en;
      console.log(
        `  ${colorSeverityBadge(bullet.severity)} ${chalk.cyan(bullet.code)}: ${redactCredentialText(text)}`,
      );
    }
  }

  // Parameter diffs
  const params = paramDiffs ?? [];
  if (params.length > 0) {
    console.log('');
    console.log(chalk.bold(`Parameter Diffs (${params.length})`));
    const paramTable = new Table({
      head: ['Path', 'Kind', 'Base', 'Target'],
      style: { head: ['cyan'] },
    });
    for (const entry of params) {
      const kindLabel =
        entry.kind === 'added'
          ? chalk.green(entry.kind)
          : entry.kind === 'removed'
            ? chalk.red(entry.kind)
            : chalk.yellow(entry.kind);
      paramTable.push([
        entry.path,
        kindLabel,
        stringifyParamValue(entry.baseValue, entry.redacted),
        stringifyParamValue(entry.targetValue, entry.redacted),
      ]);
    }
    console.log(paramTable.toString());
  }

  // Log diff hunks
  if (logDiff) {
    console.log('');
    console.log(chalk.bold('Log Diff'));
    console.log(
      chalk.gray(
        `  base=${logDiff.baseTotalLines} lines${logDiff.baseTruncated ? ' (truncated)' : ''}  ` +
          `target=${logDiff.targetTotalLines} lines${logDiff.targetTruncated ? ' (truncated)' : ''}  `,
      ) +
        chalk.green(`+${logDiff.addedLines}`) +
        ' ' +
        chalk.red(`-${logDiff.removedLines}`) +
        chalk.gray(
          ` =${logDiff.unchangedCount}  [${logDiff.normalized ? 'normalized' : 'raw'}]`,
        ),
    );
    if (logDiff.baseLogsPurged || logDiff.targetLogsPurged) {
      console.log(
        chalk.yellow(
          `  ⚠ Purged logs: base=${logDiff.baseLogsPurged ? 'yes' : 'no'}, target=${logDiff.targetLogsPurged ? 'yes' : 'no'}`,
        ),
      );
    }
    if (logDiff.firstDivergence) {
      const fd = logDiff.firstDivergence;
      console.log(
        chalk.yellow(
          `  First divergence: base L${fd.baseLineNumber ?? '-'} / target L${fd.targetLineNumber ?? '-'}`,
        ),
      );
    }

    const hunks = logDiff.hunks ?? [];
    if (hunks.length === 0) {
      console.log(chalk.gray('  No log differences found.'));
    } else {
      for (const hunk of hunks) {
        console.log(chalk.cyan(hunk.header));
        for (const line of hunk.lines ?? []) {
          const safe = redactCredentialText(line.content);
          if (line.type === 'add') {
            console.log(chalk.green(`+ ${safe}`));
          } else if (line.type === 'remove') {
            console.log(chalk.red(`- ${safe}`));
          } else {
            console.log(chalk.gray(`  ${safe}`));
          }
        }
      }
    }
  }
}

export function execDiffCommand(): Command {
  return new Command('exec-diff')
    .description(
      'Compare two task executions (status, duration delta, params, root-cause clues, and normalized log diff hunks)',
    )
    .argument(
      '<firstId>',
      'Baseline execution ID (or task ID when --last-success is set)',
    )
    .argument('<secondId>', 'Target execution ID')
    .option(
      '--last-success',
      'Compare target execution against the task\'s most recent prior successful run (args: <taskId> <executionId>)',
    )
    .option(
      '--max-lines <n>',
      'Max log lines per side for diff (50-1500, default: 1500)',
      intOption('--max-lines', 50, 1500),
    )
    .option(
      '--context <n>',
      'Context lines around each diff hunk (0-20, default: 3)',
      intOption('--context', 0, 20),
    )
    .option(
      '--no-normalize',
      'Disable timestamp/UUID/memory-address normalization before log diffing',
    )
    .option(
      '--lang <lang>',
      'Root-cause clue language: zh | en (default: zh)',
      parseBriefingLang,
      'zh',
    )
    .option('--json', 'Emit raw JSON diff report (CI-consumable)')
    .action(
      async (
        firstIdRaw: string,
        secondIdRaw: string,
        opts: {
          lastSuccess?: boolean;
          maxLines?: number;
          context?: number;
          normalize?: boolean;
          lang: OpsBriefingLang;
          json?: boolean;
        },
      ) => {
        const firstId = requireNonBlank(
          firstIdRaw,
          opts.lastSuccess ? '<taskId>' : '<baseId>',
        );
        const secondId = requireNonBlank(
          secondIdRaw,
          opts.lastSuccess ? '<executionId>' : '<targetId>',
        );

        const diffParams: Record<string, string | number | undefined> = {};
        if (opts.maxLines !== undefined) diffParams.maxLogLines = opts.maxLines;
        if (opts.context !== undefined) diffParams.contextLines = opts.context;
        if (opts.normalize === false) diffParams.normalizeLogs = 'false';

        const spinner = ora(
          opts.lastSuccess
            ? `Comparing execution ${secondId} with last success of task ${firstId}…`
            : `Comparing executions ${firstId} -> ${secondId}…`,
        ).start();

        try {
          if (opts.lastSuccess) {
            const data = await get<CompareLastSuccessResponse>(
              `/tasks/${encodeURIComponent(firstId)}/executions/${encodeURIComponent(secondId)}/compare-last-success`,
              diffParams,
            );
            spinner.stop();
            if (opts.json) {
              console.log(JSON.stringify(data));
              return;
            }
            if (!data.hasBaseline || !data.base || !data.deltas || !data.logDiff) {
              const notice =
                opts.lang === 'en'
                  ? data.messageEn || data.message || 'No prior successful baseline execution found.'
                  : data.message || data.messageEn || 'No prior successful baseline execution found.';
              console.log(chalk.yellow(`⚠ ${notice}`));
              if (data.target) {
                console.log(
                  chalk.gray(
                    `  Target: ${data.target.id}  task=${data.target.taskName || data.target.taskId}  ` +
                      `status=${data.target.status}  duration=${formatDurationMs(data.target.durationMs)}`,
                  ),
                );
              }
              return;
            }
            renderExecutionDiff(
              {
                base: data.base,
                target: data.target,
                deltas: data.deltas,
                paramDiffs: data.paramDiffs ?? [],
                logDiff: data.logDiff,
                summaryBullets: data.summaryBullets ?? [],
              },
              opts.lang,
            );
            return;
          }

          const data = await get<ExecutionDiffResponse>('/tasks/executions/compare', {
            baseId: firstId,
            targetId: secondId,
            ...diffParams,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          renderExecutionDiff(data, opts.lang);
        } catch (e: unknown) {
          emitError('Failed to compare task executions', e, { spinner, json: opts.json });
        }
      },
    );
}

// ---------------------------------------------------------------------------
// Command 3: acf arena
// ---------------------------------------------------------------------------

function renderArenaComparison(data: ArenaCompareResponse): void {
  const summary = data.summary ?? {
    succeededCount: 0,
    failedCount: 0,
    totalWallMs: 0,
  };
  const results = data.results ?? [];

  console.log(
    `${chalk.bold('Multi-Model Arena')}  ` +
      chalk.green(`ok=${summary.succeededCount}`) +
      '  ' +
      (summary.failedCount > 0
        ? chalk.red(`failed=${summary.failedCount}`)
        : chalk.gray('failed=0')) +
      chalk.gray(`  wall=${formatDurationMs(summary.totalWallMs)}`),
  );

  const benchmarkParts: string[] = [];
  if (summary.fastestModelRef) {
    benchmarkParts.push(`Fastest: ${chalk.green(summary.fastestModelRef)}`);
  }
  if (summary.cheapestModelRef) {
    benchmarkParts.push(`Cheapest: ${chalk.cyan(summary.cheapestModelRef)}`);
  }
  if (benchmarkParts.length > 0) {
    console.log(`  ${benchmarkParts.join('   ')}`);
  }
  if (summary.sideEffects) {
    console.log(
      chalk.gray(
        `  Isolation: toolsDisabled=${summary.sideEffects.toolsDisabled}  sessionMutated=${summary.sideEffects.sessionMutated}`,
      ),
    );
  }
  if (data.sessionId) {
    console.log(
      chalk.gray(
        `  Context Session: ${data.sessionId} (${data.contextMessageCount ?? 0} messages, read-only)`,
      ),
    );
  }

  if (results.length > 0) {
    console.log('');
    const table = new Table({
      head: ['Model', 'Resolved', 'Status', 'Latency', 'TTFT', 'Tokens (in/out)', 'Est. Cost', 'Badges'],
      style: { head: ['cyan'] },
    });
    for (const r of results) {
      const resolved =
        r.resolvedProvider && r.resolvedModel
          ? `${r.resolvedProvider}/${r.resolvedModel}`
          : r.resolvedModel || r.resolvedProvider || '-';
      const tokens =
        r.promptTokens !== undefined || r.completionTokens !== undefined
          ? `${r.promptTokens ?? '-'} / ${r.completionTokens ?? '-'}`
          : '-';
      const badges: string[] = [];
      if (summary.fastestModelRef && r.modelRef === summary.fastestModelRef) {
        badges.push(chalk.green('FASTEST'));
      }
      if (summary.cheapestModelRef && r.modelRef === summary.cheapestModelRef) {
        badges.push(chalk.cyan('CHEAPEST'));
      }
      table.push([
        r.modelRef,
        resolved,
        r.status === 'ok' ? chalk.green('ok') : chalk.red(r.status),
        formatDurationMs(r.latencyMs),
        formatDurationMs(r.ttftMs),
        tokens,
        formatMicroUsd(r.estimatedCostMicroUsd),
        badges.length > 0 ? badges.join(' ') : '-',
      ]);
    }
    console.log(table.toString());
  }

  for (const r of results) {
    const resolvedSuffix =
      r.resolvedProvider && r.resolvedModel
        ? ` (${r.resolvedProvider}/${r.resolvedModel})`
        : r.resolvedModel
          ? ` (${r.resolvedModel})`
          : '';
    const badges: string[] = [];
    if (summary.fastestModelRef && r.modelRef === summary.fastestModelRef) badges.push('[FASTEST]');
    if (summary.cheapestModelRef && r.modelRef === summary.cheapestModelRef) badges.push('[CHEAPEST]');
    const badgeStr = badges.length > 0 ? ` ${chalk.green(badges.join(' '))}` : '';
    const meta = chalk.gray(
      `latency=${formatDurationMs(r.latencyMs)}, cost=${formatMicroUsd(r.estimatedCostMicroUsd)}`,
    );

    console.log('');
    console.log(`${chalk.bold(`=== ${r.modelRef}${resolvedSuffix} ===`)}${badgeStr}  ${meta}`);
    if (r.status === 'ok') {
      console.log(r.content ? redactCredentialText(r.content) : chalk.gray('(empty response)'));
    } else {
      console.log(
        chalk.red(`Error: ${redactCredentialText(r.errorMessage || 'Model invocation failed')}`),
      );
    }
  }
}

export function arenaCommand(): Command {
  return new Command('arena')
    .description(
      'Run zero-side-effect multi-model parallel comparison with latency/cost benchmarks and outputs',
    )
    .argument('<prompt>', 'Prompt text to compare across models (1-16000 chars)')
    .requiredOption(
      '--models <m1,m2[,m3]>',
      'Comma-separated list of 2-4 model refs or aliases (e.g. fast,balanced,reasoning)',
      parseModelRefsCsv,
    )
    .option(
      '--temperature <n>',
      'Optional sampling temperature override (0-2)',
      parseTemperatureOption,
    )
    .option(
      '--max-tokens <n>',
      'Optional max output tokens per model (1-8192)',
      intOption('--max-tokens', 1, 8192),
    )
    .option('--system-prompt <text>', 'Optional system prompt (max 8000 chars)')
    .option('--session <id>', 'Optional agent session UUID for read-only historical context')
    .option('--json', 'Emit raw JSON comparison report (CI-consumable)')
    .action(
      async (
        promptRaw: string,
        opts: {
          models: string[];
          temperature?: number;
          maxTokens?: number;
          systemPrompt?: string;
          session?: string;
          json?: boolean;
        },
      ) => {
        const prompt = requireNonBlank(promptRaw, '<prompt>');
        if (prompt.length > MAX_ARENA_PROMPT_CHARS) {
          emitUsageError(
            `<prompt> exceeds maximum length of ${MAX_ARENA_PROMPT_CHARS} characters`,
          );
        }

        const body: ArenaCompareRequestBody = {
          prompt,
          modelRefs: opts.models,
        };
        if (opts.temperature !== undefined) body.temperature = opts.temperature;
        if (opts.maxTokens !== undefined) body.maxTokens = opts.maxTokens;
        if (opts.systemPrompt !== undefined) {
          if (opts.systemPrompt.length > MAX_ARENA_SYSTEM_PROMPT_CHARS) {
            emitUsageError(
              `--system-prompt exceeds maximum length of ${MAX_ARENA_SYSTEM_PROMPT_CHARS} characters`,
            );
          }
          body.systemPrompt = opts.systemPrompt;
        }
        if (opts.session !== undefined) {
          body.sessionId = requireNonBlank(opts.session, '--session');
        }

        const spinner = ora(
          `Running arena across ${opts.models.length} models (${opts.models.join(', ')})…`,
        ).start();
        try {
          const data = await post<ArenaCompareResponse>(
            '/agent/arena/compare',
            body,
            ANALYZE_TIMEOUT_MS,
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          renderArenaComparison(data);
        } catch (e: unknown) {
          emitError('Failed to run multi-model arena', e, { spinner, json: opts.json });
        }
      },
    );
}

// ---------------------------------------------------------------------------
// Command 4: acf session-share create | list | revoke
// ---------------------------------------------------------------------------

export function sessionShareCommand(): Command {
  const cmd = new Command('session-share').description(
    'Create, list, and revoke read-only sanitized snapshots of agent sessions',
  );

  // acf session-share create <sessionId> [--expires-hours 24] [--note "..."]
  cmd
    .command('create <sessionId>')
    .description(
      'Create a frozen sanitized read-only share snapshot for a session (plaintext token shown ONCE)',
    )
    .option(
      '--expires-hours <n>',
      'Optional expiration window in hours (1-720; omit for no automatic expiry)',
      intOption('--expires-hours', 1, 720),
    )
    .option('--note <text>', 'Optional share note (max 2000 chars)')
    .option('--title <text>', 'Optional custom snapshot title (max 200 chars)')
    .option(
      '--include-tool-outputs',
      'Include sanitized tool call arguments and outputs in the snapshot',
    )
    .option(
      '--visibility <mode>',
      'Share visibility: authenticated_team | private_link',
      parseShareVisibility,
    )
    .option('--json', 'Emit raw JSON response including one-time shareToken (CI-consumable)')
    .action(
      async (
        sessionIdRaw: string,
        opts: {
          expiresHours?: number;
          note?: string;
          title?: string;
          includeToolOutputs?: boolean;
          visibility?: SessionShareVisibility;
          json?: boolean;
        },
      ) => {
        const sessionId = requireNonBlank(sessionIdRaw, '<sessionId>');
        const body: CreateSessionShareRequestBody = {};

        if (opts.expiresHours !== undefined) body.expiresInHours = opts.expiresHours;
        if (opts.note !== undefined) {
          if (opts.note.length > MAX_SHARE_NOTE_CHARS) {
            emitUsageError(
              `--note exceeds maximum length of ${MAX_SHARE_NOTE_CHARS} characters`,
            );
          }
          body.note = opts.note;
        }
        if (opts.title !== undefined) {
          const title = requireNonBlank(opts.title, '--title');
          if (title.length > MAX_SHARE_TITLE_CHARS) {
            emitUsageError(
              `--title exceeds maximum length of ${MAX_SHARE_TITLE_CHARS} characters`,
            );
          }
          body.title = title;
        }
        if (opts.includeToolOutputs) body.includeToolOutputs = true;
        if (opts.visibility !== undefined) body.visibility = opts.visibility;

        const spinner = ora(`Creating share snapshot for session ${sessionId}…`).start();
        try {
          const data = await post<CreateSessionShareResponse>(
            `/agent/sessions/${encodeURIComponent(sessionId)}/shares`,
            body,
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }

          console.log(chalk.green('✓ Session share snapshot created'));
          console.log(
            chalk.bold(
              chalk.yellow(
                '⚠ Save this plaintext share token NOW — it is shown ONLY ONCE and is never retrievable again!',
              ),
            ),
          );
          console.log(`  Share ID    : ${data.share.id}`);
          console.log(`  Share Token : ${chalk.bold(chalk.cyan(data.shareToken))}`);
          console.log(`  Share Path  : ${data.sharePath}`);
          console.log(`  Title       : ${data.share.title || '-'}`);
          console.log(`  Visibility  : ${data.share.visibility}`);
          console.log(
            `  Expires At  : ${data.share.expiresAt ? formatTimestamp(data.share.expiresAt) : 'never (until revoked)'}`,
          );
          console.log(
            `  SHA-256     : ${data.snapshotSha256 || data.share.snapshotSha256 || '-'}`,
          );
          if (data.share.note) {
            console.log(`  Note        : ${redactCredentialText(data.share.note)}`);
          }
        } catch (e: unknown) {
          emitError('Failed to create session share', e, { spinner, json: opts.json });
        }
      },
    );

  // acf session-share list <sessionId>
  cmd
    .command('list <sessionId>')
    .description('List all snapshot share links for an agent session (metadata only, no plaintext tokens)')
    .option('--json', 'Emit raw JSON share list (CI-consumable, no table)')
    .action(async (sessionIdRaw: string, opts: { json?: boolean }) => {
      const sessionId = requireNonBlank(sessionIdRaw, '<sessionId>');
      const spinner = ora(`Fetching shares for session ${sessionId}…`).start();
      try {
        const data = await get<SessionShareListResponse>(
          `/agent/sessions/${encodeURIComponent(sessionId)}/shares`,
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }

        const items = data.items ?? [];
        if (items.length === 0) {
          console.log(chalk.gray('No share links found for this session.'));
          return;
        }

        const table = new Table({
          head: ['Share ID', 'Prefix', 'Status', 'Visibility', 'Views', 'Expires At', 'Title / Note'],
          style: { head: ['cyan'] },
        });
        for (const s of items) {
          const desc = s.note ? `${s.title} — ${truncateLine(s.note, 40)}` : s.title || '-';
          table.push([
            s.id,
            s.tokenPrefix || '-',
            colorShareStatus(s.status),
            s.visibility || '-',
            String(s.viewCount ?? 0),
            s.expiresAt ? formatTimestamp(s.expiresAt) : 'never',
            desc,
          ]);
        }
        console.log(table.toString());
        console.log(chalk.gray(`Total: ${data.total ?? items.length}`));
      } catch (e: unknown) {
        emitError('Failed to list session shares', e, { spinner, json: opts.json });
      }
    });

  // acf session-share revoke <shareId>
  cmd
    .command('revoke <shareId>')
    .description('Immediately revoke an agent session share link (idempotent)')
    .option('--json', 'Emit raw JSON revocation result (CI-consumable)')
    .action(async (shareIdRaw: string, opts: { json?: boolean }) => {
      const shareId = requireNonBlank(shareIdRaw, '<shareId>');
      const spinner = ora(`Revoking session share ${shareId}…`).start();
      try {
        const data = await del<RevokeSessionShareResponse>(
          `/agent/sessions/shares/${encodeURIComponent(shareId)}`,
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }

        if (data.alreadyRevoked) {
          console.log(chalk.yellow(`Session share ${data.id} was already revoked.`));
        } else {
          console.log(chalk.green(`✓ Revoked session share ${data.id}`));
        }
        console.log(
          chalk.gray(
            `  sessionId: ${data.sessionId}  status: ${data.status}  revokedAt: ${formatTimestamp(data.revokedAt)}`,
          ),
        );
      } catch (e: unknown) {
        emitError('Failed to revoke session share', e, { spinner, json: opts.json });
      }
    });

  return cmd;
}

// ---------------------------------------------------------------------------
// Command 5: acf employee-preflight
// ---------------------------------------------------------------------------

function formatIssueMessage(item: PreflightIssueItem, lang: OpsBriefingLang): string {
  const text =
    lang === 'en'
      ? item.messageEn || item.message || item.messageZh || item.code
      : item.messageZh || item.message || item.messageEn || item.code;
  return redactCredentialText(text);
}

function renderEmployeePreflight(
  employeeId: string,
  data: EmployeePreflightResponse,
  opts: { strict?: boolean; lang: OpsBriefingLang },
): void {
  const blockers = data.blockers ?? [];
  const warnings = data.warnings ?? [];
  const toolMatrix = data.toolMatrix ?? [];
  const envChecks = data.envChecks ?? [];

  console.log(
    `${chalk.bold(`Employee Preflight (${employeeId}):`)} ${colorReadiness(data.readiness)}  ` +
      chalk.gray(`score=${typeof data.score === 'number' ? Math.round(data.score) : '-'}/100`),
  );
  console.log(
    `  Summary: ${blockers.length > 0 ? chalk.red(`blockers=${blockers.length}`) : chalk.green('blockers=0')}  ` +
      `${warnings.length > 0 ? chalk.yellow(`warnings=${warnings.length}`) : chalk.gray('warnings=0')}  ` +
      `tools=${toolMatrix.length}  envChecks=${envChecks.length}`,
  );
  if (opts.strict && data.readiness === 'warnings') {
    console.log(
      chalk.yellow('  Strict mode (--strict): warnings promote exit code to 1.'),
    );
  }

  if (blockers.length > 0) {
    console.log('');
    console.log(chalk.bold(chalk.red(`Blockers (${blockers.length})`)));
    for (const item of blockers) {
      console.log(
        `  ${chalk.red('✗')} ${chalk.bold(item.code)}: ${formatIssueMessage(item, opts.lang)}`,
      );
    }
  }

  if (warnings.length > 0) {
    console.log('');
    console.log(chalk.bold(chalk.yellow(`Warnings (${warnings.length})`)));
    for (const item of warnings) {
      console.log(
        `  ${chalk.yellow('!')} ${chalk.bold(item.code)}: ${formatIssueMessage(item, opts.lang)}`,
      );
    }
  }

  if (toolMatrix.length > 0) {
    console.log('');
    console.log(chalk.bold(`Tool Permission Matrix (${toolMatrix.length})`));
    const toolTable = new Table({
      head: ['Tool', 'Tier', 'Decision', 'Reason'],
      style: { head: ['cyan'] },
    });
    for (const row of toolMatrix) {
      toolTable.push([
        row.toolName,
        row.tier || '-',
        colorToolDecision(row.decision),
        row.reason ? truncateLine(row.reason, 64) : '-',
      ]);
    }
    console.log(toolTable.toString());
  }

  if (envChecks.length > 0) {
    console.log('');
    console.log(chalk.bold(`Environment & Credential Checks (${envChecks.length})`));
    const envTable = new Table({
      head: ['Key', 'Kind', 'Status', 'Detail'],
      style: { head: ['cyan'] },
    });
    for (const row of envChecks) {
      envTable.push([
        row.key,
        row.kind || '-',
        colorEnvStatus(row.status),
        row.detail ? truncateLine(row.detail, 64) : '-',
      ]);
    }
    console.log(envTable.toString());
  }

  if (data.inputValidation?.hasSchema) {
    console.log('');
    console.log(
      `${chalk.bold('Input Validation:')} ${data.inputValidation.valid ? chalk.green('valid') : chalk.red('invalid')}`,
    );
    for (const err of data.inputValidation.errors ?? []) {
      console.log(`  ${chalk.red('•')} ${err.field}: ${redactCredentialText(err.message)}`);
    }
  }

  if (data.sandboxPreview) {
    const sb = data.sandboxPreview;
    console.log('');
    console.log(
      `${chalk.bold('Sandbox Preview:')} mode=${sb.mode ?? '-'}  network=${sb.networkMode ?? '-'}  ` +
        `failClosed=${sb.failClosedWhenUnavailable ? 'yes' : 'no'}  matchedPolicies=${sb.matchedPolicyCount ?? 0}`,
    );
  }

  if (data.renderedPromptPreview) {
    const safePreview = redactCredentialText(data.renderedPromptPreview);
    const trimmed =
      safePreview.length > MAX_PROMPT_PREVIEW_CHARS
        ? `${safePreview.slice(0, MAX_PROMPT_PREVIEW_CHARS)}…`
        : safePreview;
    console.log('');
    console.log(
      chalk.bold(`Rendered Prompt Preview (${data.renderedPromptPreview.length} chars)`),
    );
    console.log(chalk.gray(trimmed));
  }
}

export function employeePreflightCommand(): Command {
  return new Command('employee-preflight')
    .description(
      `Run read-only pre-publish readiness preflight for a digital employee (exit 0 ready/warnings, 1 warnings+--strict, ${PREFLIGHT_BLOCKED_EXIT_CODE} blocked)`,
    )
    .argument('<employeeId>', 'Digital employee ID')
    .option('--version <id>', 'Optional employee version ID to preflight')
    .option('--project <id>', 'Optional project ID context for policy & env resolution')
    .option(
      '--sample-inputs <json>',
      'Optional JSON object of sample inputs for schema validation',
      parseSampleInputsJson,
    )
    .option('--sample-prompt <text>', 'Optional sample user prompt to preview rendered instructions')
    .option(
      '--lang <lang>',
      'Issue message language: zh | en (default: zh)',
      parseBriefingLang,
      'zh',
    )
    .option('--strict', 'Treat warnings as failure (exit code 1 instead of 0) for CI/CD gates')
    .option('--json', 'Emit raw JSON preflight report (CI-consumable)')
    .action(
      async (
        employeeIdRaw: string,
        opts: {
          version?: string;
          project?: string;
          sampleInputs?: Record<string, unknown>;
          samplePrompt?: string;
          lang: OpsBriefingLang;
          strict?: boolean;
          json?: boolean;
        },
      ) => {
        const employeeId = requireNonBlank(employeeIdRaw, '<employeeId>');
        const body: EmployeePreflightRequestBody = {};
        if (opts.version !== undefined) body.versionId = requireNonBlank(opts.version, '--version');
        if (opts.project !== undefined) body.projectId = requireNonBlank(opts.project, '--project');
        if (opts.sampleInputs !== undefined) body.sampleInputs = opts.sampleInputs;
        if (opts.samplePrompt !== undefined) body.samplePrompt = opts.samplePrompt;

        const spinner = ora(`Running preflight checks for employee ${employeeId}…`).start();
        try {
          const data = await post<EmployeePreflightResponse>(
            `/employees/${encodeURIComponent(employeeId)}/preflight`,
            body,
          );
          spinner.stop();

          const code = preflightExitCode(data.readiness, Boolean(opts.strict));
          if (opts.json) {
            console.log(JSON.stringify(data));
            process.exitCode = code;
            return;
          }

          renderEmployeePreflight(employeeId, data, {
            strict: opts.strict,
            lang: opts.lang,
          });
          process.exitCode = code;
        } catch (e: unknown) {
          emitError('Failed to run employee preflight', e, { spinner, json: opts.json });
        }
      },
    );
}
