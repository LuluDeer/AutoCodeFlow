// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1055 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  computePolicyFingerprint,
  MASKING_CATEGORY_PREFIX,
  MASKING_PLACEHOLDER_MAX_LENGTH,
  MASKING_PLACEHOLDER_OPEN,
  MASKING_PLACEHOLDER_RE,
  MaskingSessionContext,
  sanitizePlaceholderPrefix,
  type MaskingCategory,
  type MaskingCategoryAction,
  type MaskingGlossaryEntry,
  type MaskingMode,
  type MaskingPolicy,
  type MaskingStatBucket,
  type MaskingStats,
} from "./masking.types";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * 企业级 LLM 网关可逆脱敏核心引擎（纯函数 + 流式状态机，零 Nest / DB 依赖）。
 *
 * 安全不变量：
 * 1. 所有内置与自定义匹配均受长度与复杂度护栏约束（ReDoS-safe）；
 * 2. 仅单遍拼装出站文本与单遍还原入站文本，杜绝双重打码与还原后再展开；
 * 3. `StreamingUnmasker` 仅缓存未闭合的占位符前缀（最大 40 字符），已还原明文永不回流缓冲区；
 * 4. 绝不向错误文案、日志或统计结构写入任何敏感明文片段。
 */

/** 允许单次扫描的最大单段文本长度（超长文本按窗口切片扫描避免极端输入阻塞事件循环）。 */
const MAX_ALLOWLIST_PATTERN_LENGTH = 200;
const MAX_CANDIDATE_CHECK_LENGTH = 512;

/** 已知允许跳过的高频无害赋值字面量（减少代码 / 配置补丁中的误伤）。 */
const BENIGN_SECRET_VALUES = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "none",
  "empty",
  "changeme",
  "placeholder",
  "example",
  "your_api_key",
  "your-api-key",
  "your_token",
  "your_secret",
  "your_password",
  "redacted",
  "masked",
]);

/** 合法中国大陆省级行政区代码前缀（GB/T 2260）。 */
const VALID_CN_PROVINCE_CODES = new Set([
  "11",
  "12",
  "13",
  "14",
  "15",
  "21",
  "22",
  "23",
  "31",
  "32",
  "33",
  "34",
  "35",
  "36",
  "37",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "50",
  "51",
  "52",
  "53",
  "54",
  "61",
  "62",
  "63",
  "64",
  "65",
  "71",
  "81",
  "82",
]);

const CN_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const CN_ID_CHECK_CHARS = [
  "1",
  "0",
  "X",
  "9",
  "8",
  "7",
  "6",
  "5",
  "4",
  "3",
  "2",
];

/** ── 内置 ReDoS-safe 扫描正则（全部使用有界量词） ──────────────────────── */

/** 1a. 完整闭合 PEM 私钥块（上限 16KB，不误伤公钥 CERTIFICATE）。 */
const PEM_PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{1,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

/** 1b. 未闭合/截断 PEM 私钥头 + 紧邻 base64 / PEM 护甲行（上限 64 行）。 */
const PEM_PRIVATE_KEY_UNCLOSED_RE =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:(?:\\r?\\n|\r?\n)(?:[A-Za-z0-9+/=]{1,120}(?:\.{3})?|(?:Proc-Type|DEK-Info|Version|Hash|Cipher|Comment):[ \t]*[^\r\n\\]{1,120})){0,64}/g;

/** 1c. 连接串内嵌密码：`scheme://[user]:password@host`（仅掩码捕获组 1 的密码，保留 scheme/user/host）。 */
const CONN_USERINFO_PASSWORD_RE =
  /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^:/@\s]{0,64}:([^@\s/]{3,256})@/gi;

/** 1d. 已知云厂商与平台密钥前缀（含 OpenAI / Anthropic / GitHub / AWS / Slack / GitLab / Stripe / Google / npm / HF / AutoCodeFlow）。 */
const KNOWN_SECRET_PREFIX_RE =
  /\b(?:sk-proj-[A-Za-z0-9_-]{16,180}|sk-ant-[A-Za-z0-9_-]{16,180}|sk-[A-Za-z0-9_-]{12,160}|gh[pousr]_[A-Za-z0-9]{20,80}|github_pat_[A-Za-z0-9_]{20,120}|xox[baprs]-[0-9A-Za-z-]{10,120}|glpat-[A-Za-z0-9_-]{20,80}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,120}|whsec_[A-Za-z0-9]{20,120}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,80}|acf_[A-Za-z0-9_-]{20,120})\b/g;

/** 候选 20 位大写词元；AWS 访问密钥判定复用共享实现 sanitizeSecrets。 */
const AWS_KEY_CANDIDATE_RE = /\b[A-Z0-9]{20}\b/g;

/** 1e. 裸 JWT 三段式令牌（有界段长）。 */
const JWT_RE =
  /(?<![A-Za-z0-9_-])ey[A-Za-z0-9_-]{4,256}\.ey[A-Za-z0-9_-]{4,1024}\.[A-Za-z0-9_-]{8,512}(?![A-Za-z0-9_-])/g;

