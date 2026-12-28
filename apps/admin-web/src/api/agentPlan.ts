import { client } from './client';

/**
 * Plan Mode session switching & plan-card approval scope binding API client.
 *
 * Mirrors every route on `AgentPlanController` (`/api/agent-plan/*`):
 *  - `POST /api/agent-plan/sessions/:sessionId/enter`
 *  - `POST /api/agent-plan/sessions/:sessionId/exit`
 *  - `GET  /api/agent-plan/sessions/:sessionId/active`
 *  - `GET  /api/agent-plan/cards/:id`
 *  - `POST /api/agent-plan/cards/:id/approve`
 *  - `POST /api/agent-plan/cards/:id/reject`
 */

export const AGENT_PLAN_CARD_STATUSES = [
  'proposed',
  'approved',
  'exited',
  'rejected',
] as const;
export type AgentPlanCardStatus = (typeof AGENT_PLAN_CARD_STATUSES)[number];

/** Structured step inside a plan card (matches `PlanStepDto` / `PlanStepResponseDto`). */
export interface AgentPlanStep {
  title: string;
  detail?: string;
}

/**
 * Execution scope proposed or approved for a plan card
 * (matches `PlanScopeDto` / `PlanScopeResponseDto`).
 * Approval may tighten this scope, never widen it.
 */
export interface AgentPlanScope {
  /** Allowed tool names; empty/omitted disallows write tools. */
  tools?: string[];
  /** Allowed path prefixes (validated on backend against path traversal). */
  pathPrefixes?: string[];
  /** Descriptive resource type labels. */
  resourceTypes?: string[];
  /** Upper bound on expected side effects. */
  maxSideEffects?: number;
}

/** Request payload for `POST /api/agent-plan/sessions/:sessionId/enter` (`EnterPlanDto`). */
export interface EnterPlanModePayload {
  goal?: string;
  steps?: AgentPlanStep[];
  resources?: string[];
  sideEffects?: string[];
  allowedScope?: AgentPlanScope;
}

/** Request payload for `POST /api/agent-plan/cards/:id/approve` (`ApproveCardDto`). */
export interface ApprovePlanCardPayload {
  /** Client-held 64-char sha256 plan digest for TOCTOU verification. */
  digest: string;
  /** Optional tightened scope (must be a subset of the card's proposed scope). */
  allowedScope?: AgentPlanScope;
}

/** Response view of a plan card (`PlanCardResponseDto`). */
export interface AgentPlanCard {
  id: string;
  sessionId: string;
  planDigest: string;
  version: number;
  status: AgentPlanCardStatus | string;
  baseMode: string;
  steps: AgentPlanStep[];
  resources: string[];
  sideEffects: string[];
  allowedScope: AgentPlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Response view of the session's active plan grant snapshot (`PlanGrantResponseDto`). */
export interface PlanGrantSnapshot {
  cardId: string;
  digest: string;
  version: number;
  allowedScope: AgentPlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
  grantHash: string;
}

/** Response payload for `GET /api/agent-plan/sessions/:sessionId/active` (`ActivePlanResponseDto`). */
export interface ActivePlanResponse {
  card: AgentPlanCard | null;
  grant: PlanGrantSnapshot | null;
}

/** Response payload for `POST /api/agent-plan/sessions/:sessionId/exit` (`ExitPlanResultResponseDto`). */
export interface ExitPlanModeResult {
  exited: boolean;
  cardId: string | null;
}

/** Optional per-request transport options passed to the shared axios client. */
export interface AgentPlanRequestOptions {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
  skipRetry?: boolean;
}

/** Canonical backend domain error codes emitted by `AgentPlanError`. */
export const AGENT_PLAN_ERROR_CODES = {
  SESSION_NOT_FOUND: 'AGENT_PLAN_SESSION_NOT_FOUND',
  CARD_NOT_FOUND: 'AGENT_PLAN_CARD_NOT_FOUND',
  FORBIDDEN: 'AGENT_PLAN_FORBIDDEN',
  INVALID_STATE: 'AGENT_PLAN_INVALID_STATE',
  DIGEST_MISMATCH: 'AGENT_PLAN_DIGEST_MISMATCH',
  SCOPE_WIDENED: 'AGENT_PLAN_SCOPE_WIDENED',
  GRANT_REQUIRED: 'AGENT_PLAN_GRANT_REQUIRED',
  GRANT_TAMPERED: 'AGENT_PLAN_GRANT_TAMPERED',
  SCOPE_DENIED: 'AGENT_PLAN_SCOPE_DENIED',
  PAYLOAD_INVALID: 'AGENT_PLAN_PAYLOAD_INVALID',
} as const;

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Matches backend `ParseUuidShapePipe` so callers can guard unstarted/placeholder session IDs. */
export function isAgentPlanUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_SHAPE_RE.test(value.trim());
}

