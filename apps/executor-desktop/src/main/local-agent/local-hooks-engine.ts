// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2045 > 900、validateAndNormalizeRule@L1120 函数体 328 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Workspace Local Agent Lifecycle Hooks Engine
 * & Masked Local MCP Config Inspector (pure Node, zero Electron imports).
 *
 * Clean-room architecture (inspired by R13 + R12):
 * - Loads declarative workspace hooks from `<workspaceRoot>/.acf/hooks.json`
 *   with strict symlink/traversal containment (`lstatSync` + `realpathSync` +
 *   `O_NOFOLLOW` bounded read, max 64 KiB, prototype-pollution rejection).
 * - Zero arbitrary shell execution by default: only strictly whitelisted,
 *   declarative hook actions are accepted (`deny_tool`, `require_approval`,
 *   `redact_output`, `notify_banner`) across 3 lifecycle events
 *   (`PreToolUse`, `PostToolUse`, `OnSessionStop`).
 * - Linear-time glob matching (zero backtracking) and static ReDoS guard for
 *   optional argument/redaction regular expressions.
 * - Read-only workspace MCP config inspector (`<workspaceRoot>/.acf/mcp.json`
 *   or `<workspaceRoot>/.mcp.json`) that strips all environment, header, URL,
 *   and CLI argument secret values before any data leaves main process.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export const HOOKS_DIR_NAME = '.acf';
export const HOOKS_FILE_NAME = 'hooks.json';
export const HOOKS_CONFIG_REL_PATH = '.acf/hooks.json';
export const MCP_PRIMARY_REL_PATH = '.acf/mcp.json';
export const MCP_FALLBACK_REL_PATH = '.mcp.json';

export const MAX_HOOKS_FILE_BYTES = 64 * 1024;
export const MAX_MCP_FILE_BYTES = 64 * 1024;
export const MAX_HOOK_RULES = 64;
export const MAX_MCP_SERVERS = 64;
export const MAX_GLOB_LENGTH = 256;
export const MAX_PATH_MATCH_LENGTH = 1024;
export const MAX_PATTERN_LENGTH = 256;
export const MAX_REGEX_INPUT_CHARS = 16 * 1024;
export const MAX_REDACT_OUTPUT_CHARS = 256 * 1024;
export const MAX_NOTICES_PER_EVAL = 16;
export const MAX_JSON_DEPTH = 16;
export const MASKED_SECRET_VALUE = '••••••••';

export const LOCAL_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'OnSessionStop'] as const;
export type LocalHookEvent = (typeof LOCAL_HOOK_EVENTS)[number];

export const LOCAL_HOOK_ACTIONS = [
  'deny_tool',
  'require_approval',
  'redact_output',
  'notify_banner',
] as const;
export type LocalHookAction = (typeof LOCAL_HOOK_ACTIONS)[number];

export const LOCAL_HOOK_SEVERITIES = ['info', 'warning', 'danger'] as const;
export type LocalHookSeverity = (typeof LOCAL_HOOK_SEVERITIES)[number];

export type LocalHookConfigStatus =
  | 'loaded'
  | 'missing'
  | 'unsafe_path'
  | 'too_large'
  | 'parse_error'
  | 'invalid_schema';

export type LocalHookIssueCode =
  | 'unsafe_path'
  | 'too_large'
  | 'parse_error'
  | 'prototype_key'
  | 'invalid_schema'
  | 'unsafe_action_forbidden'
  | 'unsafe_regex'
  | 'invalid_event_action'
  | 'rule_limit_exceeded';

export interface LocalHookValidationIssue {
  code: LocalHookIssueCode;
  message: string;
  ruleIndex?: number;
  ruleId?: string;
  field?: string;
}

export interface LocalHookMatcher {
  tool?: string;
  pathPrefix?: string;
  pathGlob?: string;
  argRegex?: string;
}

export interface LocalHookRule {
  id: string;
  name?: string;
  description?: string;
  event: LocalHookEvent;
  enabled: boolean;
  action: LocalHookAction;
  matcher: LocalHookMatcher;
  reason?: string;
  message?: string;
  severity: LocalHookSeverity;
  pattern?: string;
  literal?: boolean;
  flags?: string;
  replacement?: string;
  sessionStatuses?: ReadonlyArray<'succeeded' | 'failed' | 'aborted' | 'stopped'>;
}

export interface LoadedLocalHooksConfig {
  workspaceRoot: string;
  configPath: string;
  status: LocalHookConfigStatus;
  version: number;
  sizeBytes: number;
  rules: LocalHookRule[];
  issues: LocalHookValidationIssue[];
  loadedAt: string;
}

export interface LocalHookNotice {
  ruleId: string;
  ruleName?: string;
  event: LocalHookEvent;
  severity: LocalHookSeverity;
  message: string;
}

export interface LocalHookMatchedRule {
  ruleId: string;
  ruleName?: string;
  event: LocalHookEvent;
  action: LocalHookAction;
  severity: LocalHookSeverity;
  reason?: string;
  message?: string;
}

export interface PreToolUseContext {
  toolName: string;
  path?: string;
  args?: unknown;
  argsText?: string;
}

export type PreToolUseOutcome = 'allow' | 'require_approval' | 'deny';

export interface PreToolUseDecision {
  decision: PreToolUseOutcome;
  allowed: boolean;
  requiresApproval: boolean;
  denied: boolean;
  reason?: string;
  matchedRules: LocalHookMatchedRule[];
  notices: LocalHookNotice[];
}

export interface PostToolUseContext {
  toolName: string;
  path?: string;
  args?: unknown;
  argsText?: string;
  output: string;
}

export interface PostToolUseResult {
  output: string;
  redacted: boolean;
  redactionCount: number;
  appliedRedactionRuleIds: string[];
  matchedRules: LocalHookMatchedRule[];
  notices: LocalHookNotice[];
}

export type LocalSessionStopStatus = 'succeeded' | 'failed' | 'aborted' | 'stopped';

export interface OnSessionStopContext {
  sessionId?: string;
  status?: LocalSessionStopStatus;
  summary?: string;
  toolName?: string;
  path?: string;
}

export interface OnSessionStopResult {
  matchedRules: LocalHookMatchedRule[];
  notices: LocalHookNotice[];
}

export interface DryRunHookInput {
  event?: LocalHookEvent;
  toolName: string;
  path?: string;
  argsText?: string;
  args?: unknown;
  sampleOutput?: string;
  sessionStatus?: LocalSessionStopStatus;
}

export interface DryRunHookResult {
  event: LocalHookEvent;
  toolName: string;
  path?: string;
  decision: PreToolUseOutcome;
  reason?: string;
  matchedRules: LocalHookMatchedRule[];
  notices: LocalHookNotice[];
  redactedOutput?: string;
  redactionCount: number;
  appliedRedactionRuleIds: string[];
}

export interface LocalMcpMaskedEnvEntry {
  key: string;
  masked: string;
  sensitive: boolean;
}

export type LocalMcpTransport = 'stdio' | 'http' | 'sse' | 'unknown';

export interface LocalMcpServerView {
  name: string;
  transport: LocalMcpTransport;
  enabled: boolean;
  command?: string;
  args: string[];
  url?: string;
  envKeys: string[];
  maskedEnv: LocalMcpMaskedEnvEntry[];
  hasEnvSecrets: boolean;
  headerKeys: string[];
  hasHeaderSecrets: boolean;
}

export interface WorkspaceLocalMcpInspection {
  workspaceRoot: string;
  sourcePath: '.acf/mcp.json' | '.mcp.json' | null;
  status: LocalHookConfigStatus;
  sizeBytes: number;
  servers: LocalMcpServerView[];
  issues: LocalHookValidationIssue[];
  inspectedAt: string;
}

export interface WorkspaceHooksAndMcpSnapshot {
  hooks: LoadedLocalHooksConfig;
  mcp: WorkspaceLocalMcpInspection;
}

export interface WorkspaceHooksRuntime {
  readonly workspaceRoot: string;
  getConfig(): LoadedLocalHooksConfig;
  reload(): LoadedLocalHooksConfig;
  evaluatePreToolUse(ctx: PreToolUseContext): PreToolUseDecision;
  evaluatePostToolUse(ctx: PostToolUseContext): PostToolUseResult;
  evaluateOnSessionStop(ctx?: OnSessionStopContext): OnSessionStopResult;
  dryRun(input: DryRunHookInput): DryRunHookResult;
}

export interface SafeRegexValidationOk {
  ok: true;
}

export interface SafeRegexValidationFail {
  ok: false;
  code: string;
  reason: string;
}

export type SafeRegexValidationResult = SafeRegexValidationOk | SafeRegexValidationFail;

const FORBIDDEN_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_EXECUTION_FIELDS = new Set([
  'command',
  'cmd',
  'shell',
  'exec',
  'script',
  'spawn',
  'run',
  'eval',
  'bash',
  'sh',
  'powershell',
  'program',
  'binary',
  'args',
]);

