import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { normalizeIpForClassification } from "../../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * Counts-only statistics returned by `DiagnosticAliasRedactor.getRedactionStats()`.
 * Never exposes raw values or alias-to-raw mapping tables.
 */
export interface DiagnosticRedactionStats {
  secretsAliased: number;
  ipsAliased: number;
  hostsAliased: number;
  emailsAliased: number;
}

export interface RedactValueOptions {
  /** Optional parent property key name to enable key-aware secret/host aliasing. */
  keyName?: string;
}

type AliasCategory = "SECRET" | "IP" | "HOST" | "EMAIL";

const MAX_TRAVERSAL_DEPTH = 32;
const MIN_REGISTERED_SECRET_LEN = 4;

/** Matches an already-assigned alias token so redaction is strictly idempotent. */
const ALIAS_TOKEN_ONLY_RE = /^\[(?:SECRET|IP|HOST|EMAIL)_\d{2,}\]$/;
const ALIAS_OR_REDACTED_RE =
  /^\[(?:SECRET|IP|HOST|EMAIL)_\d{2,}\]|\[REDACTED(?:_[A-Z0-9]+)?\]$/;

/**
 * 候选 PEM 护甲块（是否私钥、是否闭合一律交由共享实现 `sanitizeSecrets` 裁决），
 * 本文件不保留第二份规则字面量。
 */
const PEM_BLOCK_CANDIDATE_RE =
  /-----BEGIN [^-]*-----[\s\S]*?(?:-----END [^-]*-----|$)/g;

/** Connection URL userinfo: `scheme://[user]:password@host` or `scheme://user@host`. */
const URL_USERINFO_PASS_RE =
  /(\b[a-z][a-z0-9+.-]*:\/\/)([^:/@\s]*):([^@\s/]+)(@)/gi;
const URL_USERINFO_USER_ONLY_RE = /(\b[a-z][a-z0-9+.-]*:\/\/)([^:/@\s]+)(@)/gi;

