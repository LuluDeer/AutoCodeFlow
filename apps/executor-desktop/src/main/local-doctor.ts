// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1184 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Local Workstation Environment Doctor (R9/R12/R14)
 *
 * Pure, injectable Main-process workstation diagnostic runner with ZERO top-level
 * Electron imports so it can be exercised directly in Node selftests and called
 * from Main IPC handlers without coupling to window/Electron lifecycles.
 *
 * Checks 7 local workstation dimensions with strict time & output bounds:
 *   1. `node_runtime`         — Node.js runtime version & CLI executable availability
 *   2. `python_runtime`       — `uv` and Python 3 availability
 *   3. `git_cli`              — Git binary presence & version
 *   4. `work_dir`             — Existence, non-destructive writability, & free disk space
 *                               (< 100 MiB fail, < 500 MiB warn, >= 500 MiB pass)
 *   5. `sandbox_readiness`    — Linux `bwrap` availability or macOS/Windows native advisory
 *   6. `control_plane_config` — Server URL syntax/protocol validity & masked token presence
 *                               (NEVER echoes or logs tokens, URL credentials, or secrets)
 *   7. `executor_health`      — Executor process state, registration conflict, & active work count
 */

import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const LOCAL_DOCTOR_FORMAT = 'acf-local-doctor/1' as const;

export const DOCTOR_CMD_TIMEOUT_MS = 2_500;
export const DOCTOR_CMD_MAX_BUFFER_BYTES = 32 * 1024;
export const MIN_RECOMMENDED_NODE_MAJOR = 18;
export const MIN_RECOMMENDED_GIT_MAJOR = 2;

export const WORKDIR_FAIL_FREE_BYTES = 100 * 1024 * 1024; // 100 MiB
export const WORKDIR_WARN_FREE_BYTES = 500 * 1024 * 1024; // 500 MiB

const REDACTED = '[REDACTED]';
const KNOWN_TOKEN_MASKS = new Set(['******', '***', 'REDACTED', '[REDACTED]']);

export type LocalDoctorCheckId =
  | 'node_runtime'
  | 'python_runtime'
  | 'git_cli'
  | 'work_dir'
  | 'sandbox_readiness'
  | 'control_plane_config'
  | 'executor_health';

export type LocalDoctorCheckStatus = 'pass' | 'warn' | 'fail';

export type LocalDoctorOverallStatus = 'healthy' | 'degraded' | 'unhealthy';

export type LocalDoctorExecutorState = 'online' | 'pending' | 'offline' | 'stopped' | 'unknown';

export interface LocalDoctorCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
  timedOut?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export type LocalDoctorCommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<LocalDoctorCommandResult>;

export interface LocalDoctorStatfsResult {
  freeBytes: number;
  totalBytes?: number;
}

export interface LocalDoctorWorkDirFs {
  exists: (targetPath: string) => Promise<boolean>;
  isDirectory: (targetPath: string) => Promise<boolean>;
  isWritable: (targetPath: string) => Promise<{ writable: boolean; error?: string }>;
  statfs: (targetPath: string) => Promise<LocalDoctorStatfsResult | null>;
}

export interface LocalDoctorControlPlaneSnapshot {
  /** Configured Control Plane server URL (may be empty in local-only mode). */
  adminApiUrl?: string | null;
  /**
   * Explicit boolean indicating whether an executor token is stored.
   * Prefer passing this boolean rather than raw token values.
   */
  hasExecutorToken?: boolean;
  /**
   * Optional raw or masked token string (for callers passing a config snapshot).
   * Inspected strictly for non-empty presence and NEVER copied to output.
   */
  executorToken?: string | null;
}

export interface LocalDoctorExecutorSnapshot {
  status?: LocalDoctorExecutorState | string | null;
  running?: boolean | null;
  activeWorkCount?: number | null;
  executorPort?: number | null;
  registrationConflict?: boolean | null;
  lastError?: string | null;
}

export interface LocalDoctorDeps {
  /** Override current timestamp (ISO-8601 / deterministic tests). */
  now?: () => Date;
  /** Override platform (defaults to `process.platform`). */
  platform?: NodeJS.Platform | string;
  /** Override CPU architecture (defaults to `process.arch`). */
  arch?: string;
  /** Optional desktop app version for the diagnostic header. */
  appVersion?: string;
  /** Override Node version string of embedded runtime (defaults to `process.versions.node`). */
  embeddedNodeVersion?: string | null;
  /** Override `process.execPath` display/check. */
  nodeExecPath?: string | null;
  /** Optional configured/bundled `uv` binary path. */
  configuredUvPath?: string | null;
  /** Optional bundled `uv` binary path. */
  bundledUvPath?: string | null;
  /** Configured work directory path. */
  workDir?: string | null;
  /** Control-plane configuration snapshot (URL + token presence). */
  controlPlane?: LocalDoctorControlPlaneSnapshot | null;
  /** Current executor process health & workload snapshot. */
  executor?: LocalDoctorExecutorSnapshot | null;
  /** Home directory path redacted to `~` in sanitized output (defaults to `os.homedir()`). */
  homeDir?: string | null;
  /** Optional known secrets to guarantee redaction if echoed by any subprocess/error. */
  knownSecrets?: readonly string[];
  /** Per-command timeout in ms (clamped to 250..10000, default 2500). */
  commandTimeoutMs?: number;
  /** Injectable bounded command runner (no shell). */
  runCommand?: LocalDoctorCommandRunner;
  /** Injectable file existence check for configured/bundled binaries. */
  existsFile?: (filePath: string) => Promise<boolean>;
  /** Injectable filesystem probes for `work_dir`. */
  workDirFs?: Partial<LocalDoctorWorkDirFs>;
}

