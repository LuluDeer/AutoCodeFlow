/**
 * Shared types, constants, and pure formatting helpers for:
 *  - `WorkbenchPersonaAndKnobsBar` (AI defaults cascade & user workbench prefs)
 *  - `EphemeralSessionBanner` (Zero-persistence ephemeral / incognito sessions)
 *
 * Mirrors:
 *  - `apps/admin-api/src/modules/ai-defaults-cascade/` (BE-13)
 *  - `apps/admin-api/src/modules/agent/ephemeral/` (Wave 54)
 *
 * Kept outside `src/api/` so `src/api/ephemeralAndPrefs.ts` only performs
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

import type { AvailableModelPresetView } from '../../pages/model-presets/types';

// ── AI Defaults Cascade Constants & Types (BE-13) ────────────────────────────

export const AI_DEFAULTS_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type AiDefaultsReasoningEffort =
  (typeof AI_DEFAULTS_REASONING_EFFORTS)[number];

export const AI_DEFAULTS_LOCKABLE_FIELDS = [
  'modelPresetId',
  'modelRef',
  'temperature',
  'topP',
  'maxTokens',
  'reasoningEffort',
] as const;
export type AiDefaultsLockableField =
  (typeof AI_DEFAULTS_LOCKABLE_FIELDS)[number];

export const AI_DEFAULTS_CASCADE_FIELDS = [
  'modelPresetId',
  'modelRef',
  'temperature',
  'topP',
  'maxTokens',
  'reasoningEffort',
  'systemPromptAddendum',
] as const;
export type AiDefaultsCascadeField =
  (typeof AI_DEFAULTS_CASCADE_FIELDS)[number];

export const AI_DEFAULTS_PROVENANCE_SOURCES = [
  'project_locked',
  'session',
  'folder',
  'project',
  'system',
] as const;
export type AiDefaultsProvenanceSource =
  (typeof AI_DEFAULTS_PROVENANCE_SOURCES)[number];

export const SYSTEM_PROMPT_MODES = ['inherit', 'append', 'custom'] as const;
export type SystemPromptMode = (typeof SYSTEM_PROMPT_MODES)[number];

export const AI_DEFAULTS_BOUNDS = {
  temperatureMin: 0,
  temperatureMax: 2,
  temperatureStep: 0.05,
  topPMin: 0,
  topPMax: 1,
  topPStep: 0.05,
  maxTokensMin: 64,
  maxTokensMax: 200_000,
  maxTokensStep: 256,
  maxPinnedPresets: 8,
  modelRefMaxLength: 160,
  systemPromptMaxLength: 4000,
} as const;

export const SYSTEM_AI_DEFAULTS_FALLBACK: Readonly<ResolvedAiDefaultsEffective> =
  Object.freeze({
    modelPresetId: null,
    modelRef: null,
    temperature: 0.7,
    topP: 1,
    maxTokens: 4096,
    reasoningEffort: 'medium',
    systemPromptAddendum: null,
  });

export interface AiSamplingParams {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: AiDefaultsReasoningEffort;
}

export interface AiDefaultsLayerInput {
  modelPresetId?: string | null;
  modelRef?: string | null;
  temperature?: number | null;
  topP?: number | null;
  maxTokens?: number | null;
  reasoningEffort?: AiDefaultsReasoningEffort | null;
  systemPromptAddendum?: string | null;
}

export interface ResolvedAiDefaultsEffective {
  modelPresetId: string | null;
  modelRef: string | null;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  reasoningEffort: AiDefaultsReasoningEffort | null;
  systemPromptAddendum: string | null;
}

export interface AiDefaultsFieldProvenance {
  source: AiDefaultsProvenanceSource;
  locked: boolean;
}

export type AiDefaultsProvenanceMap = Record<
  AiDefaultsCascadeField,
  AiDefaultsFieldProvenance
>;

export interface RejectedAiDefaultOverride {
  field: AiDefaultsLockableField;
  reason: string;
  attemptedSource: 'folder' | 'session';
}

export interface ResolveAiDefaultsPayload {
  projectId?: string | null;
  folderId?: string | null;
  folderDefaults?: AiDefaultsLayerInput | null;
  sessionOverrides?: AiDefaultsLayerInput | null;
}

export interface ResolveAiDefaultsResponse {
  effective: ResolvedAiDefaultsEffective;
  provenance: AiDefaultsProvenanceMap;
  rejectedOverrides: RejectedAiDefaultOverride[];
}

export interface UserWorkbenchPrefView {
  userId: number;
  pinnedPresetIds: string[];
  ephemeralByDefault: boolean;
  defaultSamplingParams: AiSamplingParams;
  updatedAt: string | null;
}

export interface UpdateUserWorkbenchPrefPayload {
  pinnedPresetIds?: string[];
  ephemeralByDefault?: boolean;
  defaultSamplingParams?: AiSamplingParams;
}

export interface ProjectAiDefaultsView {
  projectId: string;
  configured: boolean;
  defaultModelPresetId: string | null;
  defaultModelRef: string | null;
  defaultParams: AiSamplingParams;
  systemPromptAddendum: string | null;
  lockedFields: AiDefaultsLockableField[];
  updatedBy: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface UpsertProjectAiDefaultsPayload {
  defaultModelPresetId?: string | null;
  defaultModelRef?: string | null;
  defaultParams?: AiSamplingParams;
  systemPromptAddendum?: string | null;
  lockedFields?: AiDefaultsLockableField[];
}

// ── Ephemeral Session Constants & Types (Wave 54) ────────────────────────────

export const EPHEMERAL_TTL_OPTIONS = [15, 30, 60, 120] as const;

export const EPHEMERAL_SESSION_BOUNDS = {
  minTtlMinutes: 5,
  maxTtlMinutes: 120,
  defaultTtlMinutes: 30,
  hardMaxLifetimeMs: 2 * 60 * 60 * 1000,
  expiringThresholdMs: 5 * 60 * 1000,
  titleMaxLength: 200,
  messageMaxLength: 16_000,
} as const;

export type EphemeralTurnRole = 'user' | 'assistant';

export interface EphemeralTurnView {
  seq: number;
  role: EphemeralTurnRole;
  content: string;
  createdAt: string;
}

export interface CreateEphemeralSessionPayload {
  title?: string;
  employeeId?: string;
  modelRef?: string;
  ttlMinutes?: number;
}

export interface CreateEphemeralSessionResponse {
  token: string;
  title: string;
  expiresAt: string;
  ttlMinutes: number;
  turnCount: number;
  zeroPersistence: true;
  memoryExtractionDisabled: true;
}

export interface EphemeralSessionSnapshot {
  token: string;
  title: string;
  expiresAt: string;
  turns: EphemeralTurnView[];
  zeroPersistence: true;
}

export interface SendEphemeralMessagePayload {
  content: string;
}

export interface SendEphemeralMessageResponse {
  token: string;
  userTurn: EphemeralTurnView;
  assistantTurn: EphemeralTurnView;
  expiresAt: string;
}

export interface WipeEphemeralSessionResponse {
  wiped: true;
  token: string;
}

export interface PromoteEphemeralSessionResponse {
  sessionId: string;
  promotedStepCount: number;
}

/** Active ephemeral session state passed to or managed by `EphemeralSessionBanner`. */
export interface ActiveEphemeralSessionState {
  token: string;
  title: string;
  expiresAt: string;
  ttlMinutes?: number;
  turnCount?: number;
  zeroPersistence?: true;
  memoryExtractionDisabled?: true;
}

