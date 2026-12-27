// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1750 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Managed Local Co-Browsing Snapshot & Read-Only Console/DOM Inspector Bridge (Main Process).
 *
 * Pure Node/TypeScript module — zero Electron imports, zero external runtime dependencies,
 * deterministic injectable `fetchFn` for selftests.
 *
 * Security & resource invariants:
 *  1. Strict Localhost-Only / Explicit-Allowlist URL Guard:
 *     - By default ONLY permits `http://localhost:*`, `http://127.0.0.1:*`, and `http://[::1]:*`.
 *     - Unconditionally blocks dangerous schemes (`file:`, `javascript:`, `data:`, `vbscript:`,
 *       `blob:`, `about:`, `chrome:`, `electron:`, `ws:`, `wss:`, `ftp:`, `gopher:`, etc.),
 *       ASCII control characters, embedded credentials (`user:pass@` / `@`), backslashes in
 *       authority, cloud metadata / link-local endpoints (`169.254.0.0/16`, `fd00:ec2::254`,
 *       `fe80::/10`, `0.0.0.0`, `[::]`, `metadata.google.internal`, IPv4-mapped IPv6 forms),
 *       even if an allowlist attempts to include them.
 *     - Blocks RFC1918 LAN (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`, `100.64/10`) and
 *       external hosts unless explicitly matched by a sanitized origin allowlist entry.
 *     - Uses `redirect: 'manual'` and re-validates every redirect target (max 3 hops) to
 *       prevent localhost-to-metadata / localhost-to-external SSRF bypasses.
 *  2. Bounded Read-Only Capture:
 *     - Reads at most `256 KiB` (`262_144` bytes) from response body stream and cancels excess.
 *     - Surfaces only an explicit allowlist of non-sensitive response headers (never `Set-Cookie`
 *       or `Authorization`).
 *     - Never executes page JavaScript; extracts title, headings, interactive controls inventory,
 *       visible DOM text summary, and console/network diagnostic entries with strict caps.
 *  3. Local Secret Redaction & Prompt Cap:
 *     - Redacts JWTs, API keys, Bearer/Basic tokens, PEM keys, cookies, credential query params,
 *       and secret key=value assignments before returning snapshot data or formatting prompts.
 *     - `formatBrowserErrorsForAgentPrompt(snapshot, locale)` outputs a locally redacted Markdown
 *       prompt strictly `<= 4096` UTF-8 bytes ready for `requestWorkbenchPrefill`.
 */

export type LocalBrowserLocale = 'zh' | 'en';

export type LocalBrowserGuardErrorCode =
  | 'invalid_url'
  | 'control_chars_blocked'
  | 'embedded_credentials_blocked'
  | 'scheme_blocked'
  | 'cloud_metadata_blocked'
  | 'lan_host_not_allowlisted'
  | 'host_not_allowed'
  | 'redirect_blocked'
  | 'too_many_redirects'
  | 'fetch_timeout'
  | 'fetch_failed'
  | 'unsupported_content_type';

export type LocalBrowserMatchSource = 'default_localhost' | 'explicit_allowlist';
export type LocalBrowserConsoleLevel = 'error' | 'warn' | 'info';
export type LocalBrowserControlTag = 'a' | 'button' | 'input' | 'select' | 'textarea' | 'form';

export interface LocalBrowserAllowlistRule {
  protocol: 'http:' | 'https:';
  hostname: string;
  /** Numeric port string (`"3000"`) or `"*"` to allow any port on this exact host & protocol. */
  port: string;
  canonical: string;
}

export type LocalBrowserUrlValidation =
  | {
      ok: true;
      normalizedUrl: string;
      origin: string;
      protocol: 'http:' | 'https:';
      hostname: string;
      port: string;
      matchSource: LocalBrowserMatchSource;
    }
  | {
      ok: false;
      errorCode: LocalBrowserGuardErrorCode;
      reason: string;
    };

export interface LocalBrowserHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  id?: string;
}

export interface LocalBrowserInteractiveControl {
  tag: LocalBrowserControlTag;
  type?: string;
  role?: string;
  label: string;
  name?: string;
  id?: string;
  href?: string;
  disabled: boolean;
}

export interface LocalBrowserConsoleEntry {
  level: LocalBrowserConsoleLevel;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
  timestamp: string;
}

export interface LocalBrowserNetworkErrorEntry {
  url: string;
  method: string;
  status: number | null;
  statusText?: string;
  errorText?: string;
  durationMs?: number;
  timestamp: string;
}

export interface LocalBrowserHtmlMeta {
  lang?: string;
  charset?: string;
  scriptCount: number;
  stylesheetCount: number;
  formCount: number;
  linkCount: number;
}

export interface LocalBrowserSnapshot {
  id: string;
  url: string;
  finalUrl: string;
  origin: string;
  matchSource: LocalBrowserMatchSource;
  capturedAt: string;
  durationMs: number;
  httpStatus: number;
  httpStatusText: string;
  contentType: string;
  bodyBytes: number;
  bodyTruncated: boolean;
  redirectsFollowed: number;
  responseHeaders: Record<string, string>;
  title: string;
  metaDescription: string;
  headings: LocalBrowserHeading[];
  interactiveControls: LocalBrowserInteractiveControl[];
  domTextSummary: string;
  domTextTruncated: boolean;
  htmlMeta: LocalBrowserHtmlMeta;
  consoleEntries: LocalBrowserConsoleEntry[];
  networkErrors: LocalBrowserNetworkErrorEntry[];
  redactionCount: number;
}

export type LocalBrowserCaptureResult =
  | { ok: true; snapshot: LocalBrowserSnapshot }
  | {
      ok: false;
      errorCode: LocalBrowserGuardErrorCode;
      error: string;
      blockedUrl?: string;
    };

export interface LocalBrowserFetchInit {
  method: 'GET';
  redirect: 'manual';
  signal?: AbortSignal;
  headers: Record<string, string>;
}

export interface LocalBrowserFetchHeadersLike {
  get(name: string): string | null;
  forEach?: (cb: (value: string, key: string) => void) => void;
}

export interface LocalBrowserReadableBodyLike {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel?: (reason?: unknown) => Promise<void> | void;
  };
}

export interface LocalBrowserFetchResponseLike {
  status: number;
  statusText?: string;
  url?: string;
  headers?: LocalBrowserFetchHeadersLike | Record<string, string>;
  body?: LocalBrowserReadableBodyLike | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  text?: () => Promise<string>;
}

export type LocalBrowserFetchFn = (
  url: string,
  init: LocalBrowserFetchInit,
) => Promise<LocalBrowserFetchResponseLike>;

export interface RawConsoleEntryInput {
  level?: string;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
  timestamp?: string | number;
}

export interface RawNetworkErrorInput {
  url: string;
  method?: string;
  status?: number | null;
  statusText?: string;
  errorText?: string;
  durationMs?: number;
  timestamp?: string | number;
}

export interface CaptureLocalBrowserSnapshotOptions {
  /** Target local URL to inspect (read-only GET). */
  url: string;
  /** Optional explicit origin allowlist (`http://192.168.1.50:3000`, `https://localhost:5173`). */
  allowlist?: readonly string[];
  /** Injectable fetch function for deterministic selftests (defaults to global `fetch`). */
  fetchFn?: LocalBrowserFetchFn;
  /** Request timeout in ms (clamped to `[100, 15000]`, default `5000`). */
  timeoutMs?: number;
  /** Hard HTML/text body read cap in bytes (clamped to `[1024, 262144]`, default `262144`). */
  maxBodyBytes?: number;
  /** Optional external abort signal. */
  signal?: AbortSignal;
  /** Optional clock provider (defaults to `Date.now`) for deterministic testing. */
  now?: () => number;
  /** Optional read-only console entries collected from an attached local view. */
  consoleEntries?: readonly RawConsoleEntryInput[];
  /** Optional read-only network error entries collected from an attached local view. */
  networkErrors?: readonly RawNetworkErrorInput[];
}

export interface FormatBrowserPromptOptions {
  locale?: LocalBrowserLocale;
  /** Hard UTF-8 byte cap for returned prompt text (clamped to `[256, 4096]`, default `4096`). */
  maxBytes?: number;
  /** Include redacted visible DOM text excerpt when budget allows (default `true`). */
  includeDomSummary?: boolean;
}

export interface BrowserDiagnosticAgentPayload {
  kind: 'local-browser-errors';
  url: string;
  httpStatus: number;
  errorCount: number;
  warningCount: number;
  chipLabel: string;
  promptText: string;
  bytes: number;
  truncated: boolean;
  redactionCount: number;
}

export interface LocalBrowserBridgeOptions {
  allowlist?: readonly string[];
  fetchFn?: LocalBrowserFetchFn;
  maxHistory?: number;
  now?: () => number;
}

