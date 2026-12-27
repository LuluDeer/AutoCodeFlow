// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 938 > 900、validateEgressProxyConfig@L679 函数体 376 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { isLoopbackHostname } from "../../../common/utils/address-category.util";
import { evaluateOutboundPosture } from "../../../common/utils/outbound-posture.util";
import {
  classifyAddressRisk,
  isMetadataAddress,
  normalizeIpForClassification,
  type AddressRisk,
} from "../../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

export interface ValidateEgressProxyInput {
  proxyUrl: string;
  allowedUrls?: readonly string[];
  deniedUrls?: readonly string[];
  customCaPem?: string;
  allowPrivateNetwork?: boolean;
  noProxyHosts?: readonly string[];
}

export interface ProxyValidationIssue {
  code: string;
  severity: "error" | "warn";
  field:
    "proxyUrl" | "customCaPem" | "allowedUrls" | "deniedUrls" | "noProxyHosts";
  message: string;
}

export interface ProxyUrlValidation {
  valid: boolean;
  sanitizedUrl: string;
  protocol: string | null;
  host: string | null;
  port: number | null;
  hasCredentials: boolean;
  addressRisk: string | null;
  isMetadata: boolean;
  ssrfBlocked: boolean;
}

export interface CustomCaCertificateSummary {
  index: number;
  subject: string;
  issuer: string;
  fingerprint256: string;
  validFrom: string;
  validTo: string;
  isCa: boolean;
  expired: boolean;
  notYetValid: boolean;
}

export interface CustomCaValidation {
  provided: boolean;
  valid: boolean;
  certificateCount: number;
  certificates: CustomCaCertificateSummary[];
  errors: string[];
  warnings: string[];
}

export type ProxyMatchedRule =
  | "allow_list"
  | "explicit_deny_rule"
  | "deny_list_conflict"
  | "ssrf_metadata_guard"
  | "ssrf_address_policy"
  | "unsupported_protocol"
  | "invalid_url";

export interface ProxyTargetEvaluation {
  inputIndex: number;
  list: "allowedUrls" | "deniedUrls";
  sanitizedUrl: string;
  host: string | null;
  protocol: string | null;
  addressRisk: string | null;
  isMetadata: boolean;
  ssrfBlocked: boolean;
  expectedAction: "allow" | "deny";
  effectiveAction: "allow" | "deny";
  routing: "via_proxy" | "direct_bypass" | "blocked";
  matchedRule: ProxyMatchedRule;
  passed: boolean;
  reason: string;
}

export interface ValidateEgressProxySummary {
  totalEvaluated: number;
  passed: number;
  failed: number;
  ssrfBlocked: number;
  errorCount: number;
  warningCount: number;
}

export interface ValidateEgressProxyResult {
  valid: boolean;
  checkedAt: string;
  allowPrivateNetwork: boolean;
  proxy: ProxyUrlValidation;
  customCa: CustomCaValidation;
  evaluations: ProxyTargetEvaluation[];
  summary: ValidateEgressProxySummary;
  issues: ProxyValidationIssue[];
}

const ALLOWED_PROXY_PROTOCOLS: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "socks5:",
  "socks5h:",
]);

const DEFAULT_PROXY_PORTS: Readonly<Record<string, number>> = {
  "http:": 80,
  "https:": 443,
  "socks5:": 1080,
  "socks5h:": 1080,
};

const ALLOWED_TARGET_PROTOCOLS: ReadonlySet<string> = new Set([
  "http:",
  "https:",
]);

/**
 * Cloud metadata IPs & hostnames beyond the generated `METADATA_ADDRESSES` table
 * (covers AWS/Azure/GCP/ECS link-local & IPv6 IMDS plus provider metadata FQDNs).
 */
const EXTRA_CLOUD_METADATA_IPS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "169.254.169.253",
  "fd00:ec2::254",
]);

const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.com",
  "metadata.azure.internal",
  "instance-data",
  "instance-data.ec2.internal",
  "metadata.tencentyun.com",
  "metadata.packet.net",
]);

