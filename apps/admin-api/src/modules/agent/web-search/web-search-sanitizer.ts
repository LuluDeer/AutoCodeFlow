import { isSensitiveKey } from "../../guardrails/structured-redaction.util";
import { SECRET_MASK_LITERAL } from "../../../common/utils/secret-crypto.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  WEB_SEARCH_MAX_DOMAINS,
  WEB_SEARCH_MAX_SNIPPET_CHARS,
  WEB_SEARCH_MAX_TITLE_CHARS,
} from "./web-search.types";

/**
 * W44-13：Web 检索纯函数净化与域名策略模块（零 DI / 零 IO）。
 *
 * 职责：
 *  1. 域名白名单/黑名单归一化与安全匹配（防 `evilgov.cn` 后缀欺骗 `gov.cn`）；
 *  2. 检索结果 URL 规范化（仅允许 http/https、剥离 userinfo、脱敏敏感查询参数）；
 *  3. HTML 剥离（含 `<script>`/`<style>` 正文移除与实体解码）及控制字符清理；
 *  4. 潜在敏感凭据片段脱敏（私钥块、Bearer/JWT、常见 API Key 前缀、DSN 凭据、通用 key=value）；
 *  5. API Key 掩码与哨兵识别（保存表单回传掩码时不覆盖真实密钥）。
 */

const REDACTED_MARKER = "[REDACTED]";
const API_KEY_SHORT_MASK = "******";
const DOMAIN_RULE_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
};