export interface LocalBrowserBridge {
  validateUrl: (url: string, extraAllowlist?: readonly string[]) => LocalBrowserUrlValidation;
  getAllowlist: () => string[];
  setAllowlist: (entries: readonly string[]) => string[];
  recordConsoleEntry: (originOrUrl: string, entry: RawConsoleEntryInput) => boolean;
  recordNetworkError: (originOrUrl: string, entry: RawNetworkErrorInput) => boolean;
  clearEventsForOrigin: (originOrUrl: string) => void;
  captureSnapshot: (
    input: Omit<CaptureLocalBrowserSnapshotOptions, 'fetchFn' | 'now'>,
  ) => Promise<LocalBrowserCaptureResult>;
  getHistory: () => LocalBrowserSnapshot[];
  getLatestSnapshot: () => LocalBrowserSnapshot | null;
  clearHistory: () => void;
}

// ── Constants ─────────────────────────────────────────────────────────────────

export const LOCAL_BROWSER_URL_MAX_LENGTH = 2048;
export const LOCAL_BROWSER_MAX_BODY_BYTES = 256 * 1024; // 256 KiB
export const LOCAL_BROWSER_DOM_TEXT_MAX_BYTES = 4 * 1024; // 4 KiB
export const LOCAL_BROWSER_PROMPT_MAX_BYTES = 4 * 1024; // 4 KiB
export const LOCAL_BROWSER_MAX_REDIRECTS = 3;
export const LOCAL_BROWSER_DEFAULT_TIMEOUT_MS = 5000;
export const LOCAL_BROWSER_MIN_TIMEOUT_MS = 100;
export const LOCAL_BROWSER_MAX_TIMEOUT_MS = 15_000;
export const LOCAL_BROWSER_MAX_HEADINGS = 40;
export const LOCAL_BROWSER_MAX_CONTROLS = 60;
export const LOCAL_BROWSER_MAX_CONSOLE_ENTRIES = 50;
export const LOCAL_BROWSER_MAX_NETWORK_ERRORS = 50;
export const LOCAL_BROWSER_MAX_ALLOWLIST_ENTRIES = 32;
export const LOCAL_BROWSER_MAX_HISTORY = 20;
export const LOCAL_BROWSER_REDACTED_PLACEHOLDER = '[REDACTED]';

export const LOCAL_BROWSER_ALLOWED_RESPONSE_HEADERS: readonly string[] = [
  'content-type',
  'content-length',
  'cache-control',
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'x-powered-by',
  'server',
  'etag',
  'last-modified',
  'vary',
  'access-control-allow-origin',
];

const ALLOWED_HEADER_SET = new Set<string>(LOCAL_BROWSER_ALLOWED_RESPONSE_HEADERS);