/** Bearer and Basic auth tokens. */
const BEARER_TOKEN_RE = /(\bBearer\s+)([A-Za-z0-9\-._~+/]+=*)/gi;
const BASIC_AUTH_TOKEN_RE =
  /(\bAuthorization["']?\s*[:=]\s*["']?Basic\s+)([A-Za-z0-9+/]{6,}={0,2})/gi;

/** ALL-CAPS environment variable assignments carrying secret-like names. */
const ENV_SECRET_ASSIGN_RE =
  /\b([A-Z][A-Z0-9_]{1,}(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|PASSPHRASE|AUTH_KEY)[A-Z0-9_]*\s*=\s*)([^\s\n,;]+)/g;

/** Case-insensitive key=value / JSON secret assignments. */
const SECRET_ASSIGN_RE =
  /\b(token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|refresh[_-]?token|credential|passphrase|authorization|auth)s?\b(["']?)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;\n\]}]+)/gi;

/** Bare JWT (three base64url segments starting with `ey`). */
const JWT_RE =
  /(?<![A-Za-z0-9_-])ey[A-Za-z0-9_-]{4,}\.ey[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g;

/** 已知前缀密钥判定委托共享实现（单源规则，不复制正则字面量）。 */
function isKnownKeyPrefix(token: string): boolean {
  return sanitizeSecrets(token) === "[REDACTED]";
}

/** 共享前缀集之外的平台专有前缀补充（避免放宽原有检测面）。 */
const EXTRA_KEY_PREFIX_RE =
  /\b(?:scim_[A-Za-z0-9_-]{16,}|acf_[A-Za-z0-9_-]{16,})\b/g;

/** Email addresses (evaluated BEFORE hostname aliasing so `user@host` maps to `[EMAIL_XX]`). */
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![A-Za-z0-9._%+-])/g;

/** Strict IPv4 dotted quad (excludes 4-part `v1.2.3.4` versions and 5+ segment numeric strings). */
const IPV4_RE =
  /(?<![0-9.vV])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![0-9.])/g;

/** Bracketed IPv6 literal (e.g. `[::1]`, `[fe80::1]`, `[::ffff:10.0.0.5]`). */
const BRACKETED_IPV6_RE = /\[([0-9a-fA-F:.]+(?:%[^\]]+)?)\]/g;

/** Bare IPv6 candidate (always verified via `node:net` `isIP(candidate) === 6`). */
const BARE_IPV6_CANDIDATE_RE =
  /(?<![A-Za-z0-9_:])([0-9a-fA-F]{0,4}:[0-9a-fA-F:.]*:[0-9a-fA-F:.]*)(?![A-Za-z0-9_:])/g;

/** URL host extraction: `scheme://[userinfo@]hostname[:port]`. */
const URL_HOST_RE =
  /(\b[a-z][a-z0-9+.-]*:\/\/(?:[^/\s@]*@)?)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)(?=[:/?#\s"'`),;\]}]|$)/gi;

/** Explicit `hostname:port` patterns (e.g. `pg-primary.internal:5432`, `localhost:6379`). */
const HOST_PORT_RE =
  /(?<![A-Za-z0-9_./:-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+|localhost)(?::(\d{2,5}))(?![A-Za-z0-9_.-])/gi;

/** Bare FQDN / internal hostname patterns with known topology or public TLDs (excludes file extensions). */
const BARE_HOSTNAME_RE =
  /(?<![A-Za-z0-9_./@-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)(?![A-Za-z0-9_.-])/g;

/** Bare `localhost` or `localhost.localdomain` outside already-handled URLs. */
const BARE_LOCALHOST_RE =
  /(?<![A-Za-z0-9_./@-])(localhost(?:\.localdomain)?)(?![A-Za-z0-9_.-])/gi;

/** Fallback unknown secret detectors (long hex / long base64 / high-entropy words). */
const B64_LONG_RE =
  /(?<![A-Za-z0-9_/+=-])(?=[A-Za-z0-9+]*[A-Z0-9])([A-Za-z0-9+]{40,}={0,2})(?![A-Za-z0-9_/+=-])/g;
const ENTROPY_TOKEN_NO_SLASH_RE =
  /(?<![A-Za-z0-9_+-])([A-Za-z0-9_+-]{24,}={0,2})(?![A-Za-z0-9_+-])/g;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_OR_DASH_RE = /^[0-9a-fA-F-]+$/;
const TIMESTAMP_PREFIXED_ID_RE = /^\d{10,14}-[A-Za-z]/;
const URL_OR_PATH_WORD_RE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|\.{0,2}\/|~\/|[A-Za-z]:\\)/i;
const COMMON_FILE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|json|md|ya?ml|sh|log|zip|gz|tgz|png|svg|html|css|txt|sql|pem|crt|key|conf|env|csv|xml|tar)$/i;

/** Known hostname TLDs (both corporate/internal topology & common public DNS TLDs). */
const HOSTNAME_TLDS: ReadonlySet<string> = new Set([
  "internal",
  "local",
  "localdomain",
  "lan",
  "corp",
  "intranet",
  "home",
  "arpa",
  "private",
  "svc",
  "cluster",
  "mesh",
  "consul",
  "docker",
  "k8s",
  "com",
  "net",
  "org",
  "io",
  "dev",
  "ai",
  "co",
  "cn",
  "cloud",
  "app",
  "tech",
  "xyz",
  "me",
  "info",
  "biz",
  "edu",
  "gov",
  "uk",
  "de",
  "jp",
  "sg",
  "eu",
  "us",
  "ca",
  "au",
  "fr",
  "nl",
  "ch",
  "se",
  "kr",
  "hk",
  "tw",
  "in",
  "br",
  "goog",
  "example",
  "test",
  "invalid",
]);

/** Safe benign literal values that should NOT be aliased as secrets in `key=value` scans. */
const BENIGN_ASSIGNMENT_VALUES: ReadonlySet<string> = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "none",
  "empty",
  "unset",
  "configured",
  "unconfigured",
  "redacted",
  "masked",
  "ok",
  "warn",
  "problem",
  "unknown",
  "required",
  "optional",
  "enabled",
  "disabled",
  "healthy",
  "degraded",
  "unhealthy",
  "connected",
  "disconnected",
  "auth_required",
  "bearer",
  "basic",
]);

/** Property names whose string value represents a raw secret (unless metadata/status). */
const SECRET_OBJECT_KEY_RE =
  /(?:^|_|-)(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|refresh[_-]?token|passphrase|authorization|cookie|dsn|connection[_-]?string)(?:$|_|-)/i;
const SAFE_SECRET_META_KEY_RE =
  /(?:configured|format|count|aliased|state|status|required|epoch|id|mode|header|scheme|type|enabled|valid|expired|length|fingerprint|prefix|has[A-Z]|is[A-Z])/i;

/** Property names whose string value represents a network host / address. */
const HOST_OBJECT_KEY_RE =
  /^(?:host|hostname|address|dbHost|redisHost|proxyHost|serverHost|nodeHost|upstreamHost|sentinelHost|endpointHost|fqdn|ollamaHost)$/i;

/** Property names carrying intentionally safe cryptographic digests (e.g. manifest sha256). */
const PRESERVE_DIGEST_KEY_RE =
  /^(?:sha256|bundleSha256|configFingerprint|keyFingerprint|fingerprint256)$/i;

/** Generic words never promoted to bare-word known-host scanning. */
const GENERIC_SINGLE_LABEL_WORDS: ReadonlySet<string> = new Set([
  "app",
  "api",
  "db",
  "web",
  "ok",
  "none",
  "true",
  "false",
  "null",
  "unknown",
  "default",
  "test",
  "dev",
  "prod",
  "staging",
  "local",
  "host",
  "server",
  "client",
  "proxy",
  "worker",
  "queue",
  "health",
  "admin",
  "system",
  "config",
  "status",
  "error",
  "warn",
  "info",
]);

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function formatAlias(category: AliasCategory, index: number): string {
  return `[${category}_${String(index).padStart(2, "0")}]`;
}

function isAlreadyAliasedOrRedacted(value: string): boolean {
  const trimmed = value.trim();
  return (
    ALIAS_TOKEN_ONLY_RE.test(trimmed) || ALIAS_OR_REDACTED_RE.test(trimmed)
  );
}

function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let h = 0;
  for (const count of freq.values()) {
    const p = count / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function charClassOf(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) return 1;
  if (code >= 65 && code <= 90) return 2;
  if (code >= 48 && code <= 57) return 3;
  return 4;
}

function charClassTransitionRatio(s: string): number {
  if (s.length < 2) return 0;
  let transitions = 0;
  let prev = charClassOf(s[0]);
  for (let i = 1; i < s.length; i += 1) {
    const cur = charClassOf(s[i]);
    if (cur !== prev) transitions += 1;
    prev = cur;
  }
  return transitions / (s.length - 1);
}

function hasThreeAlnumClasses(s: string): boolean {
  return /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s);
}