// ── Component Props ──────────────────────────────────────────────────────────

export interface WorkbenchPersonaEffectiveChange {
  effective: ResolvedAiDefaultsEffective;
  provenance: AiDefaultsProvenanceMap;
  rejectedOverrides: RejectedAiDefaultOverride[];
  activePreset: AvailableModelPresetView | null;
  systemPromptMode: SystemPromptMode;
}

export interface WorkbenchPersonaAndKnobsBarProps {
  /** Optional project scope UUID for cascade resolution (`project_ai_defaults`). */
  projectId?: string | null;
  /** Optional folder scope UUID for cascade resolution (`AgentSessionFolder`). */
  folderId?: string | null;
  /** Optional current session ID (resets transient session overrides when changed). */
  sessionId?: string | null;
  /** Optional initial session overrides to merge into cascade resolution. */
  initialSessionOverrides?: AiDefaultsLayerInput | null;
  /** Disable interactive edits while an agent run is actively streaming. */
  disabled?: boolean;
  /** Fired whenever the effective resolved preset / knobs change. */
  onEffectiveChange?: (change: WorkbenchPersonaEffectiveChange) => void;
  /** Fired when user toggles `ephemeralByDefault` in their personal workbench prefs. */
  onEphemeralByDefaultChange?: (enabled: boolean) => void;
  /** Optional class name for host toolbar layout customization. */
  className?: string;
}

