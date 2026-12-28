/**
 * Wave 55 CLI-1 — `acf approval watch`: Real-time pending approval watcher.
 *
 * Polls control-plane pending approval queues on a configurable `--interval <sec>`,
 * enriches risk tiers and employee/requester metadata, tracks newly arrived pending
 * approvals across ticks (without duplicate noise), prints risk badges + requester
 * + accurate source-specific CLI commands or Web review paths, and handles
 * SIGINT/SIGTERM cleanly.
 *
 * Real endpoints polled (via Promise.allSettled fail-open aggregation):
 *   - GET /app-deployments/approvals/pending   (deployment approvals -> `acf approval approve <id>`)
 *   - GET /agent/approvals/pending             (agent tool approvals -> `acf employee approve <sid> <key>`)
 *   - GET /approval-center/items               (unified center enrichment: grants / decisions -> Web originPath review hints)
 *   - GET /approval-escalation/pending-sla     (server-computed riskLevel & SLA state)
 */
import { Command, InvalidArgumentError } from 'commander';
import chalk from 'chalk';
import { get } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitErrorJson, emitUsageError, EXIT_CODES } from '../ui.js';

export const APPROVAL_RISK_TIERS = ['low', 'medium', 'high', 'critical'] as const;
export type ApprovalRiskTier = (typeof APPROVAL_RISK_TIERS)[number];

export const APPROVAL_WATCH_DEFAULT_INTERVAL_SEC = 3;
export const APPROVAL_WATCH_MIN_INTERVAL_SEC = 0.1;
export const APPROVAL_WATCH_MAX_INTERVAL_SEC = 3600;

export interface NormalizedPendingApproval {
  /** Stable deduplication key across poll ticks. */
  key: string;
  /** Primary approval/deployment identifier. */
  id: string;
  /** Source domain: deployment | agent_approval | employee_grant_request | employee_decision. */
  source: string;
  title: string;
  summary: string | null;
  requester: string | null;
  employeeId: string | null;
  sessionId: string | null;
  riskTier: ApprovalRiskTier;
  slaState: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  /** Exact runnable CLI approve command, or null when the source requires Web console review. */
  approveCommand: string | null;
  /** Exact runnable CLI reject/deny command, or null when the source requires Web console review. */
  rejectCommand: string | null;
  /** Web console route for reviewing/deciding this approval source (e.g. /employees, /employee-decisions). */
  originPath?: string | null;
  /** Human-readable review guidance when no direct CLI approve/reject command applies. */
  reviewHint?: string | null;
}

export interface ApprovalActionHints {
  approveCommand: string | null;
  rejectCommand: string | null;
  originPath: string | null;
  reviewHint: string | null;
}

const DEFAULT_SOURCE_ORIGIN_PATH: Readonly<Record<string, string>> = {
  deployment: '/deployments',
  app_deployment: '/deployments',
  agent_approval: '/agent-sessions',
  employee_grant_request: '/employees',
  employee_decision: '/employee-decisions',
};

/**
 * Resolve accurate approve/reject CLI commands or Web review guidance for a pending approval.
 *
 * CRITICAL: `acf approval approve|reject <id>` ONLY calls
 * `POST /app-deployments/:id/approval/approve|reject`. Never emit it for
 * non-deployment approval-center items (`employee_grant_request`, `employee_decision`,
 * unmatched `agent_approval` without `sessionId`), where it would always fail 400/404.
 */