/** 1f. Bearer / Basic Authorization 头（仅掩码捕获组 1 的凭据载荷）。 */
const BEARER_TOKEN_RE = /\bBearer[ \t]+([A-Za-z0-9\-._~+/]{12,512}={0,2})/gi;
const BASIC_AUTH_TOKEN_RE =
  /\bAuthorization["']?[ \t]*[:=][ \t]*["']?Basic[ \t]+([A-Za-z0-9+/]{8,256}={0,2})/gi;

/**
 * 1g. 键值形态密钥赋值（JSON / YAML / .env / TS / SQL 配置）。
 * 仅掩码引号内或裸值（捕获组 2 / 3 / 4），保留键名、分隔符与引号以确保补丁语法有效。
 */
const SECRET_KV_RE =
  /\b((?:[A-Z0-9_]{1,32}_)?(?:api[_-]?key|access[_-]?key|secret[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token|refresh[_-]?token|access[_-]?token|password|passwd|secret|credential|token)s?)\b(["']?)[ \t]*[:=][ \t]*(?:"([^"\r\n]{6,256})"|'([^'\r\n]{6,256})'|([^\s,;'"`)\]}\r\n]{6,256}))/gi;

/** 排除 LLM 令牌用量计数字段，避免把 token 计数误判为凭据。 */
const TOKEN_COUNT_KEY_RE =
  /^(?:prompt|completion|max|input|output|total|cached|reasoning|cache[_-]?write)[_-]?tokens?$/i;

/** 2. 邮箱地址（有界局部与域标签数，线性时间无回溯爆炸）。 */
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?){0,8}\.[A-Za-z]{2,24}(?![A-Za-z0-9._%+-])/g;

/** 3a. 中国大陆 11 位手机号（支持 +86 / 86 与常见分隔符，排除 13 位时间戳与 18 位身份证）。 */
const CN_PHONE_RE =
  /(?<![0-9A-Za-z])(?:\+?86[ \t-]?)?1[3-9]\d(?:[ -]?\d{4}){2}(?![0-9A-Za-z])/g;

/** 3b. 国际 E.164（必须带 + 国家码）或常见格式化北美/欧洲号码（排除日期与版本号）。 */
const INTL_PHONE_RE =
  /(?<![0-9A-Za-z])(?:\+[1-9]\d{0,2}[ .-](?:\(\d{2,4}\)|\d{2,4})[ .-]?\d{3,4}[ .-]?\d{3,4}|\(\d{3}\)[ .-]\d{3}[ .-]\d{4})(?![0-9A-Za-z])/g;

/** 4. 中国大陆 18 位公民身份号码（后置执行省码 + 日历日期 + GB 11643-1999 校验码核验）。 */
const CN_ID_RE =
  /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx](?![0-9A-Za-z])/g;

/** 5. 银行卡号候选（13–19 位纯数字、4 位分组或 Amex 4-6-5；后置执行 IIN 与 Luhn 校验）。 */
const BANK_CARD_RE =
  /(?<![0-9A-Za-z])(?:\d{13,19}|\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?|\d{4}[ -]\d{6}[ -]\d{5})(?![0-9A-Za-z])/g;

/** 6. 私有内网 IPv4 / CIDR（RFC 1918 + RFC 6598 CGNAT + 链路本地 169.254/16，排除 127.0.0.1）。 */
const PRIVATE_IP_RE =
  /(?<![A-Za-z0-9.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})(?:\/\d{1,2})?(?![0-9.])/g;

/** ── 可扫描消息与结果契约 ──────────────────────────────────────────────── */

export interface MaskableTextPart {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface MaskableToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface MaskableMessage {
  role: string;
  content: string | MaskableTextPart[];
  name?: string;
  tool_call_id?: string;
  tool_calls?: MaskableToolCall[];
}

export interface MaskTextResult {
  masked: string;
  stats: MaskingStats;
  blocked: boolean;
  blockedReason?: string;
  policyFingerprint: string;
}

export interface MaskMessagesResult<T extends MaskableMessage> {
  masked: T[];
  stats: MaskingStats;
  blocked: boolean;
  blockedReason?: string;
  policyFingerprint: string;
}

interface DetectedSpan {
  start: number;
  end: number;
  plaintext: string;
  bucket: MaskingStatBucket;
  prefix: string;
  action: "mask" | "warn" | "block";
  priority: number;
}

type EffectiveAction = "off" | "warn" | "mask" | "block";

type AllowlistMatcher = (candidate: string) => boolean;

/** ── 校验器与安全工具 ──────────────────────────────────────────────────── */

/**
 * 校验单条白名单模式是否安全（防 ReDoS / 超长 / 非法正则）。
 * 返回错误描述字符串；返回 `null` 表示合法安全。
 */
export function validateAllowlistPattern(raw: string): string | null {
  if (typeof raw !== "string") {
    return "allowlist pattern must be a string";
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "allowlist pattern cannot be empty";
  }
  if (trimmed.length > MAX_ALLOWLIST_PATTERN_LENGTH) {
    return `allowlist pattern exceeds max length (${MAX_ALLOWLIST_PATTERN_LENGTH})`;
  }

  const regexSpec = extractExplicitRegex(trimmed);
  if (regexSpec !== null) {
    return checkSafeRegexBody(regexSpec.body, regexSpec.flags);
  }

  if (looksLikeRegex(trimmed)) {
    return checkSafeRegexBody(trimmed, "i");
  }

  // 纯字面量或 glob（* / ?）：使用线性非回溯匹配器，天然 ReDoS-safe。
  return null;
}

function extractExplicitRegex(
  pattern: string,
): { body: string; flags: string } | null {
  if (!pattern.startsWith("/")) return null;
  const lastSlash = pattern.lastIndexOf("/");
  if (lastSlash <= 0) return null;
  const body = pattern.slice(1, lastSlash);
  const flags = pattern.slice(lastSlash + 1);
  if (!/^[i]?$/.test(flags)) {
    return { body, flags };
  }
  return { body, flags };
}

function looksLikeRegex(pattern: string): boolean {
  return (
    pattern.startsWith("^") ||
    pattern.endsWith("$") ||
    /[\\[\](){}+|]/.test(pattern)
  );
}

/**
 * 保守拦截可能导致灾难性回溯的正则形态：
 * - 禁止反向引用 (`\1`..`\9`)；
 * - 禁止前瞻/后顾断言 (`(?=`, `(?!`, `(?<=`, `(?<!`)；
 * - 禁止嵌套量词（如 `(a+)+`、`(.*a)*`、`([a-z]+){2,}`）；
 * - 限制连续量词与重复上界（`{m,n}` 中 `n <= 128`）。
 */
function checkSafeRegexBody(body: string, flags: string): string | null {
  if (body.length === 0) {
    return "regex allowlist pattern cannot be empty";
  }
  if (!/^[i]?$/.test(flags)) {
    return `unsupported regex flags "${flags}" (only optional "i" is allowed)`;
  }
  if (/\\[1-9]/.test(body)) {
    return "backreferences are not allowed in allowlist regex";
  }
  if (/\(\?[=!<]/.test(body)) {
    return "lookaround assertions are not allowed in allowlist regex";
  }
  // 检测嵌套量词：括号组内含量词且括号紧跟量词
  if (hasNestedQuantifier(body)) {
    return "nested quantifiers are not allowed in allowlist regex";
  }
  // 检测紧邻重复量词，如 `a++` / `a**` / `a+*`
  if (/[+*?]\s*[+*]/.test(body.replace(/\\./g, ""))) {
    return "adjacent quantifiers are not allowed in allowlist regex";
  }
  // 限制 {m,n} 重复上界，防止超大展开
  const braceRe = /\{(\d+)(?:,(\d*))?\}/g;
  let m: RegExpExecArray | null;
  while ((m = braceRe.exec(body)) !== null) {
    const min = Number(m[1]);
    const max =
      m[2] === undefined ? min : m[2] === "" ? Infinity : Number(m[2]);
    if (min > 128 || (Number.isFinite(max) && max > 128)) {
      return "regex quantifier bound must not exceed 128";
    }
  }
  try {
    new RegExp(body, flags);
  } catch {
    return "invalid regular expression syntax in allowlist pattern";
  }
  return null;
}

function hasNestedQuantifier(body: string): boolean {
  const stack: Array<{ hasQuantifier: boolean }> = [];
  let inCharClass = false;
  let escaped = false;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifier: false });
      continue;
    }
    if (ch === ")") {
      const closed = stack.pop();
      const next = body[i + 1];
      const groupQuantified = next === "+" || next === "*" || next === "{";
      if (closed?.hasQuantifier && groupQuantified) {
        return true;
      }
      if ((closed?.hasQuantifier || groupQuantified) && stack.length > 0) {
        stack[stack.length - 1].hasQuantifier = true;
      }
      continue;
    }
    if ((ch === "+" || ch === "*" || ch === "{") && stack.length > 0) {
      stack[stack.length - 1].hasQuantifier = true;
    }
  }
  return false;
}