function isLikelyHostname(candidate: string): boolean {
  const lower = candidate.toLowerCase();
  if (!lower || lower.length > 253) return false;
  if (isIP(lower)) return false;
  if (COMMON_FILE_EXT_RE.test(lower)) return false;
  if (lower === "localhost" || lower === "localhost.localdomain") return true;
  const parts = lower.split(".");
  if (parts.length < 2) return false;
  // Reject numeric dotted strings like versions (1.2.3) or decimals (3.14).
  if (parts.every((p) => /^\d+$/.test(p))) return false;
  // Reject config/audit dot-paths like `ai.providers`, `health.diagnostic_bundle.export`.
  if (parts.some((p) => p.includes("_"))) return false;
  const tld = parts[parts.length - 1];
  return HOSTNAME_TLDS.has(tld);
}

function canonicalizeIp(rawIp: string): string {
  const stripped = rawIp
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%")[0]
    .toLowerCase();
  if (!stripped) return stripped;
  const normalized = normalizeIpForClassification(stripped);
  return normalized.toLowerCase();
}

/**
 * Cross-file consistent diagnostic alias redactor.
 *
 * Maintains deterministic per-bundle alias tables for secrets (`[SECRET_01]`),
 * IP addresses (`[IP_01]`), internal/topology hostnames (`[HOST_01]`), and
 * emails (`[EMAIL_01]`), ensuring identical entities across all files in a
 * diagnostic archive receive the exact same alias for cross-file correlation
 * while never leaking raw values.
 */
