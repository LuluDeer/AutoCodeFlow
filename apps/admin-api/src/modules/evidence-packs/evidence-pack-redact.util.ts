import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";

/**
 * 证据包脱敏字段键名匹配：覆盖常见凭据、会话令牌、Cookie、TOTP 种子等。
 * 刻意不裸匹配 `key`（避免误伤 `approvalKey` / `referenceKey`），并排除 LLM token 用量计数字段。
 */
const EVIDENCE_SECRET_KEY_RE =
  /token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential|authorization|cookie|totp/i;

/** LLM 令牌用量计数字段白名单（值为纯数字，非认证凭据，绝不可打码成 "[REDACTED]"）。 */
const LLM_TOKEN_COUNT_KEY_RE =
  /^(?:total|gateway|prompt|completion|max|input|output)?tokens?(?:In|Out|Count|Used|Limit)?$/i;

const MAX_NESTING_DEPTH = 24;

/** 单段文本脱敏：复用全仓唯一的 `sanitizeSecrets`，保留合规对账用完整 SHA-256 摘要。 */
export function redactEvidenceText(
  raw: string | null | undefined,
  maxLength?: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  return sanitizeSecrets(String(raw), {
    preserveDigests: true,
    maxLength,
  });
}

/** 邮箱脱敏：保留首字符与域名，隐藏本地部分细节（`alice@corp.com` -> `a***@corp.com`）。 */
export function maskEmail(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return sanitizeSecrets(trimmed, { preserveDigests: false });
  }
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const prefix = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

/** IP 地址脱敏：IPv4 隐去后两段，IPv6 仅保留前两段，防止内网拓扑与个人地址泄露。 */
export function maskIpAddress(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ipv4 = trimmed.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    return `${ipv4[1]}.${ipv4[2]}.*.*`;
  }
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":").filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:*:*`;
    }
    return "ipv6:*";
  }
  return "[REDACTED_IP]";
}

/**
 * 递归脱敏任意 JSON 值，保证入库 `bundle_json` 与对外下载的证据包绝不含明文凭据，
 * 同时归一化 Date / undefined / NaN 以确保 PostgreSQL `jsonb` 往返幂等。
 */
export function redactEvidenceValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_NESTING_DEPTH) return "[TRUNCATED_NESTED]";
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return sanitizeSecrets(value, { preserveDigests: true });
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactEvidenceValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (
        EVIDENCE_SECRET_KEY_RE.test(k) &&
        !(typeof v === "number" && LLM_TOKEN_COUNT_KEY_RE.test(k))
      ) {
        out[k] = "[REDACTED]";
        continue;
      }
      if (/^email$/i.test(k) && typeof v === "string") {
        out[k] = maskEmail(v);
        continue;
      }
      if (/^ip$/i.test(k) && typeof v === "string") {
        out[k] = maskIpAddress(v);
        continue;
      }
      const safeKey = sanitizeSecrets(k, { preserveDigests: true });
      out[safeKey] = redactEvidenceValue(v, depth + 1);
    }
    return out;
  }
  return null;
}
