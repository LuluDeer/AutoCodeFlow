// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1148 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Local File-Watch Automation Triggers (Pure Engine)
 *
 * Zero Node.js runtime imports so both Electron main process (`file-watch-triggers.ts`)
 * and renderer (`FileWatchTriggersDrawer.tsx`) share one single source of truth for:
 *  - Trigger rule normalization, clamping, and validation
 *  - Path-traversal / filesystem-root / sensitive-directory guard
 *  - Linear/polynomial-time ReDoS-free glob matcher (no backtracking regexes)
 *  - Cooldown state tracker and hourly token-bucket rate limiter
 *  - Single-pass payload template rendering and dry-run match evaluation
 */

export type FileWatchEventType = 'create' | 'change' | 'delete';
export type FileWatchTargetKind = 'sop' | 'employee' | 'local_playbook';

export type FileWatchTriggerOutcome =
  | 'dispatched'
  | 'dry_run'
  | 'suppressed_cooldown'
  | 'suppressed_rate_limit'
  | 'ignored'
  | 'error';

export interface FileWatchTriggerRule {
  id: string;
  name: string;
  enabled: boolean;
  watchDir: string;
  globPatterns: string[];
  ignorePatterns: string[];
  events: FileWatchEventType[];
  debounceMs: number;
  cooldownMs: number;
  maxTriggersPerHour: number;
  targetKind: FileWatchTargetKind;
  targetId: string;
  payloadTemplate: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FileWatchTriggerPayload {
  triggerId: string;
  ruleId: string;
  ruleName: string;
  watchDir: string;
  relativePath: string;
  absolutePath: string;
  eventType: FileWatchEventType;
  matchedPattern: string;
  targetKind: FileWatchTargetKind;
  targetId: string;
  renderedPayload: string;
  triggeredAt: string;
  timestampMs: number;
  coalescedCount: number;
  dryRun: boolean;
}

export interface FileWatchTriggerHistoryEntry {
  id: string;
  ruleId: string;
  ruleName: string;
  eventType: FileWatchEventType;
  relativePath: string;
  matchedPattern: string | null;
  targetKind: FileWatchTargetKind;
  targetId: string;
  outcome: FileWatchTriggerOutcome;
  reason?: string;
  renderedPayload?: string;
  coalescedCount: number;
  timestampMs: number;
  timestampIso: string;
  dryRun: boolean;
}

export type WatchDirErrorCode =
  | 'empty'
  | 'invalid_characters'
  | 'not_absolute'
  | 'path_traversal'
  | 'unc_path'
  | 'root_directory'
  | 'system_directory'
  | 'home_root'
  | 'sensitive_directory';

export type WatchDirValidationResult =
  | { ok: true; normalizedDir: string }
  | { ok: false; code: WatchDirErrorCode; message: string };

export interface TriggerRuleValidationResult {
  ok: boolean;
  errors: string[];
  watchDirResult: WatchDirValidationResult;
}

export type TriggerMatchReason =
  | 'matched'
  | 'rule_disabled'
  | 'invalid_path'
  | 'event_not_subscribed'
  | 'ignored_pattern'
  | 'no_glob_match';

export interface TriggerMatchEvaluation {
  matched: boolean;
  reason: TriggerMatchReason;
  normalizedPath: string;
  matchedPattern: string | null;
  ignoredByPattern: string | null;
}

export interface GlobMatchOptions {
  caseSensitive?: boolean;
  matchBase?: boolean;
}

export interface WatchDirGuardOptions {
  homeDir?: string;
}

export interface CooldownCheckResult {
  allowed: boolean;
  remainingMs: number;
  nextAllowedAtMs: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remainingTokens: number;
  retryAfterMs: number;
}

export interface PayloadTemplateContext {
  ruleId: string;
  ruleName: string;
  event: FileWatchEventType;
  relativePath: string;
  absolutePath: string;
  watchDir: string;
  fileName: string;
  matchedPattern: string;
  targetKind: FileWatchTargetKind;
  targetId: string;
  timestamp: string;
  coalescedCount: number;
}

/* ============================================================================
 * Constants
 * ========================================================================== */

export const MIN_DEBOUNCE_MS = 200;
export const MAX_DEBOUNCE_MS = 60_000;
export const DEFAULT_DEBOUNCE_MS = 1_000;

export const MIN_COOLDOWN_MS = 1_000;
export const MAX_COOLDOWN_MS = 3_600_000;
export const DEFAULT_COOLDOWN_MS = 10_000;

export const MIN_TRIGGERS_PER_HOUR = 1;
export const MAX_TRIGGERS_PER_HOUR = 3_600;
export const DEFAULT_MAX_TRIGGERS_PER_HOUR = 30;

export const HOUR_MS = 3_600_000;
export const MAX_TRIGGER_HISTORY_ENTRIES = 100;
export const MAX_TRIGGER_RULES = 50;
export const MAX_PATTERNS_PER_RULE = 40;
export const MAX_GLOB_LENGTH = 512;
export const MAX_PATH_LENGTH = 4_096;
const MAX_BRACE_EXPANSIONS = 16;

export const DEFAULT_IGNORE_PATTERNS: readonly string[] = [
  '.git/**',
  'node_modules/**',
  '.env*',
];

export const VALID_FILE_WATCH_EVENTS: readonly FileWatchEventType[] = [
  'create',
  'change',
  'delete',
];

export const VALID_TARGET_KINDS: readonly FileWatchTargetKind[] = [
  'sop',
  'employee',
  'local_playbook',
];

const EVENT_SET = new Set<string>(VALID_FILE_WATCH_EVENTS);
const TARGET_KIND_SET = new Set<string>(VALID_TARGET_KINDS);

/**
 * Sensitive directory names that must never be watched directly or descended into.
 * Matched case-insensitively on normalized POSIX segments.
 */
const SENSITIVE_HOME_REL_DIRS: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.gpg',
  '.kube',
  '.docker',
  '.azure',
  '.config/gcloud',
  '.config/gh',
  '.config/op',
  '.password-store',
  '.1password',
  'library/keychains',
  'appdata/roaming/microsoft/credentials',
  'appdata/roaming/microsoft/protect',
  'appdata/local/microsoft/credentials',
];