const FORBIDDEN_EXECUTION_ACTIONS = new Set([
  'exec',
  'execute',
  'shell',
  'command',
  'run',
  'run_command',
  'spawn',
  'script',
  'bash',
  'sh',
  'eval',
  'webhook',
  'http',
  'fetch',
]);

const ALLOWED_TOP_LEVEL_HOOK_KEYS = new Set(['version', 'hooks']);

const ALLOWED_RULE_KEYS = new Set([
  'id',
  'name',
  'description',
  'event',
  'enabled',
  'action',
  'matcher',
  'tool',
  'pathPrefix',
  'pathGlob',
  'argRegex',
  'reason',
  'message',
  'severity',
  'pattern',
  'literal',
  'flags',
  'replacement',
  'sessionStatuses',
]);

const ALLOWED_MATCHER_KEYS = new Set(['tool', 'pathPrefix', 'pathGlob', 'argRegex']);

const ALLOWED_EVENT_ACTIONS: Readonly<Record<LocalHookEvent, ReadonlySet<LocalHookAction>>> = {
  PreToolUse: new Set<LocalHookAction>(['deny_tool', 'require_approval', 'notify_banner']),
  PostToolUse: new Set<LocalHookAction>(['redact_output', 'notify_banner']),
  OnSessionStop: new Set<LocalHookAction>(['notify_banner']),
};

const VALID_SESSION_STATUSES = new Set<LocalSessionStopStatus>([
  'succeeded',
  'failed',
  'aborted',
  'stopped',
]);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const SAFE_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SENSITIVE_KEY_RE =
  /(api[_-]?key|token|secret|password|passwd|pwd|auth|authorization|credential|bearer|private[_-]?key|access[_-]?key|client[_-]?secret|cookie|session|pat|jwt|dsn|conn(ection)?[_-]?str)/i;
const SECRET_VALUE_PREFIX_RE =
  /^(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|glpat-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16})/;
const SENSITIVE_CLI_FLAG_RE =
  /^(--?(?:api[-_]?key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|pwd|bearer|auth|authorization|key|credential|cookie|header))$/i;
const SENSITIVE_CLI_KV_RE =
  /^(--?[A-Za-z0-9_.-]*(?:key|token|secret|pass|pwd|auth|bearer|cred|cookie|header)[A-Za-z0-9_.-]*)=(.+)$/i;
const GENERIC_ENV_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]{0,127})=(.+)$/;

const SYSTEM_ROOT_DENYLIST = new Set(
  [
    '/',
    '/etc',
    '/usr',
    '/bin',
    '/sbin',
    '/lib',
    '/lib64',
    '/System',
    '/Library',
    '/private',
    '/private/etc',
    '/private/System',
    '/private/Library',
    '/var',
    '/private/var',
    '/boot',
    '/dev',
    '/proc',
    '/sys',
    'c:/',
    'c:/windows',
    'c:/windows/system32',
    'c:/program files',
    'c:/program files (x86)',
    'c:/programdata',
    'c:/users',
  ].map((entry) => entry.toLowerCase()),
);

function errnoCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? code : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function boundedString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\u0000/g, '').trim().slice(0, maxLen);
}

function isSystemRoot(rawPath: string): boolean {
  const normalized = path.posix.normalize(rawPath.trim().replace(/\\/g, '/')).toLowerCase();
  if (/^[a-z]:\/?$/.test(normalized)) return true;
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  return SYSTEM_ROOT_DENYLIST.has(trimmed);
}

function isRealPathInside(realRoot: string, realCandidate: string): boolean {
  const rootCmp = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const candCmp = process.platform === 'win32' ? realCandidate.toLowerCase() : realCandidate;
  const rel = path.relative(rootCmp, candCmp);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

type ContainedFileReadResult =
  | { status: 'loaded'; content: string; sizeBytes: number }
  | { status: 'missing'; sizeBytes: 0 }
  | { status: 'unsafe_path'; sizeBytes: 0; message: string }
  | { status: 'too_large'; sizeBytes: number; message: string };

/**
 * Reads a relative file inside `workspaceRoot` with strict containment:
 * - Rejects empty/NUL/system-root workspaces.
 * - Verifies every path segment via `lstatSync` (no symlinks anywhere along path)
 *   and `realpathSync` containment inside `realpathSync(workspaceRoot)`.
 * - Opens final file with `O_NOFOLLOW` when supported, verifies `fstatSync().isFile()`
 *   and enforces `maxBytes` before allocating/returning content.
 */
function readContainedWorkspaceFile(
  workspaceRoot: string,
  segments: readonly string[],
  maxBytes: number,
): ContainedFileReadResult {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || workspaceRoot.includes('\u0000')) {
    return { status: 'unsafe_path', sizeBytes: 0, message: 'Workspace root path is invalid' };
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\u0000')) {
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Invalid relative config segment' };
    }
  }

  const resolvedBase = path.resolve(workspaceRoot.trim());
  if (isSystemRoot(resolvedBase)) {
    return { status: 'unsafe_path', sizeBytes: 0, message: 'System root directory is not permitted as workspace' };
  }

  let realRoot: string;
  try {
    const rootStat = fs.statSync(resolvedBase);
    if (!rootStat.isDirectory()) {
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Workspace root is not a directory' };
    }
    realRoot = fs.realpathSync(resolvedBase);
  } catch {
    return { status: 'unsafe_path', sizeBytes: 0, message: 'Workspace root could not be resolved' };
  }

  if (isSystemRoot(realRoot)) {
    return { status: 'unsafe_path', sizeBytes: 0, message: 'Resolved workspace root points to a system directory' };
  }

  let current = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isFinal = i === segments.length - 1;
    const candidate = path.join(current, seg);

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(candidate);
    } catch (err) {
      if (errnoCode(err) === 'ENOENT') {
        return { status: 'missing', sizeBytes: 0 };
      }
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Failed to stat workspace config path' };
    }

    if (stat.isSymbolicLink()) {
      return {
        status: 'unsafe_path',
        sizeBytes: 0,
        message: `Symbolic link rejected for workspace config segment "${seg}"`,
      };
    }

    if (!isFinal) {
      if (!stat.isDirectory()) {
        return {
          status: 'unsafe_path',
          sizeBytes: 0,
          message: `Expected directory for workspace config segment "${seg}"`,
        };
      }
    } else {
      if (!stat.isFile()) {
        return {
          status: 'unsafe_path',
          sizeBytes: 0,
          message: `Expected regular file for workspace config "${segments.join('/')}"`,
        };
      }
      if (stat.size > maxBytes) {
        return {
          status: 'too_large',
          sizeBytes: stat.size,
          message: `Config file exceeds maximum allowed size of ${maxBytes} bytes`,
        };
      }
    }

    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Failed to resolve workspace config realpath' };
    }
    if (!isRealPathInside(realRoot, realCandidate)) {
      return {
        status: 'unsafe_path',
        sizeBytes: 0,
        message: 'Workspace config path escapes workspace root boundary',
      };
    }
    current = realCandidate;
  }

  const noFollowFlag = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  let fd: number | null = null;
  try {
    fd = fs.openSync(current, fs.constants.O_RDONLY | noFollowFlag);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Config target is not a regular file' };
    }
    if (fstat.size > maxBytes) {
      return {
        status: 'too_large',
        sizeBytes: fstat.size,
        message: `Config file exceeds maximum allowed size of ${maxBytes} bytes`,
      };
    }

    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let totalRead = 0;
    while (totalRead < buf.length) {
      const n = fs.readSync(fd, buf, totalRead, buf.length - totalRead, null);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead > maxBytes) {
      return {
        status: 'too_large',
        sizeBytes: totalRead,
        message: `Config file exceeds maximum allowed size of ${maxBytes} bytes`,
      };
    }
    return {
      status: 'loaded',
      content: buf.subarray(0, totalRead).toString('utf8'),
      sizeBytes: totalRead,
    };
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT') return { status: 'missing', sizeBytes: 0 };
    if (code === 'ELOOP') {
      return { status: 'unsafe_path', sizeBytes: 0, message: 'Symbolic link rejected while opening config file' };
    }
    return { status: 'unsafe_path', sizeBytes: 0, message: 'Failed to read workspace config safely' };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors on readonly fd.
      }
    }
  }
}

type SafeJsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false; code: 'parse_error' | 'prototype_key' | 'invalid_schema'; message: string; field?: string };

/**
 * Parses JSON while strictly rejecting prototype-pollution keys (`__proto__`,
 * `constructor`, `prototype`) anywhere in the object tree and enforcing max nesting depth.
 */