/** 凭据形态正则集合（仅针对文本片段脱敏，避免上游网页把泄露密钥带入模型上下文）。 */
const CREDENTIAL_PATTERNS: ReadonlyArray<{ re: RegExp; replacement: string }> =
  [
    // Authorization: Bearer / Basic ...
    {
      re: /\b(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s,;'"<>]+/gi,
      replacement: `$1${REDACTED_MARKER}`,
    },
    // 裸 Bearer 令牌
    {
      re: /\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi,
      replacement: `$1${REDACTED_MARKER}`,
    },
    // JWT (header.payload.signature)
    {
      re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      replacement: REDACTED_MARKER,
    },
    // 共享规则集之外的平台专有前缀（仅补充，不复制共享规则字面量）
    {
      re: /\b(?:tvly-[A-Za-z0-9_-]{12,}|BSA[A-Za-z0-9_-]{16,}|(?:acf|scim)_[A-Za-z0-9_-]{16,})\b/g,
      replacement: REDACTED_MARKER,
    },
    // 内嵌 userinfo 的 URL / DSN（scheme://user:pass@host）
    {
      re: /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/\s@]+)@/g,
      replacement: `$1${REDACTED_MARKER}@`,
    },
    // 常见敏感 key=value / key: value 赋值片段
    {
      re: /\b((?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|password|passwd|pwd)\s*[:=]\s*['"]?)([A-Za-z0-9._~/+=-]{8,})(['"]?)/gi,
      replacement: `$1${REDACTED_MARKER}$3`,
    },
  ];

/**
 * 候选 PEM 护甲块（是否私钥由共享实现 `sanitizeSecrets` 裁决）；
 * 其余凭据前缀与高熵词元同样按词元委托共享实现，避免第二份规则字面量。
 */
const PEM_BLOCK_CANDIDATE_RE =
  /-----BEGIN [^-]*-----[\s\S]*?(?:-----END [^-]*-----|$)/g;

function applyCanonicalCredentialRules(text: string): string {
  const pemDone = text.replace(PEM_BLOCK_CANDIDATE_RE, (block) =>
    sanitizeSecrets(block) === "[REDACTED_PEM]"
      ? "[REDACTED_PRIVATE_KEY]"
      : block,
  );
  return pemDone
    .split(/(\s+)/)
    .map((part) => (/^\s+$/.test(part) ? part : sanitizeSecrets(part)))
    .join("");
}

/**
 * 归一化单条域名规则：
 *  - 去掉首尾空白、协议前缀（`https://`）、通配前缀（`*.` / `.`）、路径与端口；
 *  - 转为小写并验证 DNS 主机名字符集；非法返回 null。
 */
export function normalizeDomainRule(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim().toLowerCase();
  if (!value) return null;

  if (value.includes("://")) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    // 剥离路径/查询/锚点与端口
    value = value.split(/[/?#]/, 1)[0] ?? "";
    const colonIdx = value.indexOf(":");
    if (colonIdx >= 0) {
      value = value.slice(0, colonIdx);
    }
  }

  value = value.replace(/^\*+/, "").replace(/^\.+/, "").replace(/\.+$/, "");
  if (!value || value.length > 253) return null;
  if (!DOMAIN_RULE_RE.test(value)) return null;
  return value;
}

/**
 * 解析并去重域名列表（用于读盘容错与运行时过滤）。
 * 写路径若需严格拒绝非法项，请使用 `parseStrictDomainList`。
 */
export function normalizeDomainList(
  raw: unknown,
  maxItems = WEB_SEARCH_MAX_DOMAINS,
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const normalized = normalizeDomainRule(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** 严格解析域名列表：任一非空项不合法时收集到 `invalid` 供写路径返回 400。 */
export function parseStrictDomainList(
  raw: readonly string[] | undefined,
  maxItems = WEB_SEARCH_MAX_DOMAINS,
): { domains: string[]; invalid: string[] } {
  if (!Array.isArray(raw)) return { domains: [], invalid: [] };
  const seen = new Set<string>();
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      invalid.push(String(item));
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const normalized = normalizeDomainRule(trimmed);
    if (!normalized) {
      invalid.push(trimmed.slice(0, 120));
      continue;
    }
    if (!seen.has(normalized) && domains.length < maxItems) {
      seen.add(normalized);
      domains.push(normalized);
    }
  }
  return { domains, invalid };
}

/**
 * 域名边界安全匹配：精确相等或合法子域名（`.rule`），绝不使用裸 `endsWith(rule)`，
 * 防止 `evilgov.cn` 绕过 `gov.cn` 规则。
 */
export function domainMatchesRule(host: string, rule: string): boolean {
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, "");
  const normalizedRule = rule.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalizedHost || !normalizedRule) return false;
  return (
    normalizedHost === normalizedRule ||
    normalizedHost.endsWith(`.${normalizedRule}`)
  );
}

/**
 * 应用企业域名治理策略（单调收窄、黑名单优先）：
 *  1. `blockedDomains` 命中 ⇒ 恒拒（即使单次请求显式传了该域名）；
 *  2. `allowedDomains` 非空 ⇒ 必须命中白名单（硬天花板）；
 *  3. `requestDomains` 非空 ⇒ 必须同时命中本次请求的收窄域集合。
 */
export function isDomainAllowed(
  domain: string,
  policy: {
    allowedDomains: readonly string[];
    blockedDomains: readonly string[];
    requestDomains?: readonly string[];
  },
): boolean {
  if (!domain) return false;
  if (
    policy.blockedDomains.length > 0 &&
    policy.blockedDomains.some((rule) => domainMatchesRule(domain, rule))
  ) {
    return false;
  }
  if (
    policy.allowedDomains.length > 0 &&
    !policy.allowedDomains.some((rule) => domainMatchesRule(domain, rule))
  ) {
    return false;
  }
  if (
    policy.requestDomains &&
    policy.requestDomains.length > 0 &&
    !policy.requestDomains.some((rule) => domainMatchesRule(domain, rule))
  ) {
    return false;
  }
  return true;
}

/**
 * 规范化检索结果 URL：
 *  - 仅接受 `http:` / `https:`，拒绝 `javascript:` / `data:` / `file:` 等协议；
 *  - 清除 URL 内嵌 `username:password`；
 *  - 脱敏敏感 query 参数（`api_key` / `token` / `secret` 等）；
 *  - 返回可点击的安全 URL 与小写 domain。
 */
export function sanitizeResultUrl(
  rawUrl: string,
): { url: string; domain: string } | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const domain = parsed.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
  if (!domain) return null;

  // 清除内嵌凭据
  parsed.username = "";
  parsed.password = "";

  // 脱敏敏感查询参数，避免来源链接携带泄露令牌
  const keys = [...parsed.searchParams.keys()];
  for (const key of keys) {
    if (isSensitiveKey(key)) {
      parsed.searchParams.set(key, REDACTED_MARKER);
    }
  }

  return { url: parsed.toString(), domain };
}