const SENSITIVE_SEGMENT_NAMES = new Set<string>([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.password-store',
]);

/**
 * System directories that must never be watched (note: `/var/folders` and `/tmp`
 * are deliberately NOT blocked so macOS/Linux temporary workspace directories work).
 */
const BLOCKED_POSIX_SYSTEM_PREFIXES: readonly string[] = [
  '/etc',
  '/private/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/root',
  '/var/run',
  '/private/var/run',
  '/system',
  '/library/keychains',
];

const BLOCKED_WINDOWS_SYSTEM_PREFIXES: readonly string[] = [
  '/windows',
  '/program files',
  '/program files (x86)',
  '/programdata/microsoft',
  '/system volume information',
  '/$recycle.bin',
];

/* ============================================================================
 * Numeric Clamping & Normalization Helpers
 * ========================================================================== */

export function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

export function clampDebounceMs(value: unknown): number {
  return clampNumber(value, MIN_DEBOUNCE_MS, MAX_DEBOUNCE_MS, DEFAULT_DEBOUNCE_MS);
}

export function clampCooldownMs(value: unknown): number {
  return clampNumber(value, MIN_COOLDOWN_MS, MAX_COOLDOWN_MS, DEFAULT_COOLDOWN_MS);
}

export function clampMaxTriggersPerHour(value: unknown): number {
  return clampNumber(
    value,
    MIN_TRIGGERS_PER_HOUR,
    MAX_TRIGGERS_PER_HOUR,
    DEFAULT_MAX_TRIGGERS_PER_HOUR,
  );
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function stripTrailingSlashesKeepRoot(posixPath: string): string {
  if (posixPath === '/') return '/';
  if (/^[A-Za-z]:\/$/.test(posixPath)) return posixPath;
  let end = posixPath.length;
  while (end > 1 && posixPath.charCodeAt(end - 1) === 47) {
    // Keep drive root "C:/"
    if (end === 3 && posixPath.charCodeAt(1) === 58) break;
    end -= 1;
  }
  return posixPath.slice(0, end);
}

function normalizePosixSlashes(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/**
 * Expands a leading `~` or `~/` using an optional `homeDir`.
 * Leaves literal `~` untouched if `homeDir` is not supplied so the guard can still
 * detect and reject sensitive tilde paths like `~/.ssh` or `~/.aws`.
 */
export function expandHomePrefix(rawDir: string, homeDir?: string): string {
  const trimmed = rawDir.trim();
  if (!homeDir || !homeDir.trim()) return trimmed;
  if (trimmed === '~') return homeDir.trim();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const base = stripTrailingSlashesKeepRoot(normalizePosixSlashes(homeDir.trim()));
    const rest = trimmed.slice(2);
    return base === '/' ? `/${rest}` : `${base}/${rest}`;
  }
  return trimmed;
}

function isPosixPrefixMatch(candidateLower: string, prefixLower: string): boolean {
  return candidateLower === prefixLower || candidateLower.startsWith(`${prefixLower}/`);
}

/* ============================================================================
 * Path-Traversal, Root & Sensitive Directory Guard
 * ========================================================================== */

/**
 * Validates that a local watch directory is absolute, traversal-free, non-root,
 * and outside OS system and sensitive user credential directories (`~/.ssh`, `~/.aws`, etc.).
 */
export function validateWatchDir(
  rawWatchDir: unknown,
  options: WatchDirGuardOptions = {},
): WatchDirValidationResult {
  if (typeof rawWatchDir !== 'string') {
    return { ok: false, code: 'empty', message: 'Watch directory must be a non-empty path.' };
  }
  const trimmed = rawWatchDir.trim();
  if (!trimmed) {
    return { ok: false, code: 'empty', message: 'Watch directory cannot be empty.' };
  }
  if (trimmed.length > MAX_PATH_LENGTH || hasControlChars(trimmed)) {
    return {
      ok: false,
      code: 'invalid_characters',
      message: 'Watch directory contains invalid control characters or exceeds path length limit.',
    };
  }

  // Reject UNC network paths (\\server\share or //server/share)
  if (/^(\\\\|\/\/)/.test(trimmed)) {
    return {
      ok: false,
      code: 'unc_path',
      message: 'Network UNC paths are not permitted as local file-watch targets.',
    };
  }

  // Check literal tilde sensitive directories even when homeDir is not provided
  if (trimmed === '~' || trimmed === '~/' || trimmed === '~\\') {
    return {
      ok: false,
      code: 'home_root',
      message: 'Watching the entire home directory root is not permitted; select a project subdirectory.',
    };
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const tildeRel = normalizePosixSlashes(trimmed.slice(2));
    const tildeSegs = tildeRel.split('/').filter((s) => s.length > 0);
    if (tildeSegs.some((seg) => seg === '..')) {
      return {
        ok: false,
        code: 'path_traversal',
        message: 'Watch directory cannot contain parent traversal segments ("..").',
      };
    }
    const tildeRelLower = tildeSegs.join('/').toLowerCase();
    for (const sensitive of SENSITIVE_HOME_REL_DIRS) {
      if (isPosixPrefixMatch(tildeRelLower, sensitive)) {
        return {
          ok: false,
          code: 'sensitive_directory',
          message: `Watching sensitive directory "~/${sensitive}" is forbidden.`,
        };
      }
    }
  }

  const expanded = expandHomePrefix(trimmed, options.homeDir);

  // Check raw segments BEFORE normalization so `/foo/../bar` is caught even though it could collapse
  const rawForward = expanded.replace(/\\/g, '/');
  const rawSegments = rawForward.split('/');
  if (rawSegments.some((seg) => seg === '..')) {
    return {
      ok: false,
      code: 'path_traversal',
      message: 'Watch directory cannot contain parent traversal segments ("..").',
    };
  }

  // Detect Windows drive vs POSIX absolute path
  const winDriveMatch = /^([A-Za-z]):(.*)$/.exec(rawForward);
  const isPosixAbsolute = rawForward.startsWith('/');

  if (!winDriveMatch && !isPosixAbsolute) {
    return {
      ok: false,
      code: 'not_absolute',
      message: 'Watch directory must be an absolute path.',
    };
  }

  if (winDriveMatch) {
    const driveLetter = winDriveMatch[1].toUpperCase();
    const restRaw = winDriveMatch[2];
    // Reject drive-relative paths like `C:foo` (must be `C:/...` or `C:\...`)
    if (restRaw.length > 0 && !restRaw.startsWith('/')) {
      return {
        ok: false,
        code: 'not_absolute',
        message: 'Windows watch directory must be drive-absolute (e.g. C:\\workspace).',
      };
    }
    const normalizedRest = stripTrailingSlashesKeepRoot(
      normalizePosixSlashes(restRaw || '/'),
    );
    if (normalizedRest === '/' || normalizedRest === '') {
      return {
        ok: false,
        code: 'root_directory',
        message: `Watching drive root "${driveLetter}:\\" is forbidden.`,
      };
    }
    const normalizedDir = `${driveLetter}:${normalizedRest}`;
    const restLower = normalizedRest.toLowerCase();
    for (const sysPrefix of BLOCKED_WINDOWS_SYSTEM_PREFIXES) {
      if (isPosixPrefixMatch(restLower, sysPrefix)) {
        return {
          ok: false,
          code: 'system_directory',
          message: `Watching OS system directory "${normalizedDir}" is forbidden.`,
        };
      }
    }
    const segsLower = normalizedRest.split('/').filter(Boolean).map((s) => s.toLowerCase());
    for (const seg of segsLower) {
      if (SENSITIVE_SEGMENT_NAMES.has(seg)) {
        return {
          ok: false,
          code: 'sensitive_directory',
          message: `Watching sensitive directory segment "${seg}" is forbidden.`,
        };
      }
    }
    for (const sensitiveRel of SENSITIVE_HOME_REL_DIRS) {
      if (restLower.endsWith(`/${sensitiveRel}`) || restLower.includes(`/${sensitiveRel}/`)) {
        return {
          ok: false,
          code: 'sensitive_directory',
          message: `Watching sensitive credential path "${sensitiveRel}" is forbidden.`,
        };
      }
    }
    if (options.homeDir) {
      const homeCheck = checkAgainstHomeDir(normalizedDir, options.homeDir, true);
      if (homeCheck) return homeCheck;
    }
    return { ok: true, normalizedDir };
  }

  // POSIX absolute path
  const normalizedDir = stripTrailingSlashesKeepRoot(normalizePosixSlashes(rawForward));
  if (normalizedDir === '/') {
    return {
      ok: false,
      code: 'root_directory',
      message: 'Watching filesystem root "/" is forbidden.',
    };
  }

  const lowerPosix = normalizedDir.toLowerCase();
  for (const sysPrefix of BLOCKED_POSIX_SYSTEM_PREFIXES) {
    if (isPosixPrefixMatch(lowerPosix, sysPrefix)) {
      return {
        ok: false,
        code: 'system_directory',
        message: `Watching OS system directory "${normalizedDir}" is forbidden.`,
      };
    }
  }

  const segsLower = normalizedDir.split('/').filter(Boolean).map((s) => s.toLowerCase());
  for (const seg of segsLower) {
    if (SENSITIVE_SEGMENT_NAMES.has(seg)) {
      return {
        ok: false,
        code: 'sensitive_directory',
        message: `Watching sensitive directory segment "${seg}" is forbidden.`,
      };
    }
  }
  for (const sensitiveRel of SENSITIVE_HOME_REL_DIRS) {
    if (lowerPosix.endsWith(`/${sensitiveRel}`) || lowerPosix.includes(`/${sensitiveRel}/`)) {
      return {
        ok: false,
        code: 'sensitive_directory',
        message: `Watching sensitive credential path "${sensitiveRel}" is forbidden.`,
      };
    }
  }

  if (options.homeDir) {
    const homeCheck = checkAgainstHomeDir(normalizedDir, options.homeDir, false);
    if (homeCheck) return homeCheck;
  }

  return { ok: true, normalizedDir };
}

function checkAgainstHomeDir(
  normalizedDir: string,
  rawHomeDir: string,
  caseInsensitive: boolean,
): WatchDirValidationResult | null {
  const homeClean = stripTrailingSlashesKeepRoot(normalizePosixSlashes(rawHomeDir.trim()));
  if (!homeClean || homeClean === '/') return null;

  const cmpDir = caseInsensitive ? normalizedDir.toLowerCase() : normalizedDir;
  const cmpHome = caseInsensitive ? homeClean.toLowerCase() : homeClean;

  if (cmpDir === cmpHome) {
    return {
      ok: false,
      code: 'home_root',
      message: 'Watching the entire home directory root is not permitted; select a project subdirectory.',
    };
  }

  if (cmpDir.startsWith(`${cmpHome}/`)) {
    const relLower = cmpDir.slice(cmpHome.length + 1).toLowerCase();
    for (const sensitive of SENSITIVE_HOME_REL_DIRS) {
      if (isPosixPrefixMatch(relLower, sensitive)) {
        return {
          ok: false,
          code: 'sensitive_directory',
          message: `Watching sensitive directory "~/${sensitive}" is forbidden.`,
        };
      }
    }
  }

  return null;
}

/**
 * Validates and normalizes an event path relative to `watchDir`.
 * Rejects empty paths, NUL/control bytes, absolute paths, Windows drive letters,
 * and any `..` traversal segments.
 */
export function normalizeRelativeEventPath(rawRelativePath: unknown): string | null {
  if (typeof rawRelativePath !== 'string') return null;
  const trimmed = rawRelativePath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH || hasControlChars(trimmed)) return null;

  const forward = trimmed.replace(/\\/g, '/');
  // Reject absolute paths and Windows drive-prefixed paths
  if (forward.startsWith('/') || /^[A-Za-z]:/.test(forward)) return null;

  const rawSegs = forward.split('/');
  const cleanSegs: string[] = [];
  for (const seg of rawSegs) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    cleanSegs.push(seg);
  }
  if (cleanSegs.length === 0) return null;
  return cleanSegs.join('/');
}

