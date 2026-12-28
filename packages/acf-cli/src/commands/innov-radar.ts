/**
 * INNOV-13 — Enterprise Operations Radar & CI/CD Pipeline Generator CLI:
 *
 *   1. `acf radar [--json] [--hours 24]`
 *      Parallel telemetry aggregation across `/ops-briefing/summary`,
 *      `/presence/overview`, and `/agent/kill-switch/active`, rendered as a
 *      high-density single-screen ANSI operations radar (or raw `--json`).
 *
 *   2. `acf init-ci --provider github|gitlab [--output <path>] [--strict]`
 *      Generates enterprise GitHub Actions / GitLab CI gate YAML chaining
 *      `acf doctor`, `acf sop validate`, and `acf employee-preflight`, using
 *      exclusively CI Secrets / env variable references (zero hardcoded keys),
 *      with stdout preview or traversal-safe workspace file write.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Command, InvalidArgumentError } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { formatApiError, get } from '../client.js';
import { intOption } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';
import type { OpsBriefingSummary, OpsBriefingTopFailingTask } from './wave48-ops.js';
import type {
  EmployeePresenceState,
  PresenceActiveSession,
  PresenceEmployeeItem,
  PresenceOverview,
  PresencePersonalNode,
} from './presence.js';

export interface KillSwitchActiveSnapshot {
  anyActive: boolean;
  globalPaused: boolean;
  global: { paused: boolean; reason: string; by: string; at: string } | null;
  activeProjects: Array<{ scopeId: string; paused: boolean; reason: string; by: string; at: string }>;
  activeProjectCount: number;
  checkedAt: string;
}

export interface RadarSourceError {
  source: 'opsBriefing' | 'presence' | 'killSwitch';
  endpoint: string;
  message: string;
}

export type RadarKillSwitchStatus = 'clear' | 'project_paused' | 'global_paused' | 'unknown';

export interface OpsRadarSummaryMetrics {
  healthScore: number | null;
  healthLevel: string;
  killSwitchStatus: RadarKillSwitchStatus;
  activeEmployeeCount: number;
  totalEmployeeCount: number;
  onlinePersonalNodeCount: number;
  totalPersonalNodeCount: number;
  pendingApprovalCount: number;
  topFailingTaskCount: number;
}

export interface OpsRadarSnapshot {
  generatedAt: string;
  windowHours: number;
  degraded: boolean;
  summary: OpsRadarSummaryMetrics;
  opsBriefing: OpsBriefingSummary | null;
  presence: PresenceOverview | null;
  killSwitch: KillSwitchActiveSnapshot | null;
  partialErrors: RadarSourceError[];
}

export interface RenderOpsRadarOptions {
  maxEmployees?: number;
  maxNodes?: number;
  maxFailingTasks?: number;
  maxWaitingSessions?: number;
  barWidth?: number;
}

export const CI_PROVIDERS = ['github', 'gitlab'] as const;
export type CiProvider = (typeof CI_PROVIDERS)[number];

export interface InitCiOptions {
  provider: CiProvider;
  strict?: boolean;
  nodeVersion?: string;
  cliPackage?: string;
}

export interface GeneratedCiPipeline {
  provider: CiProvider;
  defaultPath: string;
  strict: boolean;
  yaml: string;
  requiredSecrets: string[];
  optionalSecrets: string[];
  stages: string[];
}

export interface WriteCiPipelineResult {
  relativePath: string;
  resolvedPath: string;
  bytes: number;
}

const DEFAULT_RADAR_HOURS = 24;
const MIN_RADAR_HOURS = 1;
const MAX_RADAR_HOURS = 168;
const DEFAULT_BAR_WIDTH = 20;
const RADAR_FRAME_WIDTH = 78;

const ACTIVE_EMPLOYEE_STATES: ReadonlySet<EmployeePresenceState> = new Set([
  'waiting_approval',
  'busy',
  'on_duty',
]);
const EMPLOYEE_STATE_ORDER: Record<string, number> = {
  waiting_approval: 0,
  busy: 1,
  on_duty: 2,
  idle: 3,
  offline: 4,
};
const EMPLOYEE_STATE_COLOR: Record<string, (text: string) => string> = {
  waiting_approval: chalk.yellow,
  busy: chalk.green,
  on_duty: chalk.cyan,
};

// Strips ANSI escape sequences and control characters from untrusted server fields.
const ANSI_ESCAPE_RE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]+/g;
const OUTPUT_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

// ---------------------------------------------------------------------------
// Terminal Formatting & Pure Radar Helpers
// ---------------------------------------------------------------------------

function sanitizeTerminalText(value: string | null | undefined, maxLen = 72): string {
  if (!value) return '-';
  const stripped = value.replace(ANSI_ESCAPE_RE, '').replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!stripped) return '-';
  const redacted = redactCredentialText(stripped);
  return redacted.length <= maxLen ? redacted : `${redacted.slice(0, Math.max(1, maxLen - 1))}…`;
}

function formatCompactTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? sanitizeTerminalText(iso, 24) : `${d.toISOString().replace('T', ' ').slice(0, 19)}Z`;
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function scoreColor(score: number): (s: string) => string {
  if (score >= 85) return chalk.green;
  if (score >= 60) return chalk.yellow;
  return chalk.red;
}

function metricCount(label: string, count: number, nonZeroColor: (s: string) => string): string {
  const text = `${label}=${count}`;
  return count > 0 ? nonZeroColor(text) : chalk.gray(text);
}

/** Pure renderer for an ANSI health progress bar (`[████████████████░░░░] 80/100`). */
export function renderHealthProgressBar(score: number, width = DEFAULT_BAR_WIDTH): string {
  const safeWidth = Math.max(4, Math.min(40, Math.floor(width)));
  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  const filledCount = Math.round((clamped / 100) * safeWidth);
  const emptyCount = Math.max(0, safeWidth - filledCount);
  const colorize = scoreColor(clamped);
  const filled = filledCount > 0 ? colorize('█'.repeat(filledCount)) : '';
  const empty = emptyCount > 0 ? chalk.gray('░'.repeat(emptyCount)) : '';
  return `[${filled}${empty}] ${chalk.bold(colorize(`${clamped}/100`))}`;
}