/** O(N*M) 线性非回溯 glob 匹配（支持 `*` 与 `?`，大小写不敏感）。 */
function matchGlobCaseInsensitive(pattern: string, input: string): boolean {
  const p = pattern.toLowerCase();
  const s = input.toLowerCase();
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === "*") {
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
  while (pi < p.length && p[pi] === "*") {
    pi += 1;
  }
  return pi === p.length;
}

function compileAllowlistMatchers(
  patterns: readonly string[],
): AllowlistMatcher[] {
  const matchers: AllowlistMatcher[] = [];
  for (const raw of patterns) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || validateAllowlistPattern(trimmed) !== null) {
      // 运行期防御：若库内存在脏规则，安全忽略而不崩坏网关。
      continue;
    }
    const explicitRegex = extractExplicitRegex(trimmed);
    if (explicitRegex !== null) {
      const re = new RegExp(explicitRegex.body, explicitRegex.flags);
      matchers.push(
        (candidate) =>
          candidate.length <= MAX_CANDIDATE_CHECK_LENGTH && re.test(candidate),
      );
      continue;
    }
    if (looksLikeRegex(trimmed)) {
      const re = new RegExp(trimmed, "i");
      matchers.push(
        (candidate) =>
          candidate.length <= MAX_CANDIDATE_CHECK_LENGTH && re.test(candidate),
      );
      continue;
    }
    if (trimmed.includes("*") || trimmed.includes("?")) {
      matchers.push((candidate) =>
        matchGlobCaseInsensitive(trimmed, candidate),
      );
      continue;
    }
    const lower = trimmed.toLowerCase();
    matchers.push((candidate) => candidate.toLowerCase() === lower);
  }
  return matchers;
}