export interface LocalDoctorCheck {
  id: LocalDoctorCheckId;
  label: string;
  status: LocalDoctorCheckStatus;
  summary: string;
  detail?: string;
  remediation?: string;
  durationMs: number;
  meta?: Record<string, string | number | boolean | null>;
}

export interface LocalDoctorReport {
  format: typeof LOCAL_DOCTOR_FORMAT;
  overallStatus: LocalDoctorOverallStatus;
  checkedAt: string;
  platform: string;
  arch: string;
  appVersion?: string;
  counts: {
    pass: number;
    warn: number;
    fail: number;
    total: number;
  };
  checks: LocalDoctorCheck[];
  summaryMarkdown: string;
}

export interface SanitizeTextOptions {
  homeDir?: string | null;
  knownSecrets?: readonly string[];
  maxChars?: number;
}

/* ============================================================================
 * Pure Formatting & Secret-Safety Helpers
 * ========================================================================== */

function clampCommandTimeoutMs(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DOCTOR_CMD_TIMEOUT_MS;
  return Math.min(10_000, Math.max(250, Math.trunc(raw)));
}

export function formatBytesHuman(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const formatted = idx === 0 ? String(Math.round(value)) : value.toFixed(value >= 100 ? 0 : 1);
  return `${formatted} ${units[idx]}`;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Redacts known secrets, token/key/password patterns, URL credentials, and
 * optionally masks the user's home directory path so diagnostic output is safe
 * to paste into support tickets.
 */
export function sanitizeDoctorText(
  raw: string,
  options: SanitizeTextOptions = {},
): string {
  if (!raw) return '';
  let text = stripControlChars(raw);

  // 1. Scrub explicit caller-provided known secrets (longest first to avoid partial remnants).
  const secrets = (options.knownSecrets ?? [])
    .filter((s): s is string => typeof s === 'string' && s.trim().length >= 4 && !KNOWN_TOKEN_MASKS.has(s.trim()))
    .map((s) => s.trim())
    .sort((a, b) => b.length - a.length);

  for (const secret of secrets) {
    text = text.split(secret).join(REDACTED);
  }

  // 2. Scrub URL basic auth (`scheme://user:pass@host`) and sensitive query params.
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, `$1${REDACTED}@`);
  text = text.replace(
    /([?&](?:token|access_token|api_key|apikey|secret|password|passwd|auth|key)=)([^&\s#]+)/gi,
    `$1${REDACTED}`,
  );

  // 3. Scrub common credential formats (`Bearer ...`, `enc:ss:...`, raw 3-part JWTs, `sk-...`, `ghp_...`, `acf_...`, key=value).
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${REDACTED}`);
  text = text.replace(/\benc:ss:[^\s,;'"`]+/gi, REDACTED);
  text = text.replace(
    /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{3,}\.eyJ[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g,
    REDACTED,
  );
  text = text.replace(/(?<![A-Za-z0-9_-])(?:sk|pk|rk|glpat|xoxb|xoxp)-[A-Za-z0-9._-]{8,}/gi, REDACTED);
  text = text.replace(/(?<![A-Za-z0-9_-])(?:ghp|gho|ghu|ghs|ghr|acf)_[A-Za-z0-9._-]{8,}/g, REDACTED);
  text = text.replace(
    /\b(token|api[_-]?key|secret|password|passwd|authorization)\s*([:=])\s*(['"]?)([^\s'",;]{4,})\3/gi,
    `$1$2${REDACTED}`,
  );

  // 4. Redact home directory prefix so OS usernames are not leaked in support reports.
  const home = typeof options.homeDir === 'string' ? options.homeDir.trim().replace(/[\\/]+$/, '') : '';
  if (home.length >= 2) {
    const posixHome = home.replace(/\\/g, '/');
    const winHome = home.replace(/\//g, '\\');
    text = text.replace(new RegExp(escapeRegExp(home), 'g'), '~');
    if (posixHome !== home) {
      text = text.replace(new RegExp(escapeRegExp(posixHome), 'g'), '~');
    }
    if (winHome !== home) {
      text = text.replace(new RegExp(escapeRegExp(winHome), 'gi'), '~');
    }
  }

  // Fallback generic OS user home path scrub (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`).
  text = text.replace(/(\/(?:Users|home)\/)[^/\s'"`]+/g, '$1~');
  text = text.replace(/([A-Za-z]:\\Users\\)[^\\\s'"`]+/gi, '$1~');

  const maxChars = options.maxChars ?? 600;
  if (text.length > maxChars) {
    return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  return text.trim();
}

export interface MaskedControlPlaneUrlResult {
  valid: boolean;
  displayUrl: string | null;
  protocol: string | null;
  hostname: string | null;
  isLoopback: boolean;
  hadEmbeddedCredentials: boolean;
  error?: string;
}

/**
 * Validates a Control Plane URL and produces a credential-free display form
 * (`origin` + pathname only, stripping `user:pass@`, query string, and hash).
 */
export function maskControlPlaneUrl(rawUrl: string): MaskedControlPlaneUrlResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      displayUrl: null,
      protocol: null,
      hostname: null,
      isLoopback: false,
      hadEmbeddedCredentials: false,
      error: 'URL is empty.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      displayUrl: null,
      protocol: null,
      hostname: null,
      isLoopback: false,
      hadEmbeddedCredentials: false,
      error: 'Malformed URL syntax.',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      valid: false,
      displayUrl: null,
      protocol,
      hostname: parsed.hostname || null,
      isLoopback: false,
      hadEmbeddedCredentials: Boolean(parsed.username || parsed.password),
      error: `Unsupported URL protocol "${protocol}" (must be http: or https:).`,
    };
  }

  if (!parsed.hostname) {
    return {
      valid: false,
      displayUrl: null,
      protocol,
      hostname: null,
      isLoopback: false,
      hadEmbeddedCredentials: Boolean(parsed.username || parsed.password),
      error: 'URL is missing a hostname.',
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  const isLoopback =
    hostLower === 'localhost' ||
    hostLower === '127.0.0.1' ||
    hostLower === '::1' ||
    hostLower === '[::1]';

  const cleanPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
  const displayUrl = `${parsed.origin}${cleanPath}`;

  return {
    valid: true,
    displayUrl,
    protocol,
    hostname: parsed.hostname,
    isLoopback,
    hadEmbeddedCredentials: Boolean(parsed.username || parsed.password),
  };
}

export function evaluateOverallStatus(
  checks: readonly Pick<LocalDoctorCheck, 'status'>[],
): LocalDoctorOverallStatus {
  if (checks.some((c) => c.status === 'fail')) return 'unhealthy';
  if (checks.some((c) => c.status === 'warn')) return 'degraded';
  return 'healthy';
}

function parseSemver(raw: string): { raw: string; major: number; minor: number; patch: number } | null {
  const m = /v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw);
  if (!m) return null;
  const major = Number.parseInt(m[1], 10);
  const minor = Number.parseInt(m[2], 10);
  const patch = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  return { raw: `${major}.${minor}.${patch}`, major, minor, patch };
}

function firstNonEmptyLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ?? '';
}

/* ============================================================================
 * Default Bounded OS Probes (No Shell, No Side-Effect Writes)
 * ========================================================================== */

export function defaultRunCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<LocalDoctorCommandResult> {
  return new Promise((resolve) => {
    try {
      childProcess.execFile(
        command,
        [...args],
        {
          timeout: timeoutMs,
          maxBuffer: DOCTOR_CMD_MAX_BUFFER_BYTES,
          windowsHide: true,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          const outText = typeof stdout === 'string' ? stdout : '';
          const errText = typeof stderr === 'string' ? stderr : '';
          if (!err) {
            resolve({ ok: true, stdout: outText, stderr: errText, exitCode: 0 });
            return;
          }
          const execErr = err as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: string | null;
            code?: string | number;
          };
          const timedOut = Boolean(execErr.killed && execErr.signal === 'SIGTERM');
          resolve({
            ok: false,
            stdout: outText,
            stderr: errText,
            exitCode: typeof execErr.code === 'number' ? execErr.code : null,
            timedOut,
            errorCode: typeof execErr.code === 'string' ? execErr.code : undefined,
            errorMessage: execErr.message || String(err),
          });
        },
      );
    } catch (err: unknown) {
      resolve({
        ok: false,
        stdout: '',
        stderr: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

async function defaultExistsFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function createDefaultWorkDirFs(): LocalDoctorWorkDirFs {
  return {
    exists: async (targetPath: string): Promise<boolean> => {
      try {
        await fs.promises.stat(targetPath);
        return true;
      } catch {
        return false;
      }
    },
    isDirectory: async (targetPath: string): Promise<boolean> => {
      try {
        const stat = await fs.promises.stat(targetPath);
        return stat.isDirectory();
      } catch {
        return false;
      }
    },
    isWritable: async (targetPath: string): Promise<{ writable: boolean; error?: string }> => {
      try {
        await fs.promises.access(targetPath, fs.constants.W_OK);
        return { writable: true };
      } catch (err: unknown) {
        return {
          writable: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    statfs: async (targetPath: string): Promise<LocalDoctorStatfsResult | null> => {
      try {
        const stats = await fs.promises.statfs(targetPath);
        const freeBytes = Number(stats.bavail) * Number(stats.bsize);
        const totalBytes = Number(stats.blocks) * Number(stats.bsize);
        if (!Number.isFinite(freeBytes) || freeBytes < 0) return null;
        return {
          freeBytes,
          ...(Number.isFinite(totalBytes) && totalBytes > 0 ? { totalBytes } : {}),
        };
      } catch {
        return null;
      }
    },
  };
}

/* ============================================================================
 * 7 Individual Diagnostic Checks
 * ========================================================================== */

interface CheckContext {
  platform: string;
  timeoutMs: number;
  runCommand: LocalDoctorCommandRunner;
  existsFile: (filePath: string) => Promise<boolean>;
  workDirFs: LocalDoctorWorkDirFs;
  sanitize: (text: string) => string;
  deps: LocalDoctorDeps;
}

const DOCTOR_META_MAX_DEPTH = 4;
const DOCTOR_META_MAX_ENTRIES = 64;

function sanitizeDoctorMetaValue(
  value: unknown,
  sanitize: (text: string) => string,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') return sanitize(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'object') return value;
  if (depth >= DOCTOR_META_MAX_DEPTH) return '[depth-limit]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, DOCTOR_META_MAX_ENTRIES);
      const out: unknown[] = new Array(limit);
      for (let i = 0; i < limit; i += 1) {
        out[i] = sanitizeDoctorMetaValue(value[i], sanitize, depth + 1, seen);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (count >= DOCTOR_META_MAX_ENTRIES) break;
      out[key] = sanitizeDoctorMetaValue(entry, sanitize, depth + 1, seen);
      count += 1;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function sanitizeDoctorMeta<T extends Record<string, unknown>>(
  meta: T,
  sanitize: (text: string) => string,
): T {
  return sanitizeDoctorMetaValue(meta, sanitize, 0, new WeakSet<object>()) as T;
}

async function timedCheck(
  id: LocalDoctorCheckId,
  label: string,
  fn: () => Promise<Omit<LocalDoctorCheck, 'id' | 'label' | 'durationMs'>>,
  sanitize: (text: string) => string,
): Promise<LocalDoctorCheck> {
  const started = Date.now();
  try {
    const result = await fn();
    return {
      id,
      label,
      status: result.status,
      summary: sanitize(result.summary),
      ...(result.detail ? { detail: sanitize(result.detail) } : {}),
      ...(result.remediation ? { remediation: sanitize(result.remediation) } : {}),
      ...(result.meta ? { meta: sanitizeDoctorMeta(result.meta, sanitize) } : {}),
      durationMs: Math.max(0, Date.now() - started),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      id,
      label,
      status: 'fail',
      summary: 'Diagnostic check encountered an unexpected error.',
      detail: sanitize(msg),
      remediation: 'Retry diagnostics or inspect local workstation logs.',
      durationMs: Math.max(0, Date.now() - started),
    };
  }
}

async function checkNodeRuntime(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'node_runtime',
    'Node.js Runtime',
    async () => {
      const embeddedRaw =
        ctx.deps.embeddedNodeVersion !== undefined
          ? ctx.deps.embeddedNodeVersion
          : (process.versions?.node ?? null);
      const embeddedParsed = embeddedRaw ? parseSemver(embeddedRaw) : null;
      const execPath =
        ctx.deps.nodeExecPath !== undefined ? ctx.deps.nodeExecPath : process.execPath;

      const cliRes = await ctx.runCommand('node', ['--version'], ctx.timeoutMs);
      const cliLine = firstNonEmptyLine(cliRes.stdout || cliRes.stderr);
      const cliParsed = cliRes.ok ? parseSemver(cliLine) : null;

      if (cliParsed) {
        const meta: Record<string, string | number | boolean | null> = {
          cliVersion: cliParsed.raw,
          embeddedVersion: embeddedParsed?.raw ?? null,
          execPathPresent: Boolean(execPath),
        };
        if (cliParsed.major >= MIN_RECOMMENDED_NODE_MAJOR) {
          return {
            status: 'pass',
            summary: `Node.js v${cliParsed.raw} detected on PATH`,
            detail: embeddedParsed
              ? `CLI v${cliParsed.raw} · Embedded runtime v${embeddedParsed.raw}`
              : `CLI v${cliParsed.raw}`,
            meta,
          };
        }
        return {
          status: 'warn',
          summary: `Node.js CLI v${cliParsed.raw} is below recommended v${MIN_RECOMMENDED_NODE_MAJOR}+`,
          detail: embeddedParsed
            ? `CLI v${cliParsed.raw} · Embedded runtime v${embeddedParsed.raw}`
            : `CLI v${cliParsed.raw}`,
          remediation: `Upgrade system Node.js to v${MIN_RECOMMENDED_NODE_MAJOR} LTS or newer for full local tool compatibility.`,
          meta,
        };
      }

      if (embeddedParsed && embeddedParsed.major >= MIN_RECOMMENDED_NODE_MAJOR) {
        return {
          status: 'warn',
          summary: `Embedded Node.js v${embeddedParsed.raw} ready, but "node" CLI was not found on PATH`,
          detail: cliRes.timedOut
            ? 'Probing "node --version" timed out.'
            : (cliRes.errorCode || cliRes.errorMessage || 'node binary not found in PATH'),
          remediation:
            'Install Node.js LTS (v20+) on PATH if local workspace scripts or MCP tools invoke `node` directly.',
          meta: {
            cliVersion: null,
            embeddedVersion: embeddedParsed.raw,
            execPathPresent: Boolean(execPath),
          },
        };
      }

      return {
        status: 'fail',
        summary: 'Node.js runtime could not be verified',
        detail: cliRes.timedOut
          ? 'Probing "node --version" timed out.'
          : (cliRes.errorCode || cliRes.errorMessage || 'Node.js executable unavailable'),
        remediation: `Install Node.js v${MIN_RECOMMENDED_NODE_MAJOR} LTS or newer and ensure it is available on PATH.`,
        meta: {
          cliVersion: null,
          embeddedVersion: embeddedParsed?.raw ?? null,
          execPathPresent: Boolean(execPath),
        },
      };
    },
    ctx.sanitize,
  );
}

async function checkPythonRuntime(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'python_runtime',
    'Python / uv Runtime',
    async () => {
      const configuredUv = (ctx.deps.configuredUvPath ?? '').trim();
      const bundledUv = (ctx.deps.bundledUvPath ?? '').trim();

      let uvVersion: string | null = null;
      let uvSource: 'configured' | 'bundled' | 'path' | null = null;
      let uvConfiguredMissing = false;

      if (configuredUv) {
        const exists = await ctx.existsFile(configuredUv);
        if (exists) {
          const probe = await ctx.runCommand(configuredUv, ['--version'], ctx.timeoutMs);
          if (probe.ok) {
            uvVersion = parseSemver(probe.stdout || probe.stderr)?.raw ?? (firstNonEmptyLine(probe.stdout) || 'detected');
            uvSource = 'configured';
          }
        } else {
          uvConfiguredMissing = true;
        }
      }

      if (!uvSource && bundledUv) {
        const exists = await ctx.existsFile(bundledUv);
        if (exists) {
          const probe = await ctx.runCommand(bundledUv, ['--version'], ctx.timeoutMs);
          if (probe.ok) {
            uvVersion = parseSemver(probe.stdout || probe.stderr)?.raw ?? (firstNonEmptyLine(probe.stdout) || 'detected');
            uvSource = 'bundled';
          }
        }
      }

      if (!uvSource) {
        const probe = await ctx.runCommand('uv', ['--version'], ctx.timeoutMs);
        if (probe.ok) {
          uvVersion = parseSemver(probe.stdout || probe.stderr)?.raw ?? (firstNonEmptyLine(probe.stdout) || 'detected');
          uvSource = 'path';
        }
      }

      // Probe python3 (and fallback to `python` on Windows when python3 is absent).
      let pythonVersion: string | null = null;
      let pythonCmd: string | null = null;
      const py3Probe = await ctx.runCommand('python3', ['--version'], ctx.timeoutMs);
      if (py3Probe.ok) {
        pythonVersion = parseSemver(py3Probe.stdout || py3Probe.stderr)?.raw ?? (firstNonEmptyLine(py3Probe.stdout || py3Probe.stderr) || 'detected');
        pythonCmd = 'python3';
      } else if (ctx.platform === 'win32') {
        const pyProbe = await ctx.runCommand('python', ['--version'], ctx.timeoutMs);
        if (pyProbe.ok) {
          const parsed = parseSemver(pyProbe.stdout || pyProbe.stderr);
          if (!parsed || parsed.major >= 3) {
            pythonVersion = parsed?.raw ?? (firstNonEmptyLine(pyProbe.stdout || pyProbe.stderr) || 'detected');
            pythonCmd = 'python';
          }
        }
      }

      const meta: Record<string, string | number | boolean | null> = {
        uvAvailable: Boolean(uvSource),
        uvSource,
        uvVersion,
        pythonAvailable: Boolean(pythonVersion),
        pythonVersion,
        uvConfiguredMissing,
      };

      if (uvSource && pythonVersion) {
        return {
          status: uvConfiguredMissing ? 'warn' : 'pass',
          summary: `uv ${uvVersion ?? 'ready'} (${uvSource}) and ${pythonCmd ?? 'python3'} ${pythonVersion} available`,
          detail: uvConfiguredMissing
            ? 'Configured uvPath was missing; fell back to another uv binary.'
            : `uv (${uvSource}) handles isolated Python task environments; system ${pythonCmd} ${pythonVersion} also detected.`,
          ...(uvConfiguredMissing
            ? { remediation: 'Update or clear the custom uvPath in Settings so it points to a valid uv executable.' }
            : {}),
          meta,
        };
      }

      if (uvSource) {
        return {
          status: uvConfiguredMissing ? 'warn' : 'pass',
          summary: `uv ${uvVersion ?? 'ready'} (${uvSource}) ready for managed Python runtimes`,
          detail: uvConfiguredMissing
            ? 'Configured uvPath was missing; fell back to another uv binary. System python3 was not found on PATH.'
            : 'System python3 was not found on PATH, but uv can provision isolated Python interpreters on demand.',
          ...(uvConfiguredMissing
            ? { remediation: 'Update or clear the custom uvPath in Settings so it points to a valid uv executable.' }
            : {}),
          meta,
        };
      }

      if (pythonVersion) {
        return {
          status: 'warn',
          summary: `${pythonCmd ?? 'python3'} ${pythonVersion} detected, but "uv" was not found`,
          detail: uvConfiguredMissing
            ? 'Configured uvPath does not point to an existing file and uv is not on PATH.'
            : 'Multi-version Python task isolation relies on uv.',
          remediation:
            'Install uv (https://docs.astral.sh/uv/) or configure a valid uvPath in Settings for isolated Python environments.',
          meta,
        };
      }

      return {
        status: 'fail',
        summary: 'Neither "uv" nor Python 3 was detected',
        detail: uvConfiguredMissing
          ? 'Configured uvPath is missing, and neither uv nor python3 responded on PATH.'
          : 'Python task execution requires uv or Python 3.10+.',
        remediation:
          'Install uv or Python 3.10+ (or configure uvPath in Settings) and re-run diagnostics.',
        meta,
      };
    },
    ctx.sanitize,
  );
}

async function checkGitCli(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'git_cli',
    'Git CLI',
    async () => {
      const probe = await ctx.runCommand('git', ['--version'], ctx.timeoutMs);
      const output = firstNonEmptyLine(probe.stdout || probe.stderr);
      const parsed = probe.ok ? parseSemver(output) : null;

      if (probe.ok && parsed) {
        const meta: Record<string, string | number | boolean | null> = {
          available: true,
          version: parsed.raw,
        };
        if (parsed.major >= MIN_RECOMMENDED_GIT_MAJOR) {
          return {
            status: 'pass',
            summary: `Git ${parsed.raw} available`,
            detail: output,
            meta,
          };
        }
        return {
          status: 'warn',
          summary: `Git ${parsed.raw} is older than recommended v${MIN_RECOMMENDED_GIT_MAJOR}+`,
          detail: output,
          remediation: 'Upgrade Git to v2.30+ for reliable diff, checkpoint, and worktree operations.',
          meta,
        };
      }

      if (probe.ok && output) {
        return {
          status: 'pass',
          summary: 'Git CLI available',
          detail: output,
          meta: { available: true, version: output },
        };
      }

      return {
        status: 'fail',
        summary: probe.timedOut ? 'Git CLI check timed out' : 'Git CLI not found on PATH',
        detail: probe.errorCode || probe.errorMessage || 'Unable to execute `git --version`.',
        remediation:
          'Install Git CLI (e.g. Xcode CLT on macOS, Git for Windows, or distro git package) and restart the app.',
        meta: { available: false, version: null },
      };
    },
    ctx.sanitize,
  );
}

async function checkWorkDir(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'work_dir',
    'Work Directory & Disk Space',
    async () => {
      const rawDir = typeof ctx.deps.workDir === 'string' ? ctx.deps.workDir.trim() : '';
      if (!rawDir) {
        return {
          status: 'fail',
          summary: 'Work directory is not configured',
          remediation: 'Open Settings and choose a writable local work directory for task logs and caches.',
          meta: { configured: false, exists: false, writable: false, freeBytes: null },
        };
      }

      const normalizedDir = path.resolve(rawDir);
      const exists = await ctx.workDirFs.exists(normalizedDir);
      if (!exists) {
        return {
          status: 'fail',
          summary: 'Configured work directory does not exist',
          detail: `Path: ${normalizedDir}`,
          remediation: 'Create the work directory or select an existing writable folder in Settings.',
          meta: { configured: true, exists: false, writable: false, freeBytes: null },
        };
      }

      const isDir = await ctx.workDirFs.isDirectory(normalizedDir);
      if (!isDir) {
        return {
          status: 'fail',
          summary: 'Configured work directory path is not a directory',
          detail: `Path: ${normalizedDir}`,
          remediation: 'Select a directory (not a regular file) as the executor work directory in Settings.',
          meta: { configured: true, exists: true, writable: false, freeBytes: null },
        };
      }

      const writableRes = await ctx.workDirFs.isWritable(normalizedDir);
      if (!writableRes.writable) {
        return {
          status: 'fail',
          summary: 'Work directory is not writable',
          detail: `Path: ${normalizedDir}${writableRes.error ? ` (${writableRes.error})` : ''}`,
          remediation: 'Grant write permissions to the current user or choose another local work directory.',
          meta: { configured: true, exists: true, writable: false, freeBytes: null },
        };
      }

      const disk = await ctx.workDirFs.statfs(normalizedDir);
      if (!disk) {
        return {
          status: 'warn',
          summary: 'Work directory is writable, but free disk space could not be measured',
          detail: `Path: ${normalizedDir}`,
          remediation: 'Verify at least 500 MiB of free disk space is available on the target volume.',
          meta: { configured: true, exists: true, writable: true, freeBytes: null },
        };
      }

      const freeHuman = formatBytesHuman(disk.freeBytes);
      const totalHuman = disk.totalBytes !== undefined ? formatBytesHuman(disk.totalBytes) : null;
      const meta: Record<string, string | number | boolean | null> = {
        configured: true,
        exists: true,
        writable: true,
        freeBytes: disk.freeBytes,
        totalBytes: disk.totalBytes ?? null,
      };
      const detail = totalHuman
        ? `Path: ${normalizedDir} · Free: ${freeHuman} / ${totalHuman}`
        : `Path: ${normalizedDir} · Free: ${freeHuman}`;

      if (disk.freeBytes < WORKDIR_FAIL_FREE_BYTES) {
        return {
          status: 'fail',
          summary: `Critically low free disk space in work directory (${freeHuman} < 100 MiB)`,
          detail,
          remediation:
            'Free disk space immediately (at least 500 MiB recommended) or move workDir to a volume with sufficient space.',
          meta,
        };
      }

      if (disk.freeBytes < WORKDIR_WARN_FREE_BYTES) {
        return {
          status: 'warn',
          summary: `Low free disk space in work directory (${freeHuman} < 500 MiB recommended)`,
          detail,
          remediation:
            'Clean old execution logs/caches or allocate at least 500 MiB free space to avoid task failures.',
          meta,
        };
      }

      return {
        status: 'pass',
        summary: `Work directory writable with ${freeHuman} free`,
        detail,
        meta,
      };
    },
    ctx.sanitize,
  );
}

async function checkSandboxReadiness(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'sandbox_readiness',
    'Sandbox Readiness',
    async (): Promise<Omit<LocalDoctorCheck, 'id' | 'label' | 'durationMs'>> => {
      if (ctx.platform === 'linux') {
        const probe = await ctx.runCommand('bwrap', ['--version'], ctx.timeoutMs);
        const output = firstNonEmptyLine(probe.stdout || probe.stderr);
        const parsed = probe.ok ? parseSemver(output) : null;
        if (probe.ok) {
          return {
            status: 'pass',
            summary: `Linux bubblewrap (bwrap${parsed ? ` ${parsed.raw}` : ''}) sandbox ready`,
            detail: output || 'bwrap executable responded cleanly.',
            meta: { platform: 'linux', backend: 'bwrap', available: true, version: parsed?.raw ?? null },
          };
        }
        return {
          status: 'warn',
          summary: 'Linux bubblewrap (bwrap) not found — running with workspace path containment only',
          detail: probe.timedOut
            ? 'Probing "bwrap --version" timed out.'
            : (probe.errorCode || probe.errorMessage || 'bwrap not found in PATH'),
          remediation:
            'Install bubblewrap (e.g. `sudo apt install bubblewrap` or `sudo dnf install bubblewrap`) for OS-level namespace isolation.',
          meta: { platform: 'linux', backend: 'bwrap', available: false, version: null },
        };
      }

      if (ctx.platform === 'darwin') {
        return {
          status: 'pass',
          summary: 'macOS native process & workspace containment active',
          detail:
            'Linux bubblewrap is not required on macOS. Workspace path containment and permission profiles govern local agent execution.',
          remediation:
            'Advisory: Keep the Agent permission profile set to "minimal" unless elevated local writes are explicitly needed.',
          meta: { platform: 'darwin', backend: 'macos-native', available: true, version: null },
        };
      }

      if (ctx.platform === 'win32') {
        return {
          status: 'pass',
          summary: 'Windows native process & workspace containment active',
          detail:
            'Linux bubblewrap is not required on Windows. Workspace path containment, process-tree isolation, and permission profiles govern execution.',
          remediation:
            'Advisory: Keep workDir on a local NTFS volume with standard user permissions and retain the "minimal" permission profile by default.',
          meta: { platform: 'win32', backend: 'windows-native', available: true, version: null },
        };
      }

      return {
        status: 'warn',
        summary: `Platform "${ctx.platform}" uses fallback workspace containment only`,
        detail: 'No platform-specific OS sandbox helper is verified for this OS.',
        remediation: 'Restrict workspace rules and run with the minimal permission profile.',
        meta: { platform: ctx.platform, backend: 'fallback', available: false, version: null },
      };
    },
    ctx.sanitize,
  );
}

async function checkControlPlaneConfig(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'control_plane_config',
    'Control Plane Configuration',
    async () => {
      const cp = ctx.deps.controlPlane ?? {};
      const rawUrl = typeof cp.adminApiUrl === 'string' ? cp.adminApiUrl.trim() : '';
      const hasToken =
        typeof cp.hasExecutorToken === 'boolean'
          ? cp.hasExecutorToken
          : typeof cp.executorToken === 'string' && cp.executorToken.trim().length > 0;

      if (!rawUrl) {
        return {
          status: 'warn',
          summary: 'Control Plane URL not configured (local-only mode)',
          detail: `Token status: ${hasToken ? 'configured (masked)' : 'not configured'}`,
          remediation:
            'Configure the Control Plane URL and executor token in Settings to connect this workstation to the remote platform.',
          meta: {
            urlConfigured: false,
            urlValid: false,
            tokenPresent: hasToken,
            https: false,
          },
        };
      }

      const urlInfo = maskControlPlaneUrl(rawUrl);
      if (!urlInfo.valid || !urlInfo.displayUrl) {
        return {
          status: 'fail',
          summary: 'Control Plane URL is invalid',
          detail: `${urlInfo.error ?? 'Invalid URL format.'} · Token status: ${hasToken ? 'configured (masked)' : 'not configured'}`,
          remediation: 'Enter a valid https:// (or local http://) Control Plane URL in Settings.',
          meta: {
            urlConfigured: true,
            urlValid: false,
            tokenPresent: hasToken,
            https: false,
          },
        };
      }

      const isHttps = urlInfo.protocol === 'https:';
      const meta: Record<string, string | number | boolean | null> = {
        urlConfigured: true,
        urlValid: true,
        urlDisplay: urlInfo.displayUrl,
        tokenPresent: hasToken,
        https: isHttps,
        loopback: urlInfo.isLoopback,
      };

      if (urlInfo.hadEmbeddedCredentials) {
        return {
          status: 'warn',
          summary: 'Control Plane URL contains embedded credentials',
          detail: `Server: ${urlInfo.displayUrl} · Token status: ${hasToken ? 'configured (masked)' : 'not configured'}`,
          remediation:
            'Remove username/password credentials from the server URL and authenticate using the encrypted executor token field instead.',
          meta,
        };
      }

      if (!hasToken) {
        return {
          status: 'warn',
          summary: `Control Plane URL valid (${urlInfo.displayUrl}), but executor token is missing`,
          detail: `Server: ${urlInfo.displayUrl} · Token status: not configured`,
          remediation:
            'Bind this workstation via Console sign-in or paste the executor token in Settings.',
          meta,
        };
      }

      if (!isHttps && !urlInfo.isLoopback) {
        return {
          status: 'warn',
          summary: `Control Plane uses plaintext HTTP (${urlInfo.displayUrl})`,
          detail: `Server: ${urlInfo.displayUrl} · Token status: configured (masked)`,
          remediation:
            'Switch the Control Plane URL to HTTPS to protect executor tokens and task payloads in transit.',
          meta,
        };
      }

      return {
        status: 'pass',
        summary: `Control Plane configured (${urlInfo.displayUrl}) with masked token present`,
        detail: `Server: ${urlInfo.displayUrl} · Token status: configured (masked)`,
        meta,
      };
    },
    ctx.sanitize,
  );
}

async function checkExecutorHealth(ctx: CheckContext): Promise<LocalDoctorCheck> {
  return timedCheck(
    'executor_health',
    'Executor Health',
    async () => {
      const ex = ctx.deps.executor ?? {};
      const rawStatus = typeof ex.status === 'string' ? ex.status.trim().toLowerCase() : '';
      const status: LocalDoctorExecutorState =
        rawStatus === 'online' ||
        rawStatus === 'pending' ||
        rawStatus === 'offline' ||
        rawStatus === 'stopped'
          ? rawStatus
          : ex.running === true
            ? 'online'
            : ex.running === false
              ? 'stopped'
              : 'unknown';

      const activeWorkCount =
        typeof ex.activeWorkCount === 'number' && Number.isFinite(ex.activeWorkCount) && ex.activeWorkCount >= 0
          ? Math.trunc(ex.activeWorkCount)
          : 0;
      const port =
        typeof ex.executorPort === 'number' && Number.isFinite(ex.executorPort) && ex.executorPort > 0
          ? Math.trunc(ex.executorPort)
          : null;
      const conflict = ex.registrationConflict === true;
      const lastError = typeof ex.lastError === 'string' && ex.lastError.trim() ? ex.lastError.trim() : null;

      const meta: Record<string, string | number | boolean | null> = {
        state: status,
        running: ex.running ?? (status === 'online' || status === 'pending'),
        activeWorkCount,
        executorPort: port,
        registrationConflict: conflict,
      };

      const portSegment = port ? ` · Port: ${port}` : '';
      const detailBase = `State: ${status} · Active work: ${activeWorkCount}${portSegment}`;

      if (conflict) {
        return {
          status: 'fail',
          summary: 'Executor registration conflict detected (HTTP 409)',
          detail: lastError ? `${detailBase} · Error: ${lastError}` : detailBase,
          remediation:
            'Another executor with the same name/identity may be online. Rename this executor or re-bind in Settings.',
          meta,
        };
      }

      if (status === 'online') {
        return {
          status: 'pass',
          summary:
            activeWorkCount > 0
              ? `Executor online (${activeWorkCount} active ${activeWorkCount === 1 ? 'task' : 'tasks'})`
              : 'Executor online and idle (0 active tasks)',
          detail: detailBase,
          meta,
        };
      }

      if (status === 'pending') {
        return {
          status: 'warn',
          summary: 'Executor is starting or reconnecting to Control Plane',
          detail: lastError ? `${detailBase} · Note: ${lastError}` : detailBase,
          remediation: 'Wait a few seconds and re-run diagnostics; check executor logs if it remains pending.',
          meta,
        };
      }

      if (status === 'offline') {
        return {
          status: 'warn',
          summary: 'Executor is running locally but disconnected from Control Plane',
          detail: lastError ? `${detailBase} · Error: ${lastError}` : detailBase,
          remediation:
            'Verify network connectivity to the Control Plane URL and confirm the executor token matches the server.',
          meta,
        };
      }

      if (status === 'stopped') {
        if (lastError) {
          return {
            status: 'fail',
            summary: 'Executor stopped after an error',
            detail: `${detailBase} · Last error: ${lastError}`,
            remediation: 'Inspect recent executor logs, resolve the underlying error, and start the executor again.',
            meta,
          };
        }
        return {
          status: 'warn',
          summary: 'Executor process is currently stopped',
          detail: detailBase,
          remediation:
            'Start the executor from the Status page if you want this workstation to receive remote tasks.',
          meta,
        };
      }

      return {
        status: 'warn',
        summary: 'Executor runtime status could not be determined',
        detail: detailBase,
        remediation: 'Open the Status page to verify whether the local executor daemon is running.',
        meta,
      };
    },
    ctx.sanitize,
  );
}

/* ============================================================================
 * Sanitized Support-Ticket Markdown Formatter
 * ========================================================================== */

const STATUS_BADGE_MD: Record<LocalDoctorCheckStatus, string> = {
  pass: '[PASS]',
  warn: '[WARN]',
  fail: '[FAIL]',
};

export function formatLocalDoctorMarkdown(
  report: Omit<LocalDoctorReport, 'summaryMarkdown'>,
  sanitizeOptions: SanitizeTextOptions = {},
): string {
  const clean = (value: string): string => sanitizeDoctorText(value, { ...sanitizeOptions, maxChars: 1_200 });
  const lines: string[] = [
    '# AutoCodeFlow Workstation Doctor Report (Sanitized)',
    '',
    `- **Format**: \`${report.format}\``,
    `- **Overall Status**: \`${report.overallStatus.toUpperCase()}\``,
    `- **Checked At**: ${report.checkedAt}`,
    `- **Platform**: ${report.platform} (${report.arch})`,
  ];
  if (report.appVersion) {
    lines.push(`- **App Version**: ${clean(report.appVersion)}`);
  }
  lines.push(
    `- **Summary**: ${report.counts.pass} pass · ${report.counts.warn} warn · ${report.counts.fail} fail (${report.counts.total} total)`,
    '',
    '## Diagnostic Checks',
    '',
  );

  for (const check of report.checks) {
    lines.push(`### ${STATUS_BADGE_MD[check.status]} ${clean(check.label)} (\`${check.id}\`)`);
    lines.push(`- **Summary**: ${clean(check.summary)}`);
    if (check.detail) {
      lines.push(`- **Detail**: ${clean(check.detail)}`);
    }
    if (check.remediation) {
      lines.push(`- **Remediation**: ${clean(check.remediation)}`);
    }
    lines.push(`- **Duration**: ${check.durationMs} ms`);
    lines.push('');
  }

  lines.push('_Credentials, tokens, and local user home directories are redacted from this report._');
  return lines.join('\n');
}

/* ============================================================================
 * Main Entry Point
 * ========================================================================== */

/**
 * Runs all 7 bounded, secret-safe local workstation diagnostic checks in parallel
 * and returns a structured `LocalDoctorReport` with a support-safe Markdown summary.
 */
export async function runLocalWorkstationDoctor(
  deps: LocalDoctorDeps = {},
): Promise<LocalDoctorReport> {
  const nowDate = (deps.now ?? (() => new Date()))();
  const checkedAt = nowDate.toISOString();
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const timeoutMs = clampCommandTimeoutMs(deps.commandTimeoutMs);

  let resolvedHome = deps.homeDir;
  if (resolvedHome === undefined) {
    try {
      resolvedHome = os.homedir();
    } catch {
      resolvedHome = null;
    }
  }

  // Always include raw executorToken in the scrub list if a caller happened to pass one.
  const secretList: string[] = [...(deps.knownSecrets ?? [])];
  const rawToken = deps.controlPlane?.executorToken;
  if (typeof rawToken === 'string' && rawToken.trim().length >= 4 && !KNOWN_TOKEN_MASKS.has(rawToken.trim())) {
    secretList.push(rawToken.trim());
  }

  const sanitizeOptions: SanitizeTextOptions = {
    homeDir: resolvedHome,
    knownSecrets: secretList,
  };
  const sanitize = (text: string): string => sanitizeDoctorText(text, sanitizeOptions);

  const defaultFs = createDefaultWorkDirFs();
  const workDirFs: LocalDoctorWorkDirFs = {
    exists: deps.workDirFs?.exists ?? defaultFs.exists,
    isDirectory: deps.workDirFs?.isDirectory ?? defaultFs.isDirectory,
    isWritable: deps.workDirFs?.isWritable ?? defaultFs.isWritable,
    statfs: deps.workDirFs?.statfs ?? defaultFs.statfs,
  };

  const ctx: CheckContext = {
    platform,
    timeoutMs,
    runCommand: deps.runCommand ?? defaultRunCommand,
    existsFile: deps.existsFile ?? defaultExistsFile,
    workDirFs,
    sanitize,
    deps,
  };

  const checks = await Promise.all([
    checkNodeRuntime(ctx),
    checkPythonRuntime(ctx),
    checkGitCli(ctx),
    checkWorkDir(ctx),
    checkSandboxReadiness(ctx),
    checkControlPlaneConfig(ctx),
    checkExecutorHealth(ctx),
  ]);

  const counts = {
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    total: checks.length,
  };

  const overallStatus = evaluateOverallStatus(checks);
  const baseReport: Omit<LocalDoctorReport, 'summaryMarkdown'> = {
    format: LOCAL_DOCTOR_FORMAT,
    overallStatus,
    checkedAt,
    platform,
    arch,
    ...(deps.appVersion ? { appVersion: sanitize(deps.appVersion) } : {}),
    counts,
    checks,
  };

  return {
    ...baseReport,
    summaryMarkdown: formatLocalDoctorMarkdown(baseReport, sanitizeOptions),
  };
}