function resolveKillSwitchStatus(killSwitch: KillSwitchActiveSnapshot | null): RadarKillSwitchStatus {
  if (!killSwitch) return 'unknown';
  if (killSwitch.globalPaused) return 'global_paused';
  if (killSwitch.anyActive || (killSwitch.activeProjectCount ?? 0) > 0) return 'project_paused';
  return 'clear';
}

/** Pure renderer for the circuit-breaker / kill-switch status lamp. */
export function formatKillSwitchLamp(killSwitch: KillSwitchActiveSnapshot | null): string {
  const status = resolveKillSwitchStatus(killSwitch);
  if (status === 'unknown') return chalk.yellow('◉ UNKNOWN (kill-switch telemetry unavailable)');
  if (status === 'global_paused' && killSwitch) {
    const reason = sanitizeTerminalText(killSwitch.global?.reason, 48);
    const by = sanitizeTerminalText(killSwitch.global?.by, 20);
    const projCount = killSwitch.activeProjectCount ?? killSwitch.activeProjects?.length ?? 0;
    const projSuffix = projCount > 0 ? chalk.yellow(` +${projCount} project(s)`) : '';
    return `${chalk.bold(chalk.red('● GLOBAL PAUSED'))}  "${reason}" ${chalk.gray(`by ${by}`)}${projSuffix}`;
  }
  if (status === 'project_paused' && killSwitch) {
    const projects = killSwitch.activeProjects ?? [];
    const count = killSwitch.activeProjectCount ?? projects.length;
    const preview = projects.slice(0, 3).map((p) => sanitizeTerminalText(p.scopeId, 24)).join(', ');
    const more = count > 3 ? ` +${count - 3} more` : '';
    const detail = preview ? `  [${preview}${more}]` : '';
    return `${chalk.bold(chalk.yellow(`● PROJECT PAUSED (${count})`))}${chalk.gray(detail)}`;
  }
  return `${chalk.bold(chalk.green('● ARMED / CLEAR'))}${chalk.gray('  (0 active pauses)')}`;
}

function colorHealthLevelBadge(level: string, score: number | null): string {
  const normalized = (level || 'unknown').toLowerCase();
  const map: Record<string, (s: string) => string> = { healthy: chalk.green, attention: chalk.yellow, critical: chalk.red };
  const fn = map[normalized];
  if (fn) return chalk.bold(fn(normalized.toUpperCase()));
  return score === null ? chalk.gray('UNAVAILABLE') : chalk.bold(scoreColor(score)(normalized.toUpperCase()));
}

function colorRadarOverallBadge(snapshot: OpsRadarSnapshot): string {
  if (snapshot.summary.killSwitchStatus === 'global_paused') return chalk.bold(chalk.red('KILL-SWITCH'));
  if (snapshot.summary.healthLevel === 'critical') return chalk.bold(chalk.red('CRITICAL'));
  if (snapshot.degraded) return chalk.bold(chalk.yellow('DEGRADED'));
  const needsAttention =
    snapshot.summary.killSwitchStatus === 'project_paused' ||
    snapshot.summary.healthLevel === 'attention' ||
    snapshot.summary.pendingApprovalCount > 0;
  return needsAttention ? chalk.bold(chalk.yellow('ATTENTION')) : chalk.bold(chalk.green('NOMINAL'));
}

function sortEmployeesForRadar(employees: readonly PresenceEmployeeItem[]): PresenceEmployeeItem[] {
  return [...employees].sort((a, b) =>
    (EMPLOYEE_STATE_ORDER[a.state] ?? 9) - (EMPLOYEE_STATE_ORDER[b.state] ?? 9) ||
    (b.waitingApprovalCount ?? 0) - (a.waitingApprovalCount ?? 0) ||
    (b.activeSessionCount ?? 0) - (a.activeSessionCount ?? 0) ||
    (a.name || a.employeeId).localeCompare(b.name || b.employeeId),
  );
}

function sortPersonalNodesForRadar(nodes: readonly PresencePersonalNode[]): PresencePersonalNode[] {
  const rank = (n: PresencePersonalNode): number => (n.busy ? 0 : n.online ? 1 : 2);
  return [...nodes].sort((a, b) =>
    rank(a) - rank(b) ||
    (b.runningTaskCount ?? 0) - (a.runningTaskCount ?? 0) ||
    (a.name || a.id).localeCompare(b.name || b.id),
  );
}

function sortFailingTasks(tasks: readonly OpsBriefingTopFailingTask[]): OpsBriefingTopFailingTask[] {
  return [...tasks].sort((a, b) => (b.failCount ?? 0) - (a.failCount ?? 0));
}

function sectionRule(title: string): string {
  const prefix = `── ${title} `;
  return `${chalk.bold(chalk.cyan(prefix))}${chalk.gray('─'.repeat(Math.max(4, RADAR_FRAME_WIDTH - prefix.length)))}`;
}

