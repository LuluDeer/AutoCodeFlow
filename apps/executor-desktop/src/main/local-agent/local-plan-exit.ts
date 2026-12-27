/**
 * Structured Local `ExitPlanMode` Approval Grant Engine.
 *
 * Pure, deterministic, fail-closed engine for transitioning a local desktop
 * session out of read-only `plan` mode into scoped execution:
 * - Computes a canonical SHA-256 `planDigest` over the ordered plan steps.
 * - Narrows `allowedScope: { tools, pathPrefixes, maxSideEffects }` strictly
 *   from user-checked steps (never inheriting tools/paths/budget from skipped
 *   steps, and never widening beyond explicit step ceilings).
 * - Enforces `assertActionWithinLocalPlanScope(grant, action)` with constant-time
 *   digest comparison, path traversal rejection, segment-boundary prefix checks,
 *   tool allowlist enforcement, and side-effect budget accounting.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export type LocalPlanTargetMode = 'guarded' | 'full_access';

export const LOCAL_PLAN_TARGET_MODES: readonly LocalPlanTargetMode[] = [
  'guarded',
  'full_access',
] as const;

export const DEFAULT_LOCAL_PLAN_TOOLS: readonly string[] = Object.freeze([
  'local.preflight',
  'local.edit',
  'local.trialRun',
]);

export const MAX_LOCAL_PLAN_SIDE_EFFECTS = 200;
export const MAX_LOCAL_PLAN_STEPS = 200;
export const MAX_LOCAL_PLAN_SCOPE_ITEMS = 128;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^([A-Za-z]):([\\/])/;

/** Tools that always mutate filesystem targets and therefore MUST carry at least one target path. */
const PATH_REQUIRED_TOOLS: ReadonlySet<string> = new Set([
  'local.edit',
  'local.write',
  'local.delete',
  'local.gitWrite',
  'edit',
  'write_file',
  'delete_file',
  'apply_patch',
]);

export interface LocalPlanStepSpec {
  id: string;
  text: string;
  /** Optional allowlisted tools required by this step. */
  tools?: readonly string[];
  /** Optional workspace-relative path prefixes touched by this step. */
  pathPrefixes?: readonly string[];
  /** Estimated side-effect count for this step (non-negative int; defaults to 1). */
  estimatedSideEffects?: number;
  /** Optional UI step state (excluded from digest so progress ticks do not invalidate plan identity). */
  state?: 'pending' | 'in_progress' | 'completed';
}

export interface LocalPlanAllowedScope {
  tools: string[];
  pathPrefixes: string[];
  maxSideEffects: number;
}

export interface LocalPlanApprovalInput {
  steps: readonly LocalPlanStepSpec[];
  approvedStepIds: readonly string[];
  targetMode: LocalPlanTargetMode;
  requestedScope?: Partial<LocalPlanAllowedScope>;
  /** If provided (e.g. from renderer card), must match recomputed digest or fail closed. */
  expectedPlanDigest?: string;
  sessionId?: string;
  workspaceRoot?: string;
  now?: string;
}

export interface LocalPlanApprovalGrant {
  version: 1;
  planDigest: string;
  approvedStepIds: string[];
  skippedStepIds: string[];
  targetMode: LocalPlanTargetMode;
  allowedScope: LocalPlanAllowedScope;
  /** Persisted count of side-effecting actions already consumed under this grant across turns. */
  sideEffectsUsed?: number;
  sessionId?: string;
  workspaceRoot?: string;
  approvedAt: string;
}

export interface LocalPlanActionCandidate {
  tool: string;
  path?: string;
  paths?: readonly string[];
  /** Digest of the currently active plan; MUST match `grant.planDigest`. */
  planDigest: string;
  /** Optional step identifier being executed; if provided, must be in `grant.approvedStepIds`. */
  stepId?: string;
  /** Whether this action produces a side effect (defaults to `true` — fail closed). */
  sideEffect?: boolean;
  /** Number of side-effecting actions already consumed under this grant (defaults to 0). */
  sideEffectsUsed?: number;
  /** Session identifier to verify against `grant.sessionId` when bound. */
  sessionId?: string;
  /** When true, action must declare at least one valid target path. */
  requirePath?: boolean;
}

