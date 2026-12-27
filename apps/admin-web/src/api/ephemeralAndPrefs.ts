/**
 * API client for:
 *  1. AI Defaults Cascade & User Workbench Preferences (`/api/ai-defaults/*`, BE-13)
 *  2. Zero-Persistence Ephemeral Sessions (`/api/agent/ephemeral/*`, Wave 54)
 *
 * `client` baseURL already includes `/api`; all paths below are relative.
 * All interfaces and type aliases live in
 * `components/workbench/ephemeralAndPrefsTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import {
  AI_DEFAULTS_CASCADE_FIELDS,
  AI_DEFAULTS_LOCKABLE_FIELDS,
  AI_DEFAULTS_PROVENANCE_SOURCES,
  AI_DEFAULTS_REASONING_EFFORTS,
  EPHEMERAL_SESSION_BOUNDS,
  SYSTEM_AI_DEFAULTS_FALLBACK,
  createDefaultProvenanceMap,
  type AiDefaultsCascadeField,
  type AiDefaultsFieldProvenance,
  type AiDefaultsLockableField,
  type AiDefaultsProvenanceMap,
  type AiDefaultsProvenanceSource,
  type AiDefaultsReasoningEffort,
  type AiSamplingParams,
  type CreateEphemeralSessionPayload,
  type CreateEphemeralSessionResponse,
  type EphemeralSessionSnapshot,
  type EphemeralTurnRole,
  type EphemeralTurnView,
  type ProjectAiDefaultsView,
  type PromoteEphemeralSessionResponse,
  type RejectedAiDefaultOverride,
  type ResolveAiDefaultsPayload,
  type ResolveAiDefaultsResponse,
  type ResolvedAiDefaultsEffective,
  type SendEphemeralMessagePayload,
  type SendEphemeralMessageResponse,
  type UpdateUserWorkbenchPrefPayload,
  type UpsertProjectAiDefaultsPayload,
  type UserWorkbenchPrefView,
  type WipeEphemeralSessionResponse,
} from '../components/workbench/ephemeralAndPrefsTypes';

export type {
  ActiveEphemeralSessionState,
  AiDefaultsCascadeField,
  AiDefaultsFieldProvenance,
  AiDefaultsLayerInput,
  AiDefaultsLockableField,
  AiDefaultsProvenanceMap,
  AiDefaultsProvenanceSource,
  AiDefaultsReasoningEffort,
  AiSamplingParams,
  CreateEphemeralSessionPayload,
  CreateEphemeralSessionResponse,
  EphemeralSessionBannerProps,
  EphemeralSessionSnapshot,
  EphemeralTurnRole,
  EphemeralTurnView,
  ProjectAiDefaultsView,
  PromoteEphemeralSessionResponse,
  RejectedAiDefaultOverride,
  ResolveAiDefaultsPayload,
  ResolveAiDefaultsResponse,
  ResolvedAiDefaultsEffective,
  SendEphemeralMessagePayload,
  SendEphemeralMessageResponse,
  SystemPromptMode,
  UpdateUserWorkbenchPrefPayload,
  UpsertProjectAiDefaultsPayload,
  UserWorkbenchPrefView,
  WipeEphemeralSessionResponse,
  WorkbenchPersonaAndKnobsBarProps,
  WorkbenchPersonaEffectiveChange,
} from '../components/workbench/ephemeralAndPrefsTypes';

const AI_DEFAULTS_BASE = '/ai-defaults';
const EPHEMERAL_BASE = '/agent/ephemeral';

const EFFORT_SET = new Set<string>(AI_DEFAULTS_REASONING_EFFORTS);
const LOCKABLE_SET = new Set<string>(AI_DEFAULTS_LOCKABLE_FIELDS);
const PROVENANCE_SET = new Set<string>(AI_DEFAULTS_PROVENANCE_SOURCES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n = asFiniteNumber(value);
  if (n === null) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

function normalizeReasoningEffort(value: unknown): AiDefaultsReasoningEffort | null {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (EFFORT_SET.has(lower)) return lower as AiDefaultsReasoningEffort;
  }
  return null;
}

function normalizeProvenanceSource(value: unknown): AiDefaultsProvenanceSource {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (PROVENANCE_SET.has(lower)) return lower as AiDefaultsProvenanceSource;
  }
  return 'system';
}

function normalizeSamplingParams(raw: unknown): AiSamplingParams {
  const rec = asRecord(raw);
  const out: AiSamplingParams = {};
  const temperature = asFiniteNumber(rec.temperature);
  if (temperature !== null) out.temperature = temperature;
  const topP = asFiniteNumber(rec.topP);
  if (topP !== null) out.topP = topP;
  const maxTokens = asFiniteNumber(rec.maxTokens);
  if (maxTokens !== null) out.maxTokens = Math.trunc(maxTokens);
  const effort = normalizeReasoningEffort(rec.reasoningEffort);
  if (effort !== null) out.reasoningEffort = effort;
  return out;
}

function normalizeLockedFields(raw: unknown): AiDefaultsLockableField[] {
  if (!Array.isArray(raw)) return [];
  const out: AiDefaultsLockableField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && LOCKABLE_SET.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item as AiDefaultsLockableField);
    }
  }
  return out;
}

function normalizeUserWorkbenchPref(raw: unknown): UserWorkbenchPrefView {
  const rec = asRecord(raw);
  return {
    userId: asNonNegInt(rec.userId, 0),
    pinnedPresetIds: asStringArray(rec.pinnedPresetIds),
    ephemeralByDefault: Boolean(rec.ephemeralByDefault),
    defaultSamplingParams: normalizeSamplingParams(rec.defaultSamplingParams),
    updatedAt: asNullableString(rec.updatedAt),
  };
}

function normalizeResolveResponse(raw: unknown): ResolveAiDefaultsResponse {
  const rec = asRecord(raw);
  const effRec = asRecord(rec.effective);
  const provRec = asRecord(rec.provenance);
  const rawRejected = Array.isArray(rec.rejectedOverrides) ? rec.rejectedOverrides : [];

  const effective: ResolvedAiDefaultsEffective = {
    modelPresetId: asNullableString(effRec.modelPresetId),
    modelRef: asNullableString(effRec.modelRef),
    temperature:
      effRec.temperature === null
        ? null
        : (asFiniteNumber(effRec.temperature) ?? SYSTEM_AI_DEFAULTS_FALLBACK.temperature),
    topP:
      effRec.topP === null
        ? null
        : (asFiniteNumber(effRec.topP) ?? SYSTEM_AI_DEFAULTS_FALLBACK.topP),
    maxTokens:
      effRec.maxTokens === null
        ? null
        : asFiniteNumber(effRec.maxTokens) !== null
          ? Math.trunc(asFiniteNumber(effRec.maxTokens)!)
          : SYSTEM_AI_DEFAULTS_FALLBACK.maxTokens,
    reasoningEffort:
      effRec.reasoningEffort === null
        ? null
        : (normalizeReasoningEffort(effRec.reasoningEffort) ??
          SYSTEM_AI_DEFAULTS_FALLBACK.reasoningEffort),
    systemPromptAddendum: asNullableString(effRec.systemPromptAddendum),
  };

  const provenance: AiDefaultsProvenanceMap = createDefaultProvenanceMap();
  for (const field of AI_DEFAULTS_CASCADE_FIELDS) {
    const entry = asRecord(provRec[field]);
    const source = normalizeProvenanceSource(entry.source);
    const locked = typeof entry.locked === 'boolean' ? entry.locked : source === 'project_locked';
    const nextEntry: AiDefaultsFieldProvenance = { source, locked };
    provenance[field as AiDefaultsCascadeField] = nextEntry;
  }

  const rejectedOverrides: RejectedAiDefaultOverride[] = [];
  for (const item of rawRejected) {
    const itemRec = asRecord(item);
    const field = typeof itemRec.field === 'string' && LOCKABLE_SET.has(itemRec.field)
      ? (itemRec.field as AiDefaultsLockableField)
      : null;
    if (!field) continue;
    rejectedOverrides.push({
      field,
      reason: asNullableString(itemRec.reason) ?? `Field '${field}' is locked by project policy.`,
      attemptedSource: itemRec.attemptedSource === 'folder' ? 'folder' : 'session',
    });
  }

  return { effective, provenance, rejectedOverrides };
}

function normalizeProjectAiDefaults(raw: unknown, fallbackProjectId: string): ProjectAiDefaultsView {
  const rec = asRecord(raw);
  const updatedBy = asFiniteNumber(rec.updatedBy);
  return {
    projectId: asNullableString(rec.projectId) ?? fallbackProjectId,
    configured: Boolean(rec.configured),
    defaultModelPresetId: asNullableString(rec.defaultModelPresetId),
    defaultModelRef: asNullableString(rec.defaultModelRef),
    defaultParams: normalizeSamplingParams(rec.defaultParams),
    systemPromptAddendum: asNullableString(rec.systemPromptAddendum),
    lockedFields: normalizeLockedFields(rec.lockedFields),
    updatedBy: updatedBy !== null ? Math.trunc(updatedBy) : null,
    createdAt: asNullableString(rec.createdAt),
    updatedAt: asNullableString(rec.updatedAt),
  };
}

function normalizeEphemeralTurn(raw: unknown, idx: number): EphemeralTurnView {
  const rec = asRecord(raw);
  const role: EphemeralTurnRole = rec.role === 'assistant' ? 'assistant' : 'user';
  return {
    seq: asNonNegInt(rec.seq, idx + 1),
    role,
    content: typeof rec.content === 'string' ? rec.content : '',
    createdAt: asNullableString(rec.createdAt) ?? new Date().toISOString(),
  };
}

function normalizeCreateEphemeralResponse(raw: unknown): CreateEphemeralSessionResponse {
  const rec = asRecord(raw);
  return {
    token: asNullableString(rec.token) ?? '',
    title: asNullableString(rec.title) ?? '',
    expiresAt: asNullableString(rec.expiresAt) ?? new Date().toISOString(),
    ttlMinutes: asNonNegInt(rec.ttlMinutes, EPHEMERAL_SESSION_BOUNDS.defaultTtlMinutes),
    turnCount: asNonNegInt(rec.turnCount, 0),
    zeroPersistence: true,
    memoryExtractionDisabled: true,
  };
}

function normalizeEphemeralSnapshot(
  raw: unknown,
  fallbackToken: string,
): EphemeralSessionSnapshot {
  const rec = asRecord(raw);
  const rawTurns = Array.isArray(rec.turns) ? rec.turns : [];
  return {
    token: asNullableString(rec.token) ?? fallbackToken,
    title: asNullableString(rec.title) ?? '',
    expiresAt: asNullableString(rec.expiresAt) ?? new Date().toISOString(),
    turns: rawTurns.map((t, idx) => normalizeEphemeralTurn(t, idx)),
    zeroPersistence: true,
  };
}

function normalizeSendEphemeralResponse(
  raw: unknown,
  fallbackToken: string,
): SendEphemeralMessageResponse {
  const rec = asRecord(raw);
  return {
    token: asNullableString(rec.token) ?? fallbackToken,
    userTurn: normalizeEphemeralTurn(rec.userTurn, 0),
    assistantTurn: normalizeEphemeralTurn(rec.assistantTurn, 1),
    expiresAt: asNullableString(rec.expiresAt) ?? new Date().toISOString(),
  };
}

function normalizeWipeEphemeralResponse(
  raw: unknown,
  fallbackToken: string,
): WipeEphemeralSessionResponse {
  const rec = asRecord(raw);
  return {
    wiped: true,
    token: asNullableString(rec.token) ?? fallbackToken,
  };
}

function normalizePromoteEphemeralResponse(raw: unknown): PromoteEphemeralSessionResponse {
  const rec = asRecord(raw);
  return {
    sessionId: asNullableString(rec.sessionId) ?? '',
    promotedStepCount: asNonNegInt(rec.promotedStepCount, 0),
  };
}

// ── AI Defaults Cascade & User Workbench Prefs (BE-13) ───────────────────────

/** GET /api/ai-defaults/me/workbench-prefs */
export async function fetchUserWorkbenchPrefs(
  signal?: AbortSignal,
): Promise<UserWorkbenchPrefView> {
  const raw = await client.get<unknown>(`${AI_DEFAULTS_BASE}/me/workbench-prefs`, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeUserWorkbenchPref(raw);
}

/** PUT /api/ai-defaults/me/workbench-prefs */
export async function updateUserWorkbenchPrefs(
  payload: UpdateUserWorkbenchPrefPayload,
): Promise<UserWorkbenchPrefView> {
  const raw = await client.put<unknown>(
    `${AI_DEFAULTS_BASE}/me/workbench-prefs`,
    payload,
    { skipGlobalToast: true },
  );
  return normalizeUserWorkbenchPref(raw);
}

/** POST /api/ai-defaults/resolve */
export async function resolveAiDefaults(
  payload: ResolveAiDefaultsPayload = {},
  signal?: AbortSignal,
): Promise<ResolveAiDefaultsResponse> {
  const raw = await client.post<unknown>(`${AI_DEFAULTS_BASE}/resolve`, payload, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeResolveResponse(raw);
}

/** GET /api/ai-defaults/projects/:projectId */
export async function fetchProjectAiDefaults(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectAiDefaultsView> {
  const safeId = projectId.trim();
  const raw = await client.get<unknown>(
    `${AI_DEFAULTS_BASE}/projects/${encodeURIComponent(safeId)}`,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeProjectAiDefaults(raw, safeId);
}

/** PUT /api/ai-defaults/projects/:projectId */
export async function upsertProjectAiDefaults(
  projectId: string,
  payload: UpsertProjectAiDefaultsPayload,
): Promise<ProjectAiDefaultsView> {
  const safeId = projectId.trim();
  const raw = await client.put<unknown>(
    `${AI_DEFAULTS_BASE}/projects/${encodeURIComponent(safeId)}`,
    payload,
    { skipGlobalToast: true },
  );
  return normalizeProjectAiDefaults(raw, safeId);
}

// ── Zero-Persistence Ephemeral Sessions (Wave 54) ────────────────────────────

/** POST /api/agent/ephemeral/sessions */
export async function createEphemeralSession(
  payload: CreateEphemeralSessionPayload = {},
): Promise<CreateEphemeralSessionResponse> {
  const raw = await client.post<unknown>(`${EPHEMERAL_BASE}/sessions`, payload, {
    skipGlobalToast: true,
  });
  return normalizeCreateEphemeralResponse(raw);
}

/** GET /api/agent/ephemeral/sessions/:token */
export async function getEphemeralSessionSnapshot(
  token: string,
  signal?: AbortSignal,
): Promise<EphemeralSessionSnapshot> {
  const safeToken = token.trim();
  const raw = await client.get<unknown>(
    `${EPHEMERAL_BASE}/sessions/${encodeURIComponent(safeToken)}`,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeEphemeralSnapshot(raw, safeToken);
}

/** POST /api/agent/ephemeral/sessions/:token/messages */
export async function sendEphemeralMessage(
  token: string,
  payload: SendEphemeralMessagePayload,
): Promise<SendEphemeralMessageResponse> {
  const safeToken = token.trim();
  const raw = await client.post<unknown>(
    `${EPHEMERAL_BASE}/sessions/${encodeURIComponent(safeToken)}/messages`,
    payload,
    { skipGlobalToast: true },
  );
  return normalizeSendEphemeralResponse(raw, safeToken);
}

/** POST /api/agent/ephemeral/sessions/:token/promote */
export async function promoteEphemeralSession(
  token: string,
): Promise<PromoteEphemeralSessionResponse> {
  const safeToken = token.trim();
  const raw = await client.post<unknown>(
    `${EPHEMERAL_BASE}/sessions/${encodeURIComponent(safeToken)}/promote`,
    undefined,
    { skipGlobalToast: true },
  );
  return normalizePromoteEphemeralResponse(raw);
}

/** DELETE /api/agent/ephemeral/sessions/:token */
export async function wipeEphemeralSession(
  token: string,
): Promise<WipeEphemeralSessionResponse> {
  const safeToken = token.trim();
  const raw = await client.delete<unknown>(
    `${EPHEMERAL_BASE}/sessions/${encodeURIComponent(safeToken)}`,
    { skipGlobalToast: true },
  );
  return normalizeWipeEphemeralResponse(raw, safeToken);
}

export const ephemeralAndPrefsApi = {
  fetchUserWorkbenchPrefs,
  updateUserWorkbenchPrefs,
  resolveAiDefaults,
  fetchProjectAiDefaults,
  upsertProjectAiDefaults,
  createEphemeralSession,
  getEphemeralSessionSnapshot,
  sendEphemeralMessage,
  promoteEphemeralSession,
  wipeEphemeralSession,
};