/** Pure helper computing summary KPIs from the three parallel telemetry payloads. */
export function summarizeRadarSnapshot(input: {
  opsBriefing: OpsBriefingSummary | null;
  presence: PresenceOverview | null;
  killSwitch: KillSwitchActiveSnapshot | null;
}): OpsRadarSummaryMetrics {
  const employees = input.presence?.employees ?? [];
  const personalNodes = input.presence?.executors?.personalNodes ?? [];
  const briefingPending = input.opsBriefing?.approvals?.pendingCount ?? 0;
  const presencePending = (input.presence?.activeSessions ?? []).reduce((s, x) => s + (x.pendingApprovalCount ?? 0), 0);
  const rawScore = input.opsBriefing?.healthScore;
  const healthScore =
    typeof rawScore === 'number' && Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : null;

  return {
    healthScore,
    healthLevel: input.opsBriefing?.healthLevel ?? 'unknown',
    killSwitchStatus: resolveKillSwitchStatus(input.killSwitch),
    activeEmployeeCount: employees.filter((e) => ACTIVE_EMPLOYEE_STATES.has(e.state)).length,
    totalEmployeeCount: employees.length,
    onlinePersonalNodeCount: personalNodes.filter((n) => n.online).length,
    totalPersonalNodeCount: personalNodes.length,
    pendingApprovalCount: Math.max(briefingPending, presencePending),
    topFailingTaskCount: input.opsBriefing?.executions?.topFailingTasks?.length ?? 0,
  };
}

function renderBriefingStrip(briefing: OpsBriefingSummary | null, barWidth: number): string[] {
  if (!briefing) {
    return [`${chalk.bold('Health     ')} ${chalk.yellow('unavailable')} ${chalk.gray('(ops-briefing/summary failed)')}`];
  }
  const execs = briefing.executions ?? { total: 0, succeeded: 0, failed: 0, running: 0, passRatePct: 100, topFailingTasks: [] };
  const integ = briefing.integrations ?? { unhealthyMcpCount: 0, failingSubscriptionsCount: 0, deadLetterCount: 0, expiringCredentialsCount: 0 };
  const passRate = typeof execs.passRatePct === 'number' ? execs.passRatePct : 100;
  const passColor = passRate >= 95 ? chalk.green : passRate >= 80 ? chalk.yellow : chalk.red;

  const healthLine =
    `${chalk.bold('Health     ')} ${renderHealthProgressBar(briefing.healthScore ?? 0, barWidth)} ` +
    `${colorHealthLevelBadge(briefing.healthLevel ?? 'unknown', briefing.healthScore ?? 0)}   ` +
    `Execs: pass=${passColor(`${passRate.toFixed(1)}%`)} ` +
    `${chalk.gray('(')}${chalk.green(`ok=${execs.succeeded}`)} ${metricCount('fail', execs.failed, chalk.red)} ${chalk.cyan(`run=${execs.running}`)}${chalk.gray(')')}`;

  const mcpText = integ.unhealthyMcpCount > 0 ? chalk.red(`mcpUnhealthy=${integ.unhealthyMcpCount}`) : chalk.green('mcpUnhealthy=0');
  const integLine =
    `${chalk.bold('Integrations')} ${mcpText}  ` +
    `${metricCount('failingSubs', integ.failingSubscriptionsCount, chalk.yellow)}  ` +
    `${metricCount('deadLetters', integ.deadLetterCount, chalk.yellow)}  ` +
    `${metricCount('expiringCreds', integ.expiringCredentialsCount, chalk.yellow)}`;

  return [healthLine, integLine];
}