function parseJsonSafely(rawText: string): SafeJsonParseResult {
  let forbiddenKeyFound: string | null = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText, (key, value: unknown) => {
      if (key !== '' && FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        forbiddenKeyFound = key;
      }
      return value;
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 160) : 'Malformed JSON';
    return { ok: false, code: 'parse_error', message: `Invalid JSON syntax: ${detail}` };
  }

  if (forbiddenKeyFound !== null) {
    return {
      ok: false,
      code: 'prototype_key',
      field: forbiddenKeyFound,
      message: `Forbidden prototype key "${forbiddenKeyFound}" rejected`,
    };
  }

  const stack: Array<{ node: unknown; depth: number }> = [{ node: parsed, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    if (current.depth > MAX_JSON_DEPTH) {
      return {
        ok: false,
        code: 'invalid_schema',
        message: `JSON nesting exceeds maximum depth of ${MAX_JSON_DEPTH}`,
      };
    }
    const { node, depth } = current;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        stack.push({ node: node[i], depth: depth + 1 });
      }
    } else if (node !== null && typeof node === 'object') {
      const ownNames = Object.getOwnPropertyNames(node);
      for (const key of ownNames) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          return {
            ok: false,
            code: 'prototype_key',
            field: key,
            message: `Forbidden prototype key "${key}" rejected`,
          };
        }
        const record = node as Record<string, unknown>;
        stack.push({ node: record[key], depth: depth + 1 });
      }
    }
  }

  return { ok: true, value: parsed };
}

/**
 * ReDoS-safe linear glob matcher (zero backtracking, zero RegExp compilation).
 *
 * - Default mode (`pathMode: false`): `*` matches 0+ chars, `?` matches 1 char.
 *   Runs in O(|pattern| + |value|) via two-pointer iterative scan.
 * - Path mode (`pathMode: true`): `**` matches 0+ path segments (including `/`),
 *   `*` matches 0+ non-`/` chars, `?` matches 1 non-`/` char.
 *   Runs in strictly bounded O(|pattern| * |value|) iterative DP with no recursion.
 */
export function matchGlobLinear(
  pattern: string,
  value: string,
  options?: { pathMode?: boolean; caseInsensitive?: boolean },
): boolean {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (pattern.length === 0 || pattern.length > MAX_GLOB_LENGTH) return false;
  if (value.length > MAX_PATH_MATCH_LENGTH) return false;

  const caseInsensitive = options?.caseInsensitive === true;
  const pathMode = options?.pathMode === true;
  const pat = caseInsensitive ? pattern.toLowerCase() : pattern;
  const str = caseInsensitive ? value.toLowerCase() : value;

  if (!pathMode) {
    let pi = 0;
    let si = 0;
    let starIdx = -1;
    let matchIdx = 0;

    while (si < str.length) {
      if (pi < pat.length && (pat[pi] === '?' || pat[pi] === str[si])) {
        pi += 1;
        si += 1;
      } else if (pi < pat.length && pat[pi] === '*') {
        starIdx = pi;
        matchIdx = si;
        pi += 1;
      } else if (starIdx !== -1) {
        pi = starIdx + 1;
        matchIdx += 1;
        si = matchIdx;
      } else {
        return false;
      }
    }

    while (pi < pat.length && pat[pi] === '*') {
      pi += 1;
    }
    return pi === pat.length;
  }

  // Path-aware glob matching via bounded iterative segment/character DP.
  const normPat = normalizeRelativePathForMatch(pat);
  const normStr = normalizeRelativePathForMatch(str);

  type Token = { kind: 'globstar' } | { kind: 'star' } | { kind: 'qmark' } | { kind: 'char'; ch: string };
  const tokens: Token[] = [];
  for (let i = 0; i < normPat.length; i += 1) {
    if (normPat[i] === '*') {
      if (normPat[i + 1] === '*') {
        while (normPat[i + 1] === '*') i += 1;
        // Collapse `**/` followed by zero-segment match cleanly during DP.
        tokens.push({ kind: 'globstar' });
      } else {
        tokens.push({ kind: 'star' });
      }
    } else if (normPat[i] === '?') {
      tokens.push({ kind: 'qmark' });
    } else {
      tokens.push({ kind: 'char', ch: normPat[i] });
    }
  }

  const m = tokens.length;
  const n = normStr.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 1; i <= m; i += 1) {
    const tok = tokens[i - 1];
    curr.fill(0);

    if (tok.kind === 'globstar') {
      // `**` matches 0 or more of any character (including `/`).
      let seen = false;
      for (let j = 0; j <= n; j += 1) {
        if (prev[j] === 1) seen = true;
        if (seen) curr[j] = 1;
      }
      // Special convenience: `**/` can match zero leading directories (e.g. `**/*.env` matches `.env`).
      const nextTok = i < m ? tokens[i] : undefined;
      if (nextTok && nextTok.kind === 'char' && nextTok.ch === '/') {
        // Carry prev[j] across the upcoming `/` if at start or right after `/` by peeking below.
        // We handle this by allowing `**` followed by `/` to advance cleanly:
        const nextSlash = new Uint8Array(n + 1);
        for (let j = 0; j <= n; j += 1) {
          if (curr[j] === 1 && j < n && normStr[j] === '/') {
            nextSlash[j + 1] = 1;
          }
          if (prev[j] === 1 && (j === 0 || normStr[j - 1] === '/')) {
            nextSlash[j] = 1;
          }
        }
        // Consume the `/` token right here so `**/` acts atomically.
        prev = nextSlash;
        i += 1;
        continue;
      }
    } else if (tok.kind === 'star') {
      // `*` matches 0 or more non-`/` characters.
      for (let j = 0; j <= n; j += 1) {
        if (prev[j] === 1) {
          curr[j] = 1;
        } else if (j > 0 && curr[j - 1] === 1 && normStr[j - 1] !== '/') {
          curr[j] = 1;
        }
      }
    } else if (tok.kind === 'qmark') {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && normStr[j - 1] !== '/') {
          curr[j] = 1;
        }
      }
    } else {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && normStr[j - 1] === tok.ch) {
          curr[j] = 1;
        }
      }
    }

    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

/**
 * Static ReDoS safety validator for declarative hook regex patterns (`argRegex` & `redact_output`).
 * Rejects:
 * - Empty or oversized patterns (> 256 chars)
 * - Backreferences (`\1`..`\9`, `\k<...>`)
 * - Lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`)
 * - Nested quantifiers (`(a+)+`, `(a*)*`, `([a-z]+){2,}`, `(.*a)+`)
 * - Alternation inside repeated groups (`(a|aa)+`, `(foo|bar)*`)
 * - Unbounded / huge brace quantifiers (`{m,n}` with bound > 64)
 * - Multiple unbounded dot/wildcard loops (`.*.*`, `.+.+`)
 */
