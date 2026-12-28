/**
 * Wave 55 — Server-backed Saved Filter Views & Step-Level Evidence Tags types,
 * presets, and pure validation/normalization helpers.
 *
 * All interfaces and type aliases consumed by `src/api/savedViews.ts` live here
 * and are re-exported exclusively via `export type` in `src/api/savedViews.ts`
 * so `check-web-type-drift` stays at 0.
 */

export type SavedViewScope = 'private' | 'team';

/** Convenience alias matching UI copy ("visibility"). */
export type SavedViewVisibility = SavedViewScope;

/**
 * Exact backend `SavedViewSurface` enum values enforced by DB CHECK constraint
 * and NestJS DTO validation (`apps/admin-api/src/modules/saved-views`).
 */
export type SavedViewSurface =
  | 'workbench_sessions'
  | 'agent_sessions'
  | 'tasks'
  | 'executions'
  | 'approvals';

/** Filter mode for the Mine / Team / All toggle inside `ServerSavedViewsBar`. */
export type SavedViewScopeFilter = 'all' | SavedViewScope;

/**
 * Accepts canonical backend surfaces as well as friendly console page aliases
 * (`sessions` -> `workbench_sessions`, `sops` -> `tasks`).
 */
export type ServerSavedViewScopeProp =
  | SavedViewSurface
  | 'sessions'
  | 'sops'
  | (string & {});