export class DiagnosticAliasRedactor {
  private readonly secretAliases = new Map<string, string>();
  private readonly ipAliases = new Map<string, string>();
  private readonly hostAliases = new Map<string, string>();
  private readonly emailAliases = new Map<string, string>();

  /** Pre-registered secret needles mapped to their canonical raw secret key. */
  private readonly registeredSecretVariants = new Map<string, string>();
  private sortedSecretVariants: string[] | null = null;

  /** Known single-label or explicitly registered hosts (lowercase) for bare-word matching. */
  private readonly registeredHosts = new Set<string>();
  private sortedRegisteredHosts: string[] | null = null;

  /**
   * Pre-registers a known raw secret/credential so any occurrence (literal or
   * RFC3986 URL-encoded) across any file is mapped to a consistent `[SECRET_XX]`
   * alias before generic pattern scanning runs.
   *
   * Aliases are allocated lazily on first occurrence so `secretsAliased` reflects
   * only secrets actually observed and redacted in the bundle.
   */
  registerSecret(rawSecret: string | null | undefined): this {
    if (typeof rawSecret !== "string") return this;
    const trimmed = rawSecret.trim();
    if (trimmed.length < MIN_REGISTERED_SECRET_LEN) return this;
    if (isAlreadyAliasedOrRedacted(trimmed)) return this;

    this.registeredSecretVariants.set(trimmed, trimmed);
    if (
      rawSecret !== trimmed &&
      rawSecret.length >= MIN_REGISTERED_SECRET_LEN
    ) {
      this.registeredSecretVariants.set(rawSecret, trimmed);
    }
    const encoded = rfc3986Encode(trimmed);
    if (encoded !== trimmed && encoded.length >= MIN_REGISTERED_SECRET_LEN) {
      this.registeredSecretVariants.set(encoded, trimmed);
    }
    this.sortedSecretVariants = null;
    return this;
  }

  /** Pre-registers a collection of known raw secrets/credentials. */
  registerSecrets(rawSecrets: Iterable<string | null | undefined>): this {
    for (const secret of rawSecrets) {
      this.registerSecret(secret);
    }
    return this;
  }

  /**
   * Pre-registers a known host (including single-label Docker/K8s service names
   * such as `redis-master` or `pg-primary`) so occurrences in error prose across
   * files map to the same `[HOST_XX]` alias as structured config fields.
   */
  registerHost(rawHost: string | null | undefined): this {
    if (typeof rawHost !== "string") return this;
    const cleaned = rawHost
      .trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase();
    if (!cleaned || isAlreadyAliasedOrRedacted(cleaned)) return this;
    if (isIP(cleaned)) {
      this.registerIp(cleaned);
      return this;
    }
    if (
      cleaned.length < 3 ||
      GENERIC_SINGLE_LABEL_WORDS.has(cleaned) ||
      COMMON_FILE_EXT_RE.test(cleaned)
    ) {
      return this;
    }
    this.registeredHosts.add(cleaned);
    this.sortedRegisteredHosts = null;
    return this;
  }

  /** Pre-registers a known IP literal (no-op for non-IP strings). */
  registerIp(rawIp: string | null | undefined): this {
    if (typeof rawIp !== "string") return this;
    const canonical = canonicalizeIp(rawIp);
    if (!canonical || !isIP(canonical)) return this;
    // Ensure consistent normalization; alias allocated lazily on first occurrence.
    return this;
  }

  /** Pre-registers a known email address (no-op for non-email strings). */
  registerEmail(rawEmail: string | null | undefined): this {
    if (typeof rawEmail !== "string") return this;
    const trimmed = rawEmail.trim().toLowerCase();
    if (!trimmed.includes("@")) return this;
    return this;
  }

  /** Returns counts ONLY — never exposes raw values or internal mapping tables. */
  getRedactionStats(): DiagnosticRedactionStats {
    return {
      secretsAliased: this.secretAliases.size,
      ipsAliased: this.ipAliases.size,
      hostsAliased: this.hostAliases.size,
      emailsAliased: this.emailAliases.size,
    };
  }

  /** Defensive serialization guard: serializing the redactor only emits counts. */
  toJSON(): DiagnosticRedactionStats {
    return this.getRedactionStats();
  }