const DEFAULT_LOCALHOST_HOSTS = new Set<string>([
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

const CLOUD_METADATA_HOSTNAMES = new Set<string>([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'metadata.azure.internal',
  'metadata.aws.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);

const REDIRECT_STATUSES = new Set<number>([301, 302, 303, 307, 308]);

const SENSITIVE_QUERY_PARAM_RE =
  /^(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|password|passwd|pwd|secret|token|jwt|auth|authorization|cookie|session|sessionid|sid|key|signature|sig)$/i;

// ── UTF-8 Byte Length & Boundary-Safe Truncation ──────────────────────────────

/** Exact UTF-8 byte length calculation (zero Buffer/encoding assumptions). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateUtf8Head(
  text: string,
  maxBytes: number,
  suffix = '\n…',
): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) {
    return { text, truncated: false, bytes: initialBytes };
  }
  const suffixBytes = utf8ByteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);

  let used = 0;
  let cut = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else {
      charBytes = 3;
    }
    if (used + charBytes > budget) break;
    used += charBytes;
    i += step;
    cut = i;
  }

  // Never split a `[REDACTED]` placeholder across truncation boundary.
  const markerStart = text.lastIndexOf(LOCAL_BROWSER_REDACTED_PLACEHOLDER, cut);
  if (
    markerStart !== -1
    && markerStart + LOCAL_BROWSER_REDACTED_PLACEHOLDER.length > cut
  ) {
    cut = markerStart;
  }

  const out = `${text.slice(0, cut).trimEnd()}${suffix}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

function clampInt(raw: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlChars(text: string, preserveNewlines = false): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (preserveNewlines && (code === 0x0a || code === 0x09)) {
      out += text[i];
    } else if (code === 0x0d) {
      // Normalize CR away
    } else if (code <= 0x1f || code === 0x7f) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

// ── Secret Redaction Engine ───────────────────────────────────────────────────

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_USERINFO_RE =
  /(\b(?:https?|postgres(?:ql)?|mysql|mariadb|redis(?:s)?|mongodb(?:\+srv)?|amqp(?:s)?|sftp|ftp|mssql|ldap(?:s)?):\/\/)([^\s:@/"'`<>]+:[^\s@/"'`<>]+)(@)/gi;

const AUTH_SCHEME_TOKEN_RE = /(\b(?:Bearer|Basic)[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;

const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

const ACF_TOKEN_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;

const SK_TOKEN_RE =
  /\b(?:sk|pk)(?:-[A-Za-z0-9_-]{8,}|_(?:live|test)_[A-Za-z0-9_-]{8,})\b/g;

const VENDOR_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,})\b/g;

const COOKIE_HEADER_RE =
  /(\b(?:set-cookie|cookie)\b\s*:\s*)(?!\[REDACTED\])([^\r\n]{3,512})/gi;

const DOCUMENT_COOKIE_ASSIGN_RE =
  /(\bdocument\.cookie\s*=\s*)(["'])((?:\\.|(?!\2)[^\n]){1,512})\2/gi;

const COOKIE_NAME_KV_RE =
  /(\b(?:sessionid|connect\.sid|JSESSIONID|PHPSESSID|csrftoken|_csrf|auth_session|next-auth\.session-token|__Secure-[A-Za-z0-9._-]+|__Host-[A-Za-z0-9._-]+)\b\s*=\s*)(?!\[REDACTED\])([^\s"',;}\]\n]{3,256})/gi;

const SECRET_KEY_NAMES =
  '(?:x[_-]?api[_-]?key|x[_-]?auth[_-]?token|x[_-]?csrf[_-]?token|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|pgpassword|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|mysql[_-]?pass(?:word)?|authorization|password|passwd|pwd|secret[_-]?key|secret|token)';

const QUOTED_KV_SECRET_RE = new RegExp(
  `(["']?\\b${SECRET_KEY_NAMES}\\b["']?\\s*(?:(?<![=!<>])=(?!=)|:)\\s*)(["'])((?:\\\\.|(?!\\2)[^\\n]){1,256})\\2`,
  'gi',
);

const UNQUOTED_KV_SECRET_RE = new RegExp(
  `(\\b${SECRET_KEY_NAMES}\\b\\s*)((?<![=!<>])=(?!=)|:)(\\s*)(?!\\[REDACTED\\]|(?:Bearer|Basic)\\s+\\[REDACTED\\])([^\\s"',;&)}\\]\\n]{3,256})`,
  'gi',
);

export interface BrowserRedactionResult {
  text: string;
  redactionCount: number;
}

/**
 * Redacts JWTs, API keys, Bearer/Basic auth, PEM private keys, cookies,
 * URL credentials, and key=value secrets locally without touching external services.
 */
export function redactBrowserText(raw: string): BrowserRedactionResult {
  if (typeof raw !== 'string' || !raw) {
    return { text: '', redactionCount: 0 };
  }
  let text = raw;
  let redactionCount = 0;

  const replaceCounted = (re: RegExp, replacer: (...args: string[]) => string): void => {
    text = text.replace(re, (...args: unknown[]) => {
      const strs = args.filter((item): item is string => typeof item === 'string');
      const full = strs[0] ?? '';
      const out = replacer(...strs);
      if (out !== full) redactionCount += 1;
      return out;
    });
  };

  replaceCounted(PEM_PRIVATE_KEY_RE, () => LOCAL_BROWSER_REDACTED_PLACEHOLDER);
  replaceCounted(URL_USERINFO_RE, (_m, scheme, _creds, at) => `${scheme}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}${at}`);
  replaceCounted(AUTH_SCHEME_TOKEN_RE, (_m, prefix, val) => (
    val === LOCAL_BROWSER_REDACTED_PLACEHOLDER ? `${prefix}${val}` : `${prefix}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}`
  ));
  replaceCounted(JWT_TOKEN_RE, () => LOCAL_BROWSER_REDACTED_PLACEHOLDER);
  replaceCounted(ACF_TOKEN_RE, () => LOCAL_BROWSER_REDACTED_PLACEHOLDER);
  replaceCounted(SK_TOKEN_RE, () => LOCAL_BROWSER_REDACTED_PLACEHOLDER);
  replaceCounted(VENDOR_TOKEN_RE, () => LOCAL_BROWSER_REDACTED_PLACEHOLDER);
  replaceCounted(COOKIE_HEADER_RE, (_m, prefix) => `${prefix}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}`);
  replaceCounted(DOCUMENT_COOKIE_ASSIGN_RE, (_m, prefix, quote, val) => (
    val === LOCAL_BROWSER_REDACTED_PLACEHOLDER
      ? `${prefix}${quote}${val}${quote}`
      : `${prefix}${quote}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}${quote}`
  ));
  replaceCounted(COOKIE_NAME_KV_RE, (_m, prefix) => `${prefix}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}`);
  replaceCounted(QUOTED_KV_SECRET_RE, (_m, prefix, quote, val) => (
    val === LOCAL_BROWSER_REDACTED_PLACEHOLDER
      ? `${prefix}${quote}${val}${quote}`
      : `${prefix}${quote}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}${quote}`
  ));
  replaceCounted(UNQUOTED_KV_SECRET_RE, (_m, key, op, ws, val) => (
    val === LOCAL_BROWSER_REDACTED_PLACEHOLDER
      ? `${key}${op}${ws}${val}`
      : `${key}${op}${ws}${LOCAL_BROWSER_REDACTED_PLACEHOLDER}`
  ));

  return { text, redactionCount };
}

/**
 * Redacts sensitive query parameter values and any embedded secrets from a URL string
 * before displaying or sending it to an Agent prompt.
 */
export function redactUrlForDisplay(rawUrl: string): BrowserRedactionResult {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { text: '', redactionCount: 0 };
  }
  let count = 0;
  let candidate = stripControlChars(rawUrl.trim(), false);
  try {
    const parsed = new URL(candidate);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      count += 1;
    }
    const entries = Array.from(parsed.searchParams.entries());
    let mutatedParams = false;
    for (const [k, v] of entries) {
      if (SENSITIVE_QUERY_PARAM_RE.test(k)) {
        if (v !== LOCAL_BROWSER_REDACTED_PLACEHOLDER) {
          count += 1;
          mutatedParams = true;
        }
      } else {
        const inner = redactBrowserText(v);
        if (inner.redactionCount > 0) {
          count += inner.redactionCount;
          mutatedParams = true;
        }
      }
    }
    if (mutatedParams) {
      const rebuilt = new URLSearchParams();
      for (const [k, v] of entries) {
        if (SENSITIVE_QUERY_PARAM_RE.test(k)) {
          rebuilt.append(k, LOCAL_BROWSER_REDACTED_PLACEHOLDER);
        } else {
          rebuilt.append(k, redactBrowserText(v).text);
        }
      }
      // Keep `[REDACTED]` human-readable rather than percent-encoded `%5BREDACTED%5D`.
      const serialized = rebuilt.toString().replace(/%5BREDACTED%5D/gi, LOCAL_BROWSER_REDACTED_PLACEHOLDER);
      candidate = `${parsed.origin}${parsed.pathname}${serialized ? `?${serialized}` : ''}${parsed.hash ? redactBrowserText(parsed.hash).text : ''}`;
    } else {
      candidate = parsed.toString();
    }
  } catch {
    // Fallback to text redaction for relative or non-standard URLs.
  }
  const pass = redactBrowserText(candidate);
  return { text: pass.text, redactionCount: count + pass.redactionCount };
}

// ── Strict Localhost-Only / Explicit-Allowlist URL Guard ──────────────────────

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Extracts embedded IPv4 octets from IPv4-mapped IPv6 hostnames returned by WHATWG URL:
 * e.g. `[::ffff:a9fe:a9fe]` -> `[169, 254, 169, 254]` or `[::ffff:169.254.169.254]`.
 */
function extractIpv4FromMappedIpv6(hostname: string): [number, number, number, number] | null {
  if (!hostname.startsWith('[') || !hostname.endsWith(']')) return null;
  const inner = hostname.slice(1, -1).toLowerCase();
  if (!inner.startsWith('::ffff:')) return null;
  const tail = inner.slice('::ffff:'.length);
  const direct = parseIpv4Octets(tail);
  if (direct) return direct;
  const hexParts = tail.split(':');
  if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
    const hi = parseInt(hexParts[0], 16);
    const lo = parseInt(hexParts[1], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  return null;
}

function isCloudMetadataOrLinkLocalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (CLOUD_METADATA_HOSTNAMES.has(lower)) return true;
  if (lower.endsWith('.metadata.google.internal') || lower.endsWith('.metadata.goog')) return true;
  // Block DNS rebinding convenience domains embedding 169.254.169.254.
  if (lower.includes('169.254.169.254')) return true;

  const ipv4 = parseIpv4Octets(lower) ?? extractIpv4FromMappedIpv6(lower);
  if (ipv4) {
    const [a, b] = ipv4;
    // 169.254.0.0/16 (AWS/GCP/Azure IMDS + link-local)
    if (a === 169 && b === 254) return true;
    // 0.0.0.0/8 (unspecified / bind-all; can reach loopback on Linux/macOS)
    if (a === 0) return true;
  }

  if (lower.startsWith('[') && lower.endsWith(']')) {
    const inner = lower.slice(1, -1);
    // Unspecified IPv6 `::`
    if (inner === '::' || inner === '0:0:0:0:0:0:0:0' || inner === '::0') return true;
    // AWS IPv6 IMDS `fd00:ec2::254`
    if (inner === 'fd00:ec2::254' || inner.startsWith('fd00:ec2:')) return true;
    // Link-local IPv6 `fe80::/10` (`fe80`..`febf`)
    const firstGroup = inner.split(':')[0] ?? '';
    if (/^fe[89ab][0-9a-f]$/.test(firstGroup)) return true;
  }

  return false;
}

function isRfc1918OrPrivateLanHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  const ipv4 = parseIpv4Octets(lower) ?? extractIpv4FromMappedIpv6(lower);
  if (ipv4) {
    const [a, b] = ipv4;
    // 10.0.0.0/8
    if (a === 10) return true;
    // 172.16.0.0/12
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16
    if (a === 192 && b === 168) return true;
    // 100.64.0.0/10 (CGNAT / Tailscale / internal mesh)
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (lower.startsWith('[') && lower.endsWith(']')) {
    const inner = lower.slice(1, -1);
    // IPv6 Unique Local Address `fc00::/7` (`fc00`..`fdff`)
    const firstGroup = inner.split(':')[0] ?? '';
    if (/^f[cd][0-9a-f]{2}$/.test(firstGroup)) return true;
  }
  return false;
}

function effectivePort(protocol: 'http:' | 'https:', port: string): string {
  if (port) return port;
  return protocol === 'https:' ? '443' : '80';
}

function hasBackslashBeforePath(raw: string): boolean {
  const schemeIdx = raw.indexOf('://');
  if (schemeIdx === -1) return raw.includes('\\');
  const afterScheme = raw.slice(schemeIdx + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  const authority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  return authority.includes('\\');
}

function hasRawAuthorityAtSign(raw: string): boolean {
  const schemeIdx = raw.indexOf('://');
  if (schemeIdx === -1) return false;
  const afterScheme = raw.slice(schemeIdx + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  const authority = pathStart === -1 ? afterScheme : afterScheme.slice(0, pathStart);
  return authority.includes('@');
}

/**
 * Parses and validates an explicit allowlist entry (`http://192.168.1.25:3000`,
 * `http://192.168.1.25:*`, `https://localhost:5173`, or `192.168.1.25:8080`).
 * Returns `null` for unsafe or malformed entries (wildcards in host, credentials,
 * non-HTTP(S) schemes, or cloud metadata / link-local targets).
 */
export function parseLocalBrowserAllowlistEntry(raw: string): LocalBrowserAllowlistRule | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || hasControlChars(trimmed) || /\s/.test(trimmed)) {
    return null;
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    // Disallow non-HTTP schemes like `file:/etc/passwd` or `javascript:alert(1)`.
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) return null;
    candidate = `http://${candidate}`;
  }

  if (hasBackslashBeforePath(candidate) || hasRawAuthorityAtSign(candidate)) {
    return null;
  }

  let wildcardPort = false;
  if (candidate.endsWith(':*')) {
    wildcardPort = true;
    candidate = candidate.slice(0, -2);
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.search || parsed.hash) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.includes('*') || hostname.endsWith('.')) return null;
  if (isCloudMetadataOrLinkLocalHost(hostname)) return null;

  const port = wildcardPort ? '*' : effectivePort(parsed.protocol, parsed.port);
  const canonical = `${parsed.protocol}//${hostname}:${port}`;
  return {
    protocol: parsed.protocol,
    hostname,
    port,
    canonical,
  };
}

export function normalizeLocalBrowserAllowlist(entries?: readonly string[]): LocalBrowserAllowlistRule[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const seen = new Set<string>();
  const out: LocalBrowserAllowlistRule[] = [];
  for (const item of entries) {
    if (out.length >= LOCAL_BROWSER_MAX_ALLOWLIST_ENTRIES) break;
    const rule = parseLocalBrowserAllowlistEntry(item);
    if (!rule || seen.has(rule.canonical)) continue;
    seen.add(rule.canonical);
    out.push(rule);
  }
  return out;
}