export interface EphemeralSessionBannerProps {
  /** Active ephemeral session handle; when null/undefined renders compact start toggle. */
  session: ActiveEphemeralSessionState | null;
  /** Optional employeeId bound when launching a new ephemeral session. */
  employeeId?: string | null;
  /** Optional modelRef bound when launching a new ephemeral session. */
  modelRef?: string | null;
  /** Optional default TTL (minutes, 5..120) when starting a new ephemeral session. */
  defaultTtlMinutes?: number;
  /** Disable actions while a message turn is actively in flight. */
  busy?: boolean;
  /** Fired after a new ephemeral session is created via `POST /agent/ephemeral/sessions`. */
  onStarted?: (created: CreateEphemeralSessionResponse) => void;
  /** Fired after the active ephemeral session is wiped via `DELETE /agent/ephemeral/sessions/:token`. */
  onWiped?: (result: WipeEphemeralSessionResponse) => void;
  /** Fired after the active ephemeral session is promoted via `POST /agent/ephemeral/sessions/:token/promote`. */
  onPromoted?: (newSessionId: string, promotedStepCount: number) => void;
  /** Fired when the local live countdown reaches zero. */
  onExpired?: (token: string) => void;
  /** Optional clock provider for deterministic countdown testing. */
  nowMs?: () => number;
  /** Compact inline mode when inactive (hides verbose sentence into Tooltip so it fits on a single slim strip). */
  compact?: boolean;
  /** Optional class name for host workbench layout customization. */
  className?: string;
}

// ── Pure Display Helpers ─────────────────────────────────────────────────────

/**
 * Format remaining TTL milliseconds as a compact tabular countdown (`MM:SS` or `HH:MM:SS`).
 */
export function formatCountdownMmSs(remainingMs: number): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return '00:00';
  }
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Derive default SystemPromptMode from a resolved `systemPromptAddendum` string.
 */
export function inferSystemPromptMode(
  addendum: string | null | undefined,
  provenanceSource?: AiDefaultsProvenanceSource,
): SystemPromptMode {
  const trimmed = typeof addendum === 'string' ? addendum.trim() : '';
  if (!trimmed) return 'inherit';
  if (trimmed.startsWith('[CUSTOM]')) return 'custom';
  if (provenanceSource === 'session') return 'append';
  return 'inherit';
}

/**
 * Build default fallback provenance map (all fields attributed to `system`, unlocked).
 */
export function createDefaultProvenanceMap(): AiDefaultsProvenanceMap {
  return {
    modelPresetId: { source: 'system', locked: false },
    modelRef: { source: 'system', locked: false },
    temperature: { source: 'system', locked: false },
    topP: { source: 'system', locked: false },
    maxTokens: { source: 'system', locked: false },
    reasoningEffort: { source: 'system', locked: false },
    systemPromptAddendum: { source: 'system', locked: false },
  };
}