/** 验证中国大陆 18 位身份证（省码 + 合法日期 + ISO 7064 MOD 11-2 校验位）。 */
export function isValidCnId(raw: string): boolean {
  if (!/^[1-9]\d{16}[0-9Xx]$/.test(raw)) return false;
  if (!VALID_CN_PROVINCE_CODES.has(raw.slice(0, 2))) return false;

  const year = Number(raw.slice(6, 10));
  const month = Number(raw.slice(10, 12));
  const day = Number(raw.slice(12, 14));
  if (
    year < 1900 ||
    year > 2099 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    sum += Number(raw[i]) * CN_ID_WEIGHTS[i];
  }
  const expected = CN_ID_CHECK_CHARS[sum % 11];
  return raw[17].toUpperCase() === expected;
}

/** 验证银行卡号（去分隔符后 13–19 位 + 主流卡组织 IIN 前缀 + Luhn 校验）。 */
export function isValidBankCard(raw: string): boolean {
  const digits = raw.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  // 排除全同数字（如 0000000000000000）
  if (/^(\d)\1+$/.test(digits)) return false;

  // 主流银行卡组织 BIN/IIN 前缀校验（UnionPay / Visa / Mastercard / Amex / Discover / JCB / Diners）
  const hasKnownIin =
    digits.startsWith("4") || // Visa
    digits.startsWith("62") || // UnionPay
    digits.startsWith("6011") || // Discover
    digits.startsWith("65") || // Discover
    /^5[1-5]/.test(digits) || // Mastercard
    /^2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)/.test(digits) || // Mastercard 2-series
    /^3[47]/.test(digits) || // Amex
    /^35(?:2[89]|[3-8]\d)/.test(digits) || // JCB
    /^3(?:0[0-5]|[68])/.test(digits); // Diners Club
  if (!hasKnownIin) return false;

  // Luhn 模 10 校验
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/** 验证是否为合法私有内网 IPv4 / CIDR。 */
export function isValidPrivateIp(raw: string): boolean {
  const [ipPart, cidrPart] = raw.split("/");
  if (cidrPart !== undefined) {
    if (!/^\d{1,2}$/.test(cidrPart)) return false;
    const prefix = Number(cidrPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  }
  const octets = ipPart.split(".");
  if (octets.length !== 4) return false;
  const nums: number[] = [];
  for (const part of octets) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
    nums.push(n);
  }
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** 校验电话号码候选（过滤 ISO 日期、版本号与位数越界数字）。 */
function isValidPhoneCandidate(raw: string): boolean {
  // 排除 ISO 日期（YYYY-MM-DD）
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const digits = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("+")) {
    return digits.length >= 10 && digits.length <= 15;
  }
  // 中国大陆 11 位手机（或 86 + 11 位）
  if (digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return true;
  if (digits.length === 13 && /^861[3-9]\d{9}$/.test(digits)) return true;
  // 带括号/分隔符的 10 位号码（如 (415) 555-2671）
  if (digits.length === 10 && raw.includes("(") && raw.includes(")"))
    return true;
  return false;
}

function isBenignSecretLiteral(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith(MASKING_PLACEHOLDER_OPEN)) return true;
  if (trimmed.startsWith("[REDACTED")) return true;
  if (trimmed.startsWith("$") || trimmed.startsWith("${")) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  if (/^\*+$/.test(trimmed)) return true;
  return BENIGN_SECRET_VALUES.has(trimmed.toLowerCase());
}

/** 结合全局模式与类别配置解析最终执行动作。 */
export function resolveEffectiveAction(
  mode: MaskingMode,
  categoryAction: MaskingCategoryAction,
): EffectiveAction {
  if (categoryAction === "off") return "off";
  if (mode === "warn") return "warn";
  if (mode === "block") {
    return categoryAction === "warn" ? "warn" : "block";
  }
  return categoryAction;
}

function resolveGlossaryEffectiveAction(
  mode: MaskingMode,
  entryAction: MaskingGlossaryEntry["action"],
): "warn" | "mask" | "block" {
  if (mode === "warn") return "warn";
  if (mode === "block") return "block";
  return entryAction;
}

/** ── 各类别扫描函数 ────────────────────────────────────────────────────── */

function pushRegexSpans(
  spans: DetectedSpan[],
  text: string,
  regex: RegExp,
  options: {
    bucket: MaskingStatBucket;
    prefix: string;
    action: "mask" | "warn" | "block";
    priority: number;
    captureGroup?: number;
    predicate?: (matched: string, fullStart: number, text: string) => boolean;
  },
): void {
  const re = new RegExp(
    regex.source,
    regex.flags.includes("g") ? regex.flags : `${regex.flags}g`,
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    let matchedText = match[0];
    let start = match.index;
    if (options.captureGroup !== undefined) {
      const groupVal = match[options.captureGroup];
      if (!groupVal) continue;
      const offsetInMatch = match[0].indexOf(groupVal);
      if (offsetInMatch < 0) continue;
      matchedText = groupVal;
      start = match.index + offsetInMatch;
    }
    if (options.predicate && !options.predicate(matchedText, start, text)) {
      continue;
    }
    spans.push({
      start,
      end: start + matchedText.length,
      plaintext: matchedText,
      bucket: options.bucket,
      prefix: options.prefix,
      action: options.action,
      priority: options.priority,
    });
  }
}