export type LocalPlanScopeErrorCode =
  | 'invalid_plan'
  | 'invalid_grant'
  | 'invalid_target_mode'
  | 'no_approved_steps'
  | 'unknown_step_id'
  | 'plan_digest_mismatch'
  | 'session_mismatch'
  | 'step_not_approved'
  | 'tool_not_allowed'
  | 'invalid_path'
  | 'path_outside_scope'
  | 'side_effect_budget_exceeded';

export class LocalPlanScopeError extends Error {
  readonly code: LocalPlanScopeErrorCode;

  constructor(code: LocalPlanScopeErrorCode, message: string) {
    super(message);
    this.name = 'LocalPlanScopeError';
    this.code = code;
  }
}

export interface LocalPlanScopeCheckSuccess {
  ok: true;
  planDigest: string;
  remainingSideEffects: number;
}

export interface LocalPlanScopeCheckFailure {
  ok: false;
  code: LocalPlanScopeErrorCode;
  message: string;
}

export type LocalPlanScopeCheckResult =
  | LocalPlanScopeCheckSuccess
  | LocalPlanScopeCheckFailure;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sanitizeToolName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!SAFE_TOOL_NAME_RE.test(trimmed)) return null;
  return trimmed;
}

function canonicalizeAbsoluteRoot(rawRoot: string): {
  kind: 'posix' | 'win32';
  drive: string;
  comparable: string;
} | null {
  if (typeof rawRoot !== 'string' || rawRoot.length === 0 || CONTROL_CHAR_RE.test(rawRoot)) {
    return null;
  }
  const win = WINDOWS_DRIVE_RE.exec(rawRoot);
  if (win) {
    const drive = win[1].toUpperCase();
    const parts = rawRoot.slice(3).replace(/\\/g, '/').split('/');
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (stack.length > 0) stack.pop();
        continue;
      }
      stack.push(part);
    }
    if (stack.length === 0) return null;
    return {
      kind: 'win32',
      drive,
      comparable: `${drive}:/${stack.join('/')}`.toLowerCase(),
    };
  }
  if (rawRoot.startsWith('//') || rawRoot.startsWith('\\\\') || !rawRoot.startsWith('/')) {
    return null;
  }
  const parts = rawRoot.slice(1).split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  if (stack.length === 0) return null;
  return {
    kind: 'posix',
    drive: '',
    comparable: `/${stack.join('/')}`,
  };
}

/**
 * Normalizes a workspace-relative POSIX path or path prefix.
 * Rejects NUL/control chars, `..` traversal, tilde home expansion, UNC paths,
 * and absolute paths outside `workspaceRoot`.
 */
export function normalizeLocalScopePath(
  raw: unknown,
  workspaceRoot?: string,
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (trimmed.startsWith('~') || trimmed.startsWith('//') || trimmed.startsWith('\\\\')) {
    return null;
  }

  let candidate = trimmed;

  // Handle absolute paths only when a valid workspaceRoot contains them.
  const isWinAbs = WINDOWS_DRIVE_RE.test(candidate);
  const isPosixAbs = candidate.startsWith('/');
  if (isWinAbs || isPosixAbs) {
    if (!workspaceRoot) return null;
    const root = canonicalizeAbsoluteRoot(workspaceRoot);
    if (!root) return null;

    // Fail closed if raw absolute path contains any raw `..` segment.
    const rawParts = candidate.replace(/\\/g, '/').split('/');
    if (rawParts.some((seg) => seg === '..')) return null;

    const abs = canonicalizeAbsoluteRoot(candidate);
    if (!abs || abs.kind !== root.kind || abs.drive !== root.drive) return null;
    if (abs.comparable === root.comparable) {
      return null; // workspace root itself is not a narrowed relative prefix unless explicitly targeted
    }
    const rootPrefix = `${root.comparable}/`;
    if (!abs.comparable.startsWith(rootPrefix)) return null;

    // Reconstruct case-preserved relative segments from original path
    const stripped = isWinAbs
      ? candidate.slice(3).replace(/\\/g, '/')
      : candidate.slice(1);
    const rootDepth = root.comparable.slice(isWinAbs ? 3 : 1).split('/').filter(Boolean).length;
    const normSegments = stripped.split('/').filter((s) => s !== '' && s !== '.');
    candidate = normSegments.slice(rootDepth).join('/');
    if (candidate === '') return null;
  }

  const slashNormalized = candidate.replace(/\\/g, '/');
  const rawSegments = slashNormalized.split('/');
  const cleanSegments: string[] = [];
  let sawDot = false;

  for (const seg of rawSegments) {
    if (seg === '') continue;
    if (seg === '.') {
      sawDot = true;
      continue;
    }
    if (seg === '..') return null;
    if (seg.includes(':')) return null; // Reject drive letters / ADS
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    // Explicit workspace-root sentinel ('.' / './') — only for relative inputs, never absolute paths.
    return !isWinAbs && !isPosixAbs && sawDot ? '.' : null;
  }
  return cleanSegments.join('/');
}