export interface SavedFilterViewDto {
  id: string;
  ownerUserId: number;
  projectId: string | null;
  scope: SavedViewScope;
  surface: SavedViewSurface;
  name: string;
  icon: string | null;
  filtersJson: Record<string, unknown>;
  sortJson: Record<string, unknown> | null;
  pinned: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListSavedViewsQuery {
  surface?: SavedViewSurface;
  projectId?: string;
  scope?: SavedViewScope;
}

export interface ListSavedViewsResponse {
  items: SavedFilterViewDto[];
  total: number;
}

export interface CreateSavedViewPayload {
  surface: SavedViewSurface;
  name: string;
  scope?: SavedViewScope;
  projectId?: string | null;
  icon?: string | null;
  filtersJson?: Record<string, unknown>;
  sortJson?: Record<string, unknown> | null;
  pinned?: boolean;
  sortOrder?: number;
}

export interface UpdateSavedViewPayload {
  name?: string;
  icon?: string | null;
  scope?: SavedViewScope;
  projectId?: string | null;
  filtersJson?: Record<string, unknown>;
  sortJson?: Record<string, unknown> | null;
  pinned?: boolean;
  sortOrder?: number;
}

export interface DeleteSavedViewResponse {
  deleted: true;
  id: string;
}

export type StepTagSemanticColor =
  | 'blue'
  | 'red'
  | 'orange'
  | 'gold'
  | 'green'
  | 'cyan'
  | 'purple'
  | 'magenta'
  | 'gray';

export type StepTagColor = StepTagSemanticColor | (string & {});

export interface AgentStepTagDto {
  id: string;
  sessionId: string;
  stepSeq: number;
  userId: number;
  tag: string;
  color: string;
  note: string | null;
  createdAt: string;
}

export interface ListSessionStepTagsResponse {
  sessionId: string;
  items: AgentStepTagDto[];
}

export interface UpsertStepTagPayload {
  tag: string;
  color?: string;
  note?: string | null;
}

export interface DeleteStepTagResponse {
  deleted: true;
}

export interface SearchStepTagsQuery {
  tag?: string;
  sessionId?: string;
  limit?: number;
}

export interface StepTagCatalogEntry {
  tag: string;
  count: number;
}

export interface SearchStepTagsResponse {
  items: AgentStepTagDto[];
  tagCatalog: StepTagCatalogEntry[];
}

export interface StepTagPreset {
  tag: string;
  color: StepTagSemanticColor;
  labelZh: string;
  labelEn: string;
}

export interface ServerSavedViewsBarProps {
  /**
   * Console list surface or shorthand alias (`executions`, `approvals`, `sops`,
   * `sessions`, `tasks`, `workbench_sessions`, `agent_sessions`).
   */
  scope: ServerSavedViewScopeProp;
  /** Optional project context (enables team-scoped views for project members). */
  projectId?: string | null;
  /** Current active filters from the host page to persist when saving a view. */
  currentFilters: Record<string, unknown>;
  /** Optional current sort configuration from the host page. */
  currentSort?: Record<string, unknown> | null;
  /** Called when the operator clicks a saved view pill to apply its filters. */
  onApplyFilters: (
    filters: Record<string, unknown>,
    view: SavedFilterViewDto,
  ) => void;
  /** Optional externally controlled active saved view ID. */
  activeViewId?: string | null;
  /** Optional callback fired when active view selection changes or clears. */
  onActiveViewChange?: (view: SavedFilterViewDto | null) => void;
  className?: string;
}

export interface StepTagPopoverProps {
  /** Target workbench/agent session ID. */
  sessionId: string;
  /**
   * Step identifier: positive integer `stepSeq >= 1` or string encoding it
   * (e.g. `3`, `'3'`, `'step-3'`).
   */
  stepId: number | string;
  /** Optional explicit integer step sequence (takes precedence over `stepId`). */
  stepSeq?: number;
  /**
   * Optional pre-loaded tags for this step (when the host timeline prefetches
   * all session step tags in one call).
   */
  initialTags?: AgentStepTagDto[];
  /** Called whenever this step's tags change after attach/update/remove. */
  onTagsChange?: (tags: AgentStepTagDto[]) => void;
  /** Called when the operator clicks a result in the cross-session search tab. */
  onSelectStep?: (hit: AgentStepTagDto) => void;
  /** Compact mode fits inside timeline hover action toolbars. */
  size?: 'compact' | 'default';
  disabled?: boolean;
  className?: string;
}

export interface StepTagValidationResult {
  ok: boolean;
  reason?: 'empty' | 'tooLong' | 'invalidChars' | 'invalidColor' | 'noteTooLong';
  normalizedTag?: string;
  normalizedColor?: string;
  normalizedNote?: string | null;
}

export const SAVED_VIEW_NAME_MAX = 80;
export const SAVED_VIEW_MAX_PER_SURFACE = 50;
export const STEP_TAG_MAX_LEN = 64;
export const STEP_TAG_NOTE_MAX_LEN = 300;
export const STEP_TAG_MAX_PER_STEP = 10;
export const STEP_TAG_COLOR_RE = /^[#a-zA-Z0-9_-]{1,24}$/;

export const STEP_TAG_COLOR_OPTIONS: readonly StepTagSemanticColor[] = [
  'blue',
  'red',
  'orange',
  'gold',
  'green',
  'cyan',
  'purple',
  'magenta',
  'gray',
] as const;

export const STEP_TAG_PRESETS: readonly StepTagPreset[] = [
  {
    tag: 'root-cause',
    color: 'red',
    labelZh: '根因定位',
    labelEn: 'Root Cause',
  },
  {
    tag: 'needs-review',
    color: 'orange',
    labelZh: '待复核',
    labelEn: 'Needs Review',
  },
  {
    tag: 'verified-fix',
    color: 'green',
    labelZh: '修复已验证',
    labelEn: 'Verified Fix',
  },
  {
    tag: 'regression',
    color: 'magenta',
    labelZh: '回归风险',
    labelEn: 'Regression',
  },
  {
    tag: 'audit-evidence',
    color: 'purple',
    labelZh: '审计证据',
    labelEn: 'Audit Evidence',
  },
] as const;

const KNOWN_SURFACES: ReadonlySet<SavedViewSurface> = new Set([
  'workbench_sessions',
  'agent_sessions',
  'tasks',
  'executions',
  'approvals',
]);

const KNOWN_TAG_COLORS: ReadonlySet<string> = new Set(STEP_TAG_COLOR_OPTIONS);

/**
 * Normalize UI scope aliases onto the backend's strict `SavedViewSurface` enum.
 */
export function normalizeSavedViewSurface(scope: string): SavedViewSurface {
  const normalized = scope.trim().toLowerCase();
  if (KNOWN_SURFACES.has(normalized as SavedViewSurface)) {
    return normalized as SavedViewSurface;
  }
  if (normalized === 'sessions' || normalized === 'workbench') {
    return 'workbench_sessions';
  }
  if (normalized === 'sops' || normalized === 'sop') {
    return 'tasks';
  }
  return 'executions';
}

/**
 * Resolve positive integer `stepSeq >= 1` from either explicit `stepSeq` or a
 * flexible `stepId` prop (`3`, `'3'`, `'step-3'`).
 */
export function resolveStepSeq(
  stepSeq?: number,
  stepId?: number | string,
): number | null {
  if (typeof stepSeq === 'number' && Number.isInteger(stepSeq) && stepSeq >= 1) {
    return stepSeq;
  }
  if (typeof stepId === 'number' && Number.isInteger(stepId) && stepId >= 1) {
    return stepId;
  }
  if (typeof stepId === 'string') {
    const trimmed = stepId.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
    }
    const trailing = /(?:^|[-_:#])(\d+)$/.exec(trimmed);
    if (trailing) {
      const parsed = Number.parseInt(trailing[1], 10);
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
    }
  }
  return null;
}

/**
 * Validate custom step evidence tag fields before calling the backend upsert.
 */
export function validateStepTagInput(
  rawTag: string,
  rawColor = 'blue',
  rawNote = '',
): StepTagValidationResult {
  const tag = rawTag.trim();
  if (!tag) {
    return { ok: false, reason: 'empty' };
  }
  if (tag.length > STEP_TAG_MAX_LEN) {
    return { ok: false, reason: 'tooLong' };
  }
  // Reject path separators and control characters so path encoding & display stay clean.
  if (/[\\/\r\n\t\0]/.test(tag)) {
    return { ok: false, reason: 'invalidChars' };
  }
  const color = rawColor.trim() || 'blue';
  if (!STEP_TAG_COLOR_RE.test(color)) {
    return { ok: false, reason: 'invalidColor' };
  }
  const note = rawNote.trim();
  if (note.length > STEP_TAG_NOTE_MAX_LEN) {
    return { ok: false, reason: 'noteTooLong' };
  }
  return {
    ok: true,
    normalizedTag: tag,
    normalizedColor: color,
    normalizedNote: note ? note : null,
  };
}

/**
 * Map a tag color string to one of our AA-safe CSS chip tone modifiers.
 */
export function resolveTagToneClass(color: string | null | undefined): string {
  const normalized = (color ?? 'blue').trim().toLowerCase();
  if (KNOWN_TAG_COLORS.has(normalized)) {
    return `sv-tag-chip--${normalized}`;
  }
  return 'sv-tag-chip--blue';
}

/**
 * Sort saved views identically to the backend contract:
 * `pinned DESC, sortOrder ASC, updatedAt DESC`.
 */
export function sortSavedViews(
  items: readonly SavedFilterViewDto[],
): SavedFilterViewDto[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

/**
 * Count non-empty active filter entries so the "Save Current View" popover
 * can tell the operator how many active filter constraints are being captured.
 */
export function countActiveFilterFields(
  filters: Record<string, unknown> | null | undefined,
): number {
  if (!filters || typeof filters !== 'object') return 0;
  let count = 0;
  for (const value of Object.values(filters)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    count += 1;
  }
  return count;
}

/**
 * Identify canceled/aborted requests (AbortController or axios CancelError)
 * so UI components never surface spurious error states on teardown or race cancellation.
 */
export function isAbortError(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const candidate = err as {
    code?: unknown;
    name?: unknown;
    __CANCEL__?: unknown;
  };
  return (
    candidate.__CANCEL__ === true ||
    candidate.code === 'ERR_CANCELED' ||
    candidate.name === 'AbortError' ||
    candidate.name === 'CanceledError'
  );
}
