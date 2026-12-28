// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1510 > 900、scanTextSegment@L956 函数体 364 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { isIP } from "net";

import {
  isLoopbackHostname,
  normalizeHostname,
  parseIpv6Groups,
} from "../../../common/utils/address-category.util";
import { evaluateOutboundPosture } from "../../../common/utils/outbound-posture.util";
import {
  addressRiskSegmentId,
  classifyAddressRisk,
  isMetadataAddress,
  normalizeIpForClassification,
  stripUserinfo,
} from "../../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  EGRESS_FIREWALL_LIMITS,
  EGRESS_POLICY_PRESETS,
  type DlpFindingCategory,
  type DlpFindingItem,
  type DlpFindingLocation,
  type DlpFindingSeverity,
  type EffectiveEgressPolicySummary,
  type EgressDestinationDecision,
  type EgressDestinationReasonCode,
  type EgressFirewallVerdict,
  type EgressPolicyPresetId,
  type EvaluateEgressDestinationOptions,
  type EvaluateEgressRequestInput,
  type EvaluateEgressRequestResult,
  type ScanOutboundPayloadInput,
  type ScanOutboundPayloadResult,
} from "./egress-firewall.types";

// ── Cloud Metadata & Destination Constants ───────────────────────────────────

const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(["http:", "https:"]);

const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  "http:": 80,
  "https:": 443,
};

/**
 * Explicit cloud metadata IP literals complementing the generated contract
 * `METADATA_ADDRESSES` table (`isMetadataAddress`).
 */
const CLOUD_METADATA_IP_SET: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "169.254.169.253",
  "100.100.100.200",
  "fd00:ec2::254",
  "fe80::a9fe:a9fe",
]);

/** Explicit cloud metadata FQDNs unconditionally blocked across all presets. */
const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "metadata.azure.com",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata.tencentyun.com",
  "metadata.packet.net",
  "metadata.nic.google",
  "metadata.aws.internal",
]);

const CLOUD_METADATA_SUFFIXES: readonly string[] = [
  ".metadata.google.internal",
  ".metadata.goog",
  ".metadata.azure.internal",
];

// ── Linear-Time DLP Patterns (Zero Nested Quantifiers / Zero ReDoS) ─────────

const ACF_TOKEN_RE =
  /(?<![A-Za-z0-9_-])acf_[A-Za-z0-9_-]{8,128}(?![A-Za-z0-9_-])/g;
const SK_TOKEN_RE =
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{10,200}(?![A-Za-z0-9_-])/g;
const GITHUB_TOKEN_RE =
  /(?<![A-Za-z0-9_-])(?:gh[pousr]_[A-Za-z0-9]{16,128}|github_pat_[A-Za-z0-9_]{20,160})(?![A-Za-z0-9_-])/g;
/** 候选 20 位大写词元；是否 AWS 访问密钥由共享实现 sanitizeSecrets 裁决。 */
const AWS_KEY_CANDIDATE_RE = /\b[A-Z0-9]{20}\b/g;
const SLACK_TOKEN_RE =
  /(?<![A-Za-z0-9_-])xox[baprs]-[0-9A-Za-z-]{10,160}(?![A-Za-z0-9_-])/g;
const PROVIDER_TOKEN_RE =
  /(?<![A-Za-z0-9_-])(?:glpat-[A-Za-z0-9_-]{16,128}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{24,128}|hf_[A-Za-z0-9]{20,128}|whsec_[A-Za-z0-9]{16,128}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,128})(?![A-Za-z0-9_-])/g;

const JWT_RE =
  /(?<![A-Za-z0-9_-])ey[A-Za-z0-9_-]{4,512}\.ey[A-Za-z0-9_-]{4,2048}\.[A-Za-z0-9_-]{8,512}(?![A-Za-z0-9_-])/g;
const BEARER_RE = /\bBearer[ \t]+[A-Za-z0-9\-._~+/]{8,1024}={0,2}/gi;
const BASIC_AUTH_TEXT_RE =
  /\bAuthorization["']?[ \t]*[:=][ \t]*["']?Basic[ \t]+[A-Za-z0-9+/]{8,1024}={0,2}/gi;
const BASIC_HEADER_VALUE_RE = /^Basic[ \t]+[A-Za-z0-9+/]{4,1024}={0,2}$/i;
const BEARER_HEADER_VALUE_RE =
  /^Bearer[ \t]+[A-Za-z0-9\-._~+/]{4,1024}={0,2}$/i;
const PEM_PRIVATE_KEY_HEADER_RE =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

const CONN_STRING_RE =
  /\b(postgres(?:ql)?|redis(?:s)?|mongodb(?:\+srv)?|mysql|mariadb|amqp(?:s)?|mssql|clickhouse|kafka):\/\/[^\s"'<>]{3,512}/gi;

const RFC1918_IP_RE =
  /(?<![0-9.])(?:10\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)|172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)|192\.168\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d))(?![0-9.])/g;

const HOSTNAME_TOKEN_RE = /[A-Za-z0-9.-]{4,253}/g;
const INTERNAL_HOST_SUFFIXES: readonly string[] = [
  ".internal",
  ".corp",
  ".local",
  ".lan",
  ".intranet",
];

const EMAIL_CANDIDATE_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{3,128}/g;
const CN_MOBILE_RE = /(?<![0-9])1[3-9]\d{9}(?![0-9])/g;
const US_PHONE_RE = /(?<![0-9])(?:\+?1[- ])?\d{3}-\d{3}-\d{4}(?![0-9])/g;
const SSN_RE = /(?<![0-9])\d{3}-\d{2}-\d{4}(?![0-9])/g;
const CN_ID_RE =
  /(?<![0-9])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g;

const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-access-token",
  "x-secret-key",
  "cookie",
  "set-cookie",
]);

const SENSITIVE_QUERY_PARAM_RE =
  /(?:token|secret|key|auth|pass|pwd|jwt|sig|cred|session|cookie)/i;

// ── UTF-8 Byte-Bounded Helpers ───────────────────────────────────────────────

/**
 * Slices a string so its UTF-8 byte length does not exceed `maxBytes`,
 * never splitting a UTF-16 surrogate pair.
 */