  /** Scans a string and replaces secrets, emails, IPs, and hosts with deterministic aliases. */
  redactString(input: string): string {
    if (!input) return input;
    if (ALIAS_TOKEN_ONLY_RE.test(input.trim())) return input;

    let out = input;

    // 1. Pre-registered raw secrets (longest-first to avoid partial substring clobbering).
    const secretNeedles = this.getSortedSecretVariants();
    for (const needle of secretNeedles) {
      if (!out.includes(needle)) continue;
      const canonical = this.registeredSecretVariants.get(needle) ?? needle;
      const alias = this.aliasSecret(canonical);
      out = out.split(needle).join(alias);
    }

    // 2. PEM private key blocks (closed + unclosed; preserves public CERTIFICATE blocks).
    out = out.replace(PEM_BLOCK_CANDIDATE_RE, (block) =>
      sanitizeSecrets(block).includes("[REDACTED_PEM]")
        ? this.aliasSecret(block)
        : block,
    );

    // 3. URL-embedded credentials (`scheme://user:pass@host` / `scheme://:pass@host` / `scheme://user@host`).
    out = out.replace(
      URL_USERINFO_PASS_RE,
      (
        _full: string,
        prefix: string,
        user: string,
        pass: string,
        at: string,
      ) => {
        const safePass = isAlreadyAliasedOrRedacted(pass)
          ? pass
          : this.aliasSecret(pass);
        if (!user) {
          return `${prefix}:${safePass}${at}`;
        }
        const safeUser = isAlreadyAliasedOrRedacted(user) ? user : "[REDACTED]";
        return `${prefix}${safeUser}:${safePass}${at}`;
      },
    );
    out = out.replace(
      URL_USERINFO_USER_ONLY_RE,
      (_full: string, prefix: string, user: string, at: string) => {
        if (isAlreadyAliasedOrRedacted(user)) {
          return `${prefix}${user}${at}`;
        }
        const safeUser =
          user.length >= 16 || isKnownKeyPrefix(user)
            ? this.aliasSecret(user)
            : "[REDACTED]";
        return `${prefix}${safeUser}${at}`;
      },
    );

    // 4. Bearer & Authorization Basic headers.
    out = out.replace(
      BEARER_TOKEN_RE,
      (_full: string, prefix: string, token: string) => {
        if (isAlreadyAliasedOrRedacted(token)) return `${prefix}${token}`;
        return `${prefix}${this.aliasSecret(token)}`;
      },
    );
    out = out.replace(
      BASIC_AUTH_TOKEN_RE,
      (_full: string, prefix: string, payload: string) => {
        if (isAlreadyAliasedOrRedacted(payload)) return `${prefix}${payload}`;
        return `${prefix}${this.aliasSecret(payload)}`;
      },
    );

    // 5. ALL-CAPS secret env assignments & case-insensitive key=value secret assignments.
    out = out.replace(
      ENV_SECRET_ASSIGN_RE,
      (_full: string, prefix: string, rawVal: string) => {
        if (
          isAlreadyAliasedOrRedacted(rawVal) ||
          BENIGN_ASSIGNMENT_VALUES.has(rawVal.toLowerCase())
        ) {
          return `${prefix}${rawVal}`;
        }
        return `${prefix}${this.aliasSecret(rawVal)}`;
      },
    );
    out = out.replace(
      SECRET_ASSIGN_RE,
      (
        full: string,
        keyWord: string,
        keyQuote: string,
        sep: string,
        rawToken: string,
      ) => {
        const quote =
          (rawToken.startsWith('"') && rawToken.endsWith('"')) ||
          (rawToken.startsWith("'") && rawToken.endsWith("'"))
            ? rawToken[0]
            : "";
        const inner = quote ? rawToken.slice(1, -1) : rawToken;
        if (!inner) return full;
        if (isAlreadyAliasedOrRedacted(inner)) return full;
        if (BENIGN_ASSIGNMENT_VALUES.has(inner.toLowerCase())) return full;
        // Avoid false-positive aliasing of short prose words after `auth:` (e.g. `auth: ok`).
        if (
          keyWord.toLowerCase() === "auth" &&
          inner.length < 6 &&
          /^[a-z]+$/i.test(inner)
        ) {
          return full;
        }
        const alias = this.aliasSecret(inner);
        return `${keyWord}${keyQuote}${sep}${quote}${alias}${quote}`;
      },
    );

    // 6. Bare JWTs & known secret prefixes.
    out = out.replace(JWT_RE, (match) => this.aliasSecret(match));
    out = out.replace(EXTRA_KEY_PREFIX_RE, (match) => this.aliasSecret(match));

    // 7. Emails (MUST run before hostname aliasing).
    out = out.replace(EMAIL_RE, (match) => this.aliasEmail(match));

    // 8. IPv6 (including IPv4-mapped IPv6 like `[::ffff:10.0.0.5]`) BEFORE IPv4,
    //    and both BEFORE hostname aliasing so dual-stack forms share one alias.
    out = out.replace(BRACKETED_IPV6_RE, (full, candidate: string) => {
      const bare = candidate.split("%")[0];
      if (isIP(bare) === 6) {
        return this.aliasIp(bare);
      }
      return full;
    });
    out = out.replace(BARE_IPV6_CANDIDATE_RE, (candidate: string) => {
      if (isIP(candidate) === 6) {
        return this.aliasIp(candidate);
      }
      return candidate;
    });
    out = out.replace(IPV4_RE, (match) => this.aliasIp(match));

    // 9. URL hostnames (`https://proxy.corp.internal:8443/v1` -> `https://[HOST_01]:8443/v1`).
    out = out.replace(
      URL_HOST_RE,
      (full: string, prefix: string, host: string) => {
        if (!host || isAlreadyAliasedOrRedacted(host) || isIP(host)) {
          return full;
        }
        return `${prefix}${this.aliasHost(host)}`;
      },
    );

    // 10. Explicit `hostname:port` references (`pg-primary.corp.internal:5432`, `localhost:6379`).
    out = out.replace(
      HOST_PORT_RE,
      (full: string, host: string, portStr: string) => {
        const port = Number(portStr);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return full;
        if (isAlreadyAliasedOrRedacted(host) || isIP(host)) return full;
        if (!isLikelyHostname(host)) return full;
        return `${this.aliasHost(host)}:${portStr}`;
      },
    );

    // 11. Bare FQDNs / internal domain hostnames & standalone `localhost`.
    out = out.replace(BARE_HOSTNAME_RE, (candidate: string) => {
      if (
        isAlreadyAliasedOrRedacted(candidate) ||
        !isLikelyHostname(candidate)
      ) {
        return candidate;
      }
      return this.aliasHost(candidate);
    });
    out = out.replace(BARE_LOCALHOST_RE, (candidate: string) =>
      this.aliasHost(candidate),
    );

    // 12. Explicitly registered / learned single-label service hostnames.
    const knownHosts = this.getSortedRegisteredHosts();
    for (const host of knownHosts) {
      const re = new RegExp(
        `(?<![A-Za-z0-9_./@-])${escapeRegExp(host)}(?![A-Za-z0-9_.-])`,
        "gi",
      );
      out = out.replace(re, () => this.aliasHost(host));
    }

    // 13. Fallback unknown long hex / base64 / high-entropy credentials.
    out = this.aliasCanonicalSecretTokens(out);
    out = out.replace(B64_LONG_RE, (match) => this.aliasSecret(match));
    out = this.redactHighEntropyWords(out);

    return out;
  }