export function resolveApprovalActionHints(input: {
  source: string;
  id: string;
  sessionId?: string | null;
  approvalKey?: string | null;
  originPath?: string | null;
}): ApprovalActionHints {
  const rawOrigin = input.originPath?.trim();
  const originPath = rawOrigin
    ? redactCredentialText(rawOrigin)
    : (DEFAULT_SOURCE_ORIGIN_PATH[input.source] ?? '/approval-center');

  if (input.source === 'deployment' || input.source === 'app_deployment') {
    return {
      approveCommand: `acf approval approve ${input.id}`,
      rejectCommand: `acf approval reject ${input.id}`,
      originPath,
      reviewHint: null,
    };
  }

  if (input.source === 'agent_approval') {
    const sid = input.sessionId?.trim() || null;
    const key = (input.approvalKey ?? input.id)?.trim() || '';
    if (sid && key) {
      return {
        approveCommand: `acf employee approve ${sid} ${key}`,
        rejectCommand: `acf employee deny ${sid} ${key}`,
        originPath,
        reviewHint: null,
      };
    }
    return {
      approveCommand: null,
      rejectCommand: null,
      originPath,
      reviewHint: `Review in Web: ${originPath} (or run "acf employee approvals" to resolve sessionId)`,
    };
  }

  if (input.source === 'employee_decision') {
    return {
      approveCommand: null,
      rejectCommand: null,
      originPath,
      reviewHint: `Review in Web: ${originPath}`,
    };
  }

  if (input.source === 'employee_grant_request') {
    const suffix = originPath === '/approval-center' ? '' : ' (or /approval-center)';
    return {
      approveCommand: null,
      rejectCommand: null,
      originPath,
      reviewHint: `Review in Web: ${originPath}${suffix}`,
    };
  }

  const suffix = originPath === '/approval-center' ? '' : ' (or /approval-center)';
  return {
    approveCommand: null,
    rejectCommand: null,
    originPath,
    reviewHint: `Review in Web: ${originPath}${suffix}`,
  };
}

export interface ApprovalWatchPollResult {
  items: NormalizedPendingApproval[];
  degradedSources: string[];
}

export interface ApprovalWatchOptions {
  interval: number;
  employee?: string;
  risk?: ApprovalRiskTier[];
  once?: boolean;
  json?: boolean;
  ndjson?: boolean;
}

export interface ApprovalWatchDeps {
  fetchApprovals?: () => Promise<ApprovalWatchPollResult>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  writeStdout?: (chunk: string) => void;
  writeStderr?: (chunk: string) => void;
  signal?: AbortSignal;
  /** Optional test ceiling to bound continuous polling iterations. */
  maxPolls?: number;
}

export interface ApprovalWatchOutcome {
  exitCode: number;
  polls: number;
  emittedArrivals: number;
  resolvedCount: number;
  stoppedBy: 'once' | 'max_polls' | 'signal';
}

interface RawDeploymentApproval {
  id: string;
  applicationId?: string | null;
  applicationName?: string | null;
  executorId?: string | null;
  deployedVersion?: string | null;
  environment?: string | null;
  status?: string;
  riskLevel?: string | null;
  riskTier?: string | null;
  employeeId?: string | null;
  approvalMeta?: { requestedBy?: string | number | null; reason?: string | null } | null;
  statusMessage?: string | null;
  createdAt?: string | null;
}

interface RawAgentApproval {
  approvalKey: string;
  sessionId: string;
  sessionTitle?: string | null;
  toolName: string;
  reason?: string | null;
  preview?: string | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  employeeId?: string | null;
  requestedBy?: string | null;
  riskLevel?: string | null;
}

interface RawApprovalCenterItem {
  source: string;
  id: string;
  entityId?: string | null;
  title: string;
  summary?: string | null;
  requesterId?: string | null;
  employeeId?: string | null;
  sessionId?: string | null;
  approvalKey?: string | null;
  originPath?: string | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  ageSeconds?: number;
  riskLevel?: string | null;
}

interface RawPendingSlaItem {
  approvalId: string;
  toolName?: string;
  riskLevel?: string;
  slaState?: string;
  elapsedMinutes?: number;
}

const CRITICAL_RISK_RE =
  /\b(rm\s+-rf|drop\s+table|drop\s+database|truncate\s+table|format|wipe|destroy|kill[-_ ]?switch|prod(?:uction)?[-_ ]?delete|force[-_ ]?push)\b/i;
const HIGH_RISK_RE =
  /\b(deploy|upgrade|rollback|delete|remove|exec|shell|bash|sudo|chmod|chown|prod|production|secret|credential|rotate|revoke|write[-_ ]?file|migrate|restart)\b/i;
const MEDIUM_RISK_RE =
  /\b(update|patch|create|apply|post|put|send|trigger|assign|grant|modify|edit|install)\b/i;