export function sliceUtf8ByByteLimit(
  input: string,
  maxBytes: number,
): { text: string; bytes: number; truncated: boolean } {
  if (!input || maxBytes <= 0) {
    return { text: "", bytes: 0, truncated: input.length > 0 };
  }
  const fullBytes = Buffer.byteLength(input, "utf8");
  if (fullBytes <= maxBytes) {
    return { text: input, bytes: fullBytes, truncated: false };
  }
  // Binary search exact UTF-16 code-unit index whose UTF-8 byte length <= maxBytes.
  let lo = 0;
  let hi = Math.min(input.length, maxBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (Buffer.byteLength(input.slice(0, mid), "utf8") <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  // Avoid leaving a dangling high surrogate at the cut boundary.
  let cut = lo;
  if (cut > 0) {
    const lastCode = input.charCodeAt(cut - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      cut -= 1;
    }
  }
  const sliced = input.slice(0, cut);
  return {
    text: sliced,
    bytes: Buffer.byteLength(sliced, "utf8"),
    truncated: true,
  };
}

// ── Host & Domain Glob Helpers (Zero ReDoS) ──────────────────────────────────

function stripBracketsAndZone(rawHost: string): string {
  const cleaned = normalizeHostname(rawHost);
  const zoneIdx = cleaned.indexOf("%");
  return zoneIdx >= 0 ? cleaned.slice(0, zoneIdx) : cleaned;
}

/**
 * Unconditional cloud metadata detection covering:
 * - Generated `METADATA_ADDRESSES` contract (`isMetadataAddress`)
 * - AWS/Azure/GCP/Alibaba/Tencent IPv4 & IPv6 IMDS (`169.254.169.254`,
 *   `100.100.100.200`, `fd00:ec2::254`, `::ffff:169.254.169.254`, etc.)
 * - IPv4-mapped / IPv4-compatible / NAT64 / 6to4 IPv6 wrappers
 * - Cloud provider metadata hostnames (`metadata.google.internal`, `metadata.goog`,
 *   `metadata.azure.internal`, etc.)
 */
export function isCloudMetadataHost(rawHost: string): boolean {
  const host = stripBracketsAndZone(rawHost);
  if (!host) return false;
  if (isMetadataAddress(host)) return true;
  if (CLOUD_METADATA_HOSTNAMES.has(host)) return true;
  for (const suffix of CLOUD_METADATA_SUFFIXES) {
    if (host.endsWith(suffix) && host.length > suffix.length) {
      return true;
    }
  }
  const normalizedIp = normalizeIpForClassification(host).toLowerCase();
  if (CLOUD_METADATA_IP_SET.has(normalizedIp)) return true;
  if (isMetadataAddress(normalizedIp)) return true;

  if (isIP(host) === 6) {
    const groups = parseIpv6Groups(host);
    if (groups) {
      // AWS IPv6 IMDS: fd00:ec2::254 regardless of leading-zero representation.
      const isAwsIpv6Imds =
        groups[0] === 0xfd00 &&
        groups[1] === 0x0ec2 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0 &&
        groups[6] === 0 &&
        groups[7] === 0x0254;
      if (isAwsIpv6Imds) return true;

      // Link-local embedded 169.254.169.254 (fe80::a9fe:a9fe).
      const isLinkLocalImds =
        groups[0] === 0xfe80 &&
        groups[1] === 0 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0 &&
        groups[6] === 0xa9fe &&
        groups[7] === 0xa9fe;
      if (isLinkLocalImds) return true;
    }
  }
  return false;
}

/**
 * Normalizes a domain glob rule (e.g. `*.github.com`, `api.openai.com`).
 * Rejects empty, whitespace-containing, or control-character patterns.
 */
export function normalizeDomainPattern(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let pat = raw.trim().toLowerCase();
  if (!pat || pat.length > EGRESS_FIREWALL_LIMITS.maxDomainPatternLength) {
    return null;
  }
  if (/[\s/@?#\x00-\x1f\x7f]/.test(pat)) {
    return null;
  }
  pat = pat.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!pat) return null;
  // Leading dot `.example.com` is normalized to `*.example.com`.
  if (pat.startsWith(".")) {
    pat = `*${pat}`;
  }
  // Collapse consecutive wildcards `**` -> `*` for linear matching.
  pat = pat.replace(/\*+/g, "*");
  return pat;
}

export function normalizeDomainList(
  list: readonly string[] | undefined,
): string[] {
  if (!list || list.length === 0) return [];
  const dedup = new Set<string>();
  for (const item of list.slice(0, EGRESS_FIREWALL_LIMITS.maxDomainPatterns)) {
    const normalized = normalizeDomainPattern(item);
    if (normalized) dedup.add(normalized);
  }
  return [...dedup];
}

/**
 * Strictly linear O(N + M) wildcard domain glob matcher (zero regex compilation).
 *
 * Semantics:
 * - `"*"` matches any non-empty hostname.
 * - `"*.example.com"` matches subdomains (`api.example.com`, `a.b.example.com`)
 *   and does NOT match apex `example.com` or lookalike `evil-example.com`.
 * - Exact patterns (`"api.github.com"`) require exact equality.
 * - Multi-wildcard globs (`"*.s3.*.amazonaws.com"`) match segments linearly.
 */
export function matchesDomainGlob(
  normalizedHost: string,
  rawPattern: string,
): boolean {
  const host = stripBracketsAndZone(normalizedHost);
  const pattern = normalizeDomainPattern(rawPattern);
  if (!host || !pattern) return false;
  if (pattern === "*") return true;
  if (!pattern.includes("*")) {
    return host === pattern;
  }

  // Standard subdomain wildcard `*.domain.tld` (single leading wildcard).
  if (pattern.startsWith("*.") && pattern.indexOf("*", 1) === -1) {
    const suffix = pattern.slice(1); // ".domain.tld"
    return host.endsWith(suffix) && host.length > suffix.length;
  }

  // General linear segment matcher for multi-wildcard patterns.
  const segments = pattern.split("*");
  const first = segments[0];
  const last = segments[segments.length - 1];

  if (first && !host.startsWith(first)) return false;
  let pos = first.length;

  const endLimit = host.length - last.length;
  if (endLimit < pos) return false;
  if (last && !host.endsWith(last)) return false;

  for (let i = 1; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    const found = host.indexOf(seg, pos);
    if (found === -1 || found + seg.length > endLimit) {
      return false;
    }
    pos = found + seg.length;
  }
  return true;
}

function findFirstMatchingPattern(
  host: string,
  patterns: readonly string[],
): string | null {
  for (const pat of patterns) {
    if (matchesDomainGlob(host, pat)) {
      return pat;
    }
  }
  return null;
}

// ── URL Sanitization (Never Echoes Credentials / Query Secrets) ─────────────

function sanitizeQueryStringForDisplay(rawSearch: string): string {
  if (!rawSearch || rawSearch === "?") return "";
  const query = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  if (!query) return "";
  const parts = query.split("&").slice(0, 64);
  const sanitized = parts.map((pair) => {
    const eqIdx = pair.indexOf("=");
    if (eqIdx < 0) {
      return sanitizeSecrets(pair, { maxLength: 64 });
    }
    const key = pair.slice(0, eqIdx);
    const val = pair.slice(eqIdx + 1);
    if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
      return `${key}=[REDACTED]`;
    }
    const scrubbedVal = sanitizeSecrets(
      val.replace(ACF_TOKEN_RE, "[REDACTED_ACF]"),
      { maxLength: 120 },
    );
    return `${key}=${scrubbedVal}`;
  });
  return `?${sanitized.join("&")}`;
}

export function formatSanitizedUrl(rawUrl: string): {
  parsed: URL | null;
  hasCredentials: boolean;
  sanitizedUrl: string;
} {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    return { parsed: null, hasCredentials: false, sanitizedUrl: "[EMPTY_URL]" };
  }
  try {
    const parsed = new URL(trimmed);
    const hasCredentials = Boolean(parsed.username || parsed.password);
    const hostPart = parsed.host ? parsed.host.toLowerCase() : "";
    const userinfo = hasCredentials ? "[REDACTED]@" : "";
    const pathname = parsed.pathname || "";
    const safeQuery = sanitizeQueryStringForDisplay(parsed.search);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return {
        parsed,
        hasCredentials,
        sanitizedUrl: `${parsed.protocol}//${userinfo}${hostPart}${pathname}${safeQuery}`,
      };
    }
    return {
      parsed,
      hasCredentials,
      sanitizedUrl: sanitizeSecrets(
        stripUserinfo(`${parsed.protocol}//${userinfo}${hostPart}${pathname}`),
        { maxLength: 256 },
      ),
    };
  } catch {
    return {
      parsed: null,
      hasCredentials: trimmed.includes("@"),
      sanitizedUrl: "[INVALID_URL]",
    };
  }
}