/** Proxy host risk categories that are ALWAYS blocked for a corporate egress proxy. */
const BLOCKED_PROXY_HOST_RISKS: ReadonlySet<AddressRisk> = new Set([
  "link-local",
  "unspecified",
  "multicast",
  "reserved",
]);

const PEM_PRIVATE_KEY_HEADER_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/i;
const PEM_CERT_BLOCK_RE =
  /-----BEGIN CERTIFICATE-----\r?\n([\s\S]*?)\r?\n-----END CERTIFICATE-----/g;
const PEM_BEGIN_ANY_RE = /-----BEGIN ([A-Z0-9 ]+)-----/g;
const PEM_END_ANY_RE = /-----END ([A-Z0-9 ]+)-----/g;
const BASE64_BODY_RE = /^[A-Za-z0-9+/=\r\n\s]+$/;

const MAX_CUSTOM_CA_CERTIFICATES = 20;

interface ParsedDenyRule {
  host: string;
  port: string;
  pathPrefix: string;
}

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function defaultPortForProtocol(protocol: string): number | null {
  return DEFAULT_PROXY_PORTS[protocol] ?? null;
}

/**
 * Formats a parsed URL with ALL credentials, query parameters, and fragments
 * stripped so basic-auth usernames/passwords or query tokens can never leak.
 */
function formatSanitizedParsedUrl(
  parsed: URL,
  hasCredentials: boolean,
): string {
  const hostPart = parsed.host.toLowerCase();
  const userinfo = hasCredentials ? "[REDACTED]@" : "";
  const pathname =
    parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
  return `${parsed.protocol}//${userinfo}${hostPart}${pathname}`;
}

/**
 * Safe URL parser that NEVER echoes raw credentials or malformed raw strings.
 */
function tryParseUrlSafe(raw: string): {
  parsed: URL | null;
  hasCredentials: boolean;
  sanitizedUrl: string;
} {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return { parsed: null, hasCredentials: false, sanitizedUrl: "[EMPTY_URL]" };
  }
  try {
    const parsed = new URL(trimmed);
    const hasCredentials = Boolean(parsed.username || parsed.password);
    return {
      parsed,
      hasCredentials,
      sanitizedUrl: formatSanitizedParsedUrl(parsed, hasCredentials),
    };
  } catch {
    return {
      parsed: null,
      hasCredentials: trimmed.includes("@"),
      sanitizedUrl: "[INVALID_URL]",
    };
  }
}

/**
 * Unified cloud metadata target check covering:
 * - Contract `METADATA_ADDRESSES` (`isMetadataAddress`)
 * - AWS/Azure/GCP IPv4/IPv6 IMDS (`169.254.169.254`, `fd00:ec2::254`, IPv4-mapped IPv6)
 * - Cloud metadata hostnames (`metadata.google.internal`, `metadata.goog`, etc.)
 */
export function isCloudMetadataTarget(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (!host) return false;
  if (isMetadataAddress(host)) return true;
  if (CLOUD_METADATA_HOSTNAMES.has(host)) return true;
  if (host.endsWith(".metadata.google.internal")) return true;
  const normalizedIp = normalizeIpForClassification(host).toLowerCase();
  if (EXTRA_CLOUD_METADATA_IPS.has(normalizedIp)) return true;
  return false;
}