function renderPresenceSection(presence: PresenceOverview | null, maxEmployees: number, maxNodes: number): string[] {
  const lines: string[] = [sectionRule('Fleet, Digital Employees & Personal Nodes')];
  if (!presence) {
    lines.push(chalk.yellow('  unavailable (presence/overview failed)'));
    return lines;
  }

  const exec = presence.executors ?? { online: 0, offline: 0, busy: 0, total: 0, heartbeatThresholdSeconds: 60, personalNodes: [] };
  lines.push(
    `${chalk.bold('Executors  ')} ${chalk.green(`online=${exec.online}`)}  ` +
      `${metricCount('busy', exec.busy, chalk.cyan)}  ${metricCount('offline', exec.offline, chalk.red)}  ` +
      `total=${exec.total}${chalk.gray(`  (hb=${exec.heartbeatThresholdSeconds ?? 60}s)`)}`,
  );

  const employees = sortEmployeesForRadar(presence.employees ?? []);
  const activeEmployees = employees.filter((e) => ACTIVE_EMPLOYEE_STATES.has(e.state));
  const counts: Record<string, number> = { waiting_approval: 0, busy: 0, on_duty: 0, idle: 0, offline: 0 };
  for (const e of employees) counts[e.state] = (counts[e.state] ?? 0) + 1;

  const activeHeadline = activeEmployees.length > 0
    ? chalk.green(`active=${activeEmployees.length}/${employees.length}`)
    : chalk.gray(`active=0/${employees.length}`);
  lines.push(
    `${chalk.bold('Employees  ')} ${activeHeadline}  ${chalk.gray('(')}` +
      `${metricCount('busy', counts.busy, chalk.green)}  ${metricCount('waiting', counts.waiting_approval, chalk.yellow)}  ` +
      `${metricCount('on_duty', counts.on_duty, chalk.cyan)}  ${chalk.gray(`idle=${counts.idle}  offline=${counts.offline})`)}`,
  );

  if (activeEmployees.length === 0) {
    lines.push(chalk.gray('  No active digital employees right now.'));
  } else {
    for (const emp of activeEmployees.slice(0, maxEmployees)) {
      const name = padRight(sanitizeTerminalText(emp.name || emp.employeeId, 20), 20);
      const stateBadge = (EMPLOYEE_STATE_COLOR[emp.state] ?? chalk.gray)(`[${emp.state}]`);
      const nodeLabel = emp.boundNodeOnline === true ? chalk.green('node=online') : emp.boundNodeOnline === false ? chalk.red('node=offline') : chalk.gray('node=-');
      lines.push(`  • ${name} ${stateBadge}  sess=${emp.activeSessionCount}  ${metricCount('wait', emp.waitingApprovalCount, chalk.yellow)}  ${nodeLabel}`);
    }
    if (activeEmployees.length > maxEmployees) {
      lines.push(chalk.gray(`  … +${activeEmployees.length - maxEmployees} more active employee(s)`));
    }
  }

  const personalNodes = sortPersonalNodesForRadar(exec.personalNodes ?? []);
  const onlineNodes = personalNodes.filter((n) => n.online).length;
  const busyNodes = personalNodes.filter((n) => n.busy).length;
  const nodeHeadline = onlineNodes > 0 ? chalk.green(`online=${onlineNodes}/${personalNodes.length}`) : chalk.gray(`online=0/${personalNodes.length}`);
  lines.push(`${chalk.bold('Nodes      ')} ${nodeHeadline}  ${metricCount('busy', busyNodes, chalk.cyan)}`);

  if (personalNodes.length === 0) {
    lines.push(chalk.gray('  No personal nodes registered.'));
  } else {
    for (const node of personalNodes.slice(0, maxNodes)) {
      const label = padRight(sanitizeTerminalText(node.name || node.id, 22), 22);
      const statusBadge = node.busy ? chalk.cyan('[online/busy]') : node.online ? chalk.green('[online]') : chalk.red('[offline]');
      const ver = node.clientVersion ? ` v${sanitizeTerminalText(node.clientVersion, 12)}` : '';
      lines.push(`  • ${label} ${statusBadge}  tasks=${node.runningTaskCount ?? 0}  ${chalk.gray(`${node.capabilityProfile}${ver}`)}`);
    }
    if (personalNodes.length > maxNodes) {
      lines.push(chalk.gray(`  … +${personalNodes.length - maxNodes} more personal node(s)`));
    }
  }
  return lines;
}

function renderApprovalsAndFailuresSection(snapshot: OpsRadarSnapshot, maxFailingTasks: number, maxWaitingSessions: number): string[] {
  const lines: string[] = [sectionRule('Approvals & Top Failing Tasks')];
  const waitingSessions: PresenceActiveSession[] = (snapshot.presence?.activeSessions ?? []).filter(
    (s) => (s.pendingApprovalCount ?? 0) > 0 || s.status === 'waiting_approval',
  );
  const pendingCount = snapshot.summary.pendingApprovalCount;
  const oldestMin = snapshot.opsBriefing?.approvals?.oldestPendingMinutes;
  const oldestSuffix = typeof oldestMin === 'number' && Number.isFinite(oldestMin) ? chalk.gray(`  oldest=${oldestMin}m`) : '';
  const waitSessSuffix = waitingSessions.length > 0 ? `  ${chalk.yellow(`waitingSessions=${waitingSessions.length}`)}` : '';
  const pendingText = pendingCount > 0 ? chalk.bold(chalk.yellow(`pending=${pendingCount}`)) : chalk.green('pending=0 (clear)');

  lines.push(`${chalk.bold('Approvals  ')} ${pendingText}${oldestSuffix}${waitSessSuffix}`);
  for (const sess of waitingSessions.slice(0, maxWaitingSessions)) {
    const actor = sanitizeTerminalText(sess.employeeName || sess.employeeId || '-', 16);
    const title = sanitizeTerminalText(sess.title || sess.sessionId, 34);
    const waitingFor = sess.waitingFor ? chalk.gray(` (${sanitizeTerminalText(sess.waitingFor, 24)})`) : '';
    lines.push(`  • ${chalk.yellow(actor)}  ${title}  ${chalk.yellow(`pending=${sess.pendingApprovalCount}`)}${waitingFor}`);
  }
  if (waitingSessions.length > maxWaitingSessions) {
    lines.push(chalk.gray(`  … +${waitingSessions.length - maxWaitingSessions} more waiting session(s)`));
  }

  const failingTasks = sortFailingTasks(snapshot.opsBriefing?.executions?.topFailingTasks ?? []);
  if (!snapshot.opsBriefing) {
    lines.push(`${chalk.bold('Failures   ')} ${chalk.gray('unavailable')}`);
  } else if (failingTasks.length === 0) {
    lines.push(`${chalk.bold('Failures   ')} ${chalk.green('0 failing tasks')} ${chalk.gray(`in last ${snapshot.windowHours}h`)}`);
  } else {
    lines.push(`${chalk.bold('Failures   ')} ${chalk.red(`Top ${Math.min(maxFailingTasks, failingTasks.length)} of ${failingTasks.length} failing task(s)`)}`);
    for (const task of failingTasks.slice(0, maxFailingTasks)) {
      const taskName = sanitizeTerminalText(task.taskName || task.taskId, 24);
      const taskId = sanitizeTerminalText(task.taskId, 18);
      const errText = sanitizeTerminalText(task.lastError, 46);
      lines.push(`  • ${chalk.bold(chalk.red(`[${task.failCount}x]`))} ${taskName} ${chalk.gray(`(${taskId})`)} — ${chalk.gray(errText)}`);
    }
  }
  return lines;
}

