import { redactAttachmentText } from "../../agent/attachments/agent-attachments.redactor";
import type {
  ResolvedWorkbenchMentionItemDto,
  WorkbenchMentionKind,
} from "./dto/workbench-mentions.dto";

/** 单条业务实体解析摘要的硬上限（字符数）。 */
export const WORKBENCH_MENTION_MAX_SUMMARY_CHARS = 1200;

/** 检索 limit 的默认值与硬上限。 */
export const WORKBENCH_MENTION_DEFAULT_LIMIT = 8;
export const WORKBENCH_MENTION_MAX_LIMIT = 20;

/** 单次 resolve 最多允许的引用条数。 */
export const WORKBENCH_MENTION_MAX_REFERENCES = 5;

const SHORT_ID_LENGTH = 8;
const TOKEN_SLUG_MAX = 36;
const SUBTITLE_MAX = 120;

/** LIKE 元字符转义（先 `\` 再 `%`/`_`）。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

/** 解析 limit 查询参数：非法或非正数回落默认值，合法值夹到 [1, max]。 */
export function parseMentionLimit(
  raw: string | undefined | null,
  fallback = WORKBENCH_MENTION_DEFAULT_LIMIT,
  max = WORKBENCH_MENTION_MAX_LIMIT,
): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const int = Math.floor(n);
  if (int <= 0) return fallback;
  return Math.min(int, max);
}

/** 单行预览裁剪，压缩多余空白。 */
export function clipSingleLine(
  value: unknown,
  max = SUBTITLE_MAX,
): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length > max
    ? `${normalized.slice(0, max - 1)}…`
    : normalized;
}

/** 从展示名派生稳定的无空白短 slug，供 `@kind:<token>` 使用。 */
export function toMentionSlug(rawName: unknown, fallbackId: string): string {
  const shortId =
    fallbackId.replace(/[^a-zA-Z0-9]/g, "").slice(0, SHORT_ID_LENGTH) ||
    fallbackId.slice(0, SHORT_ID_LENGTH);
  if (typeof rawName !== "string") return shortId;
  const cleaned = rawName
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[@<>()[\]{}:;"'`\\/|,*?#!$%^&+=~]+/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return shortId;
  return cleaned.slice(0, TOKEN_SLUG_MAX);
}

/** 生成标准 `@` 插入 token（如 `@exec:ab12cd34`、`@task:daily-sync`、`@kb:...`）。 */
export function buildInsertToken(
  kind: WorkbenchMentionKind,
  id: string,
  label: string,
): string {
  switch (kind) {
    case "execution":
      return `@exec:${id.slice(0, SHORT_ID_LENGTH)}`;
    case "task":
      return `@task:${toMentionSlug(label, id)}`;
    case "kb":
      return `@kb:${toMentionSlug(label, id)}`;
    case "preset":
      return `@preset:${toMentionSlug(label, id)}`;
    case "employee":
      return `@employee:${toMentionSlug(label, id)}`;
  }
}

/** 把 JSON 值投影为有界字符串（用于执行结果/预设参数预览）。 */
export function stringifyBoundedJson(value: unknown, max = 400): string | null {
  if (value === null || value === undefined) return null;
  let text: string;
  if (typeof value === "string") {
    text = value.trim();
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      return null;
    }
  }
  if (!text || text === "{}" || text === "[]") return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 脱敏 + 防信封逃逸 + 1200 字硬截断。 */
export function sanitizeAndBoundSummary(rawText: string): {
  summary: string;
  truncated: boolean;
  redacted: boolean;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { summary: "", truncated: false, redacted: false };
  }
  const redaction = redactAttachmentText(trimmed);
  const envelopeSafe = redaction.text.replace(
    /<\/(referenced_context|item)\s*>/gi,
    "[escaped_/$1]",
  );
  const truncated = envelopeSafe.length > WORKBENCH_MENTION_MAX_SUMMARY_CHARS;
  const summary = truncated
    ? `${envelopeSafe.slice(0, WORKBENCH_MENTION_MAX_SUMMARY_CHARS - 1)}…`
    : envelopeSafe;

  return {
    summary,
    truncated,
    redacted: redaction.redacted,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 把已解析且脱敏的实体摘要装配为标准 `<referenced_context>` 块。 */
export function buildReferencedContextBlock(
  items: ReadonlyArray<ResolvedWorkbenchMentionItemDto>,
): string {
  if (items.length === 0) return "";
  const blocks = items.map((item) => {
    const attrs = [
      `kind="${escapeXmlAttr(item.kind)}"`,
      `id="${escapeXmlAttr(item.id)}"`,
      `token="${escapeXmlAttr(item.insertToken)}"`,
      `label="${escapeXmlAttr(item.label)}"`,
    ].join(" ");
    return `<item ${attrs}>\n${item.summary}\n</item>`;
  });
  return `<referenced_context>\n${blocks.join("\n")}\n</referenced_context>`;
}

/** 多路结果按优先级轮转交错，避免单路热门结果挤占全部展示名额。 */
export function interleaveBuckets<T>(
  buckets: ReadonlyArray<ReadonlyArray<T>>,
  limit: number,
): T[] {
  const out: T[] = [];
  const cursors = buckets.map(() => 0);
  while (out.length < limit) {
    let progressed = false;
    for (let i = 0; i < buckets.length && out.length < limit; i += 1) {
      const idx = cursors[i];
      if (idx < buckets[i].length) {
        out.push(buckets[i][idx]);
        cursors[i] = idx + 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return out;
}

/** 格式化时间字段为紧凑 ISO 字符串（无有效时间返回 null）。 */
export function formatTimestamp(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}