export function validateSafeRegex(pattern: string): SafeRegexValidationResult {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    return { ok: false, code: 'unsafe_regex', reason: 'Regex pattern must be a non-empty string' };
  }
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return {
      ok: false,
      code: 'unsafe_regex',
      reason: `Regex pattern exceeds maximum length of ${MAX_PATTERN_LENGTH} characters`,
    };
  }
  if (pattern.includes('\u0000')) {
    return { ok: false, code: 'unsafe_regex', reason: 'Regex pattern contains NUL byte' };
  }

  interface GroupFrame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }

  const stack: GroupFrame[] = [{ hasQuantifier: false, hasAlternation: false }];
  let inCharClass = false;
  let lastAtomWasGroup = false;
  let lastGroupFrame: GroupFrame | null = null;
  let lastAtomWasWildcardQuantified = false;
  let unboundedWildcardRuns = 0;

  const readBraceQuantifier = (
    start: number,
  ): { end: number; isRepeating: boolean; tooLarge: boolean } | null => {
    let j = start + 1;
    let minDigits = '';
    while (j < pattern.length && pattern[j] >= '0' && pattern[j] <= '9') {
      minDigits += pattern[j];
      j += 1;
    }
    if (!minDigits) return null;
    let maxDigits: string | null = null;
    let unbounded = false;
    if (pattern[j] === ',') {
      j += 1;
      let buf = '';
      while (j < pattern.length && pattern[j] >= '0' && pattern[j] <= '9') {
        buf += pattern[j];
        j += 1;
      }
      if (buf) maxDigits = buf;
      else unbounded = true;
    }
    if (pattern[j] !== '}') return null;
    const minVal = Number.parseInt(minDigits, 10);
    const maxVal = maxDigits !== null ? Number.parseInt(maxDigits, 10) : minVal;
    const tooLarge = minVal > 64 || maxVal > 64;
    const isRepeating = unbounded || maxVal > 1 || minVal > 1;
    return { end: j, isRepeating, tooLarge };
  };

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next === undefined) {
        return { ok: false, code: 'unsafe_regex', reason: 'Trailing escape in regex pattern' };
      }
      if (!inCharClass && ((next >= '1' && next <= '9') || next === 'k')) {
        return {
          ok: false,
          code: 'unsafe_regex',
          reason: 'Backreferences are forbidden in declarative hook regexes',
        };
      }
      i += 1;
      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        lastAtomWasGroup = false;
        lastGroupFrame = null;
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (ch === '(') {
      if (pattern[i + 1] === '?') {
        const after = pattern.slice(i + 2, i + 4);
        if (after.startsWith('=') || after.startsWith('!') || after === '<=' || after === '<!') {
          return {
            ok: false,
            code: 'unsafe_regex',
            reason: 'Lookaround assertions are forbidden in declarative hook regexes',
          };
        }
      }
      stack.push({ hasQuantifier: false, hasAlternation: false });
      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) {
        return { ok: false, code: 'unsafe_regex', reason: 'Unbalanced closing parenthesis' };
      }
      const popped = stack.pop()!;
      const parent = stack[stack.length - 1];
      if (popped.hasQuantifier) parent.hasQuantifier = true;
      if (popped.hasAlternation) parent.hasAlternation = true;
      lastAtomWasGroup = true;
      lastGroupFrame = popped;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (ch === '|') {
      stack[stack.length - 1].hasAlternation = true;
      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '{') {
      let isRepeating = true;
      let isUnbounded = ch === '*' || ch === '+';
      if (ch === '{') {
        const parsedBrace = readBraceQuantifier(i);
        if (!parsedBrace) {
          lastAtomWasGroup = false;
          lastGroupFrame = null;
          lastAtomWasWildcardQuantified = false;
          continue;
        }
        if (parsedBrace.tooLarge) {
          return {
            ok: false,
            code: 'unsafe_regex',
            reason: 'Quantifier repetition bound exceeds safe limit of 64',
          };
        }
        isRepeating = parsedBrace.isRepeating;
        isUnbounded = pattern.slice(i, parsedBrace.end + 1).includes(',}');
        i = parsedBrace.end;
      }

      // Skip optional lazy modifier `?`.
      if (pattern[i + 1] === '?') {
        i += 1;
      }

      if (isRepeating) {
        stack[stack.length - 1].hasQuantifier = true;
        if (lastAtomWasGroup && lastGroupFrame) {
          if (lastGroupFrame.hasQuantifier) {
            return {
              ok: false,
              code: 'unsafe_regex',
              reason: 'Nested quantifiers are forbidden to prevent catastrophic backtracking',
            };
          }
          if (lastGroupFrame.hasAlternation) {
            return {
              ok: false,
              code: 'unsafe_regex',
              reason: 'Repeated alternation groups are forbidden to prevent ReDoS',
            };
          }
        }
        if (isUnbounded && lastAtomWasWildcardQuantified) {
          unboundedWildcardRuns += 1;
          if (unboundedWildcardRuns > 1) {
            return {
              ok: false,
              code: 'unsafe_regex',
              reason: 'Multiple unbounded wildcard quantifiers are forbidden to prevent ReDoS',
            };
          }
        }
      }

      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    if (ch === '?') {
      // Optional single-char quantifier; safe unless chained on already quantified wildcard.
      lastAtomWasGroup = false;
      lastGroupFrame = null;
      lastAtomWasWildcardQuantified = false;
      continue;
    }

    lastAtomWasGroup = false;
    lastGroupFrame = null;
    lastAtomWasWildcardQuantified = ch === '.';
  }

  if (inCharClass) {
    return { ok: false, code: 'unsafe_regex', reason: 'Unterminated character class in regex' };
  }
  if (stack.length !== 1) {
    return { ok: false, code: 'unsafe_regex', reason: 'Unbalanced parentheses in regex' };
  }

  try {
    // Verify JS engine accepts the pattern cleanly.
    new RegExp(pattern);
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 120) : 'Invalid regex';
    return { ok: false, code: 'unsafe_regex', reason: `Invalid regular expression: ${detail}` };
  }

  return { ok: true };
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeRelativePathForMatch(rawPath: string): string {
  const replaced = rawPath.replace(/\\/g, '/').replace(/\u0000/g, '').trim();
  const stripped = replaced.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  return stripped.replace(/\/{2,}/g, '/');
}

function matchesPathPrefix(prefix: string, candidatePath: string): boolean {
  const normPrefix = normalizeRelativePathForMatch(prefix);
  const normCandidate = normalizeRelativePathForMatch(candidatePath);
  if (!normPrefix || !normCandidate) return false;
  if (normPrefix.endsWith('/')) {
    return normCandidate.startsWith(normPrefix);
  }
  if (normCandidate === normPrefix) return true;
  if (normCandidate.startsWith(`${normPrefix}/`)) return true;
  if (normPrefix.startsWith('.') && !normPrefix.includes('/') && normCandidate.startsWith(`${normPrefix}.`)) {
    return true;
  }
  return false;
}

function serializeArgsText(args?: unknown, argsText?: string): string {
  if (typeof argsText === 'string' && argsText.length > 0) {
    return argsText.slice(0, MAX_REGEX_INPUT_CHARS);
  }
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args.slice(0, MAX_REGEX_INPUT_CHARS);
  try {
    return JSON.stringify(args).slice(0, MAX_REGEX_INPUT_CHARS);
  } catch {
    return '';
  }
}

function isHookEvent(value: unknown): value is LocalHookEvent {
  return value === 'PreToolUse' || value === 'PostToolUse' || value === 'OnSessionStop';
}

function isHookAction(value: unknown): value is LocalHookAction {
  return (
    value === 'deny_tool' ||
    value === 'require_approval' ||
    value === 'redact_output' ||
    value === 'notify_banner'
  );
}

function isHookSeverity(value: unknown): value is LocalHookSeverity {
  return value === 'info' || value === 'warning' || value === 'danger';
}

function defaultSeverityForAction(action: LocalHookAction): LocalHookSeverity {
  switch (action) {
    case 'deny_tool':
      return 'danger';
    case 'require_approval':
      return 'warning';
    case 'redact_output':
    case 'notify_banner':
      return 'info';
  }
}

function normalizeRegexFlags(rawFlags: unknown, includeGlobal: boolean): string {
  const allowed = new Set(['i', 'm']);
  const picked = new Set<string>();
  if (includeGlobal) picked.add('g');
  if (typeof rawFlags === 'string') {
    for (const ch of rawFlags) {
      if (allowed.has(ch)) picked.add(ch);
    }
  }
  return Array.from(picked).join('');
}