/** Pure single-screen ANSI operations radar renderer. */
export function renderOpsRadar(snapshot: OpsRadarSnapshot, opts: RenderOpsRadarOptions = {}): string {
  const lines: string[] = [
    chalk.cyan(`╔${'═'.repeat(RADAR_FRAME_WIDTH - 2)}╗`),
    `${chalk.cyan('║')}  ${chalk.bold(chalk.cyan('ACF OPS RADAR'))}  ${chalk.gray('│')}  ` +
      `Window: ${chalk.bold(`${snapshot.windowHours}h`)}  ${chalk.gray('│')}  ` +
      `${chalk.gray(formatCompactTimestamp(snapshot.generatedAt))}  ${chalk.gray('│')}  ` +
      `STATUS: ${colorRadarOverallBadge(snapshot)}`,
    chalk.cyan(`╚${'═'.repeat(RADAR_FRAME_WIDTH - 2)}╝`),
    ...renderBriefingStrip(snapshot.opsBriefing, opts.barWidth ?? DEFAULT_BAR_WIDTH),
    `${chalk.bold('Kill-Switch')} ${formatKillSwitchLamp(snapshot.killSwitch)}`,
    '',
    ...renderPresenceSection(snapshot.presence, opts.maxEmployees ?? 5, opts.maxNodes ?? 4),
    '',
    ...renderApprovalsAndFailuresSection(snapshot, opts.maxFailingTasks ?? 5, opts.maxWaitingSessions ?? 3),
  ];

  const backendDegraded = [
    ...(snapshot.opsBriefing?.degradedSections ?? []).map((s) => `briefing:${s}`),
    ...(snapshot.presence?.degradedSections ?? []).map((s) => `presence:${s}`),
  ];
  if (snapshot.partialErrors.length > 0 || backendDegraded.length > 0) {
    lines.push('', sectionRule('Degraded Telemetry Notice'));
    for (const err of snapshot.partialErrors) {
      lines.push(`  ${chalk.yellow('⚠')} ${chalk.yellow(err.endpoint)} — ${chalk.gray(sanitizeTerminalText(err.message, 84))}`);
    }
    if (backendDegraded.length > 0) {
      lines.push(`  ${chalk.yellow('⚠')} Backend degraded sections: ${chalk.gray(backendDegraded.join(', '))}`);
    }
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Parallel Radar Telemetry Aggregator
// ---------------------------------------------------------------------------

function extractSettled<T>(
  result: PromiseSettledResult<T>,
  source: RadarSourceError['source'],
  endpoint: string,
  partialErrors: RadarSourceError[],
  rawErrors: unknown[],
): T | null {
  if (result.status === 'fulfilled') return result.value;
  rawErrors.push(result.reason);
  partialErrors.push({ source, endpoint, message: redactCredentialText(formatApiError(result.reason)) });
  return null;
}

/**
 * Fetches `/ops-briefing/summary`, `/presence/overview`, and `/agent/kill-switch/active`
 * in parallel. Tolerates partial endpoint failures; rethrows the first error only
 * when all three requests fail.
 */
export async function fetchOpsRadarSnapshot(windowHours: number): Promise<OpsRadarSnapshot> {
  const [briefingRes, presenceRes, killSwitchRes] = await Promise.allSettled([
    get<OpsBriefingSummary>('/ops-briefing/summary', { windowHours }),
    get<PresenceOverview>('/presence/overview'),
    get<KillSwitchActiveSnapshot>('/agent/kill-switch/active'),
  ]);

  const partialErrors: RadarSourceError[] = [];
  const rawErrors: unknown[] = [];
  const opsBriefing = extractSettled(briefingRes, 'opsBriefing', '/ops-briefing/summary', partialErrors, rawErrors);
  const presence = extractSettled(presenceRes, 'presence', '/presence/overview', partialErrors, rawErrors);
  const killSwitch = extractSettled(killSwitchRes, 'killSwitch', '/agent/kill-switch/active', partialErrors, rawErrors);

  if (opsBriefing === null && presence === null && killSwitch === null) {
    throw rawErrors[0];
  }

  const summary = summarizeRadarSnapshot({ opsBriefing, presence, killSwitch });
  const degraded =
    partialErrors.length > 0 ||
    Boolean(opsBriefing?.degradedSections?.length) ||
    Boolean(presence?.degraded) ||
    Boolean(presence?.degradedSections?.length);

  return {
    generatedAt: opsBriefing?.generatedAt || presence?.checkedAt || killSwitch?.checkedAt || new Date().toISOString(),
    windowHours: opsBriefing?.windowHours ?? windowHours,
    degraded,
    summary,
    opsBriefing,
    presence,
    killSwitch,
    partialErrors,
  };
}

// ---------------------------------------------------------------------------
// Pure CI/CD Pipeline Generator & Traversal-Safe Output Writer
// ---------------------------------------------------------------------------

export function parseCiProvider(raw: string): CiProvider {
  const normalized = raw.trim().toLowerCase();
  if (!(CI_PROVIDERS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(`--provider must be one of: ${CI_PROVIDERS.join(' | ')} (got "${raw}")`);
  }
  return normalized as CiProvider;
}

export function defaultCiOutputPath(provider: CiProvider): string {
  return provider === 'github' ? '.github/workflows/acf-gate.yml' : '.gitlab-ci.yml';
}

/**
 * Validates and resolves `--output <path>` strictly inside `baseDir`.
 * Rejects blank inputs, control characters, absolute paths, Windows drive
 * paths, and any `..` traversal segment before touching the filesystem.
 */
export function resolveSafeOutputPath(
  outputPath: string,
  baseDir: string = process.cwd(),
): { relativePath: string; resolvedPath: string } {
  const trimmed = outputPath.trim();
  if (!trimmed) throw new UsageError('--output cannot be blank');
  if (OUTPUT_CONTROL_CHARS_RE.test(trimmed)) throw new UsageError('--output contains illegal control characters');

  const isAbsLike =
    path.isAbsolute(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\') || WINDOWS_DRIVE_RE.test(trimmed);
  if (isAbsLike) {
    throw new UsageError(`--output must be a relative path inside the workspace (got "${trimmed}")`);
  }

  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.length === 0 || segments.every((s) => s === '.')) {
    throw new UsageError('--output must target a file path inside the workspace');
  }
  if (segments.includes('..')) {
    throw new UsageError(`Refusing path traversal ("..") in --output: "${trimmed}"`);
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, trimmed);
  const relativePath = path.relative(resolvedBase, resolvedTarget);
  if (!relativePath || relativePath === '.' || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new UsageError(`--output "${trimmed}" resolves outside the current workspace`);
  }
  return { relativePath: relativePath.split(path.sep).join('/'), resolvedPath: resolvedTarget };
}

function isInsideRealDir(realBase: string, candidateRealPath: string): boolean {
  const rel = path.relative(realBase, candidateRealPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function assertNoSymlinkEscape(resolvedBase: string, resolvedTarget: string): Promise<void> {
  const realBase = await fs.realpath(resolvedBase);
  try {
    const targetStat = await fs.lstat(resolvedTarget);
    if (targetStat.isSymbolicLink()) {
      throw new UsageError(`Refusing to write to symlink destination: "${path.relative(resolvedBase, resolvedTarget)}"`);
    }
    if (targetStat.isDirectory()) {
      throw new UsageError(`--output points to an existing directory: "${path.relative(resolvedBase, resolvedTarget)}"`);
    }
  } catch (err: unknown) {
    if (err instanceof UsageError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  let probe = path.dirname(resolvedTarget);
  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      if (!isInsideRealDir(realBase, realProbe)) {
        throw new UsageError(`Refusing to write through symlink escaping workspace: "${probe}"`);
      }
      break;
    } catch (err: unknown) {
      if (err instanceof UsageError) throw err;
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
}

/** Safely writes generated CI YAML to a relative workspace path with traversal & symlink protection. */
export async function writeCiPipelineFile(
  outputPath: string,
  yamlContent: string,
  baseDir: string = process.cwd(),
): Promise<WriteCiPipelineResult> {
  const resolvedBase = path.resolve(baseDir);
  const { relativePath, resolvedPath } = resolveSafeOutputPath(outputPath, resolvedBase);

  await assertNoSymlinkEscape(resolvedBase, resolvedPath);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });

  const realBase = await fs.realpath(resolvedBase);
  const realParent = await fs.realpath(path.dirname(resolvedPath));
  if (!isInsideRealDir(realBase, realParent)) {
    throw new UsageError(`Refusing to write outside workspace after directory creation: "${relativePath}"`);
  }

  await fs.writeFile(resolvedPath, yamlContent, { encoding: 'utf-8', mode: 0o644 });
  return { relativePath, resolvedPath, bytes: Buffer.byteLength(yamlContent, 'utf-8') };
}

function buildDoctorShellLines(strict: boolean): string[] {
  // acf doctor requires an ADMIN JWT (ACF_TOKEN); unset ACF_API_KEY so an
  // optional project-level API key cannot shadow ACF_TOKEN and trigger 403.
  if (!strict) return ['set -eu', 'unset ACF_API_KEY', 'acf doctor'];
  return [
    'set -eu',
    'unset ACF_API_KEY',
    'report="$(acf doctor --json)"',
    'printf \'%s\\n\' "$report" | node -e "const r = JSON.parse(require(\'fs\').readFileSync(0, \'utf8\')); if (r.overallState !== \'ok\') { console.error(\'Strict doctor gate failed: overallState=\' + r.overallState); process.exit(1); }"',
  ];
}

function buildSopValidateShellLines(strict: boolean): string[] {
  const validateStep = strict
    ? [
        '    report="$(acf sop validate "$sop_file" --json)"',
        '    printf \'%s\\n\' "$report" | node -e "const r = JSON.parse(require(\'fs\').readFileSync(0, \'utf8\')); if (!r.valid || (Array.isArray(r.warnings) && r.warnings.length > 0)) { console.error(\'Strict SOP gate failed for \' + process.argv[1] + \': errors=\' + (r.errors?.length ?? 0) + \', warnings=\' + (r.warnings?.length ?? 0)); process.exit(1); }" "$sop_file"',
      ]
    : ['    acf sop validate "$sop_file"'];

  return [
    'set -eu',
    'sop_files="$(find . -path \'./node_modules\' -prune -o -path \'./.git\' -prune -o -type f -name \'*.sop.md\' -print)"',
    'if [ -z "$sop_files" ]; then',
    '  echo "No *.sop.md files found; skipping SOP validation."',
    'else',
    '  printf \'%s\\n\' "$sop_files" | while IFS= read -r sop_file; do',
    '    [ -z "$sop_file" ] && continue',
    '    echo "Validating SOP: $sop_file"',
    ...validateStep,
    '  done',
    'fi',
  ];
}

function buildEmployeePreflightShellLines(strict: boolean): string[] {
  // acf employee-preflight requires an ADMIN JWT (ACF_TOKEN); unset
  // ACF_API_KEY so a project-level API key cannot shadow ACF_TOKEN and 403.
  if (strict) {
    return [
      'set -eu',
      'unset ACF_API_KEY',
      'if [ -z "${ACF_EMPLOYEE_ID:-}" ]; then',
      '  echo "Strict mode requires ACF_EMPLOYEE_ID to be configured." >&2',
      '  exit 1',
      'fi',
      'acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict',
    ];
  }
  return [
    'set -eu',
    'unset ACF_API_KEY',
    'if [ -z "${ACF_EMPLOYEE_ID:-}" ]; then',
    '  echo "ACF_EMPLOYEE_ID is not configured; skipping employee preflight."',
    '  exit 0',
    'fi',
    'acf employee-preflight "${ACF_EMPLOYEE_ID}"',
  ];
}

function indentBlock(lines: readonly string[], spaces: number): string {
  const pad = ' '.repeat(spaces);
  return lines.map((line) => `${pad}${line}`).join('\n');
}

function renderGithubActionsYaml(opts: { strict: boolean; nodeVersion: string; cliPackage: string }): string {
  const strictFlag = opts.strict ? ' --strict' : '';
  return `# AutoCodeFlow Enterprise CI/CD Gate (GitHub Actions)
# Generated by: acf init-ci --provider github${strictFlag}
# Required GitHub Secrets:
#   - ACF_API_URL  (control-plane base URL)
#   - ACF_TOKEN    (ADMIN JWT — required by ADMIN/JWT-only gates: acf doctor, acf employee-preflight)
# Optional GitHub Secrets / Variables:
#   - ACF_API_KEY      (optional scoped API key for acf sop validate; falls back to ACF_TOKEN if unset)
#   - ACF_EMPLOYEE_ID  (required when --strict is enabled)
name: AutoCodeFlow Enterprise Gate

on:
  pull_request:
    branches: [main, master]
  push:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: acf-gate-\${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  acf-gate:
    name: ACF Control-Plane, SOP & Employee Preflight Gate
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      ACF_API_URL: \${{ secrets.ACF_API_URL }}
      ACF_TOKEN: \${{ secrets.ACF_TOKEN }}
      ACF_EMPLOYEE_ID: \${{ vars.ACF_EMPLOYEE_ID || secrets.ACF_EMPLOYEE_ID }}
      ACF_CI_STRICT: "${opts.strict ? 'true' : 'false'}"
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js ${opts.nodeVersion}
        uses: actions/setup-node@v4
        with:
          node-version: "${opts.nodeVersion}"

      - name: Install AutoCodeFlow CLI
        run: npm install --global ${opts.cliPackage}

      - name: Verify required CI secrets are configured
        run: |
          set -eu
          if [ -z "\${ACF_API_URL:-}" ] || [ -z "\${ACF_TOKEN:-}" ]; then
            echo "::error::Missing required GitHub Secrets: ACF_API_URL and ACF_TOKEN (ADMIN JWT) must be configured."
            exit 1
          fi

      - name: Control-Plane Doctor Gate (ADMIN JWT)
        run: |
${indentBlock(buildDoctorShellLines(opts.strict), 10)}

      - name: Declarative SOP Validation Gate (ACF_API_KEY or ACF_TOKEN)
        env:
          ACF_API_KEY: \${{ secrets.ACF_API_KEY }}
        run: |
${indentBlock(buildSopValidateShellLines(opts.strict), 10)}

      - name: Digital Employee Preflight Gate (ADMIN JWT)
        run: |
${indentBlock(buildEmployeePreflightShellLines(opts.strict), 10)}
`;
}

function renderGitlabCiYaml(opts: { strict: boolean; nodeVersion: string; cliPackage: string }): string {
  const strictFlag = opts.strict ? ' --strict' : '';
  return `# AutoCodeFlow Enterprise CI/CD Gate (GitLab CI)
# Generated by: acf init-ci --provider gitlab${strictFlag}
# Configure Protected/Masked CI/CD Variables in GitLab:
#   - ACF_API_URL     (Protected)
#   - ACF_TOKEN       (Protected + Masked — ADMIN JWT required for acf doctor & acf employee-preflight)
#   - ACF_API_KEY     (Optional, Protected + Masked — used by acf sop validate when set; falls back to ACF_TOKEN)
#   - ACF_EMPLOYEE_ID (Required when --strict is enabled)
stages:
  - doctor
  - sop-validate
  - employee-preflight

variables:
  ACF_CI_STRICT: "${opts.strict ? 'true' : 'false'}"

.acf-gate-base:
  image: node:${opts.nodeVersion}-alpine
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  before_script:
    - set -eu
    - |
      if [ -z "\${ACF_API_URL:-}" ] || [ -z "\${ACF_TOKEN:-}" ]; then
        echo "Missing required GitLab CI/CD Variables: ACF_API_URL and ACF_TOKEN (ADMIN JWT) must be configured." >&2
        exit 1
      fi
    - npm install --global ${opts.cliPackage}

acf:doctor:
  extends: .acf-gate-base
  stage: doctor
  script:
    - |
${indentBlock(buildDoctorShellLines(opts.strict), 6)}

acf:sop-validate:
  extends: .acf-gate-base
  stage: sop-validate
  needs:
    - acf:doctor
  script:
    - |
${indentBlock(buildSopValidateShellLines(opts.strict), 6)}

acf:employee-preflight:
  extends: .acf-gate-base
  stage: employee-preflight
  needs:
    - acf:sop-validate
  script:
    - |
${indentBlock(buildEmployeePreflightShellLines(opts.strict), 6)}
`;
}

/** Pure deterministic CI/CD gate YAML generator for GitHub Actions and GitLab CI. */
export function generateCiPipeline(options: InitCiOptions): GeneratedCiPipeline {
  const provider = parseCiProvider(options.provider);
  const strict = Boolean(options.strict);
  const nodeVersion = (options.nodeVersion ?? '22').trim() || '22';
  const cliPackage = (options.cliPackage ?? '@autocodeflow/cli').trim() || '@autocodeflow/cli';
  const yaml = provider === 'github'
    ? renderGithubActionsYaml({ strict, nodeVersion, cliPackage })
    : renderGitlabCiYaml({ strict, nodeVersion, cliPackage });

  return {
    provider,
    defaultPath: defaultCiOutputPath(provider),
    strict,
    yaml,
    requiredSecrets: ['ACF_API_URL', 'ACF_TOKEN', 'ACF_EMPLOYEE_ID'],
    optionalSecrets: ['ACF_API_KEY'],
    stages: ['doctor', 'sop-validate', 'employee-preflight'],
  };
}

// ---------------------------------------------------------------------------
// Command Builders & Unified Registration Entrypoint
// ---------------------------------------------------------------------------

export function radarCommand(): Command {
  return new Command('radar')
    .description(
      'Single-screen ANSI operations radar aggregating ops briefing, live presence, and kill-switch status in parallel',
    )
    .option(
      '--hours <n>',
      `Lookback window in hours for ops briefing (${MIN_RADAR_HOURS}-${MAX_RADAR_HOURS}, default: ${DEFAULT_RADAR_HOURS})`,
      intOption('--hours', MIN_RADAR_HOURS, MAX_RADAR_HOURS),
      DEFAULT_RADAR_HOURS,
    )
    .option('--json', 'Emit aggregated radar snapshot as raw JSON (CI-consumable)')
    .action(async (opts: { hours: number; json?: boolean }) => {
      const spinner = ora(`Scanning ops radar telemetry (${opts.hours}h window)…`).start();
      try {
        const snapshot = await fetchOpsRadarSnapshot(opts.hours);
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(snapshot));
          return;
        }
        console.log(renderOpsRadar(snapshot));
      } catch (e: unknown) {
        emitError('Failed to fetch ops radar telemetry', e, { spinner, json: opts.json });
      }
    });
}

export function initCiCommand(): Command {
  return new Command('init-ci')
    .description(
      'Generate enterprise GitHub Actions or GitLab CI gate YAML chaining acf doctor, acf sop validate, and acf employee-preflight',
    )
    .requiredOption('--provider <provider>', `Target CI provider: ${CI_PROVIDERS.join(' | ')}`, parseCiProvider)
    .option('-o, --output <path>', 'Safe relative path inside workspace to write YAML (omit to preview on stdout)')
    .option('--strict', 'Enable strict CI gate (fail on warnings in doctor & sop validate, pass --strict to acf employee-preflight)')
    .option('--json', 'Emit machine-readable generation metadata as JSON')
    .action(async (opts: { provider: CiProvider; output?: string; strict?: boolean; json?: boolean }) => {
      try {
        const generated = generateCiPipeline({ provider: opts.provider, strict: Boolean(opts.strict) });
        if (opts.output === undefined) {
          if (opts.json) {
            console.log(JSON.stringify({ ok: true, mode: 'preview', ...generated }));
            return;
          }
          process.stdout.write(generated.yaml);
          return;
        }

        const written = await writeCiPipelineFile(opts.output, generated.yaml, process.cwd());
        if (opts.json) {
          console.log(
            JSON.stringify({
              ok: true,
              mode: 'written',
              provider: generated.provider,
              output: written.relativePath,
              resolvedPath: written.resolvedPath,
              bytes: written.bytes,
              strict: generated.strict,
              stages: generated.stages,
              requiredSecrets: generated.requiredSecrets,
              optionalSecrets: generated.optionalSecrets,
            }),
          );
          return;
        }

        console.log(
          `${chalk.bold(chalk.green('✓'))} Generated ${chalk.bold(generated.provider)} CI gate at ${chalk.cyan(written.relativePath)} ${chalk.gray(`(${written.bytes} bytes, strict=${generated.strict})`)}`,
        );
        console.log(chalk.gray(`  Stages  : ${generated.stages.join(' -> ')}`));
        console.log(chalk.gray(`  Secrets : ${generated.requiredSecrets.join(', ')} (optional: ${generated.optionalSecrets.join(', ')}; never hardcoded)`));
      } catch (e: unknown) {
        if (e instanceof UsageError && !opts.json) emitUsageError(e.message);
        emitError('Failed to generate CI pipeline', e, { json: opts.json });
      }
    });
}

/** Registers INNOV-13 commands (`acf radar` and `acf init-ci`) on a Commander root program. */
export function registerInnovRadarCommands(program: Command): void {
  program.addCommand(radarCommand());
  program.addCommand(initCiCommand());
}