export function parseApprovalIntervalSec(raw: string): number {
  const trimmed = String(raw ?? '').trim();
  const n = Number(trimmed);
  if (
    trimmed === '' ||
    !Number.isFinite(n) ||
    n < APPROVAL_WATCH_MIN_INTERVAL_SEC ||
    n > APPROVAL_WATCH_MAX_INTERVAL_SEC
  ) {
    throw new InvalidArgumentError(
      `--interval must be a number of seconds between ${APPROVAL_WATCH_MIN_INTERVAL_SEC} and ${APPROVAL_WATCH_MAX_INTERVAL_SEC} (got "${raw}")`,
    );
  }
  return n;
}

export function parseRiskFilter(raw: string): ApprovalRiskTier[] {
  const parts = String(raw ?? '')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new InvalidArgumentError(
      `--risk must specify at least one tier: ${APPROVAL_RISK_TIERS.join(' | ')}`,
    );
  }
  const out: ApprovalRiskTier[] = [];
  for (const p of parts) {
    if (!(APPROVAL_RISK_TIERS as readonly string[]).includes(p)) {
      throw new InvalidArgumentError(
        `Unknown --risk tier "${p}" — expected one of: ${APPROVAL_RISK_TIERS.join(' | ')}`,
      );
    }
    if (!out.includes(p as ApprovalRiskTier)) {
      out.push(p as ApprovalRiskTier);
    }
  }
  return out;
}

function normalizeRiskTier(raw: string | null | undefined): ApprovalRiskTier | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if ((APPROVAL_RISK_TIERS as readonly string[]).includes(lower)) {
    return lower as ApprovalRiskTier;
  }
  return null;
}

/**
 * Derive a deterministic risk tier when the control plane does not provide an explicit SLA tier.
 */
export function classifyApprovalRisk(input: {
  explicitRisk?: string | null;
  source?: string;
  title?: string | null;
  summary?: string | null;
}): ApprovalRiskTier {
  const explicit = normalizeRiskTier(input.explicitRisk);
  if (explicit) return explicit;

  const haystack = `${input.title ?? ''} ${input.summary ?? ''}`;
  if (CRITICAL_RISK_RE.test(haystack)) return 'critical';
  if (HIGH_RISK_RE.test(haystack)) return 'high';
  if (input.source === 'deployment') return 'medium';
  if (MEDIUM_RISK_RE.test(haystack)) return 'medium';
  return 'low';
}