function validateAndNormalizeRule(
  raw: unknown,
  index: number,
  inferredEvent: LocalHookEvent | undefined,
  issues: LocalHookValidationIssue[],
): LocalHookRule | null {
  if (!isPlainRecord(raw)) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      message: `Hook rule at index ${index} must be a plain object`,
    });
    return null;
  }

  // Reject any shell/command execution fields immediately (zero shell execution by default).
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_EXECUTION_FIELDS.has(key.toLowerCase())) {
      issues.push({
        code: 'unsafe_action_forbidden',
        ruleIndex: index,
        field: key,
        message: `Execution field "${key}" is forbidden in declarative workspace hooks`,
      });
      return null;
    }
    if (!ALLOWED_RULE_KEYS.has(key)) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        field: key,
        message: `Unknown hook rule field "${key}" rejected`,
      });
      return null;
    }
  }

  const rawId = raw.id !== undefined ? boundedString(raw.id, 80) : `hook-${index + 1}`;
  if (!SAFE_ID_RE.test(rawId)) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      field: 'id',
      message: `Hook rule id "${rawId}" contains invalid characters`,
    });
    return null;
  }

  const eventCandidate = raw.event ?? inferredEvent;
  if (!isHookEvent(eventCandidate)) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      ruleId: rawId,
      field: 'event',
      message: `Hook rule "${rawId}" has unsupported event (expected PreToolUse, PostToolUse, or OnSessionStop)`,
    });
    return null;
  }
  if (inferredEvent && raw.event !== undefined && raw.event !== inferredEvent) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      ruleId: rawId,
      field: 'event',
      message: `Hook rule "${rawId}" event "${String(raw.event)}" conflicts with section "${inferredEvent}"`,
    });
    return null;
  }

  const rawAction = typeof raw.action === 'string' ? raw.action.trim() : '';
  if (FORBIDDEN_EXECUTION_ACTIONS.has(rawAction.toLowerCase())) {
    issues.push({
      code: 'unsafe_action_forbidden',
      ruleIndex: index,
      ruleId: rawId,
      field: 'action',
      message: `Action "${rawAction}" is forbidden; workspace hooks only support safe declarative actions`,
    });
    return null;
  }
  if (!isHookAction(rawAction)) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      ruleId: rawId,
      field: 'action',
      message: `Hook rule "${rawId}" has unsupported action "${rawAction || '(empty)'}"`,
    });
    return null;
  }

  if (!ALLOWED_EVENT_ACTIONS[eventCandidate].has(rawAction)) {
    issues.push({
      code: 'invalid_event_action',
      ruleIndex: index,
      ruleId: rawId,
      field: 'action',
      message: `Action "${rawAction}" is not permitted on lifecycle event "${eventCandidate}"`,
    });
    return null;
  }

  const enabled = raw.enabled === undefined ? true : raw.enabled === true;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      ruleId: rawId,
      field: 'enabled',
      message: `Hook rule "${rawId}" field "enabled" must be boolean`,
    });
    return null;
  }

  // Parse matcher (either explicit `matcher` object or top-level shorthand keys).
  const matcherSource: Record<string, unknown> = {};
  if (raw.matcher !== undefined) {
    if (!isPlainRecord(raw.matcher)) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher',
        message: `Hook rule "${rawId}" matcher must be an object`,
      });
      return null;
    }
    for (const key of Object.keys(raw.matcher)) {
      if (!ALLOWED_MATCHER_KEYS.has(key)) {
        issues.push({
          code: 'invalid_schema',
          ruleIndex: index,
          ruleId: rawId,
          field: `matcher.${key}`,
          message: `Unknown matcher key "${key}" rejected`,
        });
        return null;
      }
      matcherSource[key] = raw.matcher[key];
    }
  } else {
    for (const key of ALLOWED_MATCHER_KEYS) {
      if (raw[key] !== undefined) matcherSource[key] = raw[key];
    }
  }

  const matcher: LocalHookMatcher = {};
  if (matcherSource.tool !== undefined) {
    const tool = boundedString(matcherSource.tool, MAX_GLOB_LENGTH);
    if (!tool) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher.tool',
        message: `Hook rule "${rawId}" matcher.tool must be a non-empty string`,
      });
      return null;
    }
    matcher.tool = tool;
  }

  if (matcherSource.pathPrefix !== undefined) {
    const prefix = boundedString(matcherSource.pathPrefix, MAX_GLOB_LENGTH);
    if (!prefix || prefix.includes('..')) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher.pathPrefix',
        message: `Hook rule "${rawId}" matcher.pathPrefix must be a safe relative path prefix`,
      });
      return null;
    }
    matcher.pathPrefix = normalizeRelativePathForMatch(prefix);
  }

  if (matcherSource.pathGlob !== undefined) {
    const glob = boundedString(matcherSource.pathGlob, MAX_GLOB_LENGTH);
    if (!glob || glob.includes('..')) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher.pathGlob',
        message: `Hook rule "${rawId}" matcher.pathGlob must be a safe relative glob`,
      });
      return null;
    }
    matcher.pathGlob = normalizeRelativePathForMatch(glob);
  }

  if (matcherSource.argRegex !== undefined) {
    if (typeof matcherSource.argRegex !== 'string') {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher.argRegex',
        message: `Hook rule "${rawId}" matcher.argRegex must be a string`,
      });
      return null;
    }
    const regexCheck = validateSafeRegex(matcherSource.argRegex);
    if (!regexCheck.ok) {
      issues.push({
        code: 'unsafe_regex',
        ruleIndex: index,
        ruleId: rawId,
        field: 'matcher.argRegex',
        message: `Hook rule "${rawId}" argRegex rejected: ${regexCheck.reason}`,
      });
      return null;
    }
    matcher.argRegex = matcherSource.argRegex;
  }

  const name = raw.name !== undefined ? boundedString(raw.name, 120) : undefined;
  const description = raw.description !== undefined ? boundedString(raw.description, 300) : undefined;
  const reason = raw.reason !== undefined ? boundedString(raw.reason, 240) : undefined;
  const message = raw.message !== undefined ? boundedString(raw.message, 240) : undefined;
  const severity: LocalHookSeverity = isHookSeverity(raw.severity)
    ? raw.severity
    : defaultSeverityForAction(rawAction);

  let pattern: string | undefined;
  let literal: boolean | undefined;
  let flags: string | undefined;
  let replacement: string | undefined;

  if (rawAction === 'redact_output') {
    if (typeof raw.pattern !== 'string' || !raw.pattern.trim()) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'pattern',
        message: `redact_output rule "${rawId}" requires a non-empty "pattern" string`,
      });
      return null;
    }
    literal = raw.literal === true;
    if (literal) {
      if (raw.pattern.length > MAX_PATTERN_LENGTH || raw.pattern.includes('\u0000')) {
        issues.push({
          code: 'invalid_schema',
          ruleIndex: index,
          ruleId: rawId,
          field: 'pattern',
          message: `redact_output literal pattern in "${rawId}" is invalid or exceeds ${MAX_PATTERN_LENGTH} chars`,
        });
        return null;
      }
      pattern = raw.pattern;
    } else {
      const check = validateSafeRegex(raw.pattern);
      if (!check.ok) {
        issues.push({
          code: 'unsafe_regex',
          ruleIndex: index,
          ruleId: rawId,
          field: 'pattern',
          message: `redact_output pattern in "${rawId}" rejected: ${check.reason}`,
        });
        return null;
      }
      pattern = raw.pattern;
    }
    flags = normalizeRegexFlags(raw.flags, true);
    replacement = boundedString(raw.replacement, 80) || '[REDACTED:HOOK]';
  }

  if (rawAction === 'notify_banner' && !message && !reason) {
    issues.push({
      code: 'invalid_schema',
      ruleIndex: index,
      ruleId: rawId,
      field: 'message',
      message: `notify_banner rule "${rawId}" requires a non-empty "message" (or "reason")`,
    });
    return null;
  }

  let sessionStatuses: LocalSessionStopStatus[] | undefined;
  if (raw.sessionStatuses !== undefined) {
    if (!Array.isArray(raw.sessionStatuses)) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: index,
        ruleId: rawId,
        field: 'sessionStatuses',
        message: `Hook rule "${rawId}" sessionStatuses must be an array`,
      });
      return null;
    }
    const picked: LocalSessionStopStatus[] = [];
    for (const item of raw.sessionStatuses) {
      if (typeof item === 'string' && VALID_SESSION_STATUSES.has(item as LocalSessionStopStatus)) {
        const cast = item as LocalSessionStopStatus;
        if (!picked.includes(cast)) picked.push(cast);
      } else {
        issues.push({
          code: 'invalid_schema',
          ruleIndex: index,
          ruleId: rawId,
          field: 'sessionStatuses',
          message: `Hook rule "${rawId}" has invalid session status "${String(item)}"`,
        });
        return null;
      }
    }
    if (picked.length > 0) sessionStatuses = picked;
  }

  return {
    id: rawId,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    event: eventCandidate,
    enabled,
    action: rawAction,
    matcher,
    ...(reason ? { reason } : {}),
    ...(message ? { message } : {}),
    severity,
    ...(pattern !== undefined ? { pattern } : {}),
    ...(literal !== undefined ? { literal } : {}),
    ...(flags !== undefined ? { flags } : {}),
    ...(replacement !== undefined ? { replacement } : {}),
    ...(sessionStatuses ? { sessionStatuses } : {}),
  };
}

/**
 * Pure parser/validator for `.acf/hooks.json` raw text (no filesystem I/O).
 */
export function parseLocalHooksConfigText(
  rawJson: string,
  options?: { workspaceRoot?: string; configPath?: string; nowIso?: string },
): LoadedLocalHooksConfig {
  const workspaceRoot = options?.workspaceRoot ?? '';
  const configPath = options?.configPath ?? HOOKS_CONFIG_REL_PATH;
  const loadedAt = options?.nowIso ?? new Date().toISOString();
  const sizeBytes = Buffer.byteLength(rawJson, 'utf8');

  if (sizeBytes > MAX_HOOKS_FILE_BYTES) {
    return {
      workspaceRoot,
      configPath,
      status: 'too_large',
      version: 1,
      sizeBytes,
      rules: [],
      issues: [
        {
          code: 'too_large',
          message: `Hooks config exceeds maximum size of ${MAX_HOOKS_FILE_BYTES} bytes`,
        },
      ],
      loadedAt,
    };
  }

  const parsed = parseJsonSafely(rawJson);
  if (!parsed.ok) {
    return {
      workspaceRoot,
      configPath,
      status: parsed.code === 'parse_error' ? 'parse_error' : 'invalid_schema',
      version: 1,
      sizeBytes,
      rules: [],
      issues: [
        {
          code: parsed.code,
          message: parsed.message,
          ...(parsed.field ? { field: parsed.field } : {}),
        },
      ],
      loadedAt,
    };
  }

  if (!isPlainRecord(parsed.value)) {
    return {
      workspaceRoot,
      configPath,
      status: 'invalid_schema',
      version: 1,
      sizeBytes,
      rules: [],
      issues: [{ code: 'invalid_schema', message: 'Hooks config root must be a JSON object' }],
      loadedAt,
    };
  }

  const rootObj = parsed.value;
  const issues: LocalHookValidationIssue[] = [];

  for (const key of Object.keys(rootObj)) {
    if (!ALLOWED_TOP_LEVEL_HOOK_KEYS.has(key)) {
      issues.push({
        code: 'invalid_schema',
        field: key,
        message: `Unknown top-level hooks config field "${key}" rejected`,
      });
    }
  }

  const version = rootObj.version === undefined ? 1 : rootObj.version;
  if (version !== 1) {
    issues.push({
      code: 'invalid_schema',
      field: 'version',
      message: 'Hooks config "version" must be 1',
    });
  }

  const rawEntries: Array<{ raw: unknown; inferredEvent?: LocalHookEvent }> = [];
  if (Array.isArray(rootObj.hooks)) {
    for (const item of rootObj.hooks) {
      rawEntries.push({ raw: item });
    }
  } else if (isPlainRecord(rootObj.hooks)) {
    for (const [eventKey, list] of Object.entries(rootObj.hooks)) {
      if (!isHookEvent(eventKey)) {
        issues.push({
          code: 'invalid_schema',
          field: `hooks.${eventKey}`,
          message: `Unsupported lifecycle event section "${eventKey}"`,
        });
        continue;
      }
      if (!Array.isArray(list)) {
        issues.push({
          code: 'invalid_schema',
          field: `hooks.${eventKey}`,
          message: `Lifecycle event section "${eventKey}" must be an array`,
        });
        continue;
      }
      for (const item of list) {
        rawEntries.push({ raw: item, inferredEvent: eventKey });
      }
    }
  } else {
    issues.push({
      code: 'invalid_schema',
      field: 'hooks',
      message: 'Hooks config requires "hooks" as an array or event-keyed object',
    });
  }

  if (rawEntries.length > MAX_HOOK_RULES) {
    issues.push({
      code: 'rule_limit_exceeded',
      field: 'hooks',
      message: `Hooks config contains ${rawEntries.length} rules; maximum supported is ${MAX_HOOK_RULES}`,
    });
  }

  const rules: LocalHookRule[] = [];
  const seenIds = new Set<string>();
  const boundedEntries = rawEntries.slice(0, MAX_HOOK_RULES);

  for (let i = 0; i < boundedEntries.length; i += 1) {
    const entry = boundedEntries[i];
    const normalized = validateAndNormalizeRule(entry.raw, i, entry.inferredEvent, issues);
    if (!normalized) continue;
    if (seenIds.has(normalized.id)) {
      issues.push({
        code: 'invalid_schema',
        ruleIndex: i,
        ruleId: normalized.id,
        field: 'id',
        message: `Duplicate hook rule id "${normalized.id}" ignored`,
      });
      continue;
    }
    seenIds.add(normalized.id);
    rules.push(normalized);
  }

  const fatalTopLevel =
    issues.some((item) => item.field === 'version' || item.field === 'hooks') && rules.length === 0;

  return {
    workspaceRoot,
    configPath,
    status: fatalTopLevel || (issues.length > 0 && rules.length === 0) ? 'invalid_schema' : 'loaded',
    version: 1,
    sizeBytes,
    rules,
    issues,
    loadedAt,
  };
}