// ── Destination / SSRF / Domain Allowlist Policy Evaluator ──────────────────

function resolveSsrfReasonCode(
  addressCategory: string,
  segmentId: string | null,
): EgressDestinationReasonCode {
  if (addressCategory === "loopback") return "ssrf_loopback";
  if (addressCategory === "private-lan") return "ssrf_private_network";
  if (segmentId === "ipv6-unique-local") return "ssrf_ula";
  if (addressCategory === "link-local") return "ssrf_link_local";
  if (segmentId === "ipv4-cgnat") return "ssrf_cgnat";
  return "ssrf_restricted_network";
}

/**
 * Evaluates a candidate outbound URL against:
 * 1. URL syntax, HTTP(S)-only scheme, and no-embedded-userinfo invariants.
 * 2. Unconditional cloud metadata blocking (never bypassable by flags or allowlists).
 * 3. Loopback, RFC1918, link-local, IPv6 ULA, CGNAT, and reserved-network SSRF checks.
 * 4. Deny-first domain glob rules overriding allowlist entries (with conflict detection).
 */
export function evaluateEgressDestination(
  rawUrl: string,
  options: EvaluateEgressDestinationOptions = {},
): EgressDestinationDecision {
  const allowPrivateNetwork = options.allowPrivateNetwork === true;
  const allowDomains = normalizeDomainList(options.allowDomains);
  const denyDomains = normalizeDomainList(options.denyDomains);
  const zeroEgress = options.zeroEgressWhenEmptyAllowlist === true;

  const { parsed, hasCredentials, sanitizedUrl } = formatSanitizedUrl(rawUrl);

  if (!parsed) {
    return {
      allowed: false,
      action: "block",
      reasonCode: "invalid_url",
      reason: "Malformed or empty target URL",
      sanitizedUrl,
      scheme: null,
      host: null,
      port: null,
      addressCategory: null,
      isCloudMetadata: false,
      ssrfBlocked: false,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  const scheme = parsed.protocol.toLowerCase();
  const host = stripBracketsAndZone(parsed.hostname);
  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : (DEFAULT_PORTS[scheme] ?? null);

  if (!ALLOWED_SCHEMES.has(scheme)) {
    return {
      allowed: false,
      action: "block",
      reasonCode: "unsupported_scheme",
      reason: `Scheme '${scheme}' is forbidden; only http: and https: are permitted`,
      sanitizedUrl,
      scheme,
      host: host || null,
      port,
      addressCategory: null,
      isCloudMetadata: false,
      ssrfBlocked: true,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  if (!host) {
    return {
      allowed: false,
      action: "block",
      reasonCode: "invalid_url",
      reason: "Target URL is missing a valid host",
      sanitizedUrl,
      scheme,
      host: null,
      port,
      addressCategory: null,
      isCloudMetadata: false,
      ssrfBlocked: false,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  // Layer 1: Cloud metadata endpoints are UNCONDITIONALLY blocked before any
  // other rule, including embedded userinfo / allowPrivateNetwork / allowDomains.
  const cloudMetadata = isCloudMetadataHost(host);
  if (cloudMetadata) {
    const addrRisk = isIP(host)
      ? (classifyAddressRisk(host) ?? "reserved")
      : "reserved";
    return {
      allowed: false,
      action: "block",
      reasonCode: "ssrf_cloud_metadata",
      reason:
        "Cloud metadata endpoint is unconditionally blocked across all egress policies",
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory: addrRisk,
      isCloudMetadata: true,
      ssrfBlocked: true,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  // Layer 2: Embedded URL credentials (`user:pass@`) are unconditionally blocked.
  if (hasCredentials) {
    return {
      allowed: false,
      action: "block",
      reasonCode: "embedded_userinfo",
      reason:
        "Embedded URL credentials (user:pass@) are prohibited in outbound tool calls",
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory: isIP(host) ? classifyAddressRisk(host) : null,
      isCloudMetadata: false,
      ssrfBlocked: true,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  // Layer 3: Loopback hostnames (`localhost`, `*.localhost`, `localhost.localdomain`).
  if (isLoopbackHostname(host)) {
    return {
      allowed: false,
      action: "block",
      reasonCode: "ssrf_loopback",
      reason: "Loopback hostname is blocked by outbound SSRF guard",
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory: "loopback",
      isCloudMetadata: false,
      ssrfBlocked: true,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  // Layer 4: IP literal & non-standard IPv4 SSRF classification via AutoCodeFlow
  // unified address-category & outbound posture tables.
  const risk = classifyAddressRisk(host);
  if (risk !== null) {
    const segmentId = addressRiskSegmentId(host);
    const postureVerdict = evaluateOutboundPosture({
      risk,
      metadata: false,
      allowPrivateNetwork,
      posture: "webhook",
    });
    if (!postureVerdict.allowed) {
      const reasonCode = resolveSsrfReasonCode(postureVerdict.risk, segmentId);
      return {
        allowed: false,
        action: "block",
        reasonCode,
        reason: `Address category '${postureVerdict.risk}'${segmentId ? ` (${segmentId})` : ""} blocked by SSRF guard (allowPrivateNetwork=${String(allowPrivateNetwork)})`,
        sanitizedUrl,
        scheme,
        host,
        port,
        addressCategory: postureVerdict.risk,
        isCloudMetadata: false,
        ssrfBlocked: true,
        matchedDenyPattern: null,
        matchedAllowPattern: null,
        denyOverridesAllow: false,
      };
    }
  }

  // Layer 5: Deny-first domain glob & allowlist governance.
  const matchedDenyPattern = findFirstMatchingPattern(host, denyDomains);
  const matchedAllowPattern = findFirstMatchingPattern(host, allowDomains);
  const addressCategory = risk ?? "public";

  if (matchedDenyPattern !== null) {
    const denyOverridesAllow = matchedAllowPattern !== null;
    return {
      allowed: false,
      action: "block",
      reasonCode: denyOverridesAllow
        ? "denied_override_allow"
        : "denied_by_rule",
      reason: denyOverridesAllow
        ? `Host '${host}' matched deny pattern '${matchedDenyPattern}', overriding allow pattern '${matchedAllowPattern}'`
        : `Host '${host}' matched explicit deny pattern '${matchedDenyPattern}'`,
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory,
      isCloudMetadata: false,
      ssrfBlocked: false,
      matchedDenyPattern,
      matchedAllowPattern,
      denyOverridesAllow,
    };
  }

  if (allowDomains.length === 0) {
    if (zeroEgress) {
      return {
        allowed: false,
        action: "block",
        reasonCode: "zero_egress_policy",
        reason:
          "Strict zero-egress policy denies all outbound destinations when allowDomains is empty",
        sanitizedUrl,
        scheme,
        host,
        port,
        addressCategory,
        isCloudMetadata: false,
        ssrfBlocked: false,
        matchedDenyPattern: null,
        matchedAllowPattern: null,
        denyOverridesAllow: false,
      };
    }
    return {
      allowed: true,
      action: "allow",
      reasonCode: "allowed_no_allowlist",
      reason:
        "Destination passed SSRF checks and no deny rule matched (no allowlist restriction configured)",
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory,
      isCloudMetadata: false,
      ssrfBlocked: false,
      matchedDenyPattern: null,
      matchedAllowPattern: null,
      denyOverridesAllow: false,
    };
  }

  if (matchedAllowPattern !== null) {
    return {
      allowed: true,
      action: "allow",
      reasonCode: "allowed_by_allowlist",
      reason: `Host '${host}' matched allowlist pattern '${matchedAllowPattern}'`,
      sanitizedUrl,
      scheme,
      host,
      port,
      addressCategory,
      isCloudMetadata: false,
      ssrfBlocked: false,
      matchedDenyPattern: null,
      matchedAllowPattern,
      denyOverridesAllow: false,
    };
  }

  return {
    allowed: false,
    action: "block",
    reasonCode: "not_in_allowlist",
    reason: `Host '${host}' is not covered by any configured allowDomains rule`,
    sanitizedUrl,
    scheme,
    host,
    port,
    addressCategory,
    isCloudMetadata: false,
    ssrfBlocked: false,
    matchedDenyPattern: null,
    matchedAllowPattern: null,
    denyOverridesAllow: false,
  };
}

// ── Outbound Payload DLP Scanner (Linear & Bounded <= 256 KiB) ──────────────

function countRegexMatches(
  text: string,
  pattern: RegExp,
  predicate?: (match: string) => boolean,
): string[] {
  pattern.lastIndex = 0;
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text)) !== null) {
    const val = m[0];
    if (!predicate || predicate(val)) {
      matches.push(val);
      if (matches.length >= 256) break;
    }
    if (m.index === pattern.lastIndex) {
      pattern.lastIndex += 1;
    }
  }
  pattern.lastIndex = 0;
  return matches;
}

function isValidInternalHostToken(rawToken: string): string | null {
  const lower = rawToken.toLowerCase().replace(/^\.+|\.+$/g, "");
  if (lower.length < 6 || !lower.includes(".")) return null;
  let matchedSuffix: string | null = null;
  for (const suffix of INTERNAL_HOST_SUFFIXES) {
    if (lower.endsWith(suffix) && lower.length > suffix.length + 1) {
      matchedSuffix = suffix;
      break;
    }
  }
  if (!matchedSuffix) return null;
  const labels = lower.split(".");
  if (labels.length < 2 || labels.length > 8) return null;
  for (const label of labels) {
    if (
      !label ||
      label.length > 63 ||
      label.startsWith("-") ||
      label.endsWith("-")
    ) {
      return null;
    }
  }
  return matchedSuffix;
}

function extractDistinctEmails(text: string): Set<string> {
  const found = new Set<string>();
  EMAIL_CANDIDATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EMAIL_CANDIDATE_RE.exec(text)) !== null) {
    const candidate = m[0].toLowerCase();
    const at = candidate.indexOf("@");
    if (at <= 0) continue;
    const domain = candidate.slice(at + 1).replace(/\.+$/, "");
    const lastDot = domain.lastIndexOf(".");
    if (lastDot <= 0) continue;
    const tld = domain.slice(lastDot + 1);
    if (tld.length < 2 || tld.length > 24 || !/^[a-z]+$/.test(tld)) continue;
    if (domain.includes("..")) continue;
    found.add(`${candidate.slice(0, at)}@${domain}`);
    if (found.size >= 1_000) break;
  }
  EMAIL_CANDIDATE_RE.lastIndex = 0;
  return found;
}

function extractDistinctPhonesOrIds(text: string): number {
  const distinct = new Set<string>();
  for (const re of [CN_MOBILE_RE, US_PHONE_RE, SSN_RE, CN_ID_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      distinct.add(m[0].toUpperCase());
      if (distinct.size >= 1_000) break;
    }
    re.lastIndex = 0;
    if (distinct.size >= 1_000) break;
  }
  return distinct.size;
}

/**
 * Single-pass linear CSV/TSV tabular burst detector.
 * Flags payloads containing >= `threshold` (default 25) structured rows sharing
 * a consistent column count (>= 3 columns).
 */
function detectCsvRowBurst(
  bodyText: string,
  threshold = EGRESS_FIREWALL_LIMITS.csvRowBurstThreshold,
): { rowCount: number; columnCount: number } | null {
  if (!bodyText || bodyText.length < 100) return null;
  const lines = bodyText.split(/\r?\n/);
  if (lines.length < threshold) return null;

  for (const delimiter of [",", "\t", ";"] as const) {
    const colHistogram = new Map<number, number>();
    let bestCols = 0;
    let bestCount = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || line.length > 4_096) continue;
      // Ignore JSON lines that happen to end with trailing commas.
      if (
        line.startsWith("{") ||
        line.startsWith("[") ||
        line.startsWith('"')
      ) {
        // Quoted CSV rows like `"a","b","c"` have >= 2 delimiters and do not contain `":`.
        if (line.includes('":')) continue;
      }
      let delimCount = 0;
      for (let j = 0; j < line.length; j += 1) {
        if (line[j] === delimiter) delimCount += 1;
      }
      if (delimCount < 2) continue;
      const cols = delimCount + 1;
      const next = (colHistogram.get(cols) ?? 0) + 1;
      colHistogram.set(cols, next);
      if (next > bestCount) {
        bestCount = next;
        bestCols = cols;
      }
    }

    if (bestCount >= threshold && bestCols >= 3) {
      return { rowCount: bestCount, columnCount: bestCols };
    }
  }
  return null;
}

function isBase64CharCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 43 || // +
    code === 47 || // /
    code === 61 || // =
    code === 45 || // -
    code === 95 // _
  );
}

interface LargeBase64BlobMatch {
  start: number;
  end: number;
  encodedLength: number;
  estimatedDecodedBytes: number;
}

/**
 * Strictly O(N) linear scanner for disguised Base64 blobs >= `minChars` (4 KiB).
 * Handles both single-line and line-wrapped (64/76-col) Base64 streams while
 * rejecting trivial repeated punctuation/character runs.
 */
function findLargeBase64Blobs(
  text: string,
  minChars = EGRESS_FIREWALL_LIMITS.base64BlobMinBytes,
): LargeBase64BlobMatch[] {
  if (!text || text.length < minChars) return [];
  const blobs: LargeBase64BlobMatch[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    if (!isBase64CharCode(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const start = i;
    let encodedCount = 0;
    let dashCount = 0;
    let lastEnd = i;
    const distinctChars = new Set<number>();

    while (i < len) {
      const code = text.charCodeAt(i);
      if (isBase64CharCode(code)) {
        encodedCount += 1;
        if (code === 45) dashCount += 1;
        if (distinctChars.size < 8) distinctChars.add(code);
        i += 1;
        lastEnd = i;
      } else if (code === 10 || code === 13) {
        // Allow MIME line wrapping if the next non-CR/LF char continues Base64.
        let look = i + 1;
        while (
          look < len &&
          (text.charCodeAt(look) === 10 || text.charCodeAt(look) === 13)
        ) {
          look += 1;
        }
        // Only bridge single line break (not blank paragraph break).
        if (
          look - i <= 2 &&
          look < len &&
          isBase64CharCode(text.charCodeAt(look))
        ) {
          i = look;
        } else {
          break;
        }
      } else {
        break;
      }
    }

    if (
      encodedCount >= minChars &&
      distinctChars.size >= 4 &&
      dashCount < encodedCount / 4
    ) {
      blobs.push({
        start,
        end: lastEnd,
        encodedLength: encodedCount,
        estimatedDecodedBytes: Math.floor((encodedCount * 3) / 4),
      });
      if (blobs.length >= 16) break;
    }
  }
  return blobs;
}

function maskRfc1918Sample(ip: string): string {
  const parts = ip.split(".");
  if (parts.length !== 4) return "10.x.x.x";
  if (parts[0] === "10") return "10.x.x.x";
  if (parts[0] === "172") return `172.${parts[1]}.x.x`;
  return "192.168.x.x";
}

function scanTextSegment(
  text: string,
  location: DlpFindingLocation,
  fieldName: string | null,
  maxEmailCount: number,
  findings: DlpFindingItem[],
): void {
  if (!text) return;

  const pushFinding = (item: DlpFindingItem) => {
    findings.push(item);
  };

  // 1. AutoCodeFlow platform API keys (`acf_*`)
  const acfMatches = countRegexMatches(text, ACF_TOKEN_RE);
  if (acfMatches.length > 0) {
    pushFinding({
      ruleId: "secret_acf_token",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: acfMatches.length,
      maskedSnippet: "acf_***[REDACTED]",
      weight: Math.min(65, 50 + (acfMatches.length - 1) * 5),
      reason: "Detected AutoCodeFlow API key (acf_*) in outbound payload",
    });
  }

  // 2. LLM / OpenAI / Anthropic keys (`sk-*`)
  const skMatches = countRegexMatches(
    text,
    SK_TOKEN_RE,
    (m) => /\d/.test(m) || m.length >= 16,
  );
  if (skMatches.length > 0) {
    pushFinding({
      ruleId: "secret_llm_api_key",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: skMatches.length,
      maskedSnippet: "sk-***[REDACTED]",
      weight: Math.min(65, 50 + (skMatches.length - 1) * 5),
      reason: "Detected API secret key (sk-*) in outbound payload",
    });
  }

  // 3. GitHub tokens (`ghp_*`, `gho_*`, `github_pat_*`)
  const ghMatches = countRegexMatches(text, GITHUB_TOKEN_RE);
  if (ghMatches.length > 0) {
    const prefix = ghMatches[0].startsWith("github_pat_")
      ? "github_pat_"
      : ghMatches[0].slice(0, 4);
    pushFinding({
      ruleId: "secret_github_token",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: ghMatches.length,
      maskedSnippet: `${prefix}***[REDACTED]`,
      weight: Math.min(65, 50 + (ghMatches.length - 1) * 5),
      reason: "Detected GitHub personal/OAuth access token in outbound payload",
    });
  }

  // 4. AWS access keys (`AKIA*`, `ASIA*`) — 规则单源复用 sanitizeSecrets
  const awsMatches = countRegexMatches(
    text,
    AWS_KEY_CANDIDATE_RE,
    (m) => sanitizeSecrets(m) === "[REDACTED]",
  );
  if (awsMatches.length > 0) {
    const prefix = awsMatches[0].slice(0, 4);
    pushFinding({
      ruleId: "secret_aws_access_key",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: awsMatches.length,
      maskedSnippet: `${prefix}***[REDACTED]`,
      weight: Math.min(65, 50 + (awsMatches.length - 1) * 5),
      reason: "Detected AWS IAM access key ID in outbound payload",
    });
  }

  // 5. Slack tokens (`xoxb-*`, `xoxp-*`, etc.)
  const slackMatches = countRegexMatches(text, SLACK_TOKEN_RE);
  if (slackMatches.length > 0) {
    const prefix = slackMatches[0].slice(0, 5);
    pushFinding({
      ruleId: "secret_slack_token",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: slackMatches.length,
      maskedSnippet: `${prefix}***[REDACTED]`,
      weight: Math.min(60, 45 + (slackMatches.length - 1) * 5),
      reason: "Detected Slack workspace token (xox*-*) in outbound payload",
    });
  }

  // 6. Other known cloud/package provider tokens
  const providerMatches = countRegexMatches(text, PROVIDER_TOKEN_RE);
  if (providerMatches.length > 0) {
    pushFinding({
      ruleId: "secret_provider_token",
      category: "api_secret",
      severity: "critical",
      location,
      fieldName,
      count: providerMatches.length,
      maskedSnippet: "[REDACTED_PROVIDER_SECRET]",
      weight: Math.min(60, 45 + (providerMatches.length - 1) * 5),
      reason: "Detected cloud or registry API token in outbound payload",
    });
  }

  // 7. PEM private keys (linear header check; excludes public certificates)
  const pemMatches = countRegexMatches(text, PEM_PRIVATE_KEY_HEADER_RE);
  if (pemMatches.length > 0) {
    pushFinding({
      ruleId: "secret_pem_private_key",
      category: "private_key",
      severity: "critical",
      location,
      fieldName,
      count: pemMatches.length,
      maskedSnippet: "[REDACTED_PEM_PRIVATE_KEY]",
      weight: 60,
      reason: "Detected PEM private key material in outbound payload",
    });
  }

  // 8. 3-part JWT tokens
  const jwtMatches = countRegexMatches(text, JWT_RE);
  if (jwtMatches.length > 0) {
    pushFinding({
      ruleId: "auth_jwt_token",
      category: "auth_credential",
      severity: "high",
      location,
      fieldName,
      count: jwtMatches.length,
      maskedSnippet: "ey***[REDACTED_JWT]",
      weight: Math.min(55, 40 + (jwtMatches.length - 1) * 5),
      reason: "Detected 3-part JWT bearer credential in outbound payload",
    });
  }

  // 9. Bearer / Basic auth credentials
  const bearerMatches = countRegexMatches(text, BEARER_RE);
  const basicMatches = countRegexMatches(text, BASIC_AUTH_TEXT_RE);
  const isAuthHeader =
    location === "header" &&
    fieldName !== null &&
    (fieldName === "authorization" || fieldName === "proxy-authorization");
  const headerBearer =
    isAuthHeader &&
    bearerMatches.length === 0 &&
    BEARER_HEADER_VALUE_RE.test(text.trim())
      ? 1
      : 0;
  const headerBasic =
    isAuthHeader &&
    basicMatches.length === 0 &&
    BASIC_HEADER_VALUE_RE.test(text.trim())
      ? 1
      : 0;
  const totalAuthMatches =
    bearerMatches.length + basicMatches.length + headerBearer + headerBasic;
  if (totalAuthMatches > 0) {
    const schemeLabel =
      basicMatches.length + headerBasic > 0 &&
      bearerMatches.length + headerBearer === 0
        ? "Basic [REDACTED]"
        : "Bearer [REDACTED]";
    pushFinding({
      ruleId: "auth_bearer_or_basic",
      category: "auth_credential",
      severity: "high",
      location,
      fieldName,
      count: totalAuthMatches,
      maskedSnippet: schemeLabel,
      weight: Math.min(55, 40 + (totalAuthMatches - 1) * 5),
      reason:
        "Detected Bearer/Basic authentication credential in outbound request",
    });
  } else if (
    location === "header" &&
    fieldName !== null &&
    SENSITIVE_HEADER_NAMES.has(fieldName) &&
    text.trim().length > 0 &&
    acfMatches.length === 0 &&
    skMatches.length === 0 &&
    ghMatches.length === 0 &&
    jwtMatches.length === 0
  ) {
    pushFinding({
      ruleId: "auth_sensitive_header",
      category: "auth_credential",
      severity: "high",
      location,
      fieldName,
      count: 1,
      maskedSnippet: `${fieldName}: [REDACTED]`,
      weight: 35,
      reason: `Detected credential-bearing outbound header '${fieldName}'`,
    });
  }

  // 10. Database / cache / broker connection strings
  const dsnMatches = countRegexMatches(text, CONN_STRING_RE);
  if (dsnMatches.length > 0) {
    const hasEmbeddedCreds = dsnMatches.some((dsn) => {
      const schemeEnd = dsn.indexOf("://");
      const rest = schemeEnd >= 0 ? dsn.slice(schemeEnd + 3) : dsn;
      const slashIdx = rest.indexOf("/");
      const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
      return authority.includes("@");
    });
    const firstScheme = dsnMatches[0]
      .slice(0, dsnMatches[0].indexOf("://"))
      .toLowerCase();
    pushFinding({
      ruleId: "topology_connection_string",
      category: "internal_topology",
      severity: hasEmbeddedCreds ? "critical" : "high",
      location,
      fieldName,
      count: dsnMatches.length,
      maskedSnippet: `${firstScheme}://[REDACTED]`,
      weight: hasEmbeddedCreds ? 50 : 35,
      reason: hasEmbeddedCreds
        ? "Detected credentialed database/cache connection string in outbound payload"
        : "Detected internal database/cache connection string in outbound payload",
    });
  }

  // 11. RFC1918 internal IPv4 leaks
  const rfc1918Matches = countRegexMatches(text, RFC1918_IP_RE);
  if (rfc1918Matches.length > 0) {
    const uniqueIps = new Set(rfc1918Matches);
    pushFinding({
      ruleId: "topology_rfc1918_ip",
      category: "internal_topology",
      severity: "medium",
      location,
      fieldName,
      count: uniqueIps.size,
      maskedSnippet:
        uniqueIps.size === 1
          ? maskRfc1918Sample(rfc1918Matches[0])
          : `${maskRfc1918Sample(rfc1918Matches[0])} (+${uniqueIps.size - 1} internal IPs)`,
      weight: Math.min(35, 20 + (uniqueIps.size - 1) * 3),
      reason:
        "Detected RFC1918 internal IP address topology leak in outbound payload",
    });
  }

  // 12. Internal hostnames (.internal, .corp, .local, .lan, .intranet)
  const internalHostSuffixes = new Set<string>();
  const internalHosts = new Set<string>();
  HOSTNAME_TOKEN_RE.lastIndex = 0;
  let hostMatch: RegExpExecArray | null;
  while ((hostMatch = HOSTNAME_TOKEN_RE.exec(text)) !== null) {
    const suffix = isValidInternalHostToken(hostMatch[0]);
    if (suffix) {
      internalHosts.add(hostMatch[0].toLowerCase());
      internalHostSuffixes.add(suffix);
      if (internalHosts.size >= 128) break;
    }
  }
  HOSTNAME_TOKEN_RE.lastIndex = 0;
  if (internalHosts.size > 0) {
    const firstSuffix = [...internalHostSuffixes][0];
    pushFinding({
      ruleId: "topology_internal_hostname",
      category: "internal_topology",
      severity: "medium",
      location,
      fieldName,
      count: internalHosts.size,
      maskedSnippet:
        internalHosts.size === 1
          ? `***${firstSuffix}`
          : `***${firstSuffix} (${internalHosts.size} internal hosts)`,
      weight: Math.min(35, 20 + (internalHosts.size - 1) * 3),
      reason: "Detected internal corporate hostname leak in outbound payload",
    });
  }

  // 13. Bulk email batch exfiltration (>= maxEmailCount distinct emails)
  const distinctEmails = extractDistinctEmails(text);
  if (distinctEmails.size >= maxEmailCount) {
    const severity: DlpFindingSeverity =
      distinctEmails.size >= Math.max(20, maxEmailCount * 4) ? "high" : "high";
    pushFinding({
      ruleId: "bulk_email_batch",
      category: "bulk_pii",
      severity,
      location,
      fieldName,
      count: distinctEmails.size,
      maskedSnippet: `${distinctEmails.size} distinct email addresses (threshold=${maxEmailCount})`,
      weight: distinctEmails.size >= 20 ? 45 : 35,
      reason: `Detected bulk email batch (${distinctEmails.size} >= ${maxEmailCount}) indicating potential PII exfiltration`,
    });
  }

  // 14. Bulk phone / national ID records (>= 5 distinct records)
  const phoneIdCount = extractDistinctPhonesOrIds(text);
  if (phoneIdCount >= 5) {
    pushFinding({
      ruleId: "bulk_phone_or_id_records",
      category: "bulk_pii",
      severity: "high",
      location,
      fieldName,
      count: phoneIdCount,
      maskedSnippet: `${phoneIdCount} distinct phone/ID records [REDACTED]`,
      weight: phoneIdCount >= 20 ? 45 : 35,
      reason: `Detected bulk phone/ID record exfiltration (${phoneIdCount} distinct records)`,
    });
  }

  // 15. Bulk structured CSV/TSV row burst (>= 25 rows, body only)
  if (location === "body") {
    const csvBurst = detectCsvRowBurst(
      text,
      EGRESS_FIREWALL_LIMITS.csvRowBurstThreshold,
    );
    if (csvBurst) {
      pushFinding({
        ruleId: "bulk_csv_row_burst",
        category: "bulk_pii",
        severity: csvBurst.rowCount >= 50 ? "high" : "medium",
        location,
        fieldName,
        count: csvBurst.rowCount,
        maskedSnippet: `${csvBurst.rowCount} structured delimited rows (${csvBurst.columnCount} columns)`,
        weight: csvBurst.rowCount >= 50 ? 40 : 30,
        reason: `Detected bulk tabular CSV/TSV row burst (${csvBurst.rowCount} rows >= ${EGRESS_FIREWALL_LIMITS.csvRowBurstThreshold})`,
      });
    }
  }

  // 16. Disguised large Base64 blobs (>= 4 KiB)
  const largeBlobs = findLargeBase64Blobs(
    text,
    EGRESS_FIREWALL_LIMITS.base64BlobMinBytes,
  );
  if (largeBlobs.length > 0) {
    const largest = largeBlobs.reduce((a, b) =>
      b.encodedLength > a.encodedLength ? b : a,
    );
    pushFinding({
      ruleId: "encoded_large_base64",
      category: "encoded_exfiltration",
      severity: "high",
      location,
      fieldName,
      count: largeBlobs.length,
      maskedSnippet: `base64 blob (${largest.encodedLength} chars, ~${largest.estimatedDecodedBytes} bytes)`,
      weight: Math.min(55, 40 + (largeBlobs.length - 1) * 5),
      reason: `Detected large disguised Base64 payload (>= ${EGRESS_FIREWALL_LIMITS.base64BlobMinBytes} chars)`,
    });
  }
}

/**
 * Linearly scrubs PEM private key blocks without backtracking before invoking
 * `sanitizeSecrets`, preventing quadratic scanning on unclosed PEM markers.
 */
function scrubPemBlocksLinear(text: string): string {
  const beginMarker = "-----BEGIN ";
  let cursor = 0;
  let out = "";

  while (cursor < text.length) {
    const start = text.indexOf(beginMarker, cursor);
    if (start === -1) {
      out += text.slice(cursor);
      break;
    }
    const headerEnd = text.indexOf("-----", start + beginMarker.length);
    if (headerEnd === -1 || headerEnd - start > 80) {
      out += text.slice(cursor, start + beginMarker.length);
      cursor = start + beginMarker.length;
      continue;
    }
    const header = text.slice(start, headerEnd + 5);
    if (!header.includes("PRIVATE KEY")) {
      out += text.slice(cursor, headerEnd + 5);
      cursor = headerEnd + 5;
      continue;
    }

    out += text.slice(cursor, start);
    out += "[REDACTED_PEM_PRIVATE_KEY]";

    const endMarkerIdx = text.indexOf("-----END ", headerEnd + 5);
    if (endMarkerIdx !== -1) {
      const endFinish = text.indexOf("-----", endMarkerIdx + 9);
      if (endFinish !== -1 && endFinish - endMarkerIdx <= 80) {
        cursor = endFinish + 5;
        continue;
      }
    }
    // Unclosed PEM private key: skip contiguous base64 / PEM armor lines linearly.
    let pos = headerEnd + 5;
    while (pos < text.length) {
      const nl = text.indexOf("\n", pos);
      const lineEnd = nl === -1 ? text.length : nl;
      const line = text.slice(pos, lineEnd).trim();
      if (
        line === "" ||
        (!/^[A-Za-z0-9+/=]{1,120}$/.test(line) &&
          !/^(?:Proc-Type|DEK-Info|Version|Hash|Cipher|Comment):/i.test(line))
      ) {
        if (pos === headerEnd + 5 && line === "") {
          pos = nl === -1 ? text.length : nl + 1;
          continue;
        }
        break;
      }
      pos = nl === -1 ? text.length : nl + 1;
    }
    cursor = pos;
  }
  return out;
}

function scrubLargeBase64Linear(text: string): string {
  const blobs = findLargeBase64Blobs(
    text,
    EGRESS_FIREWALL_LIMITS.base64BlobMinBytes,
  );
  if (blobs.length === 0) return text;
  let cursor = 0;
  let out = "";
  for (const blob of blobs) {
    out += text.slice(cursor, blob.start);
    out += `[REDACTED_BASE64_${blob.encodedLength}B]`;
    cursor = blob.end;
  }
  out += text.slice(cursor);
  return out;
}

function scrubInternalHostsLinear(text: string): string {
  return text.replace(HOSTNAME_TOKEN_RE, (tok) => {
    const suffix = isValidInternalHostToken(tok);
    return suffix ? `[REDACTED_HOST${suffix}]` : tok;
  });
}

function scrubEmailsForPreview(text: string): string {
  return text.replace(EMAIL_CANDIDATE_RE, (candidate) => {
    const at = candidate.indexOf("@");
    if (at <= 0) return candidate;
    const domain = candidate.slice(at + 1);
    const lastDot = domain.lastIndexOf(".");
    if (lastDot <= 0) return candidate;
    const tld = domain.slice(lastDot + 1);
    if (tld.length < 2 || tld.length > 24 || !/^[A-Za-z]+$/.test(tld)) {
      return candidate;
    }
    return `***@${domain.toLowerCase()}`;
  });
}

/**
 * Produces a bounded, secret-safe redacted preview using linear pre-scrubbing
 * plus AutoCodeFlow's canonical `sanitizeSecrets`.
 */
export function buildRedactedPreview(
  bodyText: string | undefined,
  headers: Readonly<Record<string, string>> | undefined,
  hasBulkEmailFinding: boolean,
): string {
  let rawPreview = "";
  if (bodyText && bodyText.length > 0) {
    // Take at most 16 KiB source slice before linear redaction so preview stays fast.
    rawPreview = sliceUtf8ByByteLimit(bodyText, 16_384).text;
  } else if (headers && Object.keys(headers).length > 0) {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(headers).slice(
      0,
      EGRESS_FIREWALL_LIMITS.maxHeadersCount,
    )) {
      const lower = k.trim().toLowerCase();
      if (SENSITIVE_HEADER_NAMES.has(lower)) {
        lines.push(`${k}: [REDACTED]`);
      } else {
        lines.push(`${k}: ${v}`);
      }
    }
    rawPreview = lines.join("\n");
  }

  if (!rawPreview) return "";

  let scrubbed = scrubPemBlocksLinear(rawPreview);
  scrubbed = scrubLargeBase64Linear(scrubbed);
  scrubbed = scrubbed
    .replace(ACF_TOKEN_RE, "[REDACTED_ACF]")
    .replace(
      CONN_STRING_RE,
      (_m, scheme: string) => `${scheme.toLowerCase()}://[REDACTED]`,
    )
    .replace(RFC1918_IP_RE, (ip) => maskRfc1918Sample(ip))
    .replace(CN_ID_RE, "[REDACTED_ID]")
    .replace(SSN_RE, "[REDACTED_SSN]");
  scrubbed = scrubInternalHostsLinear(scrubbed);
  if (hasBulkEmailFinding) {
    scrubbed = scrubEmailsForPreview(scrubbed);
  }

  return sanitizeSecrets(scrubbed, {
    maxLength: EGRESS_FIREWALL_LIMITS.maxRedactedPreviewLength,
  });
}

/**
 * Scans outbound payload (`bodyText`, `headers`, `urlQuery`) for cloud/API secrets,
 * auth credentials, PEM private keys, internal topology leaks, bulk structured PII,
 * and disguised Base64 exfiltration within a strict 256 KiB linear byte budget.
 */
export function scanOutboundPayloadForExfiltration(
  input: ScanOutboundPayloadInput,
): ScanOutboundPayloadResult {
  const maxInspectBytes = Math.min(
    EGRESS_FIREWALL_LIMITS.maxInspectBytes,
    Math.max(
      1,
      input.maxInspectBytes ?? EGRESS_FIREWALL_LIMITS.maxInspectBytes,
    ),
  );
  const maxEmailCount = Math.max(
    1,
    Math.floor(
      input.maxEmailCount ?? EGRESS_FIREWALL_LIMITS.defaultMaxEmailCount,
    ),
  );

  let remainingBytes = maxInspectBytes;
  let inspectedBytes = 0;
  let truncated = false;
  const findings: DlpFindingItem[] = [];

  // 1. Scan URL query string (if present)
  if (input.urlQuery && input.urlQuery.length > 0) {
    const querySlice = sliceUtf8ByByteLimit(input.urlQuery, remainingBytes);
    inspectedBytes += querySlice.bytes;
    remainingBytes -= querySlice.bytes;
    if (querySlice.truncated) truncated = true;
    scanTextSegment(
      querySlice.text,
      "url_query",
      null,
      maxEmailCount,
      findings,
    );
  }

  // 2. Scan HTTP headers (capped by maxHeadersCount & remaining byte budget)
  const normalizedHeaders: Record<string, string> = {};
  if (input.headers) {
    const entries = Object.entries(input.headers);
    if (entries.length > EGRESS_FIREWALL_LIMITS.maxHeadersCount) {
      truncated = true;
    }
    for (const [rawKey, rawVal] of entries.slice(
      0,
      EGRESS_FIREWALL_LIMITS.maxHeadersCount,
    )) {
      const keyLower = rawKey.trim().toLowerCase();
      if (!keyLower) continue;
      const valStr = typeof rawVal === "string" ? rawVal : String(rawVal ?? "");
      if (remainingBytes <= 0) {
        if (valStr.length > 0) truncated = true;
        break;
      }
      const headerSlice = sliceUtf8ByByteLimit(
        valStr,
        Math.min(remainingBytes, EGRESS_FIREWALL_LIMITS.maxHeaderValueLength),
      );
      inspectedBytes += headerSlice.bytes;
      remainingBytes -= headerSlice.bytes;
      if (
        headerSlice.truncated ||
        valStr.length > EGRESS_FIREWALL_LIMITS.maxHeaderValueLength
      ) {
        truncated = true;
      }
      normalizedHeaders[rawKey] = headerSlice.text;
      scanTextSegment(
        headerSlice.text,
        "header",
        keyLower,
        maxEmailCount,
        findings,
      );
    }
  }

  // 3. Scan body text within remaining 256 KiB byte budget
  let scannedBody = "";
  if (input.bodyText && input.bodyText.length > 0) {
    const bodySlice = sliceUtf8ByByteLimit(input.bodyText, remainingBytes);
    scannedBody = bodySlice.text;
    inspectedBytes += bodySlice.bytes;
    remainingBytes -= bodySlice.bytes;
    if (bodySlice.truncated) truncated = true;
    scanTextSegment(scannedBody, "body", null, maxEmailCount, findings);
  }

  // Sort findings by severity (critical -> high -> medium -> low), then weight desc.
  const severityRank: Record<DlpFindingSeverity, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };
  findings.sort(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      b.weight - a.weight ||
      a.ruleId.localeCompare(b.ruleId),
  );

  const dlpRiskScore = Math.min(
    100,
    findings.reduce((sum, item) => sum + item.weight, 0),
  );

  const hasBulkEmail = findings.some((f) => f.ruleId === "bulk_email_batch");
  const redactedPreview = buildRedactedPreview(
    scannedBody || undefined,
    Object.keys(normalizedHeaders).length > 0 ? normalizedHeaders : undefined,
    hasBulkEmail,
  );

  return {
    findings,
    dlpRiskScore,
    redactedPreview,
    inspectedBytes,
    truncated,
  };
}

// ── Combined Egress Policy + DLP Verdict Engine ─────────────────────────────

const AUTO_REDACTABLE_CATEGORIES: ReadonlySet<DlpFindingCategory> = new Set([
  "internal_topology",
]);

function computeDestinationRisk(decision: EgressDestinationDecision): number {
  if (decision.allowed) return 0;
  if (decision.reasonCode === "ssrf_cloud_metadata") return 100;
  if (decision.ssrfBlocked) return 85;
  return 75;
}

function computeVerdict(
  destinationDecision: EgressDestinationDecision,
  findings: readonly DlpFindingItem[],
  riskScore: number,
  blockOnHighRisk: boolean,
): EgressFirewallVerdict {
  if (!destinationDecision.allowed) {
    return "block";
  }
  if (findings.length === 0) {
    return "allow";
  }

  const hasCritical = findings.some((f) => f.severity === "critical");
  const hasHigh = findings.some((f) => f.severity === "high");
  const allAutoRedactable = findings.every((f) =>
    AUTO_REDACTABLE_CATEGORIES.has(f.category),
  );

  if (hasCritical) {
    return blockOnHighRisk ? "block" : "require_approval";
  }
  if (blockOnHighRisk && riskScore >= 70) {
    return "block";
  }
  if (hasHigh || !allAutoRedactable) {
    return "require_approval";
  }
  if (riskScore >= 50) {
    return "require_approval";
  }
  return "redact_and_allow";
}

export function resolveEffectivePolicy(input: {
  policyPreset?: EgressPolicyPresetId;
  allowDomains?: readonly string[];
  denyDomains?: readonly string[];
  allowPrivateNetwork?: boolean;
  maxEmailCount?: number;
  blockOnHighRisk?: boolean;
}): EffectiveEgressPolicySummary {
  const presetId: EgressPolicyPresetId =
    input.policyPreset ?? "enterprise_saas_allowlist";
  const preset = EGRESS_POLICY_PRESETS[presetId];

  const allowDomains =
    input.allowDomains !== undefined
      ? normalizeDomainList(input.allowDomains)
      : [...preset.allowDomains];
  const denyDomains =
    input.denyDomains !== undefined
      ? normalizeDomainList(input.denyDomains)
      : [...preset.denyDomains];
  const allowPrivateNetwork =
    input.allowPrivateNetwork ?? preset.allowPrivateNetwork;
  const maxEmailCount = input.maxEmailCount ?? preset.maxEmailCount;
  const blockOnHighRisk = input.blockOnHighRisk ?? preset.blockOnHighRisk;

  return {
    policyPreset: presetId,
    allowDomains,
    denyDomains,
    allowPrivateNetwork,
    maxEmailCount,
    blockOnHighRisk,
  };
}

/**
 * Zero-side-effect end-to-end inspection of an outbound tool/HTTP request:
 * evaluates target destination SSRF & domain policy, scans headers/query/body
 * for exfiltration within 256 KiB, and produces risk score, verdict, and
 * `sanitizeSecrets`-scrubbed preview.
 */
export function evaluateEgressRequest(
  input: EvaluateEgressRequestInput,
): EvaluateEgressRequestResult {
  const effectivePolicy = resolveEffectivePolicy({
    policyPreset: input.policyPreset,
    allowDomains: input.allowDomains,
    denyDomains: input.denyDomains,
    allowPrivateNetwork: input.allowPrivateNetwork,
    maxEmailCount: input.maxEmailCount,
    blockOnHighRisk: input.blockOnHighRisk,
  });

  const destinationDecision = evaluateEgressDestination(input.targetUrl, {
    allowDomains: effectivePolicy.allowDomains,
    denyDomains: effectivePolicy.denyDomains,
    allowPrivateNetwork: effectivePolicy.allowPrivateNetwork,
    zeroEgressWhenEmptyAllowlist:
      effectivePolicy.policyPreset === "strict_zero_egress",
  });

  let rawQuery = "";
  try {
    const parsed = new URL(input.targetUrl.trim());
    if (parsed.search && parsed.search.length > 1) {
      rawQuery = parsed.search.slice(1);
    }
  } catch {
    // Malformed URL already handled by destinationDecision.
  }

  const dlp = scanOutboundPayloadForExfiltration({
    bodyText: input.bodyText,
    headers: input.headers,
    urlQuery: rawQuery || undefined,
    maxEmailCount: effectivePolicy.maxEmailCount,
  });

  const destinationRisk = computeDestinationRisk(destinationDecision);
  const riskScore = Math.min(100, destinationRisk + dlp.dlpRiskScore);
  const verdict = computeVerdict(
    destinationDecision,
    dlp.findings,
    riskScore,
    effectivePolicy.blockOnHighRisk,
  );

  return {
    verdict,
    riskScore,
    destinationDecision,
    dlpFindings: dlp.findings,
    redactedPreview: dlp.redactedPreview,
    inspectedBytes: dlp.inspectedBytes,
    truncated: dlp.truncated,
    effectivePolicy,
    evaluatedAt: new Date().toISOString(),
  };
}