function scanSecrets(
  spans: DetectedSpan[],
  text: string,
  action: "mask" | "warn" | "block",
): void {
  const base = {
    bucket: "secret" as const,
    prefix: MASKING_CATEGORY_PREFIX.secret,
    action,
    priority: 2,
  };

  if (text.includes("PRIVATE KEY")) {
    pushRegexSpans(spans, text, PEM_PRIVATE_KEY_BLOCK_RE, base);
    pushRegexSpans(spans, text, PEM_PRIVATE_KEY_UNCLOSED_RE, base);
  }
  if (text.includes("://")) {
    pushRegexSpans(spans, text, CONN_USERINFO_PASSWORD_RE, {
      ...base,
      captureGroup: 1,
      predicate: (val) => !isBenignSecretLiteral(val),
    });
  }
  pushRegexSpans(spans, text, KNOWN_SECRET_PREFIX_RE, base);
  pushRegexSpans(spans, text, AWS_KEY_CANDIDATE_RE, {
    ...base,
    predicate: (val) => sanitizeSecrets(val) === "[REDACTED]",
  });
  if (text.includes("ey")) {
    pushRegexSpans(spans, text, JWT_RE, base);
  }
  pushRegexSpans(spans, text, BEARER_TOKEN_RE, {
    ...base,
    captureGroup: 1,
    predicate: (val) => !isBenignSecretLiteral(val),
  });
  pushRegexSpans(spans, text, BASIC_AUTH_TOKEN_RE, {
    ...base,
    captureGroup: 1,
    predicate: (val) => !isBenignSecretLiteral(val),
  });

  // 键值赋值单独处理多捕获组（键名 / 引号 / 双引号值 / 单引号值 / 无引号值）
  const kvRe = new RegExp(SECRET_KV_RE.source, SECRET_KV_RE.flags);
  let match: RegExpExecArray | null;
  while ((match = kvRe.exec(text)) !== null) {
    const keyName = match[1] ?? "";
    const val = match[3] ?? match[4] ?? match[5];
    if (!val || isBenignSecretLiteral(val)) continue;
    if (TOKEN_COUNT_KEY_RE.test(keyName)) continue;
    // 对泛化 `token` 键名额外跳过纯数字值（如计数或时间戳）
    if (/token/i.test(keyName) && /^\d+$/.test(val)) continue;
    const offset = match[0].lastIndexOf(val);
    if (offset < 0) continue;
    const start = match.index + offset;
    spans.push({
      start,
      end: start + val.length,
      plaintext: val,
      bucket: "secret",
      prefix: MASKING_CATEGORY_PREFIX.secret,
      action,
      priority: 2,
    });
  }
}

function scanCustomGlossary(
  spans: DetectedSpan[],
  text: string,
  glossary: readonly MaskingGlossaryEntry[],
  mode: MaskingMode,
): void {
  if (glossary.length === 0) return;

  // 按词长降序，确保更具体的术语优先匹配（如 "Project Phoenix Core" 优先于 "Project Phoenix"）。
  const sorted = [...glossary]
    .filter(
      (entry) =>
        typeof entry.term === "string" &&
        entry.term.trim().length >= 2 &&
        !entry.term.includes(MASKING_PLACEHOLDER_OPEN),
    )
    .sort((a, b) => b.term.length - a.term.length);

  const lowerText = text.toLowerCase();

  for (const entry of sorted) {
    const term = entry.term.trim();
    const lowerTerm = term.toLowerCase();
    const asciiStart = /[A-Za-z0-9]/.test(term[0]);
    const asciiEnd = /[A-Za-z0-9]/.test(term[term.length - 1]);
    const prefix = sanitizePlaceholderPrefix(entry.replacementPrefix);
    const action = resolveGlossaryEffectiveAction(mode, entry.action);

    let searchFrom = 0;
    while (searchFrom <= lowerText.length - lowerTerm.length) {
      const idx = lowerText.indexOf(lowerTerm, searchFrom);
      if (idx === -1) break;
      const end = idx + lowerTerm.length;
      const prevChar = idx > 0 ? text[idx - 1] : "";
      const nextChar = end < text.length ? text[end] : "";
      const leftOk = !asciiStart || !/[A-Za-z0-9_]/.test(prevChar);
      const rightOk = !asciiEnd || !/[A-Za-z0-9_]/.test(nextChar);

      if (leftOk && rightOk) {
        spans.push({
          start: idx,
          end,
          plaintext: text.slice(idx, end),
          bucket: "customGlossary",
          prefix,
          action,
          priority: 1,
        });
      }
      searchFrom = idx + Math.max(1, lowerTerm.length);
    }
  }
}

function isInsideDsnUserinfo(start: number, text: string): boolean {
  const windowStart = Math.max(0, start - 64);
  const before = text.slice(windowStart, start);
  const schemeIdx = before.lastIndexOf("://");
  if (schemeIdx === -1) return false;
  const between = before.slice(schemeIdx + 3);
  return !/[\s/]/.test(between);
}

