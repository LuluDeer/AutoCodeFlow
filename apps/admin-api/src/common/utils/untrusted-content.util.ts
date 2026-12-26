import { sanitizeSecrets } from "./sanitize-secrets.util";

/**
 * 不可信外部内容与持久化记忆的 Unicode 隐写防护工具。
 *
 * 解决三类隐蔽攻击面：
 *  1. 隐形 Unicode 走私（Tag Block U+E0000..U+E0FFF、双向控制符 Bidi override/isolate、
 *     零宽/可忽略字符、以及 Zalgo 组合音标堆叠）；
 *  2. 外部内容围栏逃逸（外部网页/工单/工具输出伪造闭合标签 `</untrusted_external_source>`）；
 *  3. 持久化记忆投毒（把隐形指令或明文密钥/凭据写入长期记忆）。
 */

/** 连续组合附加符号（`\p{M}`）允许的最大长度，超出即截断以阻断 Zalgo 混淆。 */
export const MAX_CONSECUTIVE_COMBINING_MARKS = 4;

/**
 * 隐形走私字符集：
 *  - Unicode Tag Block & Plane-14 ignorables: U+E0000..U+E0FFF
 *  - Bidi override / isolate / directional marks: U+202A..U+202E, U+2066..U+2069, U+200E, U+200F, U+061C
 *  - Zero-width / ignorable / smuggling chars: U+200B..U+200D, U+FEFF, U+00AD, U+2800, U+FFFC, U+2060
 */
const INVISIBLE_SMUGGLING_CHARS_RE =
  /[\u{E0000}-\u{E0FFF}\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u200B-\u200D\uFEFF\u00AD\u2800\uFFFC\u2060]/gu;

/** 超过 4 个连续组合标记（`\p{M}`）的 Zalgo 序列。 */
const EXCESSIVE_COMBINING_MARKS_RE = /(\p{M}{4})\p{M}+/gu;

/** 至少包含一个可见字母（含 CJK 汉字/假名/谚文与拉丁字母）或数字。 */
const VISIBLE_ALNUM_OR_CJK_RE = /[\p{L}\p{N}]/u;

/** 外部围栏闭合/嵌套标签匹配（忽略大小写与空白填充）。 */
const UNTRUSTED_FENCE_TAG_RE = /<\s*(\/?)\s*untrusted_external_source\b/gi;

/** 平台结构化令牌补充检测（与 `sanitizeSecrets` 联合，防止短格式凭据漏网）。 */
const PLATFORM_SECRET_PREFIX_RE =
  /\bacf_(?:pat|sk|tok|key|live|test)_[A-Za-z0-9_-]{12,}\b/i;

export interface DurableMemoryTextValidationResult {
  ok: boolean;
  sanitized: string;
  reason?: string;
}

/**
 * 剥离不可见 Unicode 走私字符并限制连续组合标记（<= 4），
 * 同时完整保留正常 CJK、拉丁字母数字、换行、制表符与常规标点。
 */
export function stripInvisibleSmugglingChars(text: string): string {
  if (typeof text !== "string" || text.length === 0) return "";
  return text
    .replace(INVISIBLE_SMUGGLING_CHARS_RE, "")
    .replace(EXCESSIVE_COMBINING_MARKS_RE, "$1");
}

function escapeXmlAttribute(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 将不可信外部内容隔离在 `<untrusted_external_source source="...">...</untrusted_external_source>` 围栏内。
 *
 * 顺序很关键：必须先剥离隐形走私字符，再中和围栏标签——否则攻击者可在
 * `</untrusted_\u200Bexternal_source>` 内插入零宽字符绕过正则匹配。
 */
export function fenceUntrustedExternalContent(
  sourceLabel: string,
  text: string,
): string {
  const cleanedLabel = stripInvisibleSmugglingChars(sourceLabel)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  const safeSource = escapeXmlAttribute(cleanedLabel || "external");

  const strippedText = stripInvisibleSmugglingChars(text);
  // 替换 `<` 为 `&lt;` 而非直接删除：避免 `</</untrusted_external_source>untrusted_external_source>`
  // 类型的拼接重构逃逸。
  const neutralizedText = strippedText.replace(
    UNTRUSTED_FENCE_TAG_RE,
    "&lt;$1untrusted_external_source",
  );

  return `<untrusted_external_source source="${safeSource}">${neutralizedText}</untrusted_external_source>`;
}

/**
 * 校验待写入持久化记忆的文本：
 *  1. 剥离隐形 Unicode 走私字符并收拢首尾空白；
 *  2. 拒绝剥离后无任何可见字母/数字/CJK 内容的纯符号或纯隐形走私载荷；
 *  3. 借助全仓唯一 `sanitizeSecrets` + 平台凭据前缀规则拒绝夹带密钥/凭据的事实。
 */
export function validateDurableMemoryText(
  text: string,
): DurableMemoryTextValidationResult {
  const sanitized = stripInvisibleSmugglingChars(text).trim();

  if (!sanitized || !VISIBLE_ALNUM_OR_CJK_RE.test(sanitized)) {
    return {
      ok: false,
      sanitized,
      reason:
        "持久化记忆正文必须包含可见字母、数字或中文内容（不可为空、纯符号或纯隐形走私字符）",
    };
  }

  const redacted = sanitizeSecrets(sanitized);
  if (redacted !== sanitized || PLATFORM_SECRET_PREFIX_RE.test(sanitized)) {
    return {
      ok: false,
      sanitized: redacted.replace(PLATFORM_SECRET_PREFIX_RE, "[REDACTED]"),
      reason: "持久化记忆正文包含疑似密钥或凭据内容，已拒绝写入",
    };
  }

  return { ok: true, sanitized };
}