  /**
   * Recursively redacts any JSON-compatible value (strings, arrays, objects,
   * Errors, Dates, Maps, Sets) using the shared per-bundle alias tables.
   */
  redactValue<T>(value: T, options?: RedactValueOptions): T {
    return this.redactInternal(
      value,
      options?.keyName,
      0,
      new WeakSet<object>(),
    ) as T;
  }

  private redactInternal(
    value: unknown,
    keyName: string | undefined,
    depth: number,
    seen: WeakSet<object>,
  ): unknown {
    if (value === null || value === undefined) return value;

    if (typeof value === "string") {
      return this.redactStringForKey(value, keyName);
    }

    if (typeof value === "number" || typeof value === "boolean") {
      return value;
    }

    if (typeof value === "bigint") {
      return value.toString();
    }

    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }

    if (value instanceof Error) {
      return {
        name: value.name,
        message: this.redactString(value.message),
      };
    }

    if (depth >= MAX_TRAVERSAL_DEPTH) {
      return "[TRUNCATED_DEPTH]";
    }

    if (typeof value !== "object") {
      return String(value);
    }

    if (seen.has(value)) {
      return "[CIRCULAR]";
    }
    seen.add(value);

    try {
      if (Array.isArray(value)) {
        return value.map((item) =>
          this.redactInternal(item, undefined, depth + 1, seen),
        );
      }

      if (value instanceof Set) {
        return Array.from(value).map((item) =>
          this.redactInternal(item, undefined, depth + 1, seen),
        );
      }

      if (value instanceof Map) {
        const mapped: Record<string, unknown> = {};
        for (const [k, v] of value.entries()) {
          const safeKey = this.redactString(String(k));
          mapped[safeKey] = this.redactInternal(v, String(k), depth + 1, seen);
        }
        return mapped;
      }

      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record)) {
        if (v === undefined) continue;
        const safeKey = this.redactString(k);
        out[safeKey] = this.redactInternal(v, k, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  private redactStringForKey(value: string, keyName?: string): string {
    if (!value) return value;

    if (keyName && PRESERVE_DIGEST_KEY_RE.test(keyName)) {
      if (/^[0-9a-fA-F]{16,128}$/.test(value.trim())) {
        return value.trim();
      }
    }

    if (
      keyName &&
      SECRET_OBJECT_KEY_RE.test(keyName) &&
      !SAFE_SECRET_META_KEY_RE.test(keyName)
    ) {
      const trimmed = value.trim();
      if (
        trimmed.length > 0 &&
        !isAlreadyAliasedOrRedacted(trimmed) &&
        !BENIGN_ASSIGNMENT_VALUES.has(trimmed.toLowerCase())
      ) {
        return this.aliasSecret(trimmed);
      }
      return value;
    }

    if (keyName && HOST_OBJECT_KEY_RE.test(keyName)) {
      const trimmed = value.trim();
      if (!trimmed || isAlreadyAliasedOrRedacted(trimmed)) return value;
      // Handle full URL in host field (e.g. `ollamaHost: "http://10.0.0.5:11434"`).
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        return this.redactString(trimmed);
      }
      // Handle `host:port` (non-IPv6).
      const colonIdx = trimmed.indexOf(":");
      if (
        colonIdx > 0 &&
        trimmed.indexOf(":", colonIdx + 1) === -1 &&
        /^\d{1,5}$/.test(trimmed.slice(colonIdx + 1))
      ) {
        const rawHost = trimmed.slice(0, colonIdx);
        const portPart = trimmed.slice(colonIdx + 1);
        const aliased = isIP(rawHost)
          ? this.aliasIp(rawHost)
          : this.aliasAndLearnHost(rawHost);
        return `${aliased}:${portPart}`;
      }
      const unbracketed = trimmed.replace(/^\[|\]$/g, "");
      if (isIP(unbracketed)) {
        return this.aliasIp(unbracketed);
      }
      if (/^[A-Za-z0-9._-]+$/.test(trimmed)) {
        return this.aliasAndLearnHost(trimmed);
      }
    }

    return this.redactString(value);
  }

  private aliasAndLearnHost(rawHost: string): string {
    const normalized = rawHost.trim().toLowerCase();
    const alias = this.aliasHost(normalized);
    if (
      normalized.length >= 4 &&
      !GENERIC_SINGLE_LABEL_WORDS.has(normalized) &&
      !COMMON_FILE_EXT_RE.test(normalized) &&
      (normalized.includes("-") ||
        normalized.includes(".") ||
        /\d/.test(normalized))
    ) {
      this.registerHost(normalized);
    }
    return alias;
  }

  private aliasSecret(raw: string): string {
    const existing = this.secretAliases.get(raw);
    if (existing) return existing;
    const alias = formatAlias("SECRET", this.secretAliases.size + 1);
    this.secretAliases.set(raw, alias);
    return alias;
  }

  /**
   * 按词元委托共享实现 `sanitizeSecrets` 识别规范密钥（前缀 / 32+ hex / 40+ base64 /
   * 高熵词元 / JWT），仅对共享规则真正打码的词元分配稳定别名；不打码的原样返回。
   */
  private aliasCanonicalSecretTokens(text: string): string {
    return text
      .split(/(\s+)/)
      .map((part) => {
        if (!part || /^\s+$/.test(part)) return part;
        const masked = sanitizeSecrets(part);
        if (
          masked === "[REDACTED]" ||
          masked === "[REDACTED_HEX]" ||
          masked === "[REDACTED_B64]" ||
          masked === "[REDACTED_HIGH_ENTROPY]" ||
          masked === "[REDACTED_JWT]"
        ) {
          return this.aliasSecret(part);
        }
        return part;
      })
      .join("");
  }

  private aliasIp(raw: string): string {
    const canonical = canonicalizeIp(raw);
    const existing = this.ipAliases.get(canonical);
    if (existing) return existing;
    const alias = formatAlias("IP", this.ipAliases.size + 1);
    this.ipAliases.set(canonical, alias);
    return alias;
  }

  private aliasHost(raw: string): string {
    const canonical = raw
      .trim()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
      .toLowerCase();
    const existing = this.hostAliases.get(canonical);
    if (existing) return existing;
    const alias = formatAlias("HOST", this.hostAliases.size + 1);
    this.hostAliases.set(canonical, alias);
    return alias;
  }

  private aliasEmail(raw: string): string {
    const canonical = raw.trim().toLowerCase();
    const existing = this.emailAliases.get(canonical);
    if (existing) return existing;
    const alias = formatAlias("EMAIL", this.emailAliases.size + 1);
    this.emailAliases.set(canonical, alias);
    return alias;
  }

  private redactHighEntropyWords(text: string): string {
    return text.replace(/\S+/g, (word) => {
      if (isAlreadyAliasedOrRedacted(word)) return word;
      const isUrlOrPath =
        URL_OR_PATH_WORD_RE.test(word) ||
        word.includes("://") ||
        word.includes("//") ||
        COMMON_FILE_EXT_RE.test(word.replace(/[)"'.,;:]+$/, ""));
      if (isUrlOrPath) return word;
      return word.replace(ENTROPY_TOKEN_NO_SLASH_RE, (tok) => {
        if (UUID_RE.test(tok)) return tok;
        if (HEX_OR_DASH_RE.test(tok)) return tok;
        if (TIMESTAMP_PREFIXED_ID_RE.test(tok)) return tok;
        if (!hasThreeAlnumClasses(tok)) return tok;
        if (charClassTransitionRatio(tok) < 0.25) return tok;
        if (shannonEntropy(tok) < 4.4) return tok;
        return this.aliasSecret(tok);
      });
    });
  }

  private getSortedSecretVariants(): string[] {
    if (!this.sortedSecretVariants) {
      this.sortedSecretVariants = Array.from(
        this.registeredSecretVariants.keys(),
      ).sort((a, b) => b.length - a.length);
    }
    return this.sortedSecretVariants;
  }

  private getSortedRegisteredHosts(): string[] {
    if (!this.sortedRegisteredHosts) {
      this.sortedRegisteredHosts = Array.from(this.registeredHosts).sort(
        (a, b) => b.length - a.length,
      );
    }
    return this.sortedRegisteredHosts;
  }
}

/**
 * Recursively sorts plain-object keys so `JSON.stringify(sortKeysDeep(v))`
 * produces deterministic canonical JSON bytes across runs and platforms.
 */
export function sortKeysDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item)) as unknown as T;
  }
  if (value instanceof Date) {
    return value.toISOString() as unknown as T;
  }
  const input = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const entry = input[key];
    if (entry === undefined) continue;
    sorted[key] = sortKeysDeep(entry);
  }
  return sorted as T;
}

/** Deterministic sorted-key UTF-8 JSON serialization. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

/** Computes lowercase 64-character SHA-256 hex digest of UTF-8 text. */
export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Computes bundle-level SHA-256 over ordered `<path>:<sha256>` lines so CLI and
 * external verifiers can independently verify archive integrity in one step.
 */
export function computeBundleSha256(
  files: ReadonlyArray<{ path: string; sha256: string }>,
): string {
  const manifestLines = files
    .map((entry) => `${entry.path}:${entry.sha256}`)
    .join("\n");
  return sha256Hex(manifestLines);
}