function classifyHostSsrf(
  host: string,
  allowPrivateNetwork: boolean,
): {
  addressRisk: string | null;
  isMetadata: boolean;
  ssrfBlocked: boolean;
  reason: string;
} {
  const normalized = normalizeHost(host);
  if (!normalized) {
    return {
      addressRisk: null,
      isMetadata: false,
      ssrfBlocked: true,
      reason: "empty host",
    };
  }

  if (isCloudMetadataTarget(normalized)) {
    return {
      addressRisk: isIP(normalized)
        ? (classifyAddressRisk(normalized) ?? "restricted")
        : "restricted",
      isMetadata: true,
      ssrfBlocked: true,
      reason: "cloud metadata address is unconditionally blocked",
    };
  }

  if (isLoopbackHostname(normalized)) {
    return {
      addressRisk: "loopback",
      isMetadata: false,
      ssrfBlocked: true,
      reason: "loopback hostname is blocked by outbound SSRF guard",
    };
  }

  if (isIP(normalized)) {
    const risk = classifyAddressRisk(normalized);
    const verdict = evaluateOutboundPosture({
      risk,
      metadata: false,
      allowPrivateNetwork,
      posture: "webhook",
    });
    if (!verdict.allowed) {
      return {
        addressRisk: verdict.risk,
        isMetadata: false,
        ssrfBlocked: true,
        reason: `address category '${verdict.risk}' denied (allowPrivateNetwork=${String(allowPrivateNetwork)})`,
      };
    }
    return {
      addressRisk: verdict.risk,
      isMetadata: false,
      ssrfBlocked: false,
      reason:
        verdict.reason === "private_allowed"
          ? "private LAN target allowed under allowPrivateNetwork=true"
          : "public IP target allowed by SSRF posture",
    };
  }

  return {
    addressRisk: "hostname",
    isMetadata: false,
    ssrfBlocked: false,
    reason: "hostname syntax accepted (runtime DNS pinning applies on connect)",
  };
}

function sanitizeCertDn(dn: string): string {
  return sanitizeSecrets(dn.replace(/\r?\n+/g, ", ").trim(), {
    maxLength: 256,
  });
}