function detectAllSpans(text: string, policy: MaskingPolicy): DetectedSpan[] {
  const spans: DetectedSpan[] = [];

  scanCustomGlossary(spans, text, policy.customGlossary, policy.mode);

  const categoryActions: Record<MaskingCategory, EffectiveAction> = {
    secret: resolveEffectiveAction(policy.mode, policy.categories.secret),
    email: resolveEffectiveAction(policy.mode, policy.categories.email),
    phone: resolveEffectiveAction(policy.mode, policy.categories.phone),
    cnId: resolveEffectiveAction(policy.mode, policy.categories.cnId),
    bankCard: resolveEffectiveAction(policy.mode, policy.categories.bankCard),
    privateIp: resolveEffectiveAction(policy.mode, policy.categories.privateIp),
  };

  if (categoryActions.secret !== "off") {
    scanSecrets(spans, text, categoryActions.secret);
  }
  if (categoryActions.cnId !== "off") {
    pushRegexSpans(spans, text, CN_ID_RE, {
      bucket: "cnId",
      prefix: MASKING_CATEGORY_PREFIX.cnId,
      action: categoryActions.cnId,
      priority: 3,
      predicate: (val) => isValidCnId(val),
    });
  }
  if (categoryActions.bankCard !== "off") {
    pushRegexSpans(spans, text, BANK_CARD_RE, {
      bucket: "bankCard",
      prefix: MASKING_CATEGORY_PREFIX.bankCard,
      action: categoryActions.bankCard,
      priority: 4,
      predicate: (val) => isValidBankCard(val),
    });
  }
  if (categoryActions.email !== "off" && text.includes("@")) {
    pushRegexSpans(spans, text, EMAIL_RE, {
      bucket: "email",
      prefix: MASKING_CATEGORY_PREFIX.email,
      action: categoryActions.email,
      priority: 5,
      predicate: (_val, start, fullText) =>
        !isInsideDsnUserinfo(start, fullText),
    });
  }
  if (categoryActions.phone !== "off") {
    pushRegexSpans(spans, text, CN_PHONE_RE, {
      bucket: "phone",
      prefix: MASKING_CATEGORY_PREFIX.phone,
      action: categoryActions.phone,
      priority: 6,
      predicate: (val) => isValidPhoneCandidate(val),
    });
    pushRegexSpans(spans, text, INTL_PHONE_RE, {
      bucket: "phone",
      prefix: MASKING_CATEGORY_PREFIX.phone,
      action: categoryActions.phone,
      priority: 6,
      predicate: (val) => isValidPhoneCandidate(val),
    });
  }
  if (categoryActions.privateIp !== "off" && text.includes(".")) {
    pushRegexSpans(spans, text, PRIVATE_IP_RE, {
      bucket: "privateIp",
      prefix: MASKING_CATEGORY_PREFIX.privateIp,
      action: categoryActions.privateIp,
      priority: 7,
      predicate: (val) => isValidPrivateIp(val),
    });
  }

  return spans;
}

/**
 * 冲突消解：按优先级（glossary > secret > cnId > bankCard > email > phone > privateIp）、
 * 长度降序、起始位置升序贪心选取互不重叠的命中区段，最终按起始位置升序返回。
 */