export function formatRiskBadge(tier: ApprovalRiskTier): string {
  switch (tier) {
    case 'critical':
      return chalk.bgRed.white.bold(' CRITICAL ');
    case 'high':
      return chalk.red.bold('[HIGH]');
    case 'medium':
      return chalk.yellow.bold('[MEDIUM]');
    case 'low':
    default:
      return chalk.cyan('[LOW]');
  }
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

/**
 * Fetch and normalize pending approvals across control-plane approval queues.
 */
export async function fetchPendingApprovalsFromApi(): Promise<ApprovalWatchPollResult> {
  const [deployRes, agentRes, centerRes, slaRes] = await Promise.allSettled([
    get<{ data?: RawDeploymentApproval[]; items?: RawDeploymentApproval[] } | RawDeploymentApproval[]>(
      '/app-deployments/approvals/pending',
      { page: 1, pageSize: 100 },
    ),
    get<{ items?: RawAgentApproval[] }>('/agent/approvals/pending', { limit: 200 }),
    get<{ items?: RawApprovalCenterItem[] }>('/approval-center/items', {
      page: 1,
      pageSize: 50,
    }),
    get<{ items?: RawPendingSlaItem[] }>('/approval-escalation/pending-sla'),
  ]);

  const degradedSources: string[] = [];
  let succeededCount = 0;
  let firstError: unknown = null;

  const recordFailure = (name: string, reason: unknown): void => {
    degradedSources.push(name);
    if (firstError === null) firstError = reason;
  };

  let deployments: RawDeploymentApproval[] = [];
  if (deployRes.status === 'fulfilled') {
    succeededCount += 1;
    const raw = deployRes.value;
    deployments = Array.isArray(raw) ? raw : (raw?.data ?? raw?.items ?? []);
  } else {
    recordFailure('deployments', deployRes.reason);
  }

  let agentApprovals: RawAgentApproval[] = [];
  if (agentRes.status === 'fulfilled') {
    succeededCount += 1;
    agentApprovals = Array.isArray(agentRes.value?.items) ? agentRes.value.items : [];
  } else {
    recordFailure('agent_approvals', agentRes.reason);
  }

  let centerItems: RawApprovalCenterItem[] = [];
  if (centerRes.status === 'fulfilled') {
    succeededCount += 1;
    centerItems = Array.isArray(centerRes.value?.items) ? centerRes.value.items : [];
  } else {
    recordFailure('approval_center', centerRes.reason);
  }

  let slaItems: RawPendingSlaItem[] = [];
  if (slaRes.status === 'fulfilled') {
    succeededCount += 1;
    slaItems = Array.isArray(slaRes.value?.items) ? slaRes.value.items : [];
  } else {
    recordFailure('approval_sla', slaRes.reason);
  }

  if (succeededCount === 0 && firstError !== null) {
    throw firstError;
  }

  // Index SLA enrichment by approvalId and toolName.
  const slaById = new Map<string, RawPendingSlaItem>();
  const slaByTool = new Map<string, RawPendingSlaItem>();
  for (const s of slaItems) {
    if (s.approvalId) slaById.set(s.approvalId, s);
    if (s.toolName && !slaByTool.has(s.toolName)) slaByTool.set(s.toolName, s);
  }

  // Index approval-center enrichment for agent approvals by approvalKey (`id`).
  const centerAgentByKey = new Map<string, RawApprovalCenterItem>();
  for (const c of centerItems) {
    if (c.source === 'agent_approval' && c.id) {
      centerAgentByKey.set(c.id, c);
    }
  }

  const normalized: NormalizedPendingApproval[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: NormalizedPendingApproval): void => {
    if (seenKeys.has(item.key)) return;
    seenKeys.add(item.key);
    normalized.push(item);
  };

  // 1. Deployment approvals (`acf approval approve <id>` / `acf approval reject <id>`)
  for (const d of deployments) {
    if (!d?.id) continue;
    const appLabel = d.applicationName || d.applicationId || d.id.slice(0, 12);
    const title = `Deploy ${appLabel}${d.deployedVersion ? ` v${d.deployedVersion}` : ''}`;
    const summaryRaw = d.approvalMeta?.reason || d.statusMessage || d.environment || null;
    const summary = summaryRaw ? redactCredentialText(String(summaryRaw)) : null;
    const requester =
      d.approvalMeta?.requestedBy !== undefined && d.approvalMeta?.requestedBy !== null
        ? String(d.approvalMeta.requestedBy)
        : null;
    const sla = slaById.get(d.id);
    const riskTier = classifyApprovalRisk({
      explicitRisk: sla?.riskLevel ?? d.riskTier ?? d.riskLevel,
      source: 'deployment',
      title,
      summary,
    });
    const hints = resolveApprovalActionHints({
      source: 'deployment',
      id: d.id,
    });
    pushUnique({
      key: `deployment:${d.id}`,
      id: d.id,
      source: 'deployment',
      title: redactCredentialText(title),
      summary,
      requester,
      employeeId: d.employeeId ?? null,
      sessionId: null,
      riskTier,
      slaState: sla?.slaState ?? null,
      createdAt: d.createdAt ?? null,
      expiresAt: null,
      ...hints,
    });
  }

  // 2. Agent tool approvals (`acf employee approve <sessionId> <approvalKey>`)
  for (const a of agentApprovals) {
    if (!a?.approvalKey) continue;
    const center = centerAgentByKey.get(a.approvalKey);
    const sla =
      (center?.entityId ? slaById.get(center.entityId) : undefined) ??
      slaById.get(a.approvalKey) ??
      slaByTool.get(a.toolName);
    const summaryRaw = a.reason ?? a.preview ?? center?.summary ?? a.sessionTitle ?? null;
    const summary = summaryRaw ? redactCredentialText(String(summaryRaw)) : null;
    const riskTier = classifyApprovalRisk({
      explicitRisk: sla?.riskLevel ?? a.riskLevel ?? center?.riskLevel,
      source: 'agent_approval',
      title: a.toolName,
      summary,
    });
    const sessionId = a.sessionId?.trim() || center?.sessionId?.trim() || null;
    const hints = resolveApprovalActionHints({
      source: 'agent_approval',
      id: a.approvalKey,
      sessionId,
      approvalKey: a.approvalKey,
      originPath: center?.originPath,
    });
    pushUnique({
      key: `agent_approval:${sessionId ?? 'unknown'}:${a.approvalKey}`,
      id: a.approvalKey,
      source: 'agent_approval',
      title: redactCredentialText(a.toolName || 'tool_call'),
      summary,
      requester: center?.requesterId ?? a.requestedBy ?? a.sessionTitle ?? null,
      employeeId: a.employeeId ?? center?.employeeId ?? null,
      sessionId,
      riskTier,
      slaState: sla?.slaState ?? null,
      createdAt: a.createdAt ?? center?.createdAt ?? null,
      expiresAt: a.expiresAt ?? center?.expiresAt ?? null,
      ...hints,
    });
  }

  // 3. Remaining unified approval-center items (e.g. employee_grant_request / employee_decision / unmatched agent_approval)
  for (const c of centerItems) {
    if (!c?.id) continue;
    if (
      c.source === 'agent_approval' &&
      normalized.some((n) => n.source === 'agent_approval' && n.id === c.id)
    ) {
      continue;
    }
    if (
      (c.source === 'deployment' || c.source === 'app_deployment') &&
      normalized.some((n) => n.source === 'deployment' && n.id === c.id)
    ) {
      continue;
    }
    const sla =
      (c.entityId ? slaById.get(c.entityId) : undefined) ??
      slaById.get(c.id) ??
      slaByTool.get(c.title);
    const summary = c.summary ? redactCredentialText(String(c.summary)) : null;
    const riskTier = classifyApprovalRisk({
      explicitRisk: sla?.riskLevel ?? c.riskLevel,
      source: c.source,
      title: c.title,
      summary,
    });
    const sessionId = c.sessionId?.trim() || null;
    const hints = resolveApprovalActionHints({
      source: c.source,
      id: c.id,
      sessionId,
      approvalKey: c.approvalKey ?? c.id,
      originPath: c.originPath,
    });
    pushUnique({
      key: `${c.source}:${c.id}`,
      id: c.id,
      source: c.source,
      title: redactCredentialText(c.title || c.id),
      summary,
      requester: c.requesterId ?? null,
      employeeId: c.employeeId ?? null,
      sessionId,
      riskTier,
      slaState: sla?.slaState ?? null,
      createdAt: c.createdAt ?? null,
      expiresAt: c.expiresAt ?? null,
      ...hints,
    });
  }

  return { items: normalized, degradedSources };
}

/**
 * Filter normalized approvals by `--employee` and `--risk`.
 */
export function filterPendingApprovals(
  items: readonly NormalizedPendingApproval[],
  filters: { employee?: string; risk?: readonly ApprovalRiskTier[] },
): NormalizedPendingApproval[] {
  const empFilter = filters.employee?.trim().toLowerCase() || null;
  const riskSet =
    filters.risk && filters.risk.length > 0 ? new Set(filters.risk) : null;

  return items.filter((item) => {
    if (empFilter) {
      const emp = item.employeeId?.trim().toLowerCase() ?? '';
      if (emp !== empFilter) return false;
    }
    if (riskSet && !riskSet.has(item.riskTier)) {
      return false;
    }
    return true;
  });
}

function renderArrivedApprovalHuman(item: NormalizedPendingApproval): string {
  const badge = formatRiskBadge(item.riskTier);
  const slaPart = item.slaState ? chalk.gray(` [SLA: ${item.slaState}]`) : '';
  const empPart = item.employeeId ? `  employee: ${item.employeeId}` : '';
  const reqPart = item.requester ?? '-';
  const lines = [
    `${badge} ${chalk.bold(item.title)} ${chalk.gray(`(${item.source} · ${item.id})`)}${slaPart}`,
    `  Requester : ${reqPart}${empPart}`,
  ];
  if (item.summary) {
    lines.push(`  Summary   : ${item.summary}`);
  }
  if (item.approveCommand && item.rejectCommand) {
    lines.push(`  Approve   : ${chalk.green(item.approveCommand)}`);
    lines.push(`  Reject    : ${chalk.red(item.rejectCommand)}`);
  } else {
    const hint =
      item.reviewHint ?? `Review in Web: ${item.originPath ?? '/approval-center'}`;
    lines.push(`  Review    : ${chalk.cyan(hint)}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Core pending-approval watch loop (exported for deterministic unit testing).
 */
export async function watchPendingApprovals(
  options: ApprovalWatchOptions,
  deps: ApprovalWatchDeps = {},
): Promise<ApprovalWatchOutcome> {
  const fetchApprovals = deps.fetchApprovals ?? fetchPendingApprovalsFromApi;
  const sleep = deps.sleep ?? cancellableSleep;
  const now = deps.now ?? (() => Date.now());
  const writeStdout = deps.writeStdout ?? ((s: string) => { process.stdout.write(s); });
  const writeStderr = deps.writeStderr ?? ((s: string) => { process.stderr.write(s); });

  const isNdjson = Boolean(options.ndjson);
  const isJson = Boolean(options.json) && !isNdjson;
  const intervalMs = Math.max(100, Math.round(options.interval * 1000));

  const seenKeys = new Set<string>();
  let polls = 0;
  let emittedArrivals = 0;
  let resolvedCount = 0;

  while (true) {
    if (deps.signal?.aborted) {
      return {
        exitCode: EXIT_CODES.INTERRUPTED,
        polls,
        emittedArrivals,
        resolvedCount,
        stoppedBy: 'signal',
      };
    }

    polls += 1;
    let pollResult: ApprovalWatchPollResult;
    try {
      pollResult = await fetchApprovals();
    } catch (err: unknown) {
      // Fail fast on the first poll so auth/network errors exit cleanly with proper exit codes.
      if (polls === 1 || options.once) {
        throw err;
      }
      if (isJson || isNdjson) {
        emitErrorJson('Transient approval poll error (retrying)', err);
      } else {
        writeStderr(
          chalk.yellow(
            `[approval watch] transient poll error (${err instanceof Error ? err.message : String(err)}) — retrying…\n`,
          ),
        );
      }
      await sleep(intervalMs, deps.signal);
      continue;
    }

    const filtered = filterPendingApprovals(pollResult.items, {
      employee: options.employee,
      risk: options.risk,
    });
    const timestamp = new Date(now()).toISOString();
    const currentKeys = new Set(filtered.map((item) => item.key));

    // Detect newly arrived pending approvals.
    const newlyArrived = filtered.filter((item) => !seenKeys.has(item.key));
    const newlyResolvedKeys: string[] = [];
    for (const prevKey of seenKeys) {
      if (!currentKeys.has(prevKey)) {
        newlyResolvedKeys.push(prevKey);
      }
    }
    for (const key of newlyResolvedKeys) {
      seenKeys.delete(key);
      resolvedCount += 1;
    }
    for (const item of newlyArrived) {
      seenKeys.add(item.key);
    }

    if (options.once && isJson) {
      writeStdout(
        JSON.stringify(
          {
            timestamp,
            total: filtered.length,
            degradedSources: pollResult.degradedSources,
            items: filtered.map((item) => ({
              ...item,
              commands: {
                approve: item.approveCommand,
                reject: item.rejectCommand,
              },
            })),
          },
          null,
          2,
        ) + '\n',
      );
      emittedArrivals += newlyArrived.length;
      return {
        exitCode: EXIT_CODES.OK,
        polls,
        emittedArrivals,
        resolvedCount,
        stoppedBy: 'once',
      };
    }

    if (isNdjson || isJson) {
      for (const item of newlyArrived) {
        emittedArrivals += 1;
        writeStdout(
          JSON.stringify({
            type: 'approval_arrived',
            timestamp,
            approval: item,
            commands: {
              approve: item.approveCommand,
              reject: item.rejectCommand,
            },
            ...(item.originPath ? { originPath: item.originPath } : {}),
            ...(item.reviewHint ? { reviewHint: item.reviewHint } : {}),
          }) + '\n',
        );
      }
      for (const key of newlyResolvedKeys) {
        writeStdout(
          JSON.stringify({
            type: 'approval_resolved',
            timestamp,
            key,
          }) + '\n',
        );
      }
      if (options.once) {
        writeStdout(
          JSON.stringify({
            type: 'poll_complete',
            timestamp,
            pendingCount: filtered.length,
            newCount: newlyArrived.length,
            degradedSources: pollResult.degradedSources,
          }) + '\n',
        );
      }
    } else {
      if (polls === 1 && !options.once) {
        writeStderr(
          chalk.gray(
            `[approval watch] Watching pending approvals (${filtered.length} pending, interval ${options.interval}s — press Ctrl+C to stop)\n`,
          ),
        );
      }
      if (newlyArrived.length > 0) {
        for (const item of newlyArrived) {
          emittedArrivals += 1;
          writeStdout(renderArrivedApprovalHuman(item));
        }
      } else if (options.once) {
        writeStdout(chalk.gray('No pending approvals matching filters.\n'));
      }
    }

    if (options.once) {
      return {
        exitCode: EXIT_CODES.OK,
        polls,
        emittedArrivals,
        resolvedCount,
        stoppedBy: 'once',
      };
    }

    if (deps.maxPolls !== undefined && polls >= deps.maxPolls) {
      return {
        exitCode: EXIT_CODES.OK,
        polls,
        emittedArrivals,
        resolvedCount,
        stoppedBy: 'max_polls',
      };
    }

    await sleep(intervalMs, deps.signal);
  }
}

export function approvalWatchCommand(): Command {
  return new Command('watch')
    .description(
      'Poll pending approvals and print newly arrived requests with risk badge, requester, and source-specific CLI commands or Web review paths',
    )
    .option(
      '--interval <sec>',
      `Polling interval in seconds (${APPROVAL_WATCH_MIN_INTERVAL_SEC}-${APPROVAL_WATCH_MAX_INTERVAL_SEC}, default: ${APPROVAL_WATCH_DEFAULT_INTERVAL_SEC})`,
      parseApprovalIntervalSec,
      APPROVAL_WATCH_DEFAULT_INTERVAL_SEC,
    )
    .option('--employee <id>', 'Filter pending approvals by digital employee ID')
    .option(
      '--risk <tier>',
      `Filter by risk tier: ${APPROVAL_RISK_TIERS.join(' | ')} (comma-separated allowed)`,
      parseRiskFilter,
    )
    .option('--once', 'Fetch once and exit without entering the polling loop', false)
    .option('--json', 'Emit JSON snapshot (with --once) or NDJSON events (continuous)')
    .option('--ndjson', 'Stream newline-delimited JSON arrival/resolution events on stdout')
    .action(async (opts: ApprovalWatchOptions) => {
      if (opts.json && opts.ndjson) {
        emitUsageError('--json and --ndjson are mutually exclusive — choose one machine-readable output mode');
      }
      const structured = Boolean(opts.json || opts.ndjson);
      const abortController = new AbortController();
      let termExitCode: number | null = null;

      const onSigint = (): void => {
        termExitCode = EXIT_CODES.INTERRUPTED;
        abortController.abort();
      };
      const onSigterm = (): void => {
        termExitCode = EXIT_CODES.OK;
        abortController.abort();
      };
      const onStdoutError = (err: NodeJS.ErrnoException): void => {
        if (err.code === 'EPIPE') {
          termExitCode = EXIT_CODES.OK;
          abortController.abort();
        }
      };

      process.once('SIGINT', onSigint);
      process.once('SIGTERM', onSigterm);
      process.stdout.on('error', onStdoutError);
      try {
        const outcome = await watchPendingApprovals(opts, {
          signal: abortController.signal,
        });
        if (outcome.stoppedBy === 'signal' && !structured) {
          process.stderr.write(chalk.gray('\n[approval watch] stopped.\n'));
        }
        process.exitCode = termExitCode ?? outcome.exitCode;
      } catch (e: unknown) {
        emitError('Failed to watch pending approvals', e, { json: structured });
      } finally {
        process.off('SIGINT', onSigint);
        process.off('SIGTERM', onSigterm);
        process.stdout.off('error', onStdoutError);
      }
    });
}

export function registerApprovalWatchSubcommand(approvalCmd: Command): Command {
  approvalCmd.addCommand(approvalWatchCommand());
  return approvalCmd;
}