/**
 * Loads `<workspaceRoot>/.acf/hooks.json` with strict symlink/traversal containment
 * and declarative schema validation.
 */
export function loadWorkspaceHooksConfig(workspaceRoot: string): LoadedLocalHooksConfig {
  const loadedAt = new Date().toISOString();
  const read = readContainedWorkspaceFile(
    workspaceRoot,
    [HOOKS_DIR_NAME, HOOKS_FILE_NAME],
    MAX_HOOKS_FILE_BYTES,
  );

  if (read.status === 'missing') {
    return {
      workspaceRoot,
      configPath: HOOKS_CONFIG_REL_PATH,
      status: 'missing',
      version: 1,
      sizeBytes: 0,
      rules: [],
      issues: [],
      loadedAt,
    };
  }

  if (read.status === 'unsafe_path') {
    return {
      workspaceRoot,
      configPath: HOOKS_CONFIG_REL_PATH,
      status: 'unsafe_path',
      version: 1,
      sizeBytes: 0,
      rules: [],
      issues: [{ code: 'unsafe_path', message: read.message }],
      loadedAt,
    };
  }

  if (read.status === 'too_large') {
    return {
      workspaceRoot,
      configPath: HOOKS_CONFIG_REL_PATH,
      status: 'too_large',
      version: 1,
      sizeBytes: read.sizeBytes,
      rules: [],
      issues: [{ code: 'too_large', message: read.message }],
      loadedAt,
    };
  }

  return parseLocalHooksConfigText(read.content, {
    workspaceRoot,
    configPath: HOOKS_CONFIG_REL_PATH,
    nowIso: loadedAt,
  });
}