/**
 * Segment-boundary containment check: `src/main/a.ts` is within `src/main`,
 * while `src/main-evil/a.ts` is NOT.
 * The explicit workspace-root sentinel `'.'` matches any valid normalized
 * workspace-relative path, while `'.'` is never inside a narrower subdirectory prefix.
 */
export function isRelativePathWithinPrefix(relPath: string, prefix: string): boolean {
  const normPath = normalizeLocalScopePath(relPath);
  const normPrefix = normalizeLocalScopePath(prefix);
  if (!normPath || !normPrefix) return false;
  if (normPrefix === '.') return true;
  if (normPath === '.') return false;
  return normPath === normPrefix || normPath.startsWith(`${normPrefix}/`);
}

const MARKDOWN_CHECKBOX_RE = /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)\[([ xX✓])\]\s+(.+?)\s*$/;
const MARKDOWN_TICK_RE = /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)✓\s+(.+?)\s*$/;
const MARKDOWN_NUMBER_RE = /^\s{0,3}\d+[.)]\s+(.+?)\s*$/;

function fnv1a32Base36(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Main-process mirror of renderer `parsePlanSteps` so runtime `planDigest`
 * verification recomputes the exact same canonical step IDs & text from
 * persisted Markdown plan steps without cross-layer renderer imports.
 */
export function parseLocalPlanStepsFromMarkdown(
  input: string | null | undefined,
): LocalPlanStepSpec[] {
  if (typeof input !== 'string' || input.trim() === '') return [];
  const steps: LocalPlanStepSpec[] = [];
  for (const raw of input.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const box = MARKDOWN_CHECKBOX_RE.exec(raw);
    const tick = box ? null : MARKDOWN_TICK_RE.exec(raw);
    const numbered = box || tick ? null : MARKDOWN_NUMBER_RE.exec(raw);
    const text = box?.[2] ?? tick?.[1] ?? numbered?.[1];
    if (text === undefined || text.trim() === '') continue;
    const completed = Boolean(box && box[1] !== ' ') || Boolean(tick);
    const index = steps.length + 1;
    steps.push({
      id: `plan-${index}-${fnv1a32Base36(text)}`,
      text,
      state: completed ? 'completed' : 'pending',
    });
  }
  return steps;
}

function normalizeEstimatedSideEffects(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 1;
  return Math.min(Math.floor(value), MAX_LOCAL_PLAN_SIDE_EFFECTS);
}

interface CanonicalPlanStepPayload {
  id: string;
  text: string;
  tools: string[];
  pathPrefixes: string[];
  estimatedSideEffects: number;
}

function canonicalizeStepForDigest(step: LocalPlanStepSpec): CanonicalPlanStepPayload {
  const id = typeof step.id === 'string' ? step.id.trim() : '';
  const text = typeof step.text === 'string' ? step.text.replace(/\r\n?/g, '\n').trim() : '';

  const toolSet = new Set<string>();
  if (Array.isArray(step.tools)) {
    for (const rawTool of step.tools) {
      const clean = sanitizeToolName(rawTool);
      if (clean) toolSet.add(clean);
    }
  }

  const prefixSet = new Set<string>();
  if (Array.isArray(step.pathPrefixes)) {
    for (const rawPrefix of step.pathPrefixes) {
      const clean = normalizeLocalScopePath(rawPrefix);
      if (clean) prefixSet.add(clean);
    }
  }

  return {
    id,
    text,
    tools: Array.from(toolSet).sort(compareCodeUnits),
    pathPrefixes: Array.from(prefixSet).sort(compareCodeUnits),
    estimatedSideEffects: normalizeEstimatedSideEffects(step.estimatedSideEffects),
  };
}

/**
 * Computes a deterministic SHA-256 hex digest (64 lowercase hex chars) over the
 * canonicalized ordered plan steps.
 */
export function computeLocalPlanDigest(steps: readonly LocalPlanStepSpec[]): string {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new LocalPlanScopeError('invalid_plan', 'Plan must contain at least one step');
  }
  if (steps.length > MAX_LOCAL_PLAN_STEPS) {
    throw new LocalPlanScopeError(
      'invalid_plan',
      `Plan exceeds maximum of ${MAX_LOCAL_PLAN_STEPS} steps`,
    );
  }
  const canonicalSteps = steps.map((step, idx) => {
    const c = canonicalizeStepForDigest(step);
    if (!c.id) {
      throw new LocalPlanScopeError('invalid_plan', `Plan step at index ${idx} has empty id`);
    }
    return c;
  });
  const canonicalJson = JSON.stringify({ v: 1, steps: canonicalSteps });
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export function shortLocalPlanDigest(digest: string, length = 12): string {
  if (typeof digest !== 'string') return '';
  const clean = digest.trim().toLowerCase();
  return clean.slice(0, Math.max(4, Math.min(64, length)));
}

function digestsEqualConstantTime(a: string, b: string): boolean {
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Narrows `allowedScope` from ONLY the user-checked `approvedStepIds`.
 *
 * Monotonicity / fail-closed guarantees:
 * - Unchecked steps never contribute tools, pathPrefixes, or side-effect budget.
 * - When checked steps declare explicit `tools`, `requestedScope.tools` is
 *   intersected with the derived tool set (can narrow, never escalate).
 * - When checked steps declare explicit `pathPrefixes`, each entry in
 *   `requestedScope.pathPrefixes` must fall inside at least one derived prefix
 *   (can narrow, never widen outside approved steps).
 * - When checked steps declare no explicit `pathPrefixes` (e.g. plain markdown
 *   steps), sanitized `requestedScope.pathPrefixes` are adopted as the scope.
 * - `maxSideEffects` is strictly clamped to `[0, derivedMaxSideEffects]`.
 */
export function narrowLocalPlanScope(
  steps: readonly LocalPlanStepSpec[],
  approvedStepIds: readonly string[],
  requestedScope?: Partial<LocalPlanAllowedScope>,
  workspaceRoot?: string,
): LocalPlanAllowedScope {
  const stepById = new Map<string, LocalPlanStepSpec>();
  for (const step of steps) {
    const id = typeof step.id === 'string' ? step.id.trim() : '';
    if (id && !stepById.has(id)) {
      stepById.set(id, step);
    }
  }

  const approvedSteps: LocalPlanStepSpec[] = [];
  const seenApproved = new Set<string>();
  for (const rawId of approvedStepIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || seenApproved.has(id)) continue;
    const found = stepById.get(id);
    if (!found) {
      throw new LocalPlanScopeError('unknown_step_id', `Approved step id "${id}" not found in plan`);
    }
    seenApproved.add(id);
    approvedSteps.push(found);
  }

  if (approvedSteps.length === 0) {
    throw new LocalPlanScopeError('no_approved_steps', 'At least one plan step must be approved');
  }

  const derivedToolSet = new Set<string>();
  const derivedPrefixSet = new Set<string>();
  let anyExplicitTools = false;
  let anyExplicitPrefixes = false;
  let derivedMaxSideEffects = 0;

  for (const step of approvedSteps) {
    if (Array.isArray(step.tools) && step.tools.length > 0) {
      anyExplicitTools = true;
      for (const rawTool of step.tools) {
        const clean = sanitizeToolName(rawTool);
        if (clean) derivedToolSet.add(clean);
      }
    }
    if (Array.isArray(step.pathPrefixes) && step.pathPrefixes.length > 0) {
      anyExplicitPrefixes = true;
      for (const rawPrefix of step.pathPrefixes) {
        const clean = normalizeLocalScopePath(rawPrefix, workspaceRoot);
        if (clean) derivedPrefixSet.add(clean);
      }
    }
    derivedMaxSideEffects += normalizeEstimatedSideEffects(step.estimatedSideEffects);
  }

  derivedMaxSideEffects = Math.min(derivedMaxSideEffects, MAX_LOCAL_PLAN_SIDE_EFFECTS);

  // Tools narrowing
  let finalTools: string[];
  const baseTools = anyExplicitTools
    ? Array.from(derivedToolSet)
    : [...DEFAULT_LOCAL_PLAN_TOOLS];
  const baseToolLookup = new Set(baseTools);

  if (Array.isArray(requestedScope?.tools)) {
    const narrowed = new Set<string>();
    for (const rawTool of requestedScope.tools.slice(0, MAX_LOCAL_PLAN_SCOPE_ITEMS)) {
      const clean = sanitizeToolName(rawTool);
      if (clean && baseToolLookup.has(clean)) {
        narrowed.add(clean);
      }
    }
    finalTools = Array.from(narrowed).sort(compareCodeUnits);
  } else {
    finalTools = Array.from(baseToolLookup).sort(compareCodeUnits);
  }

  // Path prefixes narrowing
  const derivedPrefixes = Array.from(derivedPrefixSet).sort(compareCodeUnits);
  let finalPrefixes: string[];

  if (Array.isArray(requestedScope?.pathPrefixes)) {
    const narrowed = new Set<string>();
    for (const rawPrefix of requestedScope.pathPrefixes.slice(0, MAX_LOCAL_PLAN_SCOPE_ITEMS)) {
      const clean = normalizeLocalScopePath(rawPrefix, workspaceRoot);
      if (!clean) continue;
      if (anyExplicitPrefixes) {
        // Only allow prefixes strictly equal to or narrower than an approved step's prefix.
        const withinApproved = derivedPrefixes.some((parent) =>
          isRelativePathWithinPrefix(clean, parent),
        );
        if (withinApproved) {
          narrowed.add(clean);
        }
      } else {
        narrowed.add(clean);
      }
    }
    finalPrefixes = Array.from(narrowed).sort(compareCodeUnits);
  } else {
    finalPrefixes = derivedPrefixes;
  }

  // Side-effect budget narrowing (never widen above approved step sum)
  let finalMaxSideEffects = derivedMaxSideEffects;
  if (
    typeof requestedScope?.maxSideEffects === 'number' &&
    Number.isFinite(requestedScope.maxSideEffects) &&
    requestedScope.maxSideEffects >= 0
  ) {
    finalMaxSideEffects = Math.min(
      Math.floor(requestedScope.maxSideEffects),
      derivedMaxSideEffects,
    );
  }

  return {
    tools: finalTools,
    pathPrefixes: finalPrefixes,
    maxSideEffects: finalMaxSideEffects,
  };
}

/**
 * Creates a signed/digest-bound `LocalPlanApprovalGrant` from the user's
 * structured Plan Exit decision. Fails closed if `targetMode` is invalid, no
 * steps are approved, any step ID is unknown, or `expectedPlanDigest` mismatches.
 */
export function createLocalPlanApprovalGrant(
  input: LocalPlanApprovalInput,
): LocalPlanApprovalGrant {
  if (!input || typeof input !== 'object') {
    throw new LocalPlanScopeError('invalid_plan', 'Plan approval input is required');
  }
  if (input.targetMode !== 'guarded' && input.targetMode !== 'full_access') {
    throw new LocalPlanScopeError(
      'invalid_target_mode',
      `Invalid targetMode "${String(input.targetMode)}": expected "guarded" or "full_access"`,
    );
  }

  const planDigest = computeLocalPlanDigest(input.steps);

  if (input.expectedPlanDigest !== undefined) {
    const expected = typeof input.expectedPlanDigest === 'string'
      ? input.expectedPlanDigest.trim().toLowerCase()
      : '';
    if (!digestsEqualConstantTime(planDigest, expected)) {
      throw new LocalPlanScopeError(
        'plan_digest_mismatch',
        'Provided expectedPlanDigest does not match canonical SHA-256 planDigest',
      );
    }
  }

  const orderedStepIds = input.steps.map((s) => s.id.trim());
  const approvedRaw = Array.isArray(input.approvedStepIds) ? input.approvedStepIds : [];

  const allowedScope = narrowLocalPlanScope(
    input.steps,
    approvedRaw,
    input.requestedScope,
    input.workspaceRoot,
  );

  if (
    allowedScope.pathPrefixes.length === 0 &&
    allowedScope.tools.some((tool) => PATH_REQUIRED_TOOLS.has(tool))
  ) {
    throw new LocalPlanScopeError(
      'path_outside_scope',
      'At least one allowed pathPrefix (or "." for explicit workspace root) is required when path-scoped tools are included',
    );
  }

  const approvedSet = new Set(
    approvedRaw
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter(Boolean),
  );

  // Preserve canonical plan step ordering in approvedStepIds / skippedStepIds.
  const approvedStepIds: string[] = [];
  const skippedStepIds: string[] = [];
  for (const id of orderedStepIds) {
    if (approvedSet.has(id)) {
      if (!approvedStepIds.includes(id)) approvedStepIds.push(id);
    } else if (!skippedStepIds.includes(id)) {
      skippedStepIds.push(id);
    }
  }

  const sessionId =
    typeof input.sessionId === 'string' && input.sessionId.trim() !== ''
      ? input.sessionId.trim()
      : undefined;
  const workspaceRoot =
    typeof input.workspaceRoot === 'string' && input.workspaceRoot.trim() !== ''
      ? input.workspaceRoot.trim()
      : undefined;

  return {
    version: 1,
    planDigest,
    approvedStepIds,
    skippedStepIds,
    targetMode: input.targetMode,
    allowedScope,
    sideEffectsUsed: 0,
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
    approvedAt: input.now ?? new Date().toISOString(),
  };
}

/**
 * Fail-closed runtime assertion verifying that `action` is strictly authorized
 * by `grant`. Throws `LocalPlanScopeError` on any violation:
 * - malformed grant or action
 * - planDigest mismatch (constant-time SHA-256 check)
 * - sessionId mismatch when grant is session-bound
 * - stepId not in `grant.approvedStepIds`
 * - tool not in `grant.allowedScope.tools`
 * - path invalid (traversal/absolute escape) or outside `grant.allowedScope.pathPrefixes`
 * - side-effect count exceeding `grant.allowedScope.maxSideEffects`
 */
export function assertActionWithinLocalPlanScope(
  grant: LocalPlanApprovalGrant | null | undefined,
  action: LocalPlanActionCandidate | null | undefined,
): LocalPlanScopeCheckSuccess {
  if (!grant || typeof grant !== 'object') {
    throw new LocalPlanScopeError('invalid_grant', 'Missing LocalPlanApprovalGrant');
  }
  if (
    grant.version !== 1 ||
    typeof grant.planDigest !== 'string' ||
    !SHA256_HEX_RE.test(grant.planDigest) ||
    !Array.isArray(grant.approvedStepIds) ||
    grant.approvedStepIds.length === 0 ||
    (grant.targetMode !== 'guarded' && grant.targetMode !== 'full_access') ||
    !grant.allowedScope ||
    !Array.isArray(grant.allowedScope.tools) ||
    !Array.isArray(grant.allowedScope.pathPrefixes) ||
    typeof grant.allowedScope.maxSideEffects !== 'number' ||
    !Number.isInteger(grant.allowedScope.maxSideEffects) ||
    grant.allowedScope.maxSideEffects < 0 ||
    (grant.sideEffectsUsed !== undefined &&
      (typeof grant.sideEffectsUsed !== 'number' ||
        !Number.isInteger(grant.sideEffectsUsed) ||
        grant.sideEffectsUsed < 0))
  ) {
    throw new LocalPlanScopeError('invalid_grant', 'Malformed LocalPlanApprovalGrant');
  }

  if (!action || typeof action !== 'object') {
    throw new LocalPlanScopeError('invalid_grant', 'Missing action candidate for scope check');
  }

  // 1. Constant-time SHA-256 planDigest binding check
  const candidateDigest = typeof action.planDigest === 'string'
    ? action.planDigest.trim().toLowerCase()
    : '';
  if (!digestsEqualConstantTime(grant.planDigest, candidateDigest)) {
    throw new LocalPlanScopeError(
      'plan_digest_mismatch',
      'Action planDigest does not match approved LocalPlanApprovalGrant digest',
    );
  }

  // 2. Session binding check
  if (grant.sessionId) {
    const actionSession = typeof action.sessionId === 'string' ? action.sessionId.trim() : '';
    if (actionSession !== grant.sessionId) {
      throw new LocalPlanScopeError(
        'session_mismatch',
        'Action sessionId does not match bound plan approval grant',
      );
    }
  }

  // 3. Step approval check (when action cites a stepId)
  if (action.stepId !== undefined) {
    const stepId = typeof action.stepId === 'string' ? action.stepId.trim() : '';
    if (!stepId || !grant.approvedStepIds.includes(stepId)) {
      throw new LocalPlanScopeError(
        'step_not_approved',
        `Step "${stepId || '(empty)'}" was not approved in the active plan grant`,
      );
    }
  }

  // 4. Tool allowlist check (exact match, no wildcards)
  const tool = sanitizeToolName(action.tool);
  if (!tool || !grant.allowedScope.tools.includes(tool)) {
    throw new LocalPlanScopeError(
      'tool_not_allowed',
      `Tool "${String(action.tool ?? '')}" is outside approved plan scope`,
    );
  }

  // 5. Path prefix scope check
  const rawPaths: unknown[] = [];
  if (action.path !== undefined) rawPaths.push(action.path);
  if (action.paths !== undefined) {
    if (!Array.isArray(action.paths)) {
      throw new LocalPlanScopeError('invalid_path', 'Action paths must be an array');
    }
    rawPaths.push(...action.paths);
  }

  const normalizedPaths: string[] = [];
  for (const rawPath of rawPaths) {
    const clean = normalizeLocalScopePath(rawPath, grant.workspaceRoot);
    if (!clean) {
      throw new LocalPlanScopeError(
        'invalid_path',
        `Target path "${String(rawPath)}" is invalid or escapes workspace root`,
      );
    }
    normalizedPaths.push(clean);
  }

  const requiresPath = Boolean(action.requirePath) || PATH_REQUIRED_TOOLS.has(tool);
  if (requiresPath && normalizedPaths.length === 0) {
    throw new LocalPlanScopeError(
      'path_outside_scope',
      `Path-scoped tool "${tool}" must specify target path(s) within approved prefixes`,
    );
  }

  if (normalizedPaths.length > 0) {
    const normalizedGrantPrefixes = grant.allowedScope.pathPrefixes
      .map((p) => normalizeLocalScopePath(p, grant.workspaceRoot))
      .filter((p): p is string => p !== null);

    if (normalizedGrantPrefixes.length === 0) {
      throw new LocalPlanScopeError(
        'path_outside_scope',
        'Approved plan grant has no allowed path prefixes for path-targeted action',
      );
    }

    for (const targetPath of normalizedPaths) {
      const permitted = normalizedGrantPrefixes.some((prefix) =>
        isRelativePathWithinPrefix(targetPath, prefix),
      );
      if (!permitted) {
        throw new LocalPlanScopeError(
          'path_outside_scope',
          `Path "${targetPath}" is outside approved pathPrefixes`,
        );
      }
    }
  }

  // 6. Side-effect budget check (defaults to sideEffect = true, fail closed)
  const isSideEffect = action.sideEffect !== false;
  const used = action.sideEffectsUsed ?? grant.sideEffectsUsed ?? 0;
  if (typeof used !== 'number' || !Number.isInteger(used) || used < 0) {
    throw new LocalPlanScopeError(
      'side_effect_budget_exceeded',
      'Invalid sideEffectsUsed counter (fail closed)',
    );
  }
  if (isSideEffect) {
    if (used + 1 > grant.allowedScope.maxSideEffects) {
      throw new LocalPlanScopeError(
        'side_effect_budget_exceeded',
        `Side-effect budget exceeded (${used + 1} > ${grant.allowedScope.maxSideEffects})`,
      );
    }
    return {
      ok: true,
      planDigest: grant.planDigest,
      remainingSideEffects: grant.allowedScope.maxSideEffects - (used + 1),
    };
  }

  return {
    ok: true,
    planDigest: grant.planDigest,
    remainingSideEffects: Math.max(0, grant.allowedScope.maxSideEffects - used),
  };
}

/** Non-throwing companion to `assertActionWithinLocalPlanScope`. */
export function checkActionWithinLocalPlanScope(
  grant: LocalPlanApprovalGrant | null | undefined,
  action: LocalPlanActionCandidate | null | undefined,
): LocalPlanScopeCheckResult {
  try {
    return assertActionWithinLocalPlanScope(grant, action);
  } catch (err: unknown) {
    if (err instanceof LocalPlanScopeError) {
      return { ok: false, code: err.code, message: err.message };
    }
    return {
      ok: false,
      code: 'invalid_grant',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