/* ============================================================================
 * Pure ReDoS-Free Glob Matcher (No Backtracking RegExp)
 * ========================================================================== */

type SegToken =
  | { kind: 'star' }
  | { kind: 'qmark' }
  | { kind: 'char'; ch: string }
  | { kind: 'class'; negated: boolean; chars: Set<string>; ranges: Array<[number, number]> };

/**
 * Sanitizes a single glob pattern string.
 */
export function sanitizeWatchGlobPattern(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\r\n\t\0]/g, ' ')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_GLOB_LENGTH);
}

/**
 * Expands a single non-nested comma brace group `{a,b,c}` (bounded to MAX_BRACE_EXPANSIONS).
 * Keeps brace text literal if unclosed, nested, or exceeding expansion budget.
 */
function expandSimpleBraces(pattern: string): string[] {
  const openIdx = pattern.indexOf('{');
  if (openIdx < 0) return [pattern];
  const closeIdx = pattern.indexOf('}', openIdx + 1);
  if (closeIdx < 0) return [pattern];

  const inner = pattern.slice(openIdx + 1, closeIdx);
  // Do not expand nested braces or patterns without commas
  if (!inner.includes(',') || inner.includes('{') || inner.includes('}')) {
    return [pattern];
  }
  const parts = inner.split(',');
  if (parts.length > MAX_BRACE_EXPANSIONS) {
    return [pattern];
  }
  const prefix = pattern.slice(0, openIdx);
  const suffix = pattern.slice(closeIdx + 1);
  // Bound to a single brace group so expansion never multiplies combinatorially
  return parts.map((part) => `${prefix}${part}${suffix}`);
}