/**
 * Validates a target URL against the Strict Localhost-Only / Explicit-Allowlist Co-Browsing Guard.
 *
 * Default policy (empty allowlist):
 *  - Permits ONLY `http://localhost[:port]`, `http://127.0.0.1[:port]`, `http://[::1][:port]`.
 *  - Unconditionally blocks control chars, embedded credentials, non-HTTP schemes (`file:`,
 *    `javascript:`, `data:`, etc.), cloud metadata / link-local endpoints (`169.254.169.254`,
 *    `fe80::/10`, `0.0.0.0`, `metadata.google.internal`, IPv4-mapped forms), RFC1918 LAN,
 *    and external hosts.
 */
export function validateLocalBrowserUrl(
  rawUrl: unknown,
  allowlist?: readonly string[],
): LocalBrowserUrlValidation {
  if (typeof rawUrl !== 'string') {
    return { ok: false, errorCode: 'invalid_url', reason: 'URL must be a non-empty string' };
  }
  if (hasControlChars(rawUrl)) {
    return {
      ok: false,
      errorCode: 'control_chars_blocked',
      reason: 'URL contains forbidden ASCII control characters',
    };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > LOCAL_BROWSER_URL_MAX_LENGTH) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: 'URL is empty or exceeds maximum length (2048 chars)',
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: 'URL must not contain internal whitespace',
    };
  }
  if (hasBackslashBeforePath(trimmed)) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: 'URL authority must not contain backslashes',
    };
  }

  // Fast-reject scheme prefixes before WHATWG URL parsing for crisp error codes.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) {
    return {
      ok: false,
      errorCode: 'invalid_url',
      reason: 'URL must include an explicit http:// scheme',
    };
  }
  const rawScheme = `${schemeMatch[1].toLowerCase()}:`;
  if (rawScheme !== 'http:' && rawScheme !== 'https:') {
    return {
      ok: false,
      errorCode: 'scheme_blocked',
      reason: `Blocked forbidden URL scheme "${rawScheme}"`,
    };
  }

  if (hasRawAuthorityAtSign(trimmed)) {
    return {
      ok: false,
      errorCode: 'embedded_credentials_blocked',
      reason: 'Embedded credentials (user:pass@) are unconditionally blocked',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, errorCode: 'invalid_url', reason: 'Malformed URL syntax' };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: 'embedded_credentials_blocked',
      reason: 'Embedded credentials (user:pass@) are unconditionally blocked',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'scheme_blocked',
      reason: `Blocked forbidden URL scheme "${parsed.protocol}"`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.endsWith('.')) {
    return { ok: false, errorCode: 'invalid_url', reason: 'Invalid or ambiguous hostname' };
  }

  // Unconditional cloud metadata & link-local block (cannot be bypassed by allowlist).
  if (isCloudMetadataOrLinkLocalHost(hostname)) {
    return {
      ok: false,
      errorCode: 'cloud_metadata_blocked',
      reason: `Cloud metadata or link-local host "${hostname}" is unconditionally blocked`,
    };
  }

  const port = effectivePort(parsed.protocol, parsed.port);

  // Default localhost-only rule: strictly http:// on canonical localhost / 127.0.0.1 / [::1].
  if (parsed.protocol === 'http:' && DEFAULT_LOCALHOST_HOSTS.has(hostname)) {
    return {
      ok: true,
      normalizedUrl: parsed.toString(),
      origin: parsed.origin,
      protocol: 'http:',
      hostname,
      port,
      matchSource: 'default_localhost',
    };
  }

  // Explicit allowlist check (exact protocol + exact host + exact port or `:*`).
  const rules = normalizeLocalBrowserAllowlist(allowlist);
  const matched = rules.some(
    (rule) =>
      rule.protocol === parsed.protocol
      && rule.hostname === hostname
      && (rule.port === '*' || rule.port === port),
  );
  if (matched) {
    return {
      ok: true,
      normalizedUrl: parsed.toString(),
      origin: parsed.origin,
      protocol: parsed.protocol,
      hostname,
      port,
      matchSource: 'explicit_allowlist',
    };
  }

  if (parsed.protocol === 'https:' && DEFAULT_LOCALHOST_HOSTS.has(hostname)) {
    return {
      ok: false,
      errorCode: 'scheme_blocked',
      reason: `HTTPS on "${hostname}" requires an explicit allowlist entry (default permits http:// localhost only)`,
    };
  }

  if (isRfc1918OrPrivateLanHost(hostname)) {
    return {
      ok: false,
      errorCode: 'lan_host_not_allowlisted',
      reason: `Private LAN host "${hostname}" is blocked unless explicitly allowlisted`,
    };
  }

  return {
    ok: false,
    errorCode: 'host_not_allowed',
    reason: `External host "${hostname}" is blocked by localhost-only co-browsing guard`,
  };
}

// ── Bounded HTTP Body & Allowlisted Headers Reader ────────────────────────────

function getHeaderValue(
  headers: LocalBrowserFetchResponseLike['headers'],
  name: string,
): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (typeof (headers as LocalBrowserFetchHeadersLike).get === 'function') {
    const val = (headers as LocalBrowserFetchHeadersLike).get(target);
    return typeof val === 'string' ? val : null;
  }
  const rec = headers as Record<string, string>;
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return null;
}

function extractAllowlistedHeaders(
  headers: LocalBrowserFetchResponseLike['headers'],
): { headers: Record<string, string>; redactionCount: number } {
  const out: Record<string, string> = {};
  let redactionCount = 0;
  if (!headers) return { headers: out, redactionCount };

  const accept = (rawKey: string, rawVal: string): void => {
    const key = rawKey.trim().toLowerCase();
    if (!ALLOWED_HEADER_SET.has(key)) return;
    const cleaned = stripControlChars(rawVal, false).trim().slice(0, 512);
    const redacted = redactBrowserText(cleaned);
    redactionCount += redacted.redactionCount;
    out[key] = redacted.text;
  };

  const headersLike = headers as LocalBrowserFetchHeadersLike;
  if (typeof headersLike.forEach === 'function') {
    headersLike.forEach((value, key) => {
      accept(key, value);
    });
  } else if (typeof headersLike.get === 'function') {
    for (const key of LOCAL_BROWSER_ALLOWED_RESPONSE_HEADERS) {
      const value = headersLike.get(key);
      if (typeof value === 'string') accept(key, value);
    }
  } else {
    for (const [key, value] of Object.entries(headers as Record<string, string>)) {
      if (typeof value === 'string') accept(key, value);
    }
  }

  return { headers: out, redactionCount };
}

async function readBoundedResponseBytes(
  response: LocalBrowserFetchResponseLike,
  maxBytes: number,
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const decoder = new TextDecoder('utf-8', { fatal: false });

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = maxBytes - total;
        if (value.byteLength <= remaining) {
          chunks.push(value);
          total += value.byteLength;
        } else {
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            total += remaining;
          }
          truncated = true;
          if (typeof reader.cancel === 'function') {
            await Promise.resolve(reader.cancel('max_body_bytes_exceeded')).catch(() => {});
          }
          break;
        }
      }
    } finally {
      if (truncated && typeof reader.cancel === 'function') {
        await Promise.resolve(reader.cancel('max_body_bytes_exceeded')).catch(() => {});
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { text: decoder.decode(merged), bytes: total, truncated };
  }

  if (typeof response.arrayBuffer === 'function') {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return {
        text: decoder.decode(buf.subarray(0, maxBytes)),
        bytes: maxBytes,
        truncated: true,
      };
    }
    return { text: decoder.decode(buf), bytes: buf.byteLength, truncated: false };
  }

  if (typeof response.text === 'function') {
    const rawText = await response.text();
    const encoder = new TextEncoder();
    const bytes = encoder.encode(rawText);
    if (bytes.byteLength > maxBytes) {
      return {
        text: decoder.decode(bytes.subarray(0, maxBytes)),
        bytes: maxBytes,
        truncated: true,
      };
    }
    return { text: rawText, bytes: bytes.byteLength, truncated: false };
  }

  return { text: '', bytes: 0, truncated: false };
}

function isSupportedTextContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (!mime) return true; // Local dev servers sometimes omit Content-Type on minimal responses
  if (mime.startsWith('text/')) return true;
  if (
    mime === 'application/xhtml+xml'
    || mime === 'application/json'
    || mime === 'application/problem+json'
    || mime === 'application/xml'
    || mime === 'application/javascript'
  ) {
    return true;
  }
  return false;
}

// ── Pure-Node Safe Read-Only HTML/DOM & Error Extractor ───────────────────────

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
};

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,12});/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return '';
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0x20 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return '';
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

function parseTagAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(attrSource)) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(rawVal).trim();
  }
  return attrs;
}

function stripTagsToText(htmlFragment: string): string {
  const withoutTags = htmlFragment
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|main|aside|pre|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutTags)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripNonVisibleBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');
}

function sanitizeInline(raw: string, maxLen: number): BrowserRedactionResult {
  const cleaned = stripControlChars(raw, false).replace(/\s+/g, ' ').trim();
  const redacted = redactBrowserText(cleaned);
  return {
    text: redacted.text.slice(0, maxLen),
    redactionCount: redacted.redactionCount,
  };
}