/** Extract `errorCode` from either a raw client-interceptor reject body or an AxiosError. */
export function extractAgentPlanErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const direct = error as {
    errorCode?: unknown;
    response?: { data?: { errorCode?: unknown } };
  };
  if (typeof direct.errorCode === 'string' && direct.errorCode.trim()) {
    return direct.errorCode.trim();
  }
  const nested = direct.response?.data?.errorCode;
  if (typeof nested === 'string' && nested.trim()) {
    return nested.trim();
  }
  return null;
}

/** Extract HTTP status code from either an unwrapped error payload or an AxiosError. */
export function extractAgentPlanErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const rec = error as {
    statusCode?: unknown;
    status?: unknown;
    response?: { status?: unknown; data?: { statusCode?: unknown } };
  };
  for (const candidate of [
    rec.response?.status,
    rec.response?.data?.statusCode,
    rec.statusCode,
    rec.status,
  ]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return null;
}

function buildRequestConfig(options?: AgentPlanRequestOptions) {
  if (!options) return undefined;
  const config: {
    signal?: AbortSignal;
    skipGlobalToast?: boolean;
    skipRetry?: boolean;
  } = {};
  if (options.signal) config.signal = options.signal;
  if (options.skipGlobalToast !== undefined) {
    config.skipGlobalToast = options.skipGlobalToast;
  }
  if (options.skipRetry !== undefined) config.skipRetry = options.skipRetry;
  return Object.keys(config).length > 0 ? config : undefined;
}

function sanitizeScope(scope?: AgentPlanScope): AgentPlanScope | undefined {
  if (!scope) return undefined;
  const out: AgentPlanScope = {};
  if (Array.isArray(scope.tools)) out.tools = [...scope.tools];
  if (Array.isArray(scope.pathPrefixes)) out.pathPrefixes = [...scope.pathPrefixes];
  if (Array.isArray(scope.resourceTypes)) out.resourceTypes = [...scope.resourceTypes];
  if (typeof scope.maxSideEffects === 'number' && Number.isInteger(scope.maxSideEffects)) {
    out.maxSideEffects = scope.maxSideEffects;
  }
  return out;
}

function sanitizeEnterPayload(payload?: EnterPlanModePayload): EnterPlanModePayload {
  if (!payload) return {};
  const body: EnterPlanModePayload = {};
  if (typeof payload.goal === 'string' && payload.goal.trim()) {
    body.goal = payload.goal.trim().slice(0, 200);
  }
  if (Array.isArray(payload.steps) && payload.steps.length > 0) {
    body.steps = payload.steps.map((step) => ({
      title: step.title.slice(0, 200),
      ...(typeof step.detail === 'string' ? { detail: step.detail.slice(0, 1000) } : {}),
    }));
  }
  if (Array.isArray(payload.resources)) body.resources = [...payload.resources];
  if (Array.isArray(payload.sideEffects)) body.sideEffects = [...payload.sideEffects];
  const scope = sanitizeScope(payload.allowedScope);
  if (scope) body.allowedScope = scope;
  return body;
}

/** `POST /api/agent-plan/sessions/:sessionId/enter` — enter Plan Mode and create (or return active) plan card. */
export function enterPlanMode(
  sessionId: string,
  payload?: EnterPlanModePayload,
  options?: AgentPlanRequestOptions,
): Promise<AgentPlanCard> {
  const path = `/agent-plan/sessions/${encodeURIComponent(sessionId.trim())}/enter`;
  const body = sanitizeEnterPayload(payload);
  const config = buildRequestConfig(options);
  return config
    ? client.post<AgentPlanCard>(path, body, config)
    : client.post<AgentPlanCard>(path, body);
}

/** `POST /api/agent-plan/sessions/:sessionId/exit` — exit Plan Mode, restore base mode, and clear grant snapshot. */
export function exitPlanMode(
  sessionId: string,
  options?: AgentPlanRequestOptions,
): Promise<ExitPlanModeResult> {
  const path = `/agent-plan/sessions/${encodeURIComponent(sessionId.trim())}/exit`;
  const config = buildRequestConfig(options);
  return config
    ? client.post<ExitPlanModeResult>(path, undefined, config)
    : client.post<ExitPlanModeResult>(path);
}

/** `GET /api/agent-plan/sessions/:sessionId/active` — fetch active plan card and bound grant snapshot. */
export function getActivePlan(
  sessionId: string,
  options?: AgentPlanRequestOptions,
): Promise<ActivePlanResponse> {
  const path = `/agent-plan/sessions/${encodeURIComponent(sessionId.trim())}/active`;
  const config = buildRequestConfig(options);
  return config
    ? client.get<ActivePlanResponse>(path, config)
    : client.get<ActivePlanResponse>(path);
}

