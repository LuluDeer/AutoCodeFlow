import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { redactUrlForLog } from "../notification/channels/log-safe-url.util";
import {
  DEFAULT_WINDOW_HOURS,
  DEGRADED_SUCCESS_RATE_THRESHOLD,
  FAILING_CONSECUTIVE_FAILURE_THRESHOLD,
  FAILING_SUCCESS_RATE_THRESHOLD,
  FAILING_WINDOW_FAILURE_THRESHOLD,
  MAX_WINDOW_HOURS,
  MIN_WINDOW_HOURS,
  type DeliveryEndpointHealthStatus,
  type DeliveryErrorCategory,
} from "./delivery-diagnostics.constants";

const REDACTED_MARKER = "[REDACTED]";
const TRUNCATED_MARKER = "[TRUNCATED]";

const MAX_PREVIEW_DEPTH = 4;
const MAX_PREVIEW_KEYS = 24;
const MAX_PREVIEW_ARRAY_ITEMS = 12;
const MAX_PREVIEW_STRING_LENGTH = 240;
const MAX_PREVIEW_TOTAL_BYTES = 2048;

const EXTRA_QUERY_SECRET_RE =
  /([?&][^=&#]*(?:auth|sig|apikey|api_key|bearer|credential|pwd)[^=&#]*=)[^&#]+/gi;

/** Slack incoming webhook path: /services/T.../B.../<secret> */
const SLACK_PATH_SECRET_RE = /(\/services\/[A-Z0-9]+\/[A-Z0-9]+\/)[^/?#]+/i;
/** Feishu / Lark custom bot path: /open-apis/bot/v2/hook/<token> */
const FEISHU_PATH_SECRET_RE = /(\/open-apis\/bot\/v2\/hook\/)[^/?#]+/i;
/** Discord webhook path: /api/webhooks/<id>/<token> */
const DISCORD_PATH_SECRET_RE = /(\/api\/webhooks\/\d+\/)[^/?#]+/i;
/** Generic trailing high-entropy hook token path: /(?:hook|hooks|webhook|webhooks)/<16+ token> */
const GENERIC_HOOK_TOKEN_PATH_RE =
  /(\/(?:web)?hooks?\/)[A-Za-z0-9._~-]{16,}(?=[/?#]|$)/i;

const SENSITIVE_KEY_STEMS = new Set([
  "secret",
  "token",
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "credential",
  "credentials",
  "authorization",
  "cookie",
  "apikey",
  "privatekey",
  "signature",
  "signing",
  "hmac",
  "bearer",
  "dsn",
  "connectionstring",
  "actionnonce",
  "nonce",
  "sessionid",
  "encryption",
]);

const SENSITIVE_EXACT_KEYS = new Set([
  "auth",
  "xapikey",
  "proxyauthorization",
  "setcookie",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "clientsecret",
  "webhooksecret",
  "signingsecret",
  "secretciphertext",
  "xhubsignature256",
  "databaseurl",
  "connectionurl",
  "pgpassword",
  "mysqlpassword",
  "smtpPassword".toLowerCase(),
]);

const SAFE_EXEMPT_KEYS = new Set([
  "author",
  "tokencount",
  "tokensin",
  "tokensout",
  "maxtokens",
  "secretcount",
  "keycount",
]);

function normalizeKeyForSensitivity(key: string): {
  compact: string;
  parts: string[];
} {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const parts = spaced.split(/[^a-z0-9]+/).filter(Boolean);
  const compact = parts.join("");
  return { compact, parts };
}

export function isSensitivePayloadKey(key: string): boolean {
  const { compact, parts } = normalizeKeyForSensitivity(key);
  if (!compact || SAFE_EXEMPT_KEYS.has(compact)) return false;
  if (SENSITIVE_EXACT_KEYS.has(compact)) return true;
  if (SENSITIVE_KEY_STEMS.has(compact)) return true;
  for (const part of parts) {
    if (SENSITIVE_KEY_STEMS.has(part)) return true;
  }
  return false;
}

/**
 * Scrub credentials from outbound destination URLs while keeping host and
 * readable path prefix recognizable for ops triage.
 */
export function sanitizeEndpointUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const scrubbed = redactUrlForLog(trimmed)
    .replace(EXTRA_QUERY_SECRET_RE, "$1***")
    .replace(SLACK_PATH_SECRET_RE, "$1***")
    .replace(FEISHU_PATH_SECRET_RE, "$1***")
    .replace(DISCORD_PATH_SECRET_RE, "$1***")
    .replace(GENERIC_HOOK_TOKEN_PATH_RE, "$1***");

  return sanitizeSecrets(scrubbed, { maxLength: 512 });
}

/**
 * Infer a human-friendly channel label from an outbound webhook URL.
 */
export function inferChannelFromUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "webhook";
  const lower = raw.toLowerCase();
  if (lower.includes("hooks.slack.com") || lower.includes("slack.com/api")) {
    return "slack";
  }
  if (
    lower.includes("open.feishu.cn") ||
    lower.includes("open.larksuite.com")
  ) {
    return "feishu";
  }
  if (lower.includes("oapi.dingtalk.com")) {
    return "dingtalk";
  }
  if (lower.includes("qyapi.weixin.qq.com")) {
    return "wecom";
  }
  return "webhook";
}

/**
 * Scrub secrets from an error string and collapse control characters/newlines.
 */
export function sanitizeErrorMessage(
  raw: string | null | undefined,
  maxLength = 500,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const scrubbed = sanitizeSecrets(redactUrlForLog(trimmed));
  const singleLine = scrubbed
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!singleLine) return null;
  if (singleLine.length <= maxLength) return singleLine;
  return `${singleLine.slice(0, Math.max(1, maxLength - 1))}…`;
}

interface PreviewBudget {
  remainingBytes: number;
  truncated: boolean;
}

function scrubPreviewValue(
  value: unknown,
  depth: number,
  budget: PreviewBudget,
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "boolean" || typeof value === "number") {
    budget.remainingBytes -= 8;
    return value;
  }

  if (typeof value === "string") {
    const cleaned = sanitizeSecrets(redactUrlForLog(value), {
      maxLength: MAX_PREVIEW_STRING_LENGTH,
    });
    const finalStr =
      value.length > MAX_PREVIEW_STRING_LENGTH && !cleaned.endsWith("…")
        ? `${cleaned.slice(0, MAX_PREVIEW_STRING_LENGTH - 1)}…`
        : cleaned;
    budget.remainingBytes -= Buffer.byteLength(finalStr, "utf8");
    return finalStr;
  }

  if (value instanceof Date) {
    const iso = Number.isNaN(value.getTime()) ? "" : value.toISOString();
    budget.remainingBytes -= iso.length;
    return iso;
  }

  if (typeof value !== "object") {
    return String(value).slice(0, 64);
  }

  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  if (depth >= MAX_PREVIEW_DEPTH || budget.remainingBytes <= 0) {
    budget.truncated = true;
    return TRUNCATED_MARKER;
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      const limit = Math.min(value.length, MAX_PREVIEW_ARRAY_ITEMS);
      for (let i = 0; i < limit; i += 1) {
        if (budget.remainingBytes <= 0) {
          budget.truncated = true;
          out.push(TRUNCATED_MARKER);
          break;
        }
        out.push(scrubPreviewValue(value[i], depth + 1, budget, seen));
      }
      if (value.length > limit) {
        budget.truncated = true;
        out.push(`...(${value.length - limit} more)`);
      }
      return out;
    }

    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    const out: Record<string, unknown> = {};
    const limit = Math.min(keys.length, MAX_PREVIEW_KEYS);
    for (let i = 0; i < limit; i += 1) {
      const k = keys[i];
      if (budget.remainingBytes <= 0) {
        budget.truncated = true;
        out._truncated = true;
        break;
      }
      budget.remainingBytes -= k.length + 4;
      if (isSensitivePayloadKey(k)) {
        out[k] = REDACTED_MARKER;
      } else {
        out[k] = scrubPreviewValue(rec[k], depth + 1, budget, seen);
      }
    }
    if (keys.length > limit) {
      budget.truncated = true;
      out._omittedKeys = keys.length - limit;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Produce a bounded, deeply-scrubbed payload preview suitable for ADMIN ops inspection.
 */
export function sanitizePayloadPreview(
  raw: unknown,
): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  const budget: PreviewBudget = {
    remainingBytes: MAX_PREVIEW_TOTAL_BYTES,
    truncated: false,
  };
  const seen = new WeakSet<object>();

  if (
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    !(raw instanceof Date)
  ) {
    const scrubbed = scrubPreviewValue(raw, 0, budget, seen);
    if (scrubbed && typeof scrubbed === "object" && !Array.isArray(scrubbed)) {
      return scrubbed as Record<string, unknown>;
    }
    return null;
  }

  return {
    value: scrubPreviewValue(raw, 0, budget, seen),
  };
}

/**
 * Extract an HTTP status code (100-599) from an error summary when no structured
 * status column is present on the source table.
 */
export function extractHttpStatusCode(
  errorText: string | null | undefined,
): number | null {
  if (!errorText || typeof errorText !== "string") return null;

  const patterns = [
    /\bstatus\s*(?:code)?\s*[:=]?\s*(\d{3})\b/i,
    /\bHTTP\s+(\d{3})\b/i,
    /\b(?:429|400|401|403|404|408|409|410|413|415|422|500|502|503|504)\b/,
  ];

  for (const re of patterns) {
    const m = re.exec(errorText);
    if (m) {
      const candidate = Number(m[1] ?? m[0]);
      if (Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Classify a delivery failure into an operational root-cause category.
 */
export function classifyDeliveryError(
  statusCode: number | null,
  errorText: string | null | undefined,
): DeliveryErrorCategory {
  const text = (errorText ?? "").toLowerCase();

  if (
    text.includes("ssrf") ||
    text.includes("blocked by ssrf") ||
    text.includes("private network") ||
    text.includes("disallowed host") ||
    text.includes("blocked")
  ) {
    return "ssrf_blocked";
  }

  if (
    text.includes("cert") ||
    text.includes("tls") ||
    text.includes("ssl") ||
    text.includes("unable_to_verify_leaf_signature") ||
    text.includes("self_signed") ||
    (text.includes("expired") && text.includes("certificate"))
  ) {
    return "tls_error";
  }

  if (
    statusCode === 429 ||
    text.includes("rate limit") ||
    text.includes("too many requests") ||
    text.includes("throttl")
  ) {
    return "rate_limit";
  }

  if (
    statusCode === 408 ||
    statusCode === 504 ||
    text.includes("timeout") ||
    text.includes("timed out") ||
    text.includes("econnaborted") ||
    text.includes("etimedout")
  ) {
    return "timeout";
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    text.includes("unauthorized") ||
    text.includes("forbidden") ||
    text.includes("invalid signature") ||
    text.includes("invalid token")
  ) {
    return "auth_error";
  }

  if (statusCode !== null && statusCode >= 400 && statusCode < 500) {
    return "client_error";
  }

  if (statusCode !== null && statusCode >= 500 && statusCode <= 599) {
    return "server_error";
  }

  if (
    text.includes("econnrefused") ||
    text.includes("enotfound") ||
    text.includes("econnreset") ||
    text.includes("ehostunreach") ||
    text.includes("socket hang up") ||
    text.includes("network")
  ) {
    return "network_error";
  }

  return "unknown";
}

export interface EndpointHealthInput {
  deliveredInWindow: number;
  failedInWindow: number;
  deadLetterCount: number;
  consecutiveFailures: number;
  successRate: number | null;
  lastErrorCategory: DeliveryErrorCategory | null;
}

export interface EndpointHealthAssessment {
  status: DeliveryEndpointHealthStatus;
  recommendedAction: DeliveryEndpointHealthStatus;
  recommendation: string;
}

/**
 * Evaluate per-destination health tier (`healthy` / `degraded` / `failing`) and
 * derive concrete operational remediation guidance.
 */
export function classifyEndpointHealth(
  input: EndpointHealthInput,
): EndpointHealthAssessment {
  let status: DeliveryEndpointHealthStatus = "healthy";

  if (
    input.consecutiveFailures >= FAILING_CONSECUTIVE_FAILURE_THRESHOLD ||
    (input.failedInWindow >= FAILING_WINDOW_FAILURE_THRESHOLD &&
      (input.successRate === null ||
        input.successRate < FAILING_SUCCESS_RATE_THRESHOLD)) ||
    (input.successRate !== null &&
      input.successRate < FAILING_SUCCESS_RATE_THRESHOLD)
  ) {
    status = "failing";
  } else if (
    input.consecutiveFailures > 0 ||
    input.failedInWindow > 0 ||
    input.deadLetterCount > 0 ||
    (input.successRate !== null &&
      input.successRate < DEGRADED_SUCCESS_RATE_THRESHOLD)
  ) {
    status = "degraded";
  }

  if (status === "healthy") {
    return {
      status: "healthy",
      recommendedAction: "healthy",
      recommendation: "Delivery health is normal; no action required.",
    };
  }

  const category = input.lastErrorCategory ?? "unknown";
  let recommendation: string;
  switch (category) {
    case "tls_error":
      recommendation =
        "Renew or fix the destination TLS certificate chain, then replay dead letters.";
      break;
    case "rate_limit":
      recommendation =
        "Destination is rate-limiting requests (HTTP 429); reduce alert/event fanout or stagger replays.";
      break;
    case "timeout":
      recommendation =
        "Destination is timing out; verify target responsiveness and network path before replaying.";
      break;
    case "auth_error":
      recommendation =
        "Destination rejected credentials or signature (401/403); rotate webhook secret or bot token.";
      break;
    case "ssrf_blocked":
      recommendation =
        "Destination was blocked by SSRF policy; verify allowed host/network policy or update URL.";
      break;
    case "client_error":
      recommendation =
        "Destination returned 4xx client error; inspect payload format and endpoint route configuration.";
      break;
    case "server_error":
      recommendation =
        "Destination returned 5xx server error; wait for upstream recovery and batch-replay dead letters.";
      break;
    case "network_error":
      recommendation =
        "Network/DNS error reaching destination; verify DNS resolution, firewall egress, and host availability.";
      break;
    default:
      recommendation =
        status === "failing"
          ? "Endpoint has persistent failures; inspect recent errors, fix target or disable endpoint, then replay dead letters."
          : "Intermittent delivery failures detected; monitor trend and replay queued dead letters if needed.";
      break;
  }

  return {
    status,
    recommendedAction: status,
    recommendation,
  };
}

/** Compute percentage success rate in [0, 100] rounded to 2 decimal places, or null if zero attempts. */
export function computeSuccessRate(
  succeeded: number,
  failed: number,
): number | null {
  const total = succeeded + failed;
  if (total <= 0) return null;
  return Math.round((succeeded / total) * 10_000) / 100;
}

/** Clamp lookback window hours into [MIN_WINDOW_HOURS, MAX_WINDOW_HOURS]. */
export function clampWindowHours(raw: unknown): number {
  const n =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.trunc(raw)
      : typeof raw === "string" && raw.trim() !== ""
        ? Math.trunc(Number(raw))
        : DEFAULT_WINDOW_HOURS;
  if (!Number.isFinite(n)) return DEFAULT_WINDOW_HOURS;
  return Math.min(MAX_WINDOW_HOURS, Math.max(MIN_WINDOW_HOURS, n));
}

/** Escape PostgreSQL ILIKE metacharacters (`\`, `%`, `_`). */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}