function compileSegmentTokens(patternSeg: string): SegToken[] {
  const tokens: SegToken[] = [];
  let i = 0;
  while (i < patternSeg.length) {
    const ch = patternSeg[i];
    if (ch === '*') {
      // Collapse consecutive `*` so `***` is identical to `*`
      if (tokens.length === 0 || tokens[tokens.length - 1].kind !== 'star') {
        tokens.push({ kind: 'star' });
      }
      i += 1;
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark' });
      i += 1;
      continue;
    }
    if (ch === '[') {
      const closeIdx = patternSeg.indexOf(']', i + 1);
      if (closeIdx > i + 1) {
        let idx = i + 1;
        let negated = false;
        if (patternSeg[idx] === '!' || patternSeg[idx] === '^') {
          negated = true;
          idx += 1;
        }
        const chars = new Set<string>();
        const ranges: Array<[number, number]> = [];
        while (idx < closeIdx) {
          if (idx + 2 < closeIdx && patternSeg[idx + 1] === '-') {
            const lo = patternSeg.charCodeAt(idx);
            const hi = patternSeg.charCodeAt(idx + 2);
            ranges.push(lo <= hi ? [lo, hi] : [hi, lo]);
            idx += 3;
          } else {
            chars.add(patternSeg[idx]);
            idx += 1;
          }
        }
        tokens.push({ kind: 'class', negated, chars, ranges });
        i = closeIdx + 1;
        continue;
      }
    }
    tokens.push({ kind: 'char', ch });
    i += 1;
  }
  return tokens;
}

function tokenMatchesChar(token: Exclude<SegToken, { kind: 'star' }>, ch: string): boolean {
  if (token.kind === 'qmark') return true;
  if (token.kind === 'char') return token.ch === ch; // constant-time-exempt: 字符级 token 匹配，非凭据
  const code = ch.charCodeAt(0);
  let hit = token.chars.has(ch);
  if (!hit) {
    for (let r = 0; r < token.ranges.length; r += 1) {
      const [lo, hi] = token.ranges[r];
      if (code >= lo && code <= hi) {
        hit = true;
        break;
      }
    }
  }
  return token.negated ? !hit : hit;
}

/**
 * Iterative two-pointer wildcard matcher on a single path segment.
 * Worst-case O(P * S), zero recursion, zero exponential backtracking.
 */