interface ParsedDocumentSummary {
  title: string;
  metaDescription: string;
  headings: LocalBrowserHeading[];
  interactiveControls: LocalBrowserInteractiveControl[];
  domTextSummary: string;
  domTextTruncated: boolean;
  htmlMeta: LocalBrowserHtmlMeta;
  inferredConsoleEntries: LocalBrowserConsoleEntry[];
  redactionCount: number;
}

const RUNTIME_ERROR_LINE_RE =
  /\b(?:Uncaught\s+)?(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError|Unhandled Runtime Error|ChunkLoadError|Hydration failed|Internal Server Error)\b[^\n]{0,240}/i;

function extractDocumentSummary(
  bodyText: string,
  contentType: string,
  capturedAt: string,
): ParsedDocumentSummary {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const isJson = mime === 'application/json' || mime === 'application/problem+json';
  const isHtml =
    !isJson
    && (mime === '' || mime === 'text/html' || mime === 'application/xhtml+xml' || /<!doctype html|<html\b|<body\b|<head\b/i.test(bodyText));

  let redactionCount = 0;
  const inferredConsoleEntries: LocalBrowserConsoleEntry[] = [];

  if (isJson) {
    let pretty = bodyText;
    try {
      const parsed: unknown = JSON.parse(bodyText);
      pretty = JSON.stringify(parsed, null, 2);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const errTitle = typeof rec.error === 'string'
          ? rec.error
          : (typeof rec.name === 'string' ? rec.name : '');
        const errMsg = typeof rec.message === 'string'
          ? rec.message
          : (typeof rec.detail === 'string' ? rec.detail : '');
        const errStack = typeof rec.stack === 'string' ? rec.stack : undefined;
        if (errTitle || errMsg) {
          const combined = errTitle && errMsg && !errMsg.includes(errTitle)
            ? `${errTitle}: ${errMsg}`
            : (errMsg || errTitle);
          const redMsg = sanitizeInline(combined, 1024);
          redactionCount += redMsg.redactionCount;
          let safeStack: string | undefined;
          if (errStack) {
            const redStack = redactBrowserText(stripControlChars(errStack, true));
            redactionCount += redStack.redactionCount;
            safeStack = redStack.text.slice(0, 1024);
          }
          inferredConsoleEntries.push({
            level: 'error',
            message: redMsg.text,
            source: 'json-error-response',
            ...(safeStack ? { stack: safeStack } : {}),
            timestamp: capturedAt,
          });
        }
      }
    } catch {
      // Keep raw text if malformed JSON.
    }
    const redBody = redactBrowserText(stripControlChars(pretty, true));
    redactionCount += redBody.redactionCount;
    const bounded = truncateUtf8Head(redBody.text, LOCAL_BROWSER_DOM_TEXT_MAX_BYTES);
    return {
      title: '',
      metaDescription: '',
      headings: [],
      interactiveControls: [],
      domTextSummary: bounded.text,
      domTextTruncated: bounded.truncated,
      htmlMeta: { scriptCount: 0, stylesheetCount: 0, formCount: 0, linkCount: 0 },
      inferredConsoleEntries,
      redactionCount,
    };
  }

  if (!isHtml) {
    const redPlain = redactBrowserText(stripControlChars(bodyText, true));
    redactionCount += redPlain.redactionCount;
    const errMatch = RUNTIME_ERROR_LINE_RE.exec(redPlain.text);
    if (errMatch) {
      inferredConsoleEntries.push({
        level: 'error',
        message: errMatch[0].trim().slice(0, 512),
        source: 'plain-text-response',
        timestamp: capturedAt,
      });
    }
    const bounded = truncateUtf8Head(redPlain.text, LOCAL_BROWSER_DOM_TEXT_MAX_BYTES);
    return {
      title: '',
      metaDescription: '',
      headings: [],
      interactiveControls: [],
      domTextSummary: bounded.text,
      domTextTruncated: bounded.truncated,
      htmlMeta: { scriptCount: 0, stylesheetCount: 0, formCount: 0, linkCount: 0 },
      inferredConsoleEntries,
      redactionCount,
    };
  }

  // Count structural assets before stripping non-visible blocks.
  const scriptCount = (bodyText.match(/<script\b/gi) ?? []).length;
  const stylesheetCount = (bodyText.match(/<link\b[^>]*rel\s*=\s*["']?stylesheet["']?/gi) ?? []).length;
  const formCount = (bodyText.match(/<form\b/gi) ?? []).length;
  const linkCount = (bodyText.match(/<a\b/gi) ?? []).length;

  const htmlTagMatch = /<html\b([^>]*)>/i.exec(bodyText);
  const htmlAttrs = htmlTagMatch ? parseTagAttributes(htmlTagMatch[1]) : {};
  const lang = htmlAttrs.lang ? htmlAttrs.lang.slice(0, 32) : undefined;

  const charsetMatch = /<meta\b[^>]*charset\s*=\s*["']?([a-zA-Z0-9._-]{2,32})["']?/i.exec(bodyText);
  const charset = charsetMatch ? charsetMatch[1].toLowerCase() : undefined;

  // Title & meta description
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(bodyText);
  const titleRes = sanitizeInline(titleMatch ? stripTagsToText(titleMatch[1]) : '', 256);
  redactionCount += titleRes.redactionCount;

  let metaDescription = '';
  const metaRe = /<meta\b([^>]*)>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRe.exec(bodyText)) !== null) {
    const attrs = parseTagAttributes(metaMatch[1]);
    if (attrs.name?.toLowerCase() === 'description' && attrs.content) {
      const descRes = sanitizeInline(attrs.content, 400);
      redactionCount += descRes.redactionCount;
      metaDescription = descRes.text;
      break;
    }
  }

  const visibleHtml = stripNonVisibleBlocks(bodyText);

  // Headings H1-H6
  const headings: LocalBrowserHeading[] = [];
  const headingRe = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/gi;
  let headingMatch: RegExpExecArray | null;
  while ((headingMatch = headingRe.exec(visibleHtml)) !== null) {
    if (headings.length >= LOCAL_BROWSER_MAX_HEADINGS) break;
    const level = Number(headingMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    const attrs = parseTagAttributes(headingMatch[2]);
    const textRes = sanitizeInline(stripTagsToText(headingMatch[3]), 200);
    redactionCount += textRes.redactionCount;
    if (!textRes.text) continue;
    headings.push({
      level,
      text: textRes.text,
      ...(attrs.id ? { id: attrs.id.slice(0, 80) } : {}),
    });
  }

  // Interactive controls inventory (read-only; NEVER reads password/secret input values).
  // Match `<form ...>` opening tag only so children (`<input>`, `<button>`, `<a>`, `<select>`, `<textarea>`)
  // nested inside the form are still extracted in document order.
  const interactiveControls: LocalBrowserInteractiveControl[] = [];
  const controlRe =
    /<(a|button|select|textarea)\b([^>]*)>([\s\S]*?)<\/\1>|<(input|form)\b([^>]*)\/?>/gi;
  let ctrlMatch: RegExpExecArray | null;
  while ((ctrlMatch = controlRe.exec(visibleHtml)) !== null) {
    if (interactiveControls.length >= LOCAL_BROWSER_MAX_CONTROLS) break;
    const isVoidOrForm = Boolean(ctrlMatch[4]);
    const tag = (isVoidOrForm ? ctrlMatch[4].toLowerCase() : ctrlMatch[1].toLowerCase()) as LocalBrowserControlTag;
    const rawAttrs = isVoidOrForm ? (ctrlMatch[5] ?? '') : (ctrlMatch[2] ?? '');
    const innerHtml = isVoidOrForm ? '' : (ctrlMatch[3] ?? '');
    const attrs = parseTagAttributes(rawAttrs);

    const inputType = attrs.type ? attrs.type.toLowerCase().slice(0, 32) : undefined;
    // Skip hidden inputs so CSRF/nonce hidden field names don't clutter or risk leaks.
    if (tag === 'input' && inputType === 'hidden') continue;

    const innerText = innerHtml ? stripTagsToText(innerHtml) : '';
    const rawLabel = attrs['aria-label']
      || attrs.title
      || (tag === 'input' || tag === 'textarea' ? attrs.placeholder : '')
      || innerText
      || attrs.name
      || attrs.id
      || '';
    const labelRes = sanitizeInline(rawLabel, 140);
    redactionCount += labelRes.redactionCount;

    let safeHref: string | undefined;
    if (tag === 'a' && attrs.href) {
      const trimmedHref = attrs.href.trim();
      if (/^(?:javascript|vbscript|data):/i.test(trimmedHref)) {
        safeHref = '[blocked-scheme]';
      } else {
        const hrefRes = redactUrlForDisplay(trimmedHref);
        redactionCount += hrefRes.redactionCount;
        safeHref = hrefRes.text.slice(0, 240);
      }
    }

    const disabled = Object.prototype.hasOwnProperty.call(attrs, 'disabled')
      || attrs['aria-disabled'] === 'true';

    interactiveControls.push({
      tag,
      ...(inputType ? { type: inputType } : {}),
      ...(attrs.role ? { role: attrs.role.slice(0, 40) } : {}),
      label: labelRes.text || `<${tag}>`,
      ...(attrs.name ? { name: sanitizeInline(attrs.name, 80).text } : {}),
      ...(attrs.id ? { id: attrs.id.slice(0, 80) } : {}),
      ...(safeHref ? { href: safeHref } : {}),
      disabled,
    });
  }

  // Visible DOM text summary (prefer <body> if present)
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(visibleHtml);
  const rawDomText = stripTagsToText(bodyMatch ? bodyMatch[1] : visibleHtml);
  const redDom = redactBrowserText(stripControlChars(rawDomText, true));
  redactionCount += redDom.redactionCount;
  const boundedDom = truncateUtf8Head(redDom.text, LOCAL_BROWSER_DOM_TEXT_MAX_BYTES);

  // Detect dev-server error overlays / SSR stack traces in captured HTML
  const preRe = /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi;
  let preMatch: RegExpExecArray | null;
  while ((preMatch = preRe.exec(visibleHtml)) !== null) {
    if (inferredConsoleEntries.length >= 5) break;
    const preText = stripTagsToText(preMatch[1]);
    const errMatch = RUNTIME_ERROR_LINE_RE.exec(preText);
    if (errMatch) {
      const redErr = redactBrowserText(errMatch[0].trim());
      const redStack = redactBrowserText(preText.slice(0, 1200));
      redactionCount += redErr.redactionCount + redStack.redactionCount;
      inferredConsoleEntries.push({
        level: 'error',
        message: redErr.text.slice(0, 512),
        source: 'page-error-overlay',
        stack: redStack.text,
        timestamp: capturedAt,
      });
    }
  }

  if (inferredConsoleEntries.length === 0) {
    const titleErr = RUNTIME_ERROR_LINE_RE.exec(titleRes.text)
      ?? RUNTIME_ERROR_LINE_RE.exec(boundedDom.text);
    if (titleErr) {
      inferredConsoleEntries.push({
        level: 'error',
        message: titleErr[0].trim().slice(0, 512),
        source: 'page-body',
        timestamp: capturedAt,
      });
    }
  }

  return {
    title: titleRes.text,
    metaDescription,
    headings,
    interactiveControls,
    domTextSummary: boundedDom.text,
    domTextTruncated: boundedDom.truncated,
    htmlMeta: {
      ...(lang ? { lang } : {}),
      ...(charset ? { charset } : {}),
      scriptCount,
      stylesheetCount,
      formCount,
      linkCount,
    },
    inferredConsoleEntries,
    redactionCount,
  };
}

// ── Console & Network Entry Normalization / Sanitization ──────────────────────

function normalizeTimestamp(raw: string | number | undefined, fallbackIso: string): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw).toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const d = Date.parse(raw);
    if (!Number.isNaN(d)) return new Date(d).toISOString();
  }
  return fallbackIso;
}