/** `GET /api/agent-plan/cards/:id` — fetch a specific plan card by UUID. */
export function getPlanCard(
  cardId: string,
  options?: AgentPlanRequestOptions,
): Promise<AgentPlanCard> {
  const path = `/agent-plan/cards/${encodeURIComponent(cardId.trim())}`;
  const config = buildRequestConfig(options);
  return config
    ? client.get<AgentPlanCard>(path, config)
    : client.get<AgentPlanCard>(path);
}

/** `POST /api/agent-plan/cards/:id/approve` — approve a proposed plan card with TOCTOU digest & optional tightened scope. */
export function approvePlanCard(
  cardId: string,
  payload: ApprovePlanCardPayload,
  options?: AgentPlanRequestOptions,
): Promise<AgentPlanCard> {
  const path = `/agent-plan/cards/${encodeURIComponent(cardId.trim())}/approve`;
  const scope = sanitizeScope(payload.allowedScope);
  const body: ApprovePlanCardPayload = {
    digest: payload.digest,
    ...(scope ? { allowedScope: scope } : {}),
  };
  const config = buildRequestConfig(options);
  return config
    ? client.post<AgentPlanCard>(path, body, config)
    : client.post<AgentPlanCard>(path, body);
}

/** `POST /api/agent-plan/cards/:id/reject` — reject a proposed plan card (`proposed` → `rejected`). */
export function rejectPlanCard(
  cardId: string,
  options?: AgentPlanRequestOptions,
): Promise<AgentPlanCard> {
  const path = `/agent-plan/cards/${encodeURIComponent(cardId.trim())}/reject`;
  const config = buildRequestConfig(options);
  return config
    ? client.post<AgentPlanCard>(path, undefined, config)
    : client.post<AgentPlanCard>(path);
}

export const agentPlanApi = {
  enterPlanMode,
  exitPlanMode,
  getActivePlan,
  getPlanCard,
  approvePlanCard,
  rejectPlanCard,
} as const;

export type PlanRiskLevel = 'low' | 'medium' | 'high';

/** Classify plan risk level transparently from declared side effects and proposed scope. */
export function classifyPlanRisk(
  card: Pick<AgentPlanCard, 'sideEffects' | 'allowedScope'>,
): PlanRiskLevel {
  const sideEffectsCount = Array.isArray(card.sideEffects) ? card.sideEffects.length : 0;
  const toolsCount = Array.isArray(card.allowedScope?.tools)
    ? card.allowedScope.tools.length
    : 0;
  const prefixesCount = Array.isArray(card.allowedScope?.pathPrefixes)
    ? card.allowedScope.pathPrefixes.length
    : 0;
  const maxEffects = card.allowedScope?.maxSideEffects ?? 0;

  if (sideEffectsCount > 0 || maxEffects > 0 || toolsCount >= 4) {
    return 'high';
  }
  if (toolsCount > 0 || prefixesCount > 0) {
    return 'medium';
  }
  return 'low';
}

/**
 * Compute tightened scope payload if the user excluded any proposed tool or path prefix.
 * Returns `undefined` when unchanged so the server accepts the full proposed scope verbatim.
 */
export function buildTightenedScope(
  proposed: AgentPlanScope | null | undefined,
  excludedTools: ReadonlySet<string>,
  excludedPrefixes: ReadonlySet<string>,
): AgentPlanScope | undefined {
  if (!proposed) return undefined;
  const proposedTools = proposed.tools ?? [];
  const proposedPrefixes = proposed.pathPrefixes ?? [];

  const toolsNarrowed = proposedTools.some((item) => excludedTools.has(item));
  const prefixesNarrowed = proposedPrefixes.some((item) => excludedPrefixes.has(item));
  if (!toolsNarrowed && !prefixesNarrowed) return undefined;

  return {
    tools: proposedTools.filter((item) => !excludedTools.has(item)),
    pathPrefixes: proposedPrefixes.filter((item) => !excludedPrefixes.has(item)),
    ...(proposed.resourceTypes && proposed.resourceTypes.length > 0
      ? { resourceTypes: [...proposed.resourceTypes] }
      : {}),
    ...(typeof proposed.maxSideEffects === 'number'
      ? { maxSideEffects: proposed.maxSideEffects }
      : {}),
  };
}

/** Format a short display slice of the 64-char SHA-256 plan digest. */
export function shortPlanDigest(digest: string | null | undefined): string {
  const raw = (digest ?? '').trim();
  if (!raw) return '--------';
  return raw.slice(0, 10);
}

/** Format a concise revision feedback message sent back to the session after rejecting a plan card. */
export function buildPlanRevisionMessage(
  note: string,
  card: Pick<AgentPlanCard, 'version' | 'planDigest'>,
  locale: 'zh' | 'en',
): string {
  const digest = shortPlanDigest(card.planDigest);
  if (locale === 'en') {
    return `[Plan Revision Requested · v${card.version} #${digest}]\nPlease revise the plan before execution with the following feedback:\n${note}`;
  }
  return `[计划退回修订 · v${card.version} #${digest}]\n请按以下意见修订计划方案后再提交审批：\n${note}`;
}