function matchSingleSegment(patternSeg: string, targetSeg: string): boolean {
  if (patternSeg === '*') return true;
  if (!patternSeg.includes('*') && !patternSeg.includes('?') && !patternSeg.includes('[')) {
    return patternSeg === targetSeg;
  }

  const tokens = compileSegmentTokens(patternSeg);
  let pi = 0;
  let si = 0;
  let starPi = -1;
  let starSi = -1;

  while (si < targetSeg.length) {
    if (pi < tokens.length && tokens[pi].kind === 'star') {
      starPi = pi;
      starSi = si;
      pi += 1;
    } else if (
      pi < tokens.length &&
      tokens[pi].kind !== 'star' &&
      tokenMatchesChar(tokens[pi] as Exclude<SegToken, { kind: 'star' }>, targetSeg[si])
    ) {
      pi += 1;
      si += 1;
    } else if (starPi !== -1) {
      starSi += 1;
      si = starSi;
      pi = starPi + 1;
    } else {
      return false;
    }
  }

  while (pi < tokens.length && tokens[pi].kind === 'star') {
    pi += 1;
  }
  return pi === tokens.length; // constant-time-exempt: 分词游标长度比较，非凭据
}

/**
 * Iterative two-pointer segment matcher supporting `**` (zero or more segments).
 * Guaranteed polynomial O(|patSegs| * |pathSegs|) with zero recursion or ReDoS risk.
 */
function matchSegmentSequence(rawPatSegs: string[], pathSegs: string[]): boolean {
  // Collapse consecutive `**` segments
  const patSegs: string[] = [];
  for (const seg of rawPatSegs) {
    if (seg === '**' && patSegs[patSegs.length - 1] === '**') continue;
    patSegs.push(seg);
  }

  let pi = 0;
  let si = 0;
  let globstarPi = -1;
  let globstarSi = -1;

  while (si < pathSegs.length) {
    if (pi < patSegs.length && patSegs[pi] === '**') {
      globstarPi = pi;
      globstarSi = si;
      pi += 1;
    } else if (pi < patSegs.length && matchSingleSegment(patSegs[pi], pathSegs[si])) {
      pi += 1;
      si += 1;
    } else if (globstarPi !== -1) {
      globstarSi += 1;
      si = globstarSi;
      pi = globstarPi + 1;
    } else {
      return false;
    }
  }

  while (pi < patSegs.length && patSegs[pi] === '**') {
    pi += 1;
  }
  return pi === patSegs.length;
}

function normalizeGlobTarget(pathStr: string, caseSensitive: boolean): string {
  const clean = pathStr
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  return caseSensitive ? clean : clean.toLowerCase();
}

/**
 * Pure ReDoS-safe glob matcher.
 * Supports `*` (single segment), `**` (zero or more segments), `?` (single char),
 * `[abc]` / `[a-z]` / `[!0-9]` character classes, and single `{a,b}` brace groups.
 */
