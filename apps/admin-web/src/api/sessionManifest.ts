/**
 * API client for Session Effective Capability Manifest (`/agent/sessions/:sessionId/manifest`).
 *
 * Backend routes (`client` baseURL includes `/api`):
 * - `GET /agent/sessions/:sessionId/manifest`
 * - `GET /agent/sessions/:sessionId/manifest/hook-traces?limit=50`
 *
 * All interfaces live in `components/workbench/sessionManifestTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` remains at 0.
 */
import { client } from './client';
import {
  CONFINEMENT_HONESTY_LEVELS,
  type ConfinementHonesty,
  type SessionCapabilityManifest,
  type SessionHookTracesResponse,
  type SessionManifestDurableGrant,
  type SessionManifestHookTraceRow,
  type SessionManifestObservedTool,
} from '../components/workbench/sessionManifestTypes';

export type {
  ConfinementHonesty,
  ManifestTabKey,
  SessionCapabilityManifest,
  SessionCapabilityManifestDrawerProps,
  SessionHookTracesResponse,
  SessionManifestCredentials,
  SessionManifestDurableGrant,
  SessionManifestHooks,
  SessionManifestHookTraceRow,
  SessionManifestObservedTool,
  SessionManifestSandbox,
  SessionManifestSessionMeta,
  SessionManifestToolSurface,
} from '../components/workbench/sessionManifestTypes';

const HONESTY_SET = new Set<string>(CONFINEMENT_HONESTY_LEVELS);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeHonesty(raw: unknown): ConfinementHonesty {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase().replace(/-/g, '_');
    if (HONESTY_SET.has(normalized)) return normalized as ConfinementHonesty;
  }
  return 'unconfined';
}

function normalizeObservedTool(raw: unknown, idx: number): SessionManifestObservedTool {
  const rec = asRecord(raw);
  const callsCount = asNonNegInt(rec.callsCount, 0);
  const deniedCount = asNonNegInt(rec.deniedCount, 0);
  const allowedCount = asNonNegInt(rec.allowedCount, Math.max(0, callsCount - deniedCount));
  return {
    toolName: asNullableString(rec.toolName) ?? `tool_${idx + 1}`,
    callsCount,
    allowedCount,
    deniedCount,
    approvalCount: asNonNegInt(rec.approvalCount, 0),
    lastStatus: asNullableString(rec.lastStatus) ?? 'unknown',
  };
}

function normalizeDurableGrant(raw: unknown, idx: number): SessionManifestDurableGrant {
  const rec = asRecord(raw);
  return {
    id: asNullableString(rec.id) ?? `grant-${idx + 1}`,
    toolName: asNullableString(rec.toolName) ?? '*',
    scope: asNullableString(rec.scope) ?? 'session',
    expiresAt: asNullableString(rec.expiresAt) ?? '',
    active: typeof rec.active === 'boolean' ? rec.active : true,
  };
}

function normalizeHookTrace(raw: unknown, idx: number): SessionManifestHookTraceRow {
  const rec = asRecord(raw);
  return {
    id: asNullableString(rec.id) ?? `hook-${idx + 1}`,
    ...(asNullableString(rec.hookId) ? { hookId: asNullableString(rec.hookId)! } : {}),
    event: asNullableString(rec.event) ?? 'PreToolUse',
    hookName: asNullableString(rec.hookName) ?? `hook_${idx + 1}`,
    status: asNullableString(rec.status) ?? 'ok',
    decision: asNullableString(rec.decision),
    durationMs: asNonNegInt(rec.durationMs, 0),
    createdAt: asNullableString(rec.createdAt) ?? '',
    ...(rec.handlerType !== undefined ? { handlerType: asNullableString(rec.handlerType) } : {}),
    ...(rec.handler !== undefined ? { handler: asNullableString(rec.handler) } : {}),
    ...(typeof rec.handlerRedacted === 'boolean'
      ? { handlerRedacted: rec.handlerRedacted }
      : {}),
    ...(rec.error !== undefined ? { error: asNullableString(rec.error) } : {}),
  };
}

function normalizeManifest(
  raw: unknown,
  fallbackSessionId: string,
): SessionCapabilityManifest {
  const rec = asRecord(raw);
  const sess = asRecord(rec.session);
  const toolSurface = asRecord(rec.toolSurface);
  const sandbox = asRecord(rec.sandbox);
  const hooks = asRecord(rec.hooks);
  const credentials = asRecord(rec.credentials);

  const rawTools = Array.isArray(toolSurface.observedTools) ? toolSurface.observedTools : [];
  const rawGrants = Array.isArray(toolSurface.durableGrants) ? toolSurface.durableGrants : [];
  const rawTraces = Array.isArray(hooks.recentTraces) ? hooks.recentTraces : [];

  return {
    session: {
      sessionId: asNullableString(sess.sessionId) ?? fallbackSessionId,
      status: asNullableString(sess.status) ?? 'unknown',
      mode: asNullableString(sess.mode) ?? 'chat',
      employeeId: asNullableString(sess.employeeId),
      projectId: asNullableString(sess.projectId),
      createdAt: asNullableString(sess.createdAt) ?? '',
    },
    toolSurface: {
      observedTools: rawTools.map((t, i) => normalizeObservedTool(t, i)),
      durableGrants: rawGrants.map((g, i) => normalizeDurableGrant(g, i)),
    },
    sandbox: {
      resolvedMode: asNullableString(sandbox.resolvedMode) ?? 'unknown',
      networkMode: asNullableString(sandbox.networkMode) ?? 'unknown',
      allowedHostsCount: asNonNegInt(sandbox.allowedHostsCount, 0),
      writablePathsCount: asNonNegInt(sandbox.writablePathsCount, 0),
      confinementHonesty: normalizeHonesty(sandbox.confinementHonesty),
      confinementNote: asNullableString(sandbox.confinementNote) ?? '',
    },
    hooks: {
      totalRuns: asNonNegInt(hooks.totalRuns, rawTraces.length),
      blockedCount: asNonNegInt(hooks.blockedCount, 0),
      escalatedCount: asNonNegInt(hooks.escalatedCount, 0),
      recentTraces: rawTraces.map((h, i) => normalizeHookTrace(h, i)),
    },
    credentials: {
      boundCount: asNonNegInt(credentials.boundCount, 0),
      secretValuesExposed: false,
    },
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

export async function fetchSessionCapabilityManifest(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionCapabilityManifest> {
  const safeId = sessionId.trim();
  const raw = await client.get<unknown>(
    `/agent/sessions/${encodeURIComponent(safeId)}/manifest`,
    { ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  return normalizeManifest(raw, safeId);
}

export async function fetchSessionHookTraces(
  sessionId: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<SessionHookTracesResponse> {
  const safeId = sessionId.trim();
  const clampedLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const raw = await client.get<unknown>(
    `/agent/sessions/${encodeURIComponent(safeId)}/manifest/hook-traces`,
    {
      params: { limit: clampedLimit },
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  const rec = asRecord(raw);
  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items = rawItems.map((h, i) => normalizeHookTrace(h, i));
  return {
    sessionId: asNullableString(rec.sessionId) ?? safeId,
    total: asNonNegInt(rec.total, items.length),
    limit: asNonNegInt(rec.limit, clampedLimit),
    items,
  };
}

export const sessionManifestApi = {
  getManifest: fetchSessionCapabilityManifest,
  getHookTraces: fetchSessionHookTraces,
};