function resolveNonOverlappingSpans(
  candidates: DetectedSpan[],
  allowlist: AllowlistMatcher[],
): DetectedSpan[] {
  const filtered =
    allowlist.length === 0
      ? candidates
      : candidates.filter(
          (span) => !allowlist.some((matcher) => matcher(span.plaintext)),
        );

  if (filtered.length <= 1) return filtered;

  filtered.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const accepted: DetectedSpan[] = [];
  for (const cand of filtered) {
    let overlaps = false;
    for (const existing of accepted) {
      if (cand.start < existing.end && cand.end > existing.start) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      accepted.push(cand);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

function formatBlockedReason(buckets: Set<MaskingStatBucket>): string {
  const list = [...buckets].sort().join(", ");
  return `Blocked by enterprise masking policy: sensitive content detected in categories [${list}]`;
}

/** ── 公开出站脱敏与入站还原 API ────────────────────────────────────────── */

/**
 * 扫描并脱敏单段出站文本，映射关系写入 `ctx`。
 * - 当 `policy.enabled === false` 时零开销原样返回；
 * - 若命中任何 `block` 动作，返回 `blocked: true`、`masked: ""` 与仅含类别名的 `blockedReason`。
 */
export function maskOutboundText(
  text: string,
  policy: MaskingPolicy,
  ctx: MaskingSessionContext,
): MaskTextResult {
  const policyFingerprint =
    ctx.policyFingerprint || computePolicyFingerprint(policy);

  if (!policy.enabled || !text) {
    return {
      masked: text ?? "",
      stats: ctx.getStatsSnapshot(),
      blocked: false,
      policyFingerprint,
    };
  }

  ctx.reserveExistingTokens(text);

  const allowlist = compileAllowlistMatchers(policy.allowlistPatterns);
  const candidates = detectAllSpans(text, policy);
  const spans = resolveNonOverlappingSpans(candidates, allowlist);

  if (spans.length === 0) {
    return {
      masked: text,
      stats: ctx.getStatsSnapshot(),
      blocked: false,
      policyFingerprint,
    };
  }

  const blockedBuckets = new Set<MaskingStatBucket>();
  for (const span of spans) {
    if (span.action === "block") {
      blockedBuckets.add(span.bucket);
      ctx.recordHit(span.bucket, "blocked");
    }
  }

  if (blockedBuckets.size > 0) {
    return {
      masked: "",
      stats: ctx.getStatsSnapshot(),
      blocked: true,
      blockedReason: formatBlockedReason(blockedBuckets),
      policyFingerprint,
    };
  }

  const parts: string[] = [];
  let cursor = 0;

  for (const span of spans) {
    if (span.action === "warn") {
      ctx.recordHit(span.bucket, "warned");
      continue;
    }

    const allocated = ctx.getOrCreateToken(
      span.prefix,
      span.plaintext,
      span.bucket,
      policy.maxReplacementsPerRequest,
    );
    if (allocated.token === null) {
      ctx.markLimitReached();
      ctx.recordHit(span.bucket, "warned");
      continue;
    }

    parts.push(text.slice(cursor, span.start), allocated.token);
    cursor = span.end;
    ctx.recordHit(span.bucket, "masked");
  }

  if (parts.length === 0) {
    return {
      masked: text,
      stats: ctx.getStatsSnapshot(),
      blocked: false,
      policyFingerprint,
    };
  }

  parts.push(text.slice(cursor));
  return {
    masked: parts.join(""),
    stats: ctx.getStatsSnapshot(),
    blocked: false,
    policyFingerprint,
  };
}

/**
 * 不可变地对整组聊天消息（文本 / 多模态文本分片 / assistant 历史 tool_calls 参数）执行出站脱敏。
 * 所有消息共享同一个 `MaskingSessionContext`，确保跨轮次同一敏感值映射到同一占位符。
 */
export function maskMessages<T extends MaskableMessage>(
  messages: readonly T[],
  policy: MaskingPolicy,
  ctx: MaskingSessionContext,
): MaskMessagesResult<T> {
  const policyFingerprint =
    ctx.policyFingerprint || computePolicyFingerprint(policy);

  if (!policy.enabled || messages.length === 0) {
    return {
      masked: [...messages],
      stats: ctx.getStatsSnapshot(),
      blocked: false,
      policyFingerprint,
    };
  }

  const maskedMessages: T[] = [];
  let blockedReason: string | undefined;

  for (const msg of messages) {
    let nextContent: string | MaskableTextPart[] = msg.content;
    if (typeof msg.content === "string") {
      const res = maskOutboundText(msg.content, policy, ctx);
      if (res.blocked) {
        blockedReason = res.blockedReason;
        break;
      }
      nextContent = res.masked;
    } else if (Array.isArray(msg.content)) {
      const nextParts: MaskableTextPart[] = [];
      for (const part of msg.content) {
        if (part && part.type === "text" && typeof part.text === "string") {
          const res = maskOutboundText(part.text, policy, ctx);
          if (res.blocked) {
            blockedReason = res.blockedReason;
            break;
          }
          nextParts.push({ ...part, text: res.masked });
        } else {
          nextParts.push(part);
        }
      }
      if (blockedReason) break;
      nextContent = nextParts;
    }

    let nextToolCalls = msg.tool_calls;
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const clonedCalls: MaskableToolCall[] = [];
      for (const tc of msg.tool_calls) {
        if (tc?.function && typeof tc.function.arguments === "string") {
          const res = maskOutboundText(tc.function.arguments, policy, ctx);
          if (res.blocked) {
            blockedReason = res.blockedReason;
            break;
          }
          clonedCalls.push({
            ...tc,
            function: {
              ...tc.function,
              arguments: res.masked,
            },
          });
        } else {
          clonedCalls.push(tc);
        }
      }
      if (blockedReason) break;
      nextToolCalls = clonedCalls;
    }

    const clonedMsg: T = {
      ...msg,
      content: nextContent,
      ...(nextToolCalls !== undefined ? { tool_calls: nextToolCalls } : {}),
    };
    maskedMessages.push(clonedMsg);
  }

  if (blockedReason) {
    return {
      masked: [],
      stats: ctx.getStatsSnapshot(),
      blocked: true,
      blockedReason,
      policyFingerprint,
    };
  }

  return {
    masked: maskedMessages,
    stats: ctx.getStatsSnapshot(),
    blocked: false,
    policyFingerprint,
  };
}

export interface UnmaskInboundOptions {
  /**
   * 为 `true` 时将还原出的明文片段按 JSON 字符串字面量转义（`JSON.stringify(restored).slice(1, -1)`），
   * 仅作用于占位符替换结果，确保流式工具调用参数增量中的多行 PEM 私钥、`"` 与 `\` 保持合法 JSON。
   */
  jsonStringEscape?: boolean;
}

/**
 * 单遍确定性还原入站文本中由本会话签发的占位符。
 * - 非本会话签发的 `[ACF_...]` 保持原样；
 * - 单遍替换保证已还原明文自身即便含占位符字面量也不会被递归展开。
 */
export function unmaskInboundText(
  text: string,
  ctx: MaskingSessionContext,
  options?: UnmaskInboundOptions,
): string {
  if (!text || !ctx.hasTokens() || !text.includes(MASKING_PLACEHOLDER_OPEN)) {
    return text ?? "";
  }
  const escapeForJsonString = options?.jsonStringEscape === true;
  return text.replace(MASKING_PLACEHOLDER_RE, (token) => {
    const restored = ctx.resolveToken(token);
    if (restored === undefined) return token;
    return escapeForJsonString
      ? JSON.stringify(restored).slice(1, -1)
      : restored;
  });
}

function unmaskJsonValueRecursive(
  value: unknown,
  ctx: MaskingSessionContext,
  depth = 0,
): unknown {
  if (depth > 32 || value === null || value === undefined) return value;
  if (typeof value === "string") return unmaskInboundText(value, ctx);
  if (Array.isArray(value)) {
    return value.map((item) => unmaskJsonValueRecursive(item, ctx, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = unmaskJsonValueRecursive(v, ctx, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * 还原非流式工具调用参数中的占位符：若参数为合法 JSON，则在解析后逐字符串字段还原再重新序列化，
 * 保证含换行/引号的多行密钥或密码还原后依然是合法 JSON。
 */
export function unmaskToolCalls<T extends MaskableToolCall>(
  toolCalls: readonly T[] | undefined,
  ctx: MaskingSessionContext,
): T[] | undefined {
  if (!toolCalls || toolCalls.length === 0 || !ctx.hasTokens()) {
    return toolCalls ? [...toolCalls] : undefined;
  }
  return toolCalls.map((tc) => {
    const rawArgs = tc?.function?.arguments;
    if (
      typeof rawArgs !== "string" ||
      !rawArgs.includes(MASKING_PLACEHOLDER_OPEN)
    ) {
      return tc;
    }
    let restoredArgs: string;
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      restoredArgs = JSON.stringify(unmaskJsonValueRecursive(parsed, ctx));
    } catch {
      restoredArgs = unmaskInboundText(rawArgs, ctx);
    }
    return {
      ...tc,
      function: {
        ...tc.function,
        arguments: restoredArgs,
      },
    };
  });
}

/**
 * SSE 流式入站占位符还原器（有界滑动窗口状态机）。
 *
 * 工作原理：
 * - 当 chunk 尾部出现可能是本会话某占位符严格前缀的 `[` / `[A` / `[ACF_...` 片段时，
 *   只扣留该未闭合后缀（最多 39 字符），其余全部立刻还原并吐出，实现近零延迟流式输出；
 * - 普通 `[0]`、`[link]` 或非本会话前缀绝不扣留；
 * - 扣留发生在还原**之前**，确保已还原明文永不回流缓冲区触发二次展开；
 * - 流结束时务必调用 `flush()` 吐出最后残留内容。
 */
export interface StreamingUnmaskerOptions {
  /** 启用后将还原值按 JSON 字符串内容转义，适用于流式 tool_calls `arguments` 增量。 */
  jsonStringEscape?: boolean;
}

export class StreamingUnmasker {
  private pending = "";
  private readonly unmaskOptions?: UnmaskInboundOptions;

  constructor(
    private readonly ctx: MaskingSessionContext,
    options?: StreamingUnmaskerOptions,
  ) {
    if (options?.jsonStringEscape) {
      this.unmaskOptions = { jsonStringEscape: true };
    }
  }

  /** 当前扣留在滑动窗口中的字符数（仅用于诊断/测试，不含明文）。 */
  get pendingLength(): number {
    return this.pending.length;
  }

  /** 输入一个上游 SSE 文本分片，返回可安全立刻发送给客户端的已还原分片。 */
  push(chunk: string): string {
    if (!chunk) return "";
    if (!this.ctx.hasTokens()) {
      if (this.pending.length > 0) {
        const out = this.pending + chunk;
        this.pending = "";
        return out;
      }
      return chunk;
    }

    const combined = this.pending.length > 0 ? this.pending + chunk : chunk;
    const maxWindow = Math.min(
      MASKING_PLACEHOLDER_MAX_LENGTH,
      Math.max(MASKING_PLACEHOLDER_OPEN.length + 1, this.ctx.maxTokenLength()),
    );
    const searchStart = Math.max(0, combined.length - (maxWindow - 1));

    let holdIndex = -1;
    for (let i = searchStart; i < combined.length; i += 1) {
      if (combined.charCodeAt(i) !== 91 /* '[' */) continue;
      const tail = combined.slice(i);
      if (this.isHoldablePrefix(tail)) {
        holdIndex = i;
        break;
      }
    }

    if (holdIndex === -1) {
      this.pending = "";
      return unmaskInboundText(combined, this.ctx, this.unmaskOptions);
    }

    const safeRaw = combined.slice(0, holdIndex);
    this.pending = combined.slice(holdIndex);
    return safeRaw.length > 0
      ? unmaskInboundText(safeRaw, this.ctx, this.unmaskOptions)
      : "";
  }

  /** 流结束时冲刷剩余缓冲区并清空状态。 */
  flush(): string {
    if (this.pending.length === 0) return "";
    const remaining = this.pending;
    this.pending = "";
    return unmaskInboundText(remaining, this.ctx, this.unmaskOptions);
  }

  /** 重置内部缓冲区。 */
  reset(): void {
    this.pending = "";
  }

  private isHoldablePrefix(tail: string): boolean {
    if (tail.length === 0 || tail.length >= MASKING_PLACEHOLDER_MAX_LENGTH) {
      return false;
    }
    // 1–5 字符先与 "[ACF_" 做 O(1) 前缀比对，瞬间过滤绝大多数普通 "["。
    if (tail.length <= MASKING_PLACEHOLDER_OPEN.length) {
      return MASKING_PLACEHOLDER_OPEN.startsWith(tail);
    }
    if (!tail.startsWith(MASKING_PLACEHOLDER_OPEN)) {
      return false;
    }
    if (tail.includes("]")) {
      return false;
    }
    return this.ctx.hasStrictTokenPrefix(tail);
  }
}