function matchesHookRule(
  rule: LocalHookRule,
  ctx: { toolName?: string; path?: string; argsText?: string; sessionStatus?: LocalSessionStopStatus },
): boolean {
  if (!rule.enabled) return false;

  if (rule.sessionStatuses && rule.sessionStatuses.length > 0) {
    if (!ctx.sessionStatus || !rule.sessionStatuses.includes(ctx.sessionStatus)) {
      return false;
    }
  }

  const { tool, pathPrefix, pathGlob, argRegex } = rule.matcher;

  if (tool !== undefined) {
    if (!ctx.toolName) return false;
    if (!matchGlobLinear(tool, ctx.toolName, { pathMode: false, caseInsensitive: false })) {
      return false;
    }
  }

  if (pathPrefix !== undefined) {
    if (!ctx.path) return false;
    if (!matchesPathPrefix(pathPrefix, ctx.path)) return false;
  }

  if (pathGlob !== undefined) {
    if (!ctx.path) return false;
    if (!matchGlobLinear(pathGlob, ctx.path, { pathMode: true, caseInsensitive: false })) {
      return false;
    }
  }

  if (argRegex !== undefined) {
    const target = (ctx.argsText ?? '').slice(0, MAX_REGEX_INPUT_CHARS);
    if (!target) return false;
    const check = validateSafeRegex(argRegex);
    if (!check.ok) return false;
    try {
      const re = new RegExp(argRegex, 'i');
      if (!re.test(target)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

function toMatchedRule(rule: LocalHookRule): LocalHookMatchedRule {
  return {
    ruleId: rule.id,
    ...(rule.name ? { ruleName: rule.name } : {}),
    event: rule.event,
    action: rule.action,
    severity: rule.severity,
    ...(rule.reason ? { reason: rule.reason } : {}),
    ...(rule.message ? { message: rule.message } : {}),
  };
}

function maybePushNotice(notices: LocalHookNotice[], rule: LocalHookRule): void {
  if (rule.action !== 'notify_banner') return;
  if (notices.length >= MAX_NOTICES_PER_EVAL) return;
  const text = rule.message || rule.reason || rule.name || rule.id;
  notices.push({
    ruleId: rule.id,
    ...(rule.name ? { ruleName: rule.name } : {}),
    event: rule.event,
    severity: rule.severity,
    message: text,
  });
}

/**
 * Evaluates declarative `PreToolUse` rules against a tool invocation.
 * Precedence: `deny_tool` > `require_approval` > `allow`.
 * Matching `notify_banner` rules always emit notices regardless of decision.
 */
export function evaluatePreToolUseHooks(
  rules: readonly LocalHookRule[],
  ctx: PreToolUseContext,
): PreToolUseDecision {
  const argsText = serializeArgsText(ctx.args, ctx.argsText);
  const matchedRules: LocalHookMatchedRule[] = [];
  const notices: LocalHookNotice[] = [];

  let decision: PreToolUseOutcome = 'allow';
  let denyReason: string | undefined;
  let approvalReason: string | undefined;

  for (const rule of rules) {
    if (rule.event !== 'PreToolUse' || !rule.enabled) continue;
    if (!matchesHookRule(rule, { toolName: ctx.toolName, path: ctx.path, argsText })) continue;

    matchedRules.push(toMatchedRule(rule));

    if (rule.action === 'deny_tool') {
      decision = 'deny';
      if (!denyReason) {
        denyReason =
          rule.reason ||
          rule.message ||
          `Blocked by workspace hook "${rule.name || rule.id}"`;
      }
    } else if (rule.action === 'require_approval') {
      if (decision !== 'deny') {
        decision = 'require_approval';
      }
      if (!approvalReason) {
        approvalReason =
          rule.reason ||
          rule.message ||
          `Approval required by workspace hook "${rule.name || rule.id}"`;
      }
    } else if (rule.action === 'notify_banner') {
      maybePushNotice(notices, rule);
    }
  }

  const reason = decision === 'deny' ? denyReason : decision === 'require_approval' ? approvalReason : undefined;

  return {
    decision,
    allowed: decision !== 'deny',
    requiresApproval: decision === 'require_approval',
    denied: decision === 'deny',
    ...(reason ? { reason } : {}),
    matchedRules,
    notices,
  };
}

/**
 * Evaluates declarative `PostToolUse` rules against a tool's output before
 * it re-enters model context (supports `redact_output` & `notify_banner`).
 */
export function evaluatePostToolUseHooks(
  rules: readonly LocalHookRule[],
  ctx: PostToolUseContext,
): PostToolUseResult {
  const argsText = serializeArgsText(ctx.args, ctx.argsText);
  const matchedRules: LocalHookMatchedRule[] = [];
  const notices: LocalHookNotice[] = [];
  const appliedRedactionRuleIds: string[] = [];

  let currentOutput = typeof ctx.output === 'string' ? ctx.output : '';
  const boundedPrefix =
    currentOutput.length > MAX_REDACT_OUTPUT_CHARS
      ? currentOutput.slice(0, MAX_REDACT_OUTPUT_CHARS)
      : currentOutput;
  const untouchedTail =
    currentOutput.length > MAX_REDACT_OUTPUT_CHARS
      ? currentOutput.slice(MAX_REDACT_OUTPUT_CHARS)
      : '';
  let working = boundedPrefix;
  let redactionCount = 0;

  for (const rule of rules) {
    if (rule.event !== 'PostToolUse' || !rule.enabled) continue;
    if (!matchesHookRule(rule, { toolName: ctx.toolName, path: ctx.path, argsText })) continue;

    matchedRules.push(toMatchedRule(rule));

    if (rule.action === 'redact_output' && rule.pattern) {
      const replacement = rule.replacement ?? '[REDACTED:HOOK]';
      const flags = normalizeRegexFlags(rule.flags, true);
      let re: RegExp | null = null;
      if (rule.literal) {
        re = new RegExp(escapeRegExpLiteral(rule.pattern), flags);
      } else {
        const check = validateSafeRegex(rule.pattern);
        if (check.ok) {
          try {
            re = new RegExp(rule.pattern, flags);
          } catch {
            re = null;
          }
        }
      }
      if (re) {
        let localHits = 0;
        const nextWorking = working.replace(re, (match) => {
          // Guard against zero-width match inflation.
          if (match.length === 0) return match;
          localHits += 1;
          return replacement;
        });
        if (localHits > 0) {
          working = nextWorking;
          redactionCount += localHits;
          appliedRedactionRuleIds.push(rule.id);
        }
      }
    } else if (rule.action === 'notify_banner') {
      maybePushNotice(notices, rule);
    }
  }

  currentOutput = working + untouchedTail;

  return {
    output: currentOutput,
    redacted: redactionCount > 0,
    redactionCount,
    appliedRedactionRuleIds,
    matchedRules,
    notices,
  };
}

/**
 * Evaluates declarative `OnSessionStop` rules when a local session finishes
 * or stops (supports `notify_banner`).
 */
export function evaluateOnSessionStopHooks(
  rules: readonly LocalHookRule[],
  ctx: OnSessionStopContext = {},
): OnSessionStopResult {
  const matchedRules: LocalHookMatchedRule[] = [];
  const notices: LocalHookNotice[] = [];

  for (const rule of rules) {
    if (rule.event !== 'OnSessionStop' || !rule.enabled) continue;
    if (
      !matchesHookRule(rule, {
        toolName: ctx.toolName,
        path: ctx.path,
        sessionStatus: ctx.status,
      })
    ) {
      continue;
    }

    matchedRules.push(toMatchedRule(rule));
    maybePushNotice(notices, rule);
  }

  return { matchedRules, notices };
}

/**
 * Dry-run evaluator used by the Hooks/MCP Inspector Drawer ("Test toolName + path")
 * and IPC dry-run endpoint. Accepts either a `workspaceRoot` path or pre-loaded rules.
 */
export function dryRunWorkspaceHooks(
  workspaceRootOrRules: string | readonly LocalHookRule[],
  input: DryRunHookInput,
): DryRunHookResult {
  const rules =
    typeof workspaceRootOrRules === 'string'
      ? loadWorkspaceHooksConfig(workspaceRootOrRules).rules
      : workspaceRootOrRules;

  const event: LocalHookEvent = isHookEvent(input.event) ? input.event : 'PreToolUse';
  const toolName = boundedString(input.toolName, MAX_GLOB_LENGTH);
  const relPath = input.path !== undefined ? boundedString(input.path, MAX_PATH_MATCH_LENGTH) : undefined;

  if (event === 'PreToolUse') {
    const res = evaluatePreToolUseHooks(rules, {
      toolName,
      ...(relPath ? { path: relPath } : {}),
      args: input.args,
      argsText: input.argsText,
    });
    return {
      event,
      toolName,
      ...(relPath ? { path: relPath } : {}),
      decision: res.decision,
      ...(res.reason ? { reason: res.reason } : {}),
      matchedRules: res.matchedRules,
      notices: res.notices,
      redactionCount: 0,
      appliedRedactionRuleIds: [],
    };
  }

  if (event === 'PostToolUse') {
    const res = evaluatePostToolUseHooks(rules, {
      toolName,
      ...(relPath ? { path: relPath } : {}),
      args: input.args,
      argsText: input.argsText,
      output: typeof input.sampleOutput === 'string' ? input.sampleOutput : '',
    });
    return {
      event,
      toolName,
      ...(relPath ? { path: relPath } : {}),
      decision: 'allow',
      matchedRules: res.matchedRules,
      notices: res.notices,
      redactedOutput: res.output,
      redactionCount: res.redactionCount,
      appliedRedactionRuleIds: res.appliedRedactionRuleIds,
    };
  }

  const stopRes = evaluateOnSessionStopHooks(rules, {
    status: input.sessionStatus ?? 'succeeded',
    ...(toolName ? { toolName } : {}),
    ...(relPath ? { path: relPath } : {}),
  });
  return {
    event: 'OnSessionStop',
    toolName,
    ...(relPath ? { path: relPath } : {}),
    decision: 'allow',
    matchedRules: stopRes.matchedRules,
    notices: stopRes.notices,
    redactionCount: 0,
    appliedRedactionRuleIds: [],
  };
}

/**
 * Convenience runtime wrapper for `runner.ts` and `tool-preflight.ts`.
 */
export function createWorkspaceHooksRuntime(workspaceRoot: string): WorkspaceHooksRuntime {
  let cached = loadWorkspaceHooksConfig(workspaceRoot);
  return {
    workspaceRoot,
    getConfig: () => cached,
    reload: () => {
      cached = loadWorkspaceHooksConfig(workspaceRoot);
      return cached;
    },
    evaluatePreToolUse: (ctx) => evaluatePreToolUseHooks(cached.rules, ctx),
    evaluatePostToolUse: (ctx) => evaluatePostToolUseHooks(cached.rules, ctx),
    evaluateOnSessionStop: (ctx) => evaluateOnSessionStopHooks(cached.rules, ctx),
    dryRun: (input) => dryRunWorkspaceHooks(cached.rules, input),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Read-Only Masked Local MCP Config Inspector
// ─────────────────────────────────────────────────────────────────────────────

function sanitizeMcpUrl(rawUrl: unknown): { url?: string; hadSecrets: boolean } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { hadSecrets: false };
  }
  const trimmed = rawUrl.trim().slice(0, 512);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { url: `${parsed.protocol}//[unsupported-scheme]`, hadSecrets: false };
    }
    let hadSecrets = Boolean(parsed.username || parsed.password);
    const safeOriginPath = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    const queryEntries = Array.from(parsed.searchParams.entries());
    if (queryEntries.length === 0) {
      return { url: safeOriginPath, hadSecrets };
    }
    const maskedPairs: string[] = [];
    for (const [k, v] of queryEntries.slice(0, 16)) {
      if (SENSITIVE_KEY_RE.test(k) || SECRET_VALUE_PREFIX_RE.test(v)) {
        hadSecrets = true;
        maskedPairs.push(`${encodeURIComponent(k)}=${MASKED_SECRET_VALUE}`);
      } else {
        maskedPairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(v.slice(0, 64))}`);
      }
    }
    return { url: `${safeOriginPath}?${maskedPairs.join('&')}`, hadSecrets };
  } catch {
    return { hadSecrets: false };
  }
}

function sanitizeMcpArgs(rawArgs: unknown): { args: string[]; hadSecrets: boolean } {
  if (!Array.isArray(rawArgs)) return { args: [], hadSecrets: false };
  const sanitized: string[] = [];
  let hadSecrets = false;
  let maskNext = false;

  for (const item of rawArgs.slice(0, 48)) {
    if (typeof item !== 'string') continue;
    const trimmed = item.replace(/\u0000/g, '').slice(0, 240);

    if (maskNext) {
      hadSecrets = true;
      sanitized.push(MASKED_SECRET_VALUE);
      maskNext = false;
      continue;
    }

    if (SENSITIVE_CLI_FLAG_RE.test(trimmed)) {
      sanitized.push(trimmed);
      maskNext = true;
      continue;
    }

    const flagKv = SENSITIVE_CLI_KV_RE.exec(trimmed);
    if (flagKv) {
      hadSecrets = true;
      sanitized.push(`${flagKv[1]}=${MASKED_SECRET_VALUE}`);
      continue;
    }

    const envAssign = GENERIC_ENV_ASSIGN_RE.exec(trimmed);
    if (envAssign && (SENSITIVE_KEY_RE.test(envAssign[1]) || SECRET_VALUE_PREFIX_RE.test(envAssign[2]))) {
      hadSecrets = true;
      sanitized.push(`${envAssign[1]}=${MASKED_SECRET_VALUE}`);
      continue;
    }

    if (SECRET_VALUE_PREFIX_RE.test(trimmed) || /^Bearer\s+\S+/i.test(trimmed)) {
      hadSecrets = true;
      sanitized.push(MASKED_SECRET_VALUE);
      continue;
    }

    sanitized.push(trimmed);
  }

  return { args: sanitized, hadSecrets };
}

function inferMcpTransport(rawServer: Record<string, unknown>, hasCommand: boolean, hasUrl: boolean): LocalMcpTransport {
  const rawType = boundedString(rawServer.transport ?? rawServer.type, 32).toLowerCase();
  if (rawType === 'stdio') return 'stdio';
  if (rawType === 'sse') return 'sse';
  if (rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamablehttp') return 'http';
  if (hasCommand) return 'stdio';
  if (hasUrl) return 'http';
  return 'unknown';
}

/**
 * Pure parser for workspace MCP config text that ALWAYS strips env/header/URL/arg secret values.
 */
export function parseWorkspaceLocalMcpText(
  rawJson: string,
  options?: {
    workspaceRoot?: string;
    sourcePath?: '.acf/mcp.json' | '.mcp.json' | null;
    nowIso?: string;
  },
): WorkspaceLocalMcpInspection {
  const workspaceRoot = options?.workspaceRoot ?? '';
  const sourcePath = options?.sourcePath ?? null;
  const inspectedAt = options?.nowIso ?? new Date().toISOString();
  const sizeBytes = Buffer.byteLength(rawJson, 'utf8');

  if (sizeBytes > MAX_MCP_FILE_BYTES) {
    return {
      workspaceRoot,
      sourcePath,
      status: 'too_large',
      sizeBytes,
      servers: [],
      issues: [{ code: 'too_large', message: `MCP config exceeds maximum size of ${MAX_MCP_FILE_BYTES} bytes` }],
      inspectedAt,
    };
  }

  const parsed = parseJsonSafely(rawJson);
  if (!parsed.ok) {
    return {
      workspaceRoot,
      sourcePath,
      status: parsed.code === 'parse_error' ? 'parse_error' : 'invalid_schema',
      sizeBytes,
      servers: [],
      issues: [
        {
          code: parsed.code,
          message: parsed.message,
          ...(parsed.field ? { field: parsed.field } : {}),
        },
      ],
      inspectedAt,
    };
  }

  if (!isPlainRecord(parsed.value)) {
    return {
      workspaceRoot,
      sourcePath,
      status: 'invalid_schema',
      sizeBytes,
      servers: [],
      issues: [{ code: 'invalid_schema', message: 'MCP config root must be a JSON object' }],
      inspectedAt,
    };
  }

  const root = parsed.value;
  const serversMapRaw = root.mcpServers ?? root.servers;
  if (!isPlainRecord(serversMapRaw)) {
    return {
      workspaceRoot,
      sourcePath,
      status: 'invalid_schema',
      sizeBytes,
      servers: [],
      issues: [{ code: 'invalid_schema', message: 'MCP config must contain an "mcpServers" (or "servers") object' }],
      inspectedAt,
    };
  }

  const issues: LocalHookValidationIssue[] = [];
  const servers: LocalMcpServerView[] = [];
  const entries = Object.entries(serversMapRaw);

  if (entries.length > MAX_MCP_SERVERS) {
    issues.push({
      code: 'rule_limit_exceeded',
      field: 'mcpServers',
      message: `MCP config defines ${entries.length} servers; displaying first ${MAX_MCP_SERVERS}`,
    });
  }

  for (const [rawName, rawConfig] of entries.slice(0, MAX_MCP_SERVERS)) {
    const name = boundedString(rawName, 120);
    if (!name || !isPlainRecord(rawConfig)) {
      issues.push({
        code: 'invalid_schema',
        field: `mcpServers.${name || '(empty)'}`,
        message: `MCP server entry "${name || '(empty)'}" must be a JSON object`,
      });
      continue;
    }

    const command = rawConfig.command !== undefined ? boundedString(rawConfig.command, 200) : undefined;
    const { args, hadSecrets: argsHadSecrets } = sanitizeMcpArgs(rawConfig.args);
    const { url, hadSecrets: urlHadSecrets } = sanitizeMcpUrl(rawConfig.url);
    const transport = inferMcpTransport(rawConfig, Boolean(command), Boolean(url));
    const enabled = rawConfig.disabled === true ? false : rawConfig.enabled !== false;

    const envKeys: string[] = [];
    const maskedEnv: LocalMcpMaskedEnvEntry[] = [];
    let hasEnvSecrets = argsHadSecrets || urlHadSecrets;

    if (isPlainRecord(rawConfig.env)) {
      for (const [rawKey, rawVal] of Object.entries(rawConfig.env).slice(0, 64)) {
        const key = boundedString(rawKey, 128);
        if (!key || !SAFE_ENV_KEY_RE.test(key)) continue;
        envKeys.push(key);
        const rawValStr = rawVal !== null && rawVal !== undefined ? String(rawVal) : '';
        const hasNonEmptyValue = rawValStr.trim().length > 0;
        const sensitive = SENSITIVE_KEY_RE.test(key) || SECRET_VALUE_PREFIX_RE.test(rawValStr.trim());
        if (hasNonEmptyValue) {
          hasEnvSecrets = true;
        }
        // Always emit constant mask string; NEVER include raw value or its length/prefix.
        maskedEnv.push({
          key,
          masked: MASKED_SECRET_VALUE,
          sensitive,
        });
      }
    }

    const headerKeys: string[] = [];
    let hasHeaderSecrets = false;
    if (isPlainRecord(rawConfig.headers)) {
      for (const [rawHeader, rawVal] of Object.entries(rawConfig.headers).slice(0, 32)) {
        const key = boundedString(rawHeader, 128);
        if (!key) continue;
        headerKeys.push(key);
        if (rawVal !== null && rawVal !== undefined && String(rawVal).trim().length > 0) {
          hasHeaderSecrets = true;
        }
      }
    }

    servers.push({
      name,
      transport,
      enabled,
      ...(command ? { command } : {}),
      args,
      ...(url ? { url } : {}),
      envKeys,
      maskedEnv,
      hasEnvSecrets,
      headerKeys,
      hasHeaderSecrets,
    });
  }

  return {
    workspaceRoot,
    sourcePath,
    status: 'loaded',
    sizeBytes,
    servers,
    issues,
    inspectedAt,
  };
}

/**
 * Read-only safe loader for `<workspaceRoot>/.acf/mcp.json` (primary) or
 * `<workspaceRoot>/.mcp.json` (fallback). ALWAYS strips all env, header, URL,
 * and CLI arg secret values so tokens can never leak to renderer or logs.
 */
export function inspectWorkspaceLocalMcpConfig(workspaceRoot: string): WorkspaceLocalMcpInspection {
  const inspectedAt = new Date().toISOString();

  const primary = readContainedWorkspaceFile(
    workspaceRoot,
    [HOOKS_DIR_NAME, 'mcp.json'],
    MAX_MCP_FILE_BYTES,
  );

  if (primary.status === 'unsafe_path') {
    return {
      workspaceRoot,
      sourcePath: MCP_PRIMARY_REL_PATH,
      status: 'unsafe_path',
      sizeBytes: 0,
      servers: [],
      issues: [{ code: 'unsafe_path', message: primary.message }],
      inspectedAt,
    };
  }
  if (primary.status === 'too_large') {
    return {
      workspaceRoot,
      sourcePath: MCP_PRIMARY_REL_PATH,
      status: 'too_large',
      sizeBytes: primary.sizeBytes,
      servers: [],
      issues: [{ code: 'too_large', message: primary.message }],
      inspectedAt,
    };
  }
  if (primary.status === 'loaded') {
    return parseWorkspaceLocalMcpText(primary.content, {
      workspaceRoot,
      sourcePath: MCP_PRIMARY_REL_PATH,
      nowIso: inspectedAt,
    });
  }

  const fallback = readContainedWorkspaceFile(workspaceRoot, ['.mcp.json'], MAX_MCP_FILE_BYTES);
  if (fallback.status === 'missing') {
    return {
      workspaceRoot,
      sourcePath: null,
      status: 'missing',
      sizeBytes: 0,
      servers: [],
      issues: [],
      inspectedAt,
    };
  }
  if (fallback.status === 'unsafe_path') {
    return {
      workspaceRoot,
      sourcePath: MCP_FALLBACK_REL_PATH,
      status: 'unsafe_path',
      sizeBytes: 0,
      servers: [],
      issues: [{ code: 'unsafe_path', message: fallback.message }],
      inspectedAt,
    };
  }
  if (fallback.status === 'too_large') {
    return {
      workspaceRoot,
      sourcePath: MCP_FALLBACK_REL_PATH,
      status: 'too_large',
      sizeBytes: fallback.sizeBytes,
      servers: [],
      issues: [{ code: 'too_large', message: fallback.message }],
      inspectedAt,
    };
  }

  return parseWorkspaceLocalMcpText(fallback.content, {
    workspaceRoot,
    sourcePath: MCP_FALLBACK_REL_PATH,
    nowIso: inspectedAt,
  });
}

/**
 * Combined read-only workspace snapshot for the Local Hooks & MCP Inspector Drawer.
 */
export function inspectWorkspaceHooksAndMcp(workspaceRoot: string): WorkspaceHooksAndMcpSnapshot {
  return {
    hooks: loadWorkspaceHooksConfig(workspaceRoot),
    mcp: inspectWorkspaceLocalMcpConfig(workspaceRoot),
  };
}