function validateCustomCaPem(
  rawPem: string | undefined,
  nowMs: number,
  issues: ProxyValidationIssue[],
): CustomCaValidation {
  if (rawPem === undefined || rawPem === null || rawPem.trim().length === 0) {
    return {
      provided: false,
      valid: true,
      certificateCount: 0,
      certificates: [],
      errors: [],
      warnings: [],
    };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const certificates: CustomCaCertificateSummary[] = [];
  const trimmed = rawPem.trim();

  // 1. Hard reject any private key material — custom CA bundles must hold public certs only.
  if (PEM_PRIVATE_KEY_HEADER_RE.test(trimmed)) {
    const msg =
      "customCaPem contains a PRIVATE KEY block; supply only public CA certificates (BEGIN CERTIFICATE)";
    errors.push(msg);
    issues.push({
      code: "CA_PEM_CONTAINS_PRIVATE_KEY",
      severity: "error",
      field: "customCaPem",
      message: msg,
    });
    return {
      provided: true,
      valid: false,
      certificateCount: 0,
      certificates: [],
      errors,
      warnings,
    };
  }

  // 2. Check BEGIN/END marker balance and reject unknown PEM block types.
  const beginLabels = Array.from(trimmed.matchAll(PEM_BEGIN_ANY_RE)).map(
    (m) => m[1],
  );
  const endLabels = Array.from(trimmed.matchAll(PEM_END_ANY_RE)).map(
    (m) => m[1],
  );
  if (beginLabels.length === 0 || endLabels.length === 0) {
    const msg =
      "customCaPem does not contain valid -----BEGIN CERTIFICATE----- / -----END CERTIFICATE----- PEM markers";
    errors.push(msg);
    issues.push({
      code: "CA_PEM_NO_CERTIFICATES",
      severity: "error",
      field: "customCaPem",
      message: msg,
    });
    return {
      provided: true,
      valid: false,
      certificateCount: 0,
      certificates: [],
      errors,
      warnings,
    };
  }

  const nonCertLabels = [...beginLabels, ...endLabels].filter(
    (label) => label !== "CERTIFICATE",
  );
  if (nonCertLabels.length > 0 || beginLabels.length !== endLabels.length) {
    const msg =
      "customCaPem has unbalanced or non-CERTIFICATE PEM headers; verify every BEGIN/END CERTIFICATE block";
    errors.push(msg);
    issues.push({
      code: "CA_PEM_MALFORMED_STRUCTURE",
      severity: "error",
      field: "customCaPem",
      message: msg,
    });
    return {
      provided: true,
      valid: false,
      certificateCount: 0,
      certificates: [],
      errors,
      warnings,
    };
  }

  // 3. Extract blocks and parse each via Node's native X509Certificate parser.
  const blocks = Array.from(trimmed.matchAll(PEM_CERT_BLOCK_RE));
  if (blocks.length === 0 || blocks.length !== beginLabels.length) {
    const msg =
      "customCaPem contains malformed or empty PEM certificate blocks";
    errors.push(msg);
    issues.push({
      code: "CA_PEM_MALFORMED_STRUCTURE",
      severity: "error",
      field: "customCaPem",
      message: msg,
    });
    return {
      provided: true,
      valid: false,
      certificateCount: 0,
      certificates: [],
      errors,
      warnings,
    };
  }

  if (blocks.length > MAX_CUSTOM_CA_CERTIFICATES) {
    const msg = `customCaPem exceeds maximum certificate limit (${blocks.length} > ${MAX_CUSTOM_CA_CERTIFICATES})`;
    errors.push(msg);
    issues.push({
      code: "CA_PEM_TOO_MANY_CERTIFICATES",
      severity: "error",
      field: "customCaPem",
      message: msg,
    });
    return {
      provided: true,
      valid: false,
      certificateCount: blocks.length,
      certificates: [],
      errors,
      warnings,
    };
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const fullBlock = blocks[i][0];
    const body = blocks[i][1];
    const certIndex = i + 1;

    if (!BASE64_BODY_RE.test(body)) {
      const msg = `Certificate #${certIndex} contains non-base64 characters in PEM body`;
      errors.push(msg);
      issues.push({
        code: "CA_PEM_INVALID_BASE64",
        severity: "error",
        field: "customCaPem",
        message: msg,
      });
      continue;
    }

    const compactB64 = body.replace(/\s+/g, "");
    if (compactB64.length < 44) {
      const msg = `Certificate #${certIndex} PEM body is too short to be a valid X.509 certificate`;
      errors.push(msg);
      issues.push({
        code: "CA_PEM_PARSE_FAILED",
        severity: "error",
        field: "customCaPem",
        message: msg,
      });
      continue;
    }

    try {
      const parsedCert = new X509Certificate(fullBlock);
      const validFromMs = Date.parse(parsedCert.validFrom);
      const validToMs = Date.parse(parsedCert.validTo);
      const expired = Number.isFinite(validToMs) && validToMs <= nowMs;
      const notYetValid = Number.isFinite(validFromMs) && validFromMs > nowMs;

      certificates.push({
        index: certIndex,
        subject: sanitizeCertDn(parsedCert.subject),
        issuer: sanitizeCertDn(parsedCert.issuer),
        fingerprint256: parsedCert.fingerprint256
          .replace(/:/g, "")
          .toLowerCase(),
        validFrom: Number.isFinite(validFromMs)
          ? new Date(validFromMs).toISOString()
          : parsedCert.validFrom,
        validTo: Number.isFinite(validToMs)
          ? new Date(validToMs).toISOString()
          : parsedCert.validTo,
        isCa: parsedCert.ca,
        expired,
        notYetValid,
      });

      if (expired) {
        const msg = `Certificate #${certIndex} has expired (validTo=${parsedCert.validTo})`;
        errors.push(msg);
        issues.push({
          code: "CA_PEM_EXPIRED",
          severity: "error",
          field: "customCaPem",
          message: msg,
        });
      }

      if (notYetValid) {
        const msg = `Certificate #${certIndex} is not yet valid (validFrom=${parsedCert.validFrom})`;
        warnings.push(msg);
        issues.push({
          code: "CA_PEM_NOT_YET_VALID",
          severity: "warn",
          field: "customCaPem",
          message: msg,
        });
      }

      if (!parsedCert.ca) {
        const msg = `Certificate #${certIndex} does not carry CA:TRUE Basic Constraints`;
        warnings.push(msg);
        issues.push({
          code: "CA_PEM_NOT_CA_BASIC_CONSTRAINTS",
          severity: "warn",
          field: "customCaPem",
          message: msg,
        });
      }
    } catch {
      const msg = `Certificate #${certIndex} failed X.509 ASN.1 structure validation`;
      errors.push(msg);
      issues.push({
        code: "CA_PEM_PARSE_FAILED",
        severity: "error",
        field: "customCaPem",
        message: msg,
      });
    }
  }

  return {
    provided: true,
    valid: errors.length === 0 && certificates.length > 0,
    certificateCount: certificates.length,
    certificates,
    errors,
    warnings,
  };
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function matchesIpv4Cidr(ip: string, cidr: string): boolean {
  const slash = cidr.indexOf("/");
  if (slash <= 0) return false;
  const network = cidr.slice(0, slash);
  const prefixLen = Number(cidr.slice(slash + 1));
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > 32) {
    return false;
  }
  const ipNum = ipv4ToUint32(ip);
  const netNum = ipv4ToUint32(network);
  if (ipNum === null || netNum === null) return false;
  if (prefixLen === 0) return true;
  const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function matchesNoProxy(
  host: string,
  port: string,
  noProxyHosts: readonly string[],
): boolean {
  const normalizedHost = normalizeHost(host);
  if (!normalizedHost || noProxyHosts.length === 0) return false;

  for (const rawPattern of noProxyHosts) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern === "*") return true;

    // IPv4 CIDR bypass rule (e.g. `10.0.0.0/8`).
    if (pattern.includes("/") && isIP(normalizedHost) === 4) {
      if (matchesIpv4Cidr(normalizedHost, pattern)) return true;
      continue;
    }

    // Optional `host:port` bypass entry.
    let patternHost = pattern;
    let patternPort = "";
    if (!pattern.startsWith("[")) {
      const colonIdx = pattern.indexOf(":");
      if (colonIdx > 0 && pattern.indexOf(":", colonIdx + 1) === -1) {
        patternHost = pattern.slice(0, colonIdx);
        patternPort = pattern.slice(colonIdx + 1);
      }
    }
    if (patternPort && port && patternPort !== port) continue;

    // Leading wildcard `*.corp.internal` or `.corp.internal`.
    if (patternHost.startsWith("*.")) {
      const suffix = patternHost.slice(1); // `.corp.internal`
      if (normalizedHost.endsWith(suffix)) return true;
      continue;
    }
    if (patternHost.startsWith(".")) {
      const bare = patternHost.slice(1);
      if (normalizedHost === bare || normalizedHost.endsWith(patternHost)) {
        return true;
      }
      continue;
    }

    if (normalizedHost === normalizeHost(patternHost)) return true;
  }

  return false;
}