export function matchGlob(
  rawPattern: string,
  rawTargetPath: string,
  options: GlobMatchOptions = {},
): boolean {
  const caseSensitive = options.caseSensitive ?? true;
  const patternClean = sanitizeWatchGlobPattern(rawPattern);
  if (!patternClean) return false;
  if (typeof rawTargetPath !== 'string' || rawTargetPath.length > MAX_PATH_LENGTH) {
    return false;
  }

  const targetNorm = normalizeGlobTarget(rawTargetPath, caseSensitive);
  if (!targetNorm) return false;
  const targetSegs = targetNorm.split('/').filter(Boolean);
  if (targetSegs.length === 0) return false;

  const expandedPatterns = expandSimpleBraces(patternClean);
  for (const candidate of expandedPatterns) {
    const patNorm = normalizeGlobTarget(candidate, caseSensitive);
    if (!patNorm) continue;
    const patSegs = patNorm.split('/').filter(Boolean);
    if (patSegs.length === 0) continue;

    if (matchSegmentSequence(patSegs, targetSegs)) {
      return true;
    }
    if (options.matchBase && patSegs.length === 1) {
      const basename = targetSegs[targetSegs.length - 1];
      if (matchSingleSegment(patSegs[0], basename)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks whether a relative path is ignored by any pattern in `ignorePatterns`.
 * Slash-less patterns like `.env*` match any path segment (so `apps/api/.env.local` is ignored).
 * Rooted directory patterns like `node_modules/**` also match nested occurrences (`packages/a/node_modules/x`).
 */
export function findMatchingIgnorePattern(
  relativePath: string,
  ignorePatterns: readonly string[],
  options: { caseSensitive?: boolean } = {},
): string | null {
  const caseSensitive = options.caseSensitive ?? true;
  const norm = normalizeRelativeEventPath(relativePath);
  if (!norm) return null;
  const pathSegs = (caseSensitive ? norm : norm.toLowerCase()).split('/');

  for (const rawPattern of ignorePatterns) {
    const pat = sanitizeWatchGlobPattern(rawPattern);
    if (!pat) continue;
    if (matchGlob(pat, norm, { caseSensitive })) return pat;

    // Slash-less ignore pattern (e.g. `.env*`, `*.tmp`) matches any segment along the path
    if (!pat.includes('/')) {
      const patSeg = caseSensitive ? pat : pat.toLowerCase();
      if (pathSegs.some((seg) => matchSingleSegment(patSeg, seg))) {
        return pat;
      }
      continue;
    }

    // Nested directory ignore support (e.g. `.git/**` also ignores `sub/.git/HEAD`)
    if (!pat.startsWith('**/')) {
      if (matchGlob(`**/${pat}`, norm, { caseSensitive })) {
        return pat;
      }
    }
  }
  return null;
}

/* ============================================================================
 * Rule Sanitization, Validation & Defaults
 * ========================================================================== */

function sanitizePatternList(
  raw: unknown,
  fallback?: readonly string[],
): string[] {
  if (!Array.isArray(raw)) {
    return fallback ? [...fallback] : [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = sanitizeWatchGlobPattern(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_PATTERNS_PER_RULE) break;
  }
  return out;
}

function sanitizeEventList(raw: unknown): FileWatchEventType[] {
  if (!Array.isArray(raw)) return ['create', 'change'];
  const seen = new Set<FileWatchEventType>();
  const out: FileWatchEventType[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && EVENT_SET.has(item)) {
      const ev = item as FileWatchEventType;
      if (!seen.has(ev)) {
        seen.add(ev);
        out.push(ev);
      }
    }
  }
  return out.length > 0 ? out : ['create', 'change'];
}

export function createDefaultTriggerRule(
  partial: Partial<FileWatchTriggerRule> = {},
): FileWatchTriggerRule {
  const nowIso = new Date().toISOString();
  const rawIgnore = partial.ignorePatterns;
  return normalizeTriggerRule({
    id: partial.id ?? `fwt-${Date.now().toString(36)}`,
    name: partial.name ?? 'Log Alert Trigger',
    enabled: partial.enabled ?? true,
    watchDir: partial.watchDir ?? '',
    globPatterns: partial.globPatterns ?? ['**/*.log'],
    ignorePatterns: rawIgnore !== undefined ? rawIgnore : [...DEFAULT_IGNORE_PATTERNS],
    events: partial.events ?? ['create', 'change'],
    debounceMs: partial.debounceMs ?? DEFAULT_DEBOUNCE_MS,
    cooldownMs: partial.cooldownMs ?? DEFAULT_COOLDOWN_MS,
    maxTriggersPerHour: partial.maxTriggersPerHour ?? DEFAULT_MAX_TRIGGERS_PER_HOUR,
    targetKind: partial.targetKind ?? 'sop',
    targetId: partial.targetId ?? '',
    payloadTemplate: partial.payloadTemplate ?? '',
    createdAt: partial.createdAt ?? nowIso,
    updatedAt: partial.updatedAt ?? nowIso,
  });
}

/**
 * Normalizes an arbitrary rule object into a safe, clamped `FileWatchTriggerRule`.
 */
export function normalizeTriggerRule(raw: Partial<FileWatchTriggerRule>): FileWatchTriggerRule {
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 100)
      : `fwt-${Date.now().toString(36)}`;
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, 120)
      : id;
  const watchDir =
    typeof raw.watchDir === 'string' ? raw.watchDir.trim().slice(0, MAX_PATH_LENGTH) : '';
  const targetKind: FileWatchTargetKind =
    typeof raw.targetKind === 'string' && TARGET_KIND_SET.has(raw.targetKind)
      ? (raw.targetKind as FileWatchTargetKind)
      : 'sop';
  const targetId =
    typeof raw.targetId === 'string' ? raw.targetId.trim().slice(0, 160) : '';
  const payloadTemplate =
    typeof raw.payloadTemplate === 'string' ? raw.payloadTemplate.slice(0, 4_000) : '';

  return {
    id,
    name,
    enabled: Boolean(raw.enabled),
    watchDir,
    globPatterns: sanitizePatternList(raw.globPatterns),
    ignorePatterns: sanitizePatternList(raw.ignorePatterns, DEFAULT_IGNORE_PATTERNS),
    events: sanitizeEventList(raw.events),
    debounceMs: clampDebounceMs(raw.debounceMs),
    cooldownMs: clampCooldownMs(raw.cooldownMs),
    maxTriggersPerHour: clampMaxTriggersPerHour(raw.maxTriggersPerHour),
    targetKind,
    targetId,
    payloadTemplate,
    ...(typeof raw.createdAt === 'string' && raw.createdAt ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.updatedAt === 'string' && raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
  };
}

/**
 * Validates a normalized or draft `FileWatchTriggerRule` before activation or save.
 */
export function validateTriggerRule(
  rule: FileWatchTriggerRule,
  options: WatchDirGuardOptions = {},
): TriggerRuleValidationResult {
  const errors: string[] = [];
  if (!rule.id.trim()) errors.push('Rule id is required.');
  if (!rule.name.trim()) errors.push('Rule name is required.');

  const watchDirResult = validateWatchDir(rule.watchDir, options);
  if (!watchDirResult.ok) {
    errors.push(watchDirResult.message);
  }

  if (!Array.isArray(rule.globPatterns) || rule.globPatterns.length === 0) {
    errors.push('At least one glob pattern is required.');
  }
  if (!Array.isArray(rule.events) || rule.events.length === 0) {
    errors.push('At least one file event type (create/change/delete) is required.');
  }
  if (!rule.targetId.trim()) {
    errors.push('Target SOP / employee / playbook ID is required.');
  }

  return {
    ok: errors.length === 0,
    errors,
    watchDirResult,
  };
}

/* ============================================================================
 * Trigger Evaluation & Single-Pass Payload Rendering
 * ========================================================================== */

/**
 * Pure rule evaluation against a relative file path and event type.
 * Pass `ignoreEnabledFlag: true` during pattern dry-run previews for disabled or draft rules.
 */
export function evaluateTriggerRuleMatch(
  rule: FileWatchTriggerRule,
  rawRelativePath: string,
  eventType: FileWatchEventType,
  options: { caseSensitive?: boolean; ignoreEnabledFlag?: boolean } = {},
): TriggerMatchEvaluation {
  const normalizedPath = normalizeRelativeEventPath(rawRelativePath);
  if (!normalizedPath) {
    return {
      matched: false,
      reason: 'invalid_path',
      normalizedPath: '',
      matchedPattern: null,
      ignoredByPattern: null,
    };
  }

  if (!options.ignoreEnabledFlag && !rule.enabled) {
    return {
      matched: false,
      reason: 'rule_disabled',
      normalizedPath,
      matchedPattern: null,
      ignoredByPattern: null,
    };
  }

  if (!rule.events.includes(eventType)) {
    return {
      matched: false,
      reason: 'event_not_subscribed',
      normalizedPath,
      matchedPattern: null,
      ignoredByPattern: null,
    };
  }

  const caseSensitive = options.caseSensitive ?? true;
  const ignoredBy = findMatchingIgnorePattern(normalizedPath, rule.ignorePatterns, {
    caseSensitive,
  });
  if (ignoredBy !== null) {
    return {
      matched: false,
      reason: 'ignored_pattern',
      normalizedPath,
      matchedPattern: null,
      ignoredByPattern: ignoredBy,
    };
  }

  for (const pattern of rule.globPatterns) {
    if (matchGlob(pattern, normalizedPath, { caseSensitive })) {
      return {
        matched: true,
        reason: 'matched',
        normalizedPath,
        matchedPattern: pattern,
        ignoredByPattern: null,
      };
    }
  }

  return {
    matched: false,
    reason: 'no_glob_match',
    normalizedPath,
    matchedPattern: null,
    ignoredByPattern: null,
  };
}

export function basenameOfPosixPath(normalizedRelPath: string): string {
  const idx = normalizedRelPath.lastIndexOf('/');
  return idx >= 0 ? normalizedRelPath.slice(idx + 1) : normalizedRelPath;
}

export function joinWatchPath(normalizedWatchDir: string, normalizedRelPath: string): string {
  const dirClean = stripTrailingSlashesKeepRoot(normalizePosixSlashes(normalizedWatchDir));
  if (dirClean === '/' || /^[A-Za-z]:\/$/.test(dirClean)) {
    return `${dirClean}${normalizedRelPath}`;
  }
  return `${dirClean}/${normalizedRelPath}`;
}

/**
 * Renders `payloadTemplate` using a single-pass substitution so user file names
 * containing `{{...}}` are never re-expanded. Defaults to structured JSON when empty.
 */
export function renderTriggerPayloadTemplate(
  template: string,
  ctx: PayloadTemplateContext,
): string {
  const trimmed = template.trim();
  if (!trimmed) {
    return JSON.stringify(
      {
        ruleId: ctx.ruleId,
        ruleName: ctx.ruleName,
        event: ctx.event,
        relativePath: ctx.relativePath,
        absolutePath: ctx.absolutePath,
        watchDir: ctx.watchDir,
        fileName: ctx.fileName,
        matchedPattern: ctx.matchedPattern,
        targetKind: ctx.targetKind,
        targetId: ctx.targetId,
        coalescedCount: ctx.coalescedCount,
        timestamp: ctx.timestamp,
      },
      null,
      2,
    );
  }

  const lookup: Record<string, string> = {
    ruleId: ctx.ruleId,
    ruleName: ctx.ruleName,
    event: ctx.event,
    relativePath: ctx.relativePath,
    absolutePath: ctx.absolutePath,
    watchDir: ctx.watchDir,
    fileName: ctx.fileName,
    matchedPattern: ctx.matchedPattern,
    targetKind: ctx.targetKind,
    targetId: ctx.targetId,
    coalescedCount: String(ctx.coalescedCount),
    timestamp: ctx.timestamp,
  };

  return trimmed.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(lookup, key) ? lookup[key] : whole,
  );
}

/* ============================================================================
 * Pure Debounce Coalescer, Cooldown Gate & Hourly Token-Bucket Rate Limiter
 * ========================================================================== */

export interface PendingCoalescedEvent {
  key: string;
  ruleId: string;
  relativePath: string;
  eventType: FileWatchEventType;
  matchedPattern: string;
  firstSeenMs: number;
  lastSeenMs: number;
  dueAtMs: number;
  coalescedCount: number;
}

/**
 * Pure deterministic event coalescer + per-rule cooldown tracker.
 * Coalesces rapid bursts on `(ruleId, relativePath)` within `debounceMs` and enforces
 * per-rule `cooldownMs` between real automation dispatches.
 */
export class FileEventDebounceCooldownTracker {
  private readonly pending = new Map<string, PendingCoalescedEvent>();
  private readonly lastFiredAtByRule = new Map<string, number>();

  static makeKey(ruleId: string, relativePath: string): string {
    return `${ruleId}\0${relativePath}`;
  }

  /**
   * Registers or merges a matching file event into the debounce buffer.
   * Returns the updated pending entry (including `dueAtMs` and `coalescedCount`).
   */
  enqueue(input: {
    ruleId: string;
    relativePath: string;
    eventType: FileWatchEventType;
    matchedPattern: string;
    debounceMs: number;
    nowMs: number;
  }): PendingCoalescedEvent {
    const key = FileEventDebounceCooldownTracker.makeKey(input.ruleId, input.relativePath);
    const debounce = clampDebounceMs(input.debounceMs);
    const existing = this.pending.get(key);
    if (existing) {
      // Preserve initial 'create' if followed by 'change' in same debounce burst;
      // always upgrade to 'delete' if the file was removed.
      const mergedEvent: FileWatchEventType =
        input.eventType === 'delete'
          ? 'delete'
          : existing.eventType === 'create' && input.eventType === 'change'
            ? 'create'
            : input.eventType;
      const next: PendingCoalescedEvent = {
        ...existing,
        eventType: mergedEvent,
        matchedPattern: input.matchedPattern,
        lastSeenMs: input.nowMs,
        dueAtMs: input.nowMs + debounce,
        coalescedCount: existing.coalescedCount + 1,
      };
      this.pending.set(key, next);
      return next;
    }

    const created: PendingCoalescedEvent = {
      key,
      ruleId: input.ruleId,
      relativePath: input.relativePath,
      eventType: input.eventType,
      matchedPattern: input.matchedPattern,
      firstSeenMs: input.nowMs,
      lastSeenMs: input.nowMs,
      dueAtMs: input.nowMs + debounce,
      coalescedCount: 1,
    };
    this.pending.set(key, created);
    return created;
  }

  takePending(key: string): PendingCoalescedEvent | null {
    const entry = this.pending.get(key) ?? null;
    if (entry) this.pending.delete(key);
    return entry;
  }

  /** Drains all entries whose debounce deadline `dueAtMs <= nowMs`. */
  drainDue(nowMs: number): PendingCoalescedEvent[] {
    const due: PendingCoalescedEvent[] = [];
    for (const [key, entry] of this.pending.entries()) {
      if (entry.dueAtMs <= nowMs) {
        this.pending.delete(key);
        due.push(entry);
      }
    }
    due.sort((a, b) => a.dueAtMs - b.dueAtMs);
    return due;
  }

  pendingCountForRule(ruleId: string): number {
    let count = 0;
    for (const entry of this.pending.values()) {
      if (entry.ruleId === ruleId) count += 1;
    }
    return count;
  }

  checkCooldown(ruleId: string, cooldownMs: number, nowMs: number): CooldownCheckResult {
    const clampedCooldown = clampCooldownMs(cooldownMs);
    const lastFired = this.lastFiredAtByRule.get(ruleId);
    if (lastFired === undefined) {
      return { allowed: true, remainingMs: 0, nextAllowedAtMs: nowMs };
    }
    const nextAllowedAtMs = lastFired + clampedCooldown;
    const remainingMs = Math.max(0, nextAllowedAtMs - nowMs);
    return {
      allowed: remainingMs === 0,
      remainingMs,
      nextAllowedAtMs,
    };
  }

  recordFired(ruleId: string, nowMs: number): void {
    this.lastFiredAtByRule.set(ruleId, nowMs);
  }

  getLastFiredAt(ruleId: string): number | null {
    return this.lastFiredAtByRule.get(ruleId) ?? null;
  }

  clearPendingForRule(ruleId: string): void {
    for (const [key, entry] of this.pending.entries()) {
      if (entry.ruleId === ruleId) this.pending.delete(key);
    }
  }

  resetRule(ruleId: string): void {
    this.clearPendingForRule(ruleId);
    this.lastFiredAtByRule.delete(ruleId);
  }

  clear(): void {
    this.pending.clear();
    this.lastFiredAtByRule.clear();
  }
}

interface TokenBucketState {
  tokens: number;
  capacity: number;
  lastRefillMs: number;
}

/**
 * Pure per-rule continuous hourly token-bucket rate limiter.
 * Refills smoothly at `maxTriggersPerHour / 3_600_000` tokens per millisecond up to capacity.
 */
export class HourlyTokenBucketLimiter {
  private readonly buckets = new Map<string, TokenBucketState>();

  private computeRefilled(
    ruleId: string,
    maxTriggersPerHour: number,
    nowMs: number,
  ): TokenBucketState {
    const capacity = clampMaxTriggersPerHour(maxTriggersPerHour);
    const existing = this.buckets.get(ruleId);
    if (!existing) {
      return { tokens: capacity, capacity, lastRefillMs: nowMs };
    }
    const elapsedMs = Math.max(0, nowMs - existing.lastRefillMs);
    const refilled = existing.tokens + (elapsedMs * capacity) / HOUR_MS;
    const boundedTokens = Math.min(capacity, refilled);
    return {
      tokens: boundedTokens,
      capacity,
      lastRefillMs: nowMs,
    };
  }

  /** Non-mutating check used by UI summaries and dry-run simulations. */
  peek(ruleId: string, maxTriggersPerHour: number, nowMs: number): RateLimitCheckResult {
    const state = this.computeRefilled(ruleId, maxTriggersPerHour, nowMs);
    if (state.tokens >= 1) {
      return {
        allowed: true,
        remainingTokens: Math.floor(state.tokens),
        retryAfterMs: 0,
      };
    }
    const needed = Math.max(0, 1 - state.tokens);
    const retryAfterMs = Math.ceil((needed * HOUR_MS) / state.capacity);
    return {
      allowed: false,
      remainingTokens: 0,
      retryAfterMs,
    };
  }

  /** Consumes 1 token if available; returns retry delay when rate-limited. */
  consume(ruleId: string, maxTriggersPerHour: number, nowMs: number): RateLimitCheckResult {
    const state = this.computeRefilled(ruleId, maxTriggersPerHour, nowMs);
    if (state.tokens >= 1) {
      const nextTokens = state.tokens - 1;
      this.buckets.set(ruleId, {
        tokens: nextTokens,
        capacity: state.capacity,
        lastRefillMs: nowMs,
      });
      return {
        allowed: true,
        remainingTokens: Math.floor(nextTokens),
        retryAfterMs: 0,
      };
    }
    this.buckets.set(ruleId, state);
    const needed = Math.max(0, 1 - state.tokens);
    const retryAfterMs = Math.ceil((needed * HOUR_MS) / state.capacity);
    return {
      allowed: false,
      remainingTokens: 0,
      retryAfterMs,
    };
  }

  resetRule(ruleId: string): void {
    this.buckets.delete(ruleId);
  }

  clear(): void {
    this.buckets.clear();
  }
}