function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec) {
        const code = Number.parseInt(dec, 10);
        if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return " ";
      }
      if (hex) {
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return " ";
      }
      if (named) {
        const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return full;
    },
  );
}

/** 剥离 HTML 标签、脚本/样式块、控制/双向隔离字符并折叠空白。 */
export function stripHtml(raw: string): string {
  if (typeof raw !== "string" || !raw) return "";
  const withoutBlocks = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const withoutTags = withoutBlocks.replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(withoutTags);
  // 移除 C0/DEL 控制字符与常见 Bidi 欺骗字符，折叠连续空白
  return decoded
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** 清洗潜在敏感凭据片段（含可选的运行期活跃密钥字面量擦除）。 */
export function redactSensitiveText(
  text: string,
  extraSecrets: readonly string[] = [],
): string {
  if (!text) return "";
  let out = text;

  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.trim().length >= 6) {
      out = out.split(secret).join(REDACTED_MARKER);
    }
  }

  for (const { re, replacement } of CREDENTIAL_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return applyCanonicalCredentialRules(out);
}

/** 组合清洗：剥离 HTML → 脱敏凭据 → 限长裁剪。 */
export function sanitizeSearchText(
  raw: unknown,
  maxChars: number,
  extraSecrets: readonly string[] = [],
): string {
  if (typeof raw !== "string") return "";
  const cleaned = redactSensitiveText(stripHtml(raw), extraSecrets);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function sanitizeTitle(
  raw: unknown,
  fallbackUrl: string,
  extraSecrets: readonly string[] = [],
): string {
  const cleaned = sanitizeSearchText(
    raw,
    WEB_SEARCH_MAX_TITLE_CHARS,
    extraSecrets,
  );
  return cleaned || fallbackUrl.slice(0, WEB_SEARCH_MAX_TITLE_CHARS);
}

export function sanitizeSnippet(
  raw: unknown,
  extraSecrets: readonly string[] = [],
): string {
  return sanitizeSearchText(raw, WEB_SEARCH_MAX_SNIPPET_CHARS, extraSecrets);
}

export function sanitizePublishedAt(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = stripHtml(raw).slice(0, 64);
  if (!cleaned) return undefined;
  return cleaned;
}

/**
 * 管理面 API Key 掩码输出：
 *  - 空值返回空字符串；
 *  - 短密钥（<12 字符）全掩码 `******`，避免暴露高比例字符；
 *  - 长密钥仅保留前 3 位与后 4 位（`abc***1234`）便于管理员核对轮换。
 */
export function maskApiKey(plain: string): string {
  const trimmed = typeof plain === "string" ? plain.trim() : "";
  if (!trimmed) return "";
  if (trimmed.length < 12) return API_KEY_SHORT_MASK;
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-4)}`;
}

/**
 * 判断写路径收到的 `apiKey` 是否属于"保持旧密钥不变"的哨兵：
 *  - 未传或空串；
 *  - 通用掩码哨兵（`***` / `******`）；
 *  - 与现有明文密钥对应的 `maskApiKey(existingPlain)` 逐字相等（防止表单回传掩码覆盖真密钥）。
 */
export function shouldKeepExistingApiKey(
  incoming: string | undefined,
  existingPlain: string,
): boolean {
  if (incoming === undefined) return true;
  const trimmed = incoming.trim();
  if (trimmed === "") return true;
  if (
    trimmed === "***" ||
    trimmed === API_KEY_SHORT_MASK || // constant-time-exempt: 与掩码占位符常量比较，非原始凭据
    trimmed === SECRET_MASK_LITERAL // constant-time-exempt: 与掩码占位符常量比较，非原始凭据
  ) {
    return true;
  }
  // constant-time-exempt: 与掩码化后的键值比较，非原始凭据
  if (existingPlain && trimmed === maskApiKey(existingPlain)) {
    return true;
  }
  return false;
}