function matchesDenyRule(
  parsed: URL,
  rules: readonly ParsedDenyRule[],
): boolean {
  const targetHost = normalizeHost(parsed.hostname);
  const targetPort = parsed.port || "";
  const targetPath = parsed.pathname || "/";

  for (const rule of rules) {
    if (targetHost !== rule.host) continue;
    if (rule.port && rule.port !== targetPort) continue;
    if (rule.pathPrefix === "/" || targetPath === rule.pathPrefix) return true;
    const prefixWithSlash = rule.pathPrefix.endsWith("/")
      ? rule.pathPrefix
      : `${rule.pathPrefix}/`;
    if (targetPath.startsWith(prefixWithSlash)) return true;
  }
  return false;
}

/**
 * Pure pre-deploy corporate egress proxy validator.
 *
 * Performs static syntax, protocol, SSRF/metadata, X.509 PEM CA structure, and
 * dry-run allow/deny host-rule evaluation with zero outbound network calls and
 * zero proxy basic-auth credential leakage.
 */
export function validateEgressProxyConfig(
  input: ValidateEgressProxyInput,
  now: Date = new Date(),
): ValidateEgressProxyResult {
  const issues: ProxyValidationIssue[] = [];
  const allowPrivateNetwork = input.allowPrivateNetwork === true;
  const noProxyHosts = (input.noProxyHosts ?? [])
    .map((h) => String(h ?? "").trim())
    .filter((h) => h.length > 0);

  // ── 1. Validate proxy URL ──────────────────────────────────────────────────
  const proxyParsed = tryParseUrlSafe(input.proxyUrl);
  let proxyValidation: ProxyUrlValidation;

  if (!proxyParsed.parsed) {
    const msg =
      "proxyUrl is not a valid URL (expected http://, https://, socks5://, or socks5h://)";
    issues.push({
      code: "PROXY_URL_INVALID",
      severity: "error",
      field: "proxyUrl",
      message: msg,
    });
    proxyValidation = {
      valid: false,
      sanitizedUrl: proxyParsed.sanitizedUrl,
      protocol: null,
      host: null,
      port: null,
      hasCredentials: proxyParsed.hasCredentials,
      addressRisk: null,
      isMetadata: false,
      ssrfBlocked: false,
    };
  } else {
    const parsed = proxyParsed.parsed;
    const protocol = parsed.protocol.toLowerCase();
    const host = normalizeHost(parsed.hostname);
    const portNum = parsed.port
      ? Number(parsed.port)
      : defaultPortForProtocol(protocol);

    let proxyValid = true;
    let ssrfBlocked = false;
    let isMetadata = false;
    let addressRisk: string | null = null;

    if (!ALLOWED_PROXY_PROTOCOLS.has(protocol)) {
      proxyValid = false;
      issues.push({
        code: "PROXY_PROTOCOL_UNSUPPORTED",
        severity: "error",
        field: "proxyUrl",
        message: `Unsupported proxy protocol '${protocol}'; allowed protocols are http:, https:, socks5:, socks5h:`,
      });
    }

    if (!host) {
      proxyValid = false;
      issues.push({
        code: "PROXY_HOST_MISSING",
        severity: "error",
        field: "proxyUrl",
        message: "proxyUrl must include a non-empty hostname or IP address",
      });
    }

    if (
      portNum === null ||
      !Number.isInteger(portNum) ||
      portNum < 1 ||
      portNum > 65535
    ) {
      proxyValid = false;
      issues.push({
        code: "PROXY_PORT_INVALID",
        severity: "error",
        field: "proxyUrl",
        message: "proxyUrl port must be a valid TCP port in range 1..65535",
      });
    }

    if (protocol === "http:" && proxyParsed.hasCredentials) {
      issues.push({
        code: "PROXY_PLAINTEXT_CREDENTIALS",
        severity: "warn",
        field: "proxyUrl",
        message:
          "Proxy uses plaintext http:// with embedded basic-auth credentials; prefer https:// or secret-injected auth",
      });
    }

    if (host) {
      if (isCloudMetadataTarget(host)) {
        proxyValid = false;
        ssrfBlocked = true;
        isMetadata = true;
        addressRisk = isIP(host)
          ? (classifyAddressRisk(host) ?? "restricted")
          : "restricted";
        issues.push({
          code: "PROXY_SSRF_METADATA_BLOCKED",
          severity: "error",
          field: "proxyUrl",
          message:
            "proxyUrl targets a cloud metadata endpoint, which is unconditionally blocked by SSRF policy",
        });
      } else if (isLoopbackHostname(host)) {
        addressRisk = "loopback";
        issues.push({
          code: "PROXY_LOOPBACK_HOST",
          severity: "warn",
          field: "proxyUrl",
          message:
            "proxyUrl points to loopback; only valid when a local sidecar proxy runs in the same network namespace",
        });
      } else if (isIP(host)) {
        const risk = classifyAddressRisk(host);
        addressRisk = risk ?? "public";
        if (risk && BLOCKED_PROXY_HOST_RISKS.has(risk)) {
          proxyValid = false;
          ssrfBlocked = true;
          issues.push({
            code: "PROXY_SSRF_BLOCKED_ADDRESS",
            severity: "error",
            field: "proxyUrl",
            message: `proxyUrl IP belongs to blocked address category '${risk}'`,
          });
        } else if (risk === "loopback") {
          issues.push({
            code: "PROXY_LOOPBACK_HOST",
            severity: "warn",
            field: "proxyUrl",
            message:
              "proxyUrl points to loopback IP; only valid for a co-located sidecar proxy",
          });
        }
      } else {
        addressRisk = "hostname";
      }
    }

    proxyValidation = {
      valid: proxyValid,
      sanitizedUrl: proxyParsed.sanitizedUrl,
      protocol,
      host: host || null,
      port: portNum,
      hasCredentials: proxyParsed.hasCredentials,
      addressRisk,
      isMetadata,
      ssrfBlocked,
    };
  }

  // ── 2. Validate optional custom CA PEM ────────────────────────────────────
  const customCa = validateCustomCaPem(
    input.customCaPem,
    now.getTime(),
    issues,
  );

  // ── 3. Collect explicit deny host-rules from deniedUrls[] ─────────────────
  const denyRules: ParsedDenyRule[] = [];
  const rawDenied = input.deniedUrls ?? [];
  for (const rawUrl of rawDenied) {
    const parsedEntry = tryParseUrlSafe(rawUrl);
    if (!parsedEntry.parsed) continue;
    const host = normalizeHost(parsedEntry.parsed.hostname);
    if (!host) continue;
    denyRules.push({
      host,
      port: parsedEntry.parsed.port || "",
      pathPrefix: parsedEntry.parsed.pathname || "/",
    });
  }

  // ── 4. Dry-run evaluate allowedUrls[] and deniedUrls[] ────────────────────
  const evaluations: ProxyTargetEvaluation[] = [];

  const evaluateTarget = (
    rawUrl: string,
    inputIndex: number,
    list: "allowedUrls" | "deniedUrls",
  ): ProxyTargetEvaluation => {
    const expectedAction: "allow" | "deny" =
      list === "allowedUrls" ? "allow" : "deny";
    const parsedEntry = tryParseUrlSafe(rawUrl);

    if (!parsedEntry.parsed) {
      issues.push({
        code:
          list === "allowedUrls" ? "ALLOWED_URL_INVALID" : "DENIED_URL_INVALID",
        severity: "error",
        field: list,
        message: `${list}[${inputIndex}] is not a valid URL`,
      });
      return {
        inputIndex,
        list,
        sanitizedUrl: parsedEntry.sanitizedUrl,
        host: null,
        protocol: null,
        addressRisk: null,
        isMetadata: false,
        ssrfBlocked: false,
        expectedAction,
        effectiveAction: "deny",
        routing: "blocked",
        matchedRule: "invalid_url",
        passed: false,
        reason: "URL syntax is invalid",
      };
    }

    const parsed = parsedEntry.parsed;
    const protocol = parsed.protocol.toLowerCase();
    const host = normalizeHost(parsed.hostname);

    if (!ALLOWED_TARGET_PROTOCOLS.has(protocol)) {
      const passed = expectedAction === "deny";
      if (!passed) {
        issues.push({
          code: "ALLOWED_URL_UNSUPPORTED_PROTOCOL",
          severity: "error",
          field: list,
          message: `${list}[${inputIndex}] (${parsedEntry.sanitizedUrl}) uses unsupported protocol '${protocol}'; only http:/https: are permitted`,
        });
      }
      return {
        inputIndex,
        list,
        sanitizedUrl: parsedEntry.sanitizedUrl,
        host: host || null,
        protocol,
        addressRisk: null,
        isMetadata: false,
        ssrfBlocked: false,
        expectedAction,
        effectiveAction: "deny",
        routing: "blocked",
        matchedRule: "unsupported_protocol",
        passed,
        reason: `protocol '${protocol}' is not permitted for outbound HTTP(S) egress`,
      };
    }

    const ssrf = classifyHostSsrf(host, allowPrivateNetwork);
    if (ssrf.ssrfBlocked) {
      const matchedRule: ProxyMatchedRule = ssrf.isMetadata
        ? "ssrf_metadata_guard"
        : "ssrf_address_policy";
      const passed = expectedAction === "deny";
      if (!passed) {
        issues.push({
          code: ssrf.isMetadata
            ? "ALLOWED_URL_SSRF_METADATA_BLOCKED"
            : "ALLOWED_URL_SSRF_BLOCKED",
          severity: "error",
          field: list,
          message: `${list}[${inputIndex}] (${parsedEntry.sanitizedUrl}) is blocked by SSRF guard: ${ssrf.reason}`,
        });
      }
      return {
        inputIndex,
        list,
        sanitizedUrl: parsedEntry.sanitizedUrl,
        host,
        protocol,
        addressRisk: ssrf.addressRisk,
        isMetadata: ssrf.isMetadata,
        ssrfBlocked: true,
        expectedAction,
        effectiveAction: "deny",
        routing: "blocked",
        matchedRule,
        passed,
        reason: ssrf.reason,
      };
    }

    if (list === "deniedUrls") {
      return {
        inputIndex,
        list,
        sanitizedUrl: parsedEntry.sanitizedUrl,
        host,
        protocol,
        addressRisk: ssrf.addressRisk,
        isMetadata: false,
        ssrfBlocked: false,
        expectedAction: "deny",
        effectiveAction: "deny",
        routing: "blocked",
        matchedRule: "explicit_deny_rule",
        passed: true,
        reason: "matched explicit egress deny rule",
      };
    }

    // `allowedUrls` entry: deny-takes-precedence conflict check against `deniedUrls`.
    if (matchesDenyRule(parsed, denyRules)) {
      issues.push({
        code: "ALLOWED_URL_CONFLICTS_WITH_DENY_RULE",
        severity: "error",
        field: "allowedUrls",
        message: `allowedUrls[${inputIndex}] (${parsedEntry.sanitizedUrl}) conflicts with an explicit rule in deniedUrls (deny takes precedence)`,
      });
      return {
        inputIndex,
        list,
        sanitizedUrl: parsedEntry.sanitizedUrl,
        host,
        protocol,
        addressRisk: ssrf.addressRisk,
        isMetadata: false,
        ssrfBlocked: false,
        expectedAction: "allow",
        effectiveAction: "deny",
        routing: "blocked",
        matchedRule: "deny_list_conflict",
        passed: false,
        reason: "host/path matched an explicit deniedUrls rule (deny wins)",
      };
    }

    const bypass = matchesNoProxy(host, parsed.port || "", noProxyHosts);
    return {
      inputIndex,
      list,
      sanitizedUrl: parsedEntry.sanitizedUrl,
      host,
      protocol,
      addressRisk: ssrf.addressRisk,
      isMetadata: false,
      ssrfBlocked: false,
      expectedAction: "allow",
      effectiveAction: "allow",
      routing: bypass ? "direct_bypass" : "via_proxy",
      matchedRule: "allow_list",
      passed: true,
      reason: bypass
        ? "allowed and routed directly via noProxyHosts bypass rule"
        : "allowed and routed through egress proxy",
    };
  };

  const rawAllowed = input.allowedUrls ?? [];
  for (let i = 0; i < rawAllowed.length; i += 1) {
    evaluations.push(evaluateTarget(rawAllowed[i], i, "allowedUrls"));
  }
  for (let i = 0; i < rawDenied.length; i += 1) {
    evaluations.push(evaluateTarget(rawDenied[i], i, "deniedUrls"));
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warn").length;
  const passedCount = evaluations.filter((e) => e.passed).length;
  const failedCount = evaluations.length - passedCount;
  const ssrfBlockedCount = evaluations.filter((e) => e.ssrfBlocked).length;

  return {
    valid: errorCount === 0,
    checkedAt: now.toISOString(),
    allowPrivateNetwork,
    proxy: proxyValidation,
    customCa,
    evaluations,
    summary: {
      totalEvaluated: evaluations.length,
      passed: passedCount,
      failed: failedCount,
      ssrfBlocked: ssrfBlockedCount,
      errorCount,
      warningCount,
    },
    issues,
  };
}