function normalizeConsoleLevel(raw: string | undefined): LocalBrowserConsoleLevel {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'error' || lower === 'fatal' || lower === 'exception' || lower === 'assert') {
    return 'error';
  }
  if (lower === 'warn' || lower === 'warning') return 'warn';
  return 'info';
}

export function sanitizeConsoleEntries(
  entries: readonly RawConsoleEntryInput[] | undefined,
  fallbackIso: string,
): { entries: LocalBrowserConsoleEntry[]; redactionCount: number } {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { entries: [], redactionCount: 0 };
  }
  const out: LocalBrowserConsoleEntry[] = [];
  let redactionCount = 0;
  for (const item of entries.slice(-LOCAL_BROWSER_MAX_CONSOLE_ENTRIES)) {
    if (!item || typeof item.message !== 'string' || !item.message.trim()) continue;
    const msgRes = redactBrowserText(stripControlChars(item.message, true).trim());
    redactionCount += msgRes.redactionCount;

    let safeSource: string | undefined;
    if (typeof item.source === 'string' && item.source.trim()) {
      const srcRes = redactUrlForDisplay(item.source.trim());
      redactionCount += srcRes.redactionCount;
      safeSource = srcRes.text.slice(0, 240);
    }

    let safeStack: string | undefined;
    if (typeof item.stack === 'string' && item.stack.trim()) {
      const stackRes = redactBrowserText(stripControlChars(item.stack, true).trim());
      redactionCount += stackRes.redactionCount;
      safeStack = stackRes.text.slice(0, 1200);
    }

    out.push({
      level: normalizeConsoleLevel(item.level),
      message: msgRes.text.slice(0, 1024),
      ...(safeSource ? { source: safeSource } : {}),
      ...(typeof item.line === 'number' && Number.isFinite(item.line) && item.line >= 0
        ? { line: Math.trunc(item.line) }
        : {}),
      ...(typeof item.column === 'number' && Number.isFinite(item.column) && item.column >= 0
        ? { column: Math.trunc(item.column) }
        : {}),
      ...(safeStack ? { stack: safeStack } : {}),
      timestamp: normalizeTimestamp(item.timestamp, fallbackIso),
    });
  }
  return { entries: out, redactionCount };
}

export function sanitizeNetworkErrorEntries(
  entries: readonly RawNetworkErrorInput[] | undefined,
  fallbackIso: string,
): { entries: LocalBrowserNetworkErrorEntry[]; redactionCount: number } {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { entries: [], redactionCount: 0 };
  }
  const out: LocalBrowserNetworkErrorEntry[] = [];
  let redactionCount = 0;
  for (const item of entries.slice(-LOCAL_BROWSER_MAX_NETWORK_ERRORS)) {
    if (!item || typeof item.url !== 'string' || !item.url.trim()) continue;
    const urlRes = redactUrlForDisplay(item.url.trim());
    redactionCount += urlRes.redactionCount;

    const method = typeof item.method === 'string' && /^[A-Za-z]{2,12}$/.test(item.method.trim())
      ? item.method.trim().toUpperCase()
      : 'GET';
    const status = typeof item.status === 'number' && Number.isFinite(item.status) && item.status >= 0
      ? Math.trunc(item.status)
      : null;

    let safeStatusText: string | undefined;
    if (typeof item.statusText === 'string' && item.statusText.trim()) {
      const stRes = sanitizeInline(item.statusText, 120);
      redactionCount += stRes.redactionCount;
      safeStatusText = stRes.text;
    }

    let safeErrorText: string | undefined;
    if (typeof item.errorText === 'string' && item.errorText.trim()) {
      const errRes = sanitizeInline(item.errorText, 512);
      redactionCount += errRes.redactionCount;
      safeErrorText = errRes.text;
    }

    out.push({
      url: urlRes.text.slice(0, 512),
      method,
      status,
      ...(safeStatusText ? { statusText: safeStatusText } : {}),
      ...(safeErrorText ? { errorText: safeErrorText } : {}),
      ...(typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0
        ? { durationMs: Math.trunc(item.durationMs) }
        : {}),
      timestamp: normalizeTimestamp(item.timestamp, fallbackIso),
    });
  }
  return { entries: out, redactionCount };
}

// ── Snapshot Capture Entrypoint ───────────────────────────────────────────────

let snapshotSeq = 0;

function defaultFetchAdapter(): LocalBrowserFetchFn {
  if (typeof fetch !== 'function') {
    throw new Error('Global fetch API is unavailable in this Node runtime');
  }
  return async (url, init) => {
    const res = await fetch(url, {
      method: init.method,
      redirect: init.redirect,
      signal: init.signal,
      headers: init.headers,
    });
    return res as unknown as LocalBrowserFetchResponseLike;
  };
}

/**
 * Performs a bounded, read-only local HTTP GET capture guarded by the Strict Localhost-Only /
 * Explicit-Allowlist policy, extracts redacted DOM/headings/controls/headers/errors,
 * and returns a serializable `LocalBrowserSnapshot`.
 */
