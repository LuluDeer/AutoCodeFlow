/**
 * Types and pure redaction/serialization helpers for SessionCapabilityManifestDrawer.
 *
 * Mirrors `apps/admin-api/src/modules/agent/manifest/session-manifest.types.ts`.
 * Kept outside `src/api/` so `src/api/sessionManifest.ts` only performs
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const CONFINEMENT_HONESTY_LEVELS = [
  'enforced',
  'best_effort',
  'unconfined',
] as const;

export type ConfinementHonesty = (typeof CONFINEMENT_HONESTY_LEVELS)[number];

export const MANIFEST_TABS = [
  'tools_grants',
  'sandbox_confinement',
  'hook_traces',
] as const;

export type ManifestTabKey = (typeof MANIFEST_TABS)[number];

export interface SessionManifestSessionMeta {
  sessionId: string;
  status: string;
  mode: string;
  employeeId: string | null;
  projectId: string | null;
  createdAt: string;
}

export interface SessionManifestObservedTool {
  toolName: string;
  callsCount: number;
  allowedCount: number;
  deniedCount: number;
  approvalCount: number;
  lastStatus: string;
}

export interface SessionManifestDurableGrant {
  id: string;
  toolName: string;
  scope: string;
  expiresAt: string;
  active: boolean;
}

export interface SessionManifestToolSurface {
  observedTools: SessionManifestObservedTool[];
  durableGrants: SessionManifestDurableGrant[];
}

export interface SessionManifestSandbox {
  resolvedMode: string;
  networkMode: string;
  allowedHostsCount: number;
  writablePathsCount: number;
  confinementHonesty: ConfinementHonesty;
  confinementNote: string;
}

export interface SessionManifestHookTraceRow {
  id: string;
  hookId?: string;
  event: string;
  hookName: string;
  status: string;
  decision: string | null;
  durationMs: number;
  createdAt: string;
  handlerType?: string | null;
  handler?: string | null;
  handlerRedacted?: boolean;
  error?: string | null;
}

export interface SessionManifestHooks {
  totalRuns: number;
  blockedCount: number;
  escalatedCount: number;
  recentTraces: SessionManifestHookTraceRow[];
}

export interface SessionManifestCredentials {
  boundCount: number;
  secretValuesExposed: false;
}

export interface SessionCapabilityManifest {
  session: SessionManifestSessionMeta;
  toolSurface: SessionManifestToolSurface;
  sandbox: SessionManifestSandbox;
  hooks: SessionManifestHooks;
  credentials: SessionManifestCredentials;
  generatedAt: string;
}

export interface SessionHookTracesResponse {
  sessionId: string;
  total: number;
  limit: number;
  items: SessionManifestHookTraceRow[];
}

export interface SessionCapabilityManifestDrawerProps {
  open: boolean;
  sessionId: string | null | undefined;
  sessionTitle?: string | null;
  onClose: () => void;
}

const SECRET_KEY_RE = /(secret|token|password|apikey|api_key|authorization|private_key)/i;
const SECRET_VALUE_RE = /\b(acf_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/g;

function redactValueDeep(value: unknown, keyName?: string): unknown {
  if (keyName && SECRET_KEY_RE.test(keyName) && typeof value === 'string') {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    return value.replace(SECRET_VALUE_RE, '[REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValueDeep(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValueDeep(v, k);
    }
    return out;
  }
  return value;
}

/**
 * Produce a defensively sanitized JSON audit payload safe for clipboard copy.
 */
export function serializeSanitizedManifestJson(
  manifest: SessionCapabilityManifest,
): string {
  const safePayload = redactValueDeep(manifest);
  return JSON.stringify(safePayload, null, 2);
}