export async function captureLocalBrowserSnapshot(
  options: CaptureLocalBrowserSnapshotOptions,
): Promise<LocalBrowserCaptureResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const initialValidation = validateLocalBrowserUrl(options.url, options.allowlist);
  if (!initialValidation.ok) {
    return {
      ok: false,
      errorCode: initialValidation.errorCode,
      error: initialValidation.reason,
      blockedUrl: redactUrlForDisplay(String(options.url ?? '')).text.slice(0, 256),
    };
  }

  const timeoutMs = clampInt(
    options.timeoutMs,
    LOCAL_BROWSER_MIN_TIMEOUT_MS,
    LOCAL_BROWSER_MAX_TIMEOUT_MS,
    LOCAL_BROWSER_DEFAULT_TIMEOUT_MS,
  );
  const maxBodyBytes = clampInt(
    options.maxBodyBytes,
    1024,
    LOCAL_BROWSER_MAX_BODY_BYTES,
    LOCAL_BROWSER_MAX_BODY_BYTES,
  );

  let fetchFn: LocalBrowserFetchFn;
  try {
    fetchFn = options.fetchFn ?? defaultFetchAdapter();
  } catch (err: unknown) {
    return {
      ok: false,
      errorCode: 'fetch_failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = (): void => {
    controller.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      return { ok: false, errorCode: 'fetch_timeout', error: 'Capture aborted before start' };
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let currentValidation = initialValidation;
  let redirectsFollowed = 0;
  let response: LocalBrowserFetchResponseLike | null = null;

  try {
    while (true) {
      response = await fetchFn(currentValidation.normalizedUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
          'User-Agent': 'AutoCodeFlow-LocalBrowserInspector/1.0 (read-only)',
        },
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = getHeaderValue(response.headers, 'location');
        if (location) {
          if (redirectsFollowed >= LOCAL_BROWSER_MAX_REDIRECTS) {
            return {
              ok: false,
              errorCode: 'too_many_redirects',
              error: `Exceeded maximum redirect hops (${LOCAL_BROWSER_MAX_REDIRECTS})`,
            };
          }
          let resolvedTarget: string;
          try {
            resolvedTarget = new URL(location.trim(), currentValidation.normalizedUrl).toString();
          } catch {
            return {
              ok: false,
              errorCode: 'redirect_blocked',
              error: 'Redirect target URL is malformed',
            };
          }
          const nextValidation = validateLocalBrowserUrl(resolvedTarget, options.allowlist);
          if (!nextValidation.ok) {
            return {
              ok: false,
              errorCode: 'redirect_blocked',
              error: `Blocked redirect to disallowed target (${nextValidation.errorCode}): ${nextValidation.reason}`,
              blockedUrl: redactUrlForDisplay(resolvedTarget).text.slice(0, 256),
            };
          }
          currentValidation = nextValidation;
          redirectsFollowed += 1;
          continue;
        }
      }
      break;
    }

    if (!response) {
      return { ok: false, errorCode: 'fetch_failed', error: 'Empty fetch response' };
    }

    const contentTypeRaw = getHeaderValue(response.headers, 'content-type') ?? '';
    if (!isSupportedTextContentType(contentTypeRaw)) {
      return {
        ok: false,
        errorCode: 'unsupported_content_type',
        error: `Read-only snapshot only inspects HTML/JSON/text responses (got "${contentTypeRaw.slice(0, 80)}")`,
      };
    }

    const { text: bodyText, bytes: bodyBytes, truncated: bodyTruncated } =
      await readBoundedResponseBytes(response, maxBodyBytes);

    const capturedAtMs = now();
    const capturedAtIso = new Date(capturedAtMs).toISOString();
    const durationMs = Math.max(0, capturedAtMs - startedAt);

    const headerRes = extractAllowlistedHeaders(response.headers);
    const doc = extractDocumentSummary(bodyText, contentTypeRaw, capturedAtIso);
    const callerConsole = sanitizeConsoleEntries(options.consoleEntries, capturedAtIso);
    const callerNetwork = sanitizeNetworkErrorEntries(options.networkErrors, capturedAtIso);

    const safeInitialUrl = redactUrlForDisplay(initialValidation.normalizedUrl);
    const safeFinalUrl = redactUrlForDisplay(currentValidation.normalizedUrl);
    const safeStatusText = sanitizeInline(response.statusText ?? '', 80);

    const mergedNetworkErrors: LocalBrowserNetworkErrorEntry[] = [...callerNetwork.entries];
    if (response.status >= 400) {
      mergedNetworkErrors.unshift({
        url: safeFinalUrl.text,
        method: 'GET',
        status: response.status,
        ...(safeStatusText.text ? { statusText: safeStatusText.text } : {}),
        errorText: `HTTP ${response.status}${safeStatusText.text ? ` ${safeStatusText.text}` : ''}`,
        durationMs,
        timestamp: capturedAtIso,
      });
    }

    const mergedConsoleEntries: LocalBrowserConsoleEntry[] = [
      ...callerConsole.entries,
      ...doc.inferredConsoleEntries,
    ].slice(0, LOCAL_BROWSER_MAX_CONSOLE_ENTRIES);

    const totalRedactions =
      headerRes.redactionCount
      + doc.redactionCount
      + callerConsole.redactionCount
      + callerNetwork.redactionCount
      + safeInitialUrl.redactionCount
      + safeFinalUrl.redactionCount
      + safeStatusText.redactionCount;

    snapshotSeq += 1;
    const snapshot: LocalBrowserSnapshot = {
      id: `snap-${capturedAtMs}-${snapshotSeq}`,
      url: safeInitialUrl.text,
      finalUrl: safeFinalUrl.text,
      origin: currentValidation.origin,
      matchSource: currentValidation.matchSource,
      capturedAt: capturedAtIso,
      durationMs,
      httpStatus: response.status,
      httpStatusText: safeStatusText.text,
      contentType: headerRes.headers['content-type'] ?? contentTypeRaw.slice(0, 120),
      bodyBytes,
      bodyTruncated,
      redirectsFollowed,
      responseHeaders: headerRes.headers,
      title: doc.title,
      metaDescription: doc.metaDescription,
      headings: doc.headings,
      interactiveControls: doc.interactiveControls,
      domTextSummary: doc.domTextSummary,
      domTextTruncated: doc.domTextTruncated,
      htmlMeta: doc.htmlMeta,
      consoleEntries: mergedConsoleEntries,
      networkErrors: mergedNetworkErrors.slice(0, LOCAL_BROWSER_MAX_NETWORK_ERRORS),
      redactionCount: totalRedactions,
    };

    return { ok: true, snapshot };
  } catch (err: unknown) {
    if (timedOut || controller.signal.aborted) {
      return {
        ok: false,
        errorCode: 'fetch_timeout',
        error: timedOut
          ? `Local page snapshot timed out after ${timeoutMs}ms`
          : 'Local page snapshot was aborted',
      };
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeErr = sanitizeInline(rawMsg, 240).text || 'Local fetch failed';
    return {
      ok: false,
      errorCode: 'fetch_failed',
      error: safeErr,
    };
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ── Agent Diagnostic Prompt Formatter (<= 4096 UTF-8 Bytes) ───────────────────

/**
 * Builds a structured, locally redacted diagnostic payload from a `LocalBrowserSnapshot`,
 * strictly bounded `<= 4096` UTF-8 bytes and ready for `requestWorkbenchPrefill`.
 */
export function buildBrowserDiagnosticAgentPayload(
  snapshot: LocalBrowserSnapshot,
  localeOrOptions: LocalBrowserLocale | FormatBrowserPromptOptions = 'zh',
): BrowserDiagnosticAgentPayload {
  const opts: FormatBrowserPromptOptions =
    typeof localeOrOptions === 'string' ? { locale: localeOrOptions } : (localeOrOptions ?? {});
  const locale: LocalBrowserLocale = opts.locale === 'en' ? 'en' : 'zh';
  const maxBytes = clampInt(opts.maxBytes, 256, LOCAL_BROWSER_PROMPT_MAX_BYTES, LOCAL_BROWSER_PROMPT_MAX_BYTES);
  const includeDomSummary = opts.includeDomSummary !== false;

  // Defense-in-depth re-redaction even if caller passes a synthetic snapshot.
  const urlRes = redactUrlForDisplay(snapshot.finalUrl || snapshot.url || '');
  const titleRes = sanitizeInline(snapshot.title || '', 160);
  let redactionCount = Math.max(
    typeof snapshot.redactionCount === 'number' && Number.isFinite(snapshot.redactionCount)
      ? Math.trunc(snapshot.redactionCount)
      : 0,
    0,
  );
  let extraRedactions = urlRes.redactionCount + titleRes.redactionCount;

  const consoleEntries = Array.isArray(snapshot.consoleEntries) ? snapshot.consoleEntries : [];
  const networkErrors = Array.isArray(snapshot.networkErrors) ? snapshot.networkErrors : [];

  const consoleErrors = consoleEntries.filter((e) => e.level === 'error');
  const consoleWarns = consoleEntries.filter((e) => e.level === 'warn');
  const errorCount = consoleErrors.length + networkErrors.length;
  const warningCount = consoleWarns.length;

  const safeNetworkLines: string[] = [];
  for (const item of networkErrors.slice(0, 10)) {
    const u = redactUrlForDisplay(item.url || '');
    const detail = sanitizeInline(item.errorText || item.statusText || '', 180);
    extraRedactions += u.redactionCount + detail.redactionCount;
    const statusLabel = item.status !== null && item.status !== undefined ? `HTTP ${item.status}` : 'NET_ERR';
    safeNetworkLines.push(
      `- [${item.method || 'GET'} ${statusLabel}] ${u.text}${detail.text ? ` — ${detail.text}` : ''}`,
    );
  }

  const safeConsoleLines: string[] = [];
  const prioritizedConsole = [...consoleErrors, ...consoleWarns].slice(0, 12);
  for (const item of prioritizedConsole) {
    const msg = sanitizeInline(item.message || '', 260);
    const src = item.source ? redactUrlForDisplay(item.source) : { text: '', redactionCount: 0 };
    extraRedactions += msg.redactionCount + src.redactionCount;
    const loc = src.text
      ? ` (${src.text}${item.line !== undefined ? `:${item.line}` : ''})`
      : '';
    safeConsoleLines.push(`- [${item.level.toUpperCase()}] ${msg.text}${loc}`);
  }

  const domRed = redactBrowserText(stripControlChars(snapshot.domTextSummary || '', true).trim());
  extraRedactions += domRed.redactionCount;
  redactionCount = Math.max(redactionCount, extraRedactions);

  const statusTag = `HTTP ${snapshot.httpStatus}${snapshot.httpStatusText ? ` ${snapshot.httpStatusText}` : ''}`;
  const chipLabel = errorCount > 0
    ? `${statusTag} · ${errorCount} err${warningCount > 0 ? ` · ${warningCount} warn` : ''}`
    : `${statusTag} · snapshot`;

  const redactionNote = redactionCount > 0
    ? (locale === 'en'
      ? ` (${redactionCount} sensitive ${redactionCount === 1 ? 'item' : 'items'} locally redacted)`
      : `（已本地脱敏 ${redactionCount} 处敏感信息）`)
    : '';

  const intro = locale === 'en'
    ? (errorCount > 0
      ? `Please diagnose local page errors from read-only co-browsing snapshot${redactionNote}:`
      : `Please inspect this local page snapshot context${redactionNote}:`)
    : (errorCount > 0
      ? `请帮我排查本地协同浏览快照中捕获的页面错误${redactionNote}：`
      : `请帮我分析该本地页面只读快照上下文${redactionNote}：`);

  const metaLines: string[] = [
    locale === 'en' ? `- URL: ${urlRes.text}` : `- 页面地址：${urlRes.text}`,
    locale === 'en'
      ? `- Status: ${statusTag}${titleRes.text ? ` · Title: ${titleRes.text}` : ''}`
      : `- 状态：${statusTag}${titleRes.text ? ` · 标题：${titleRes.text}` : ''}`,
    locale === 'en'
      ? `- Captured Diagnostics: ${networkErrors.length} network error(s), ${consoleErrors.length} console error(s), ${consoleWarns.length} warning(s)`
      : `- 捕获诊断：网络错误 ${networkErrors.length} 条、控制台错误 ${consoleErrors.length} 条、警告 ${consoleWarns.length} 条`,
  ];

  const sections: string[] = [intro, metaLines.join('\n')];

  if (safeNetworkLines.length > 0) {
    sections.push(
      `${locale === 'en' ? '### Network Errors' : '### 网络请求异常'}\n${safeNetworkLines.join('\n')}`,
    );
  }
  if (safeConsoleLines.length > 0) {
    sections.push(
      `${locale === 'en' ? '### Console Errors & Warnings' : '### 控制台错误与警告'}\n${safeConsoleLines.join('\n')}`,
    );
  }

  let promptText = sections.join('\n\n');
  let truncated = false;

  if (includeDomSummary && domRed.text) {
    const domHeader = locale === 'en' ? '\n\n### Visible DOM Summary\n```text\n' : '\n\n### 可见 DOM 文本摘要\n```text\n';
    const domFooter = '\n```';
    const currentBytes = utf8ByteLength(promptText);
    const wrapperBytes = utf8ByteLength(domHeader) + utf8ByteLength(domFooter);
    const remaining = maxBytes - currentBytes - wrapperBytes;
    if (remaining >= 64) {
      const boundedDom = truncateUtf8Head(domRed.text, remaining);
      promptText = `${promptText}${domHeader}${boundedDom.text}${domFooter}`;
      truncated = truncated || boundedDom.truncated;
    } else {
      truncated = true;
    }
  }

  if (utf8ByteLength(promptText) > maxBytes) {
    const capped = truncateUtf8Head(promptText, maxBytes);
    promptText = capped.text;
    truncated = true;
  }

  return {
    kind: 'local-browser-errors',
    url: urlRes.text,
    httpStatus: snapshot.httpStatus,
    errorCount,
    warningCount,
    chipLabel,
    promptText,
    bytes: utf8ByteLength(promptText),
    truncated,
    redactionCount,
  };
}

/**
 * Formats a `LocalBrowserSnapshot` into a locally redacted Markdown prompt
 * strictly bounded `<= 4096` UTF-8 bytes for direct insertion into `requestWorkbenchPrefill`.
 */
export function formatBrowserErrorsForAgentPrompt(
  snapshot: LocalBrowserSnapshot,
  locale: LocalBrowserLocale | FormatBrowserPromptOptions = 'zh',
): string {
  return buildBrowserDiagnosticAgentPayload(snapshot, locale).promptText;
}

// ── Stateful Bounded Bridge Instance (Main Process Registry) ──────────────────

/**
 * Creates a stateful, memory-bounded Local Co-Browsing Inspector bridge suitable for
 * Electron main-process IPC registration (`localAgent:captureBrowserSnapshot`, etc.).
 */
export function createLocalBrowserBridge(
  options: LocalBrowserBridgeOptions = {},
): LocalBrowserBridge {
  const maxHistory = clampInt(options.maxHistory, 1, LOCAL_BROWSER_MAX_HISTORY, LOCAL_BROWSER_MAX_HISTORY);
  const now = options.now ?? Date.now;
  let allowlistRules = normalizeLocalBrowserAllowlist(options.allowlist);
  const history: LocalBrowserSnapshot[] = [];
  const consoleByOrigin = new Map<string, LocalBrowserConsoleEntry[]>();
  const networkByOrigin = new Map<string, LocalBrowserNetworkErrorEntry[]>();

  const resolveOriginKey = (originOrUrl: string): string | null => {
    const validation = validateLocalBrowserUrl(
      originOrUrl,
      allowlistRules.map((r) => r.canonical),
    );
    return validation.ok ? validation.origin : null;
  };

  return {
    validateUrl(url, extraAllowlist) {
      const merged = [
        ...allowlistRules.map((r) => r.canonical),
        ...(Array.isArray(extraAllowlist) ? extraAllowlist : []),
      ];
      return validateLocalBrowserUrl(url, merged);
    },

    getAllowlist() {
      return allowlistRules.map((r) => r.canonical);
    },

    setAllowlist(entries) {
      allowlistRules = normalizeLocalBrowserAllowlist(entries);
      return allowlistRules.map((r) => r.canonical);
    },

    recordConsoleEntry(originOrUrl, entry) {
      const origin = resolveOriginKey(originOrUrl);
      if (!origin) return false;
      const sanitized = sanitizeConsoleEntries([entry], new Date(now()).toISOString());
      if (sanitized.entries.length === 0) return false;
      const list = consoleByOrigin.get(origin) ?? [];
      list.push(sanitized.entries[0]);
      if (list.length > LOCAL_BROWSER_MAX_CONSOLE_ENTRIES) {
        list.splice(0, list.length - LOCAL_BROWSER_MAX_CONSOLE_ENTRIES);
      }
      consoleByOrigin.set(origin, list);
      return true;
    },

    recordNetworkError(originOrUrl, entry) {
      const origin = resolveOriginKey(originOrUrl);
      if (!origin) return false;
      const sanitized = sanitizeNetworkErrorEntries([entry], new Date(now()).toISOString());
      if (sanitized.entries.length === 0) return false;
      const list = networkByOrigin.get(origin) ?? [];
      list.push(sanitized.entries[0]);
      if (list.length > LOCAL_BROWSER_MAX_NETWORK_ERRORS) {
        list.splice(0, list.length - LOCAL_BROWSER_MAX_NETWORK_ERRORS);
      }
      networkByOrigin.set(origin, list);
      return true;
    },

    clearEventsForOrigin(originOrUrl) {
      const origin = resolveOriginKey(originOrUrl);
      if (!origin) return;
      consoleByOrigin.delete(origin);
      networkByOrigin.delete(origin);
    },

    async captureSnapshot(input) {
      const mergedAllowlist = [
        ...allowlistRules.map((r) => r.canonical),
        ...(Array.isArray(input.allowlist) ? input.allowlist : []),
      ];
      const preCheck = validateLocalBrowserUrl(input.url, mergedAllowlist);
      const recordedConsole = preCheck.ok ? (consoleByOrigin.get(preCheck.origin) ?? []) : [];
      const recordedNetwork = preCheck.ok ? (networkByOrigin.get(preCheck.origin) ?? []) : [];

      const result = await captureLocalBrowserSnapshot({
        ...input,
        allowlist: mergedAllowlist,
        fetchFn: options.fetchFn,
        now,
        consoleEntries: [...recordedConsole, ...(input.consoleEntries ?? [])],
        networkErrors: [...recordedNetwork, ...(input.networkErrors ?? [])],
      });

      if (result.ok) {
        history.push(result.snapshot);
        if (history.length > maxHistory) {
          history.splice(0, history.length - maxHistory);
        }
      }
      return result;
    },

    getHistory() {
      return [...history];
    },

    getLatestSnapshot() {
      return history.length > 0 ? history[history.length - 1] : null;
    },

    clearHistory() {
      history.length = 0;
    },
  };
}
