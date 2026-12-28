/**
 * Wave 20（w20-session-query）：跨会话消息全文检索的纯函数边界。
 *
 * 所有无 IO 的判定都在这里：ILIKE 模式串、时间/角色/条数归一化、不透明游标、
 * 命中片段裁剪、步骤到检索文档的投影。服务层只做查询编排，因此这些边界可以
 * 直接单测，不用起 Nest / PG。
 */
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { escapeLikePattern } from "../../audit/audit.service";
import { AGENT_STEP_ROLES } from "../entities/agent-step.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import {
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../runtime/agent-session-ownership";
import {
  SESSION_QUERY_DEFAULT_LIMIT,
  SESSION_QUERY_MAX_DOC_TEXT_CHARS,
  SESSION_QUERY_MAX_LIMIT,
  SESSION_QUERY_MAX_QUERY_CHARS,
  SESSION_QUERY_MAX_ROLE_CHARS,
  SESSION_QUERY_MAX_TOOL_NAME_CHARS,
  SESSION_QUERY_SNIPPET_CLOSE,
  SESSION_QUERY_SNIPPET_OPEN,
  SESSION_QUERY_SNIPPET_RADIUS,
} from "./session-query.constants";
import { sessionQueryError } from "./session-query.errors";

/** `search()` 的入参形状（HTTP 面是 query DTO 的同名字段）。 */
export interface SessionQuerySearchInput {
  q?: string | null;
  role?: string | null;
  tool?: string | null;
  from?: string | null;
  to?: string | null;
  cursor?: string | null;
  limit?: number | string | null;
}

/** 不透明游标解出的排序锚点（`(createdAt, id)` 倒序键集）。 */
export interface SessionQueryCursor {
  createdAt: Date;
  id: string;
}

export interface NormalizedSessionQuery {
  q: string;
  role: string | null;
  tool: string | null;
  from: Date | null;
  to: Date | null;
  cursor: SessionQueryCursor | null;
  limit: number;
}

/** ILIKE 模式串：先转义 `%` / `_` / `\`，再包两侧通配符。 */
export function buildSessionSearchPattern(keyword: string): string {
  return `%${escapeLikePattern(keyword)}%`;
}

/**
 * 把 query DTO 的原始字段归一化为服务层要用的形状。
 *
 * 空关键词 → 400 SESSION_QUERY_QUERY_REQUIRED（不是空结果：「还没输入」与
 * 「确实没命中」在 UI 上无法区分，与全局搜索同口径）。超长关键词截断而不是
 * 报错（粘贴长文本是正常操作）。
 */
export function normalizeSessionQuery(
  input: SessionQuerySearchInput,
): NormalizedSessionQuery {
  const q = typeof input.q === "string" ? input.q.trim() : "";
  if (!q) throw sessionQueryError("SESSION_QUERY_QUERY_REQUIRED");
  const keyword = q.slice(0, SESSION_QUERY_MAX_QUERY_CHARS);

  const role = normalizeSessionQueryRole(input.role);
  const tool = normalizeSessionQueryTool(input.tool);
  const from = normalizeSessionQueryTime(input.from, "起始时间");
  const to = normalizeSessionQueryTime(input.to, "截止时间");
  if (from && to && from.getTime() > to.getTime()) {
    throw sessionQueryError("SESSION_QUERY_INVALID_TIME", {
      detail: "起始时间不能晚于截止时间",
    });
  }

  const cursorRaw = typeof input.cursor === "string" ? input.cursor.trim() : "";
  return {
    q: keyword,
    role,
    tool,
    from,
    to,
    cursor: cursorRaw ? decodeSessionQueryCursor(cursorRaw) : null,
    limit: normalizeSessionQueryLimit(input.limit),
  };
}

function normalizeSessionQueryRole(raw?: string | null): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  if (!(AGENT_STEP_ROLES as readonly string[]).includes(text)) {
    throw sessionQueryError("SESSION_QUERY_INVALID_ARGUMENT", {
      detail: `不支持的消息角色：${text.slice(0, SESSION_QUERY_MAX_ROLE_CHARS)}`,
    });
  }
  return text;
}

function normalizeSessionQueryTool(raw?: string | null): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  return text.slice(0, SESSION_QUERY_MAX_TOOL_NAME_CHARS);
}

const ISO_TIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function normalizeSessionQueryTime(
  raw: string | null | undefined,
  label: string,
): Date | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  if (!ISO_TIME_RE.test(text)) {
    throw sessionQueryError("SESSION_QUERY_INVALID_TIME", {
      detail: `${label}不是标准时间格式`,
    });
  }
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) {
    throw sessionQueryError("SESSION_QUERY_INVALID_TIME", {
      detail: `${label}不是标准时间格式`,
    });
  }
  return at;
}

/** limit 非法值回落缺省并夹到 [1, 100]（与全局搜索同口径，不报错）。 */
export function normalizeSessionQueryLimit(
  raw?: number | string | null,
): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return SESSION_QUERY_DEFAULT_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return SESSION_QUERY_DEFAULT_LIMIT;
  const integer = Math.floor(parsed);
  if (integer <= 0) return SESSION_QUERY_DEFAULT_LIMIT;
  return Math.min(integer, SESSION_QUERY_MAX_LIMIT);
}

/** 把游标编码成不透明的 base64 JSON：`{createdAt, id}`。 */
export function encodeSessionQueryCursor(cursor: {
  createdAt: Date | string;
  id: string;
}): string {
  const createdAt =
    cursor.createdAt instanceof Date
      ? cursor.createdAt.toISOString()
      : new Date(cursor.createdAt).toISOString();
  return Buffer.from(
    JSON.stringify({ createdAt, id: cursor.id }),
    "utf8",
  ).toString("base64url");
}

/** 解游标；任何不合法形态一律 400 SESSION_QUERY_INVALID_CURSOR（不 500）。 */
export function decodeSessionQueryCursor(raw: string): SessionQueryCursor {
  let parsed: { createdAt?: unknown; id?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw sessionQueryError("SESSION_QUERY_INVALID_CURSOR");
  }
  if (
    typeof parsed?.createdAt !== "string" ||
    typeof parsed?.id !== "string" ||
    !isUuidShape(parsed.id)
  ) {
    throw sessionQueryError("SESSION_QUERY_INVALID_CURSOR");
  }
  const createdAt = new Date(parsed.createdAt);
  if (Number.isNaN(createdAt.getTime())) {
    throw sessionQueryError("SESSION_QUERY_INVALID_CURSOR");
  }
  return { createdAt, id: parsed.id };
}

/**
 * 命中片段：命中词前后各最多 120 字，命中词用 `[[…]]` 纯文本标记。
 *
 * 不做 HTML 转义也不产出 HTML 标签——调用方按纯文本渲染（前端若要高亮就按
 * 标记切段，绝不能当 `dangerouslySetInnerHTML`）。原文不足长度时不加省略号。
 */
export function buildSessionSnippet(text: string, query: string): string {
  const source = text ?? "";
  const needle = (query ?? "").toLowerCase();
  const hit = needle ? source.toLowerCase().indexOf(needle) : -1;
  if (hit < 0) {
    const clipped = source.slice(0, SESSION_QUERY_SNIPPET_RADIUS * 2);
    return source.length > clipped.length ? `${clipped}…` : clipped;
  }
  const start = Math.max(0, hit - SESSION_QUERY_SNIPPET_RADIUS);
  const end = Math.min(
    source.length,
    hit + needle.length + SESSION_QUERY_SNIPPET_RADIUS,
  );
  const before = source.slice(start, hit);
  const match = source.slice(hit, hit + needle.length);
  const after = source.slice(hit + needle.length, end);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < source.length ? "…" : "";
  return `${prefix}${before}${SESSION_QUERY_SNIPPET_OPEN}${match}${SESSION_QUERY_SNIPPET_CLOSE}${after}${suffix}`;
}

/** 非 ADMIN 的可见范围：与 search.service.loadSessions 同源（viewerOwnerTokens）。 */
export function resolveSessionQueryOwnerTokens(
  viewer?: AuthUser | null,
): string[] | null {
  if (viewer === undefined) return null; // 内部可信调用：不收窄
  if (viewer === null) return []; // 显式无主体：fail-closed
  if (viewer.role === UserRole.ADMIN) return null; // 管理员全量
  return viewerOwnerTokens(viewer);
}

/**
 * Wave 41（r77 B-1）：非 ADMIN 读面可见的受托用户编号。
 * ADMIN / 内部调用 / 显式无主体均返回 null；普通用户返回正安全整数用户 id。
 */
export function resolveSessionQueryAssigneeId(
  viewer?: AuthUser | null,
): number | null {
  if (viewer === undefined || viewer === null) return null;
  if (viewer.role === UserRole.ADMIN) return null;
  return resolveViewerUserId(viewer);
}

/**
 * Wave 41（r77 B-1）：构造非 ADMIN 会话只读可见性的 SQL 谓词片段。
 * 放行原发起人（`s."createdBy" = ANY($n::text[])`）或交接接收人
 * （`s."assignedToUserId" = $m`）；两者皆空时 fail-closed 返回 `1 = 0`。
 */
export function buildSessionVisibilityPredicate(
  ownerTokens: string[],
  assigneeUserId: number | null | undefined,
  startParamIndex: number,
): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts: string[] = [];
  if (ownerTokens.length > 0) {
    params.push(ownerTokens);
    parts.push(
      `s."createdBy" = ANY($${startParamIndex + params.length - 1}::text[])`,
    );
  }
  if (
    typeof assigneeUserId === "number" &&
    Number.isSafeInteger(assigneeUserId) &&
    assigneeUserId > 0
  ) {
    params.push(assigneeUserId);
    parts.push(
      `s."assignedToUserId" = $${startParamIndex + params.length - 1}`,
    );
  }
  if (parts.length === 0) return { clause: "1 = 0", params };
  if (parts.length === 1) return { clause: parts[0], params };
  return { clause: `(${parts.join(" OR ")})`, params };
}

/** 一篇待 upsert 的检索文档。 */
export interface SessionSearchDocDraft {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  text: string;
  createdAt: Date;
  updatedAt: Date;
}

function readToolCallName(call: unknown): string | null {
  if (!call || typeof call !== "object") return null;
  const item = call as Record<string, unknown>;
  const fn =
    item.function && typeof item.function === "object"
      ? (item.function as Record<string, unknown>)
      : null;
  const name =
    typeof fn?.name === "string"
      ? fn.name
      : typeof item.name === "string"
        ? item.name
        : null;
  return name && name.trim()
    ? name.trim().slice(0, SESSION_QUERY_MAX_TOOL_NAME_CHARS)
    : null;
}

function readToolCallArguments(call: unknown): string {
  if (!call || typeof call !== "object") return "";
  const item = call as Record<string, unknown>;
  const fn =
    item.function && typeof item.function === "object"
      ? (item.function as Record<string, unknown>)
      : null;
  const args = fn?.arguments ?? item.arguments ?? item.args ?? null;
  if (args === null || args === undefined) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args);
  } catch {
    return "";
  }
}

/** 一步的正文：content（trim）+ 其工具调用的名字/参数文本。 */
export function buildSessionSearchDocText(
  step: Pick<AgentStep, "content" | "toolCallsJson">,
): string {
  const parts: string[] = [];
  const content = typeof step.content === "string" ? step.content.trim() : "";
  if (content) parts.push(content);
  const calls = Array.isArray(step.toolCallsJson) ? step.toolCallsJson : [];
  for (const call of calls) {
    const name = readToolCallName(call) ?? "";
    const args = readToolCallArguments(call);
    if (name || args) parts.push([name, args].filter(Boolean).join(" "));
  }
  return parts.join("\n").trim().slice(0, SESSION_QUERY_MAX_DOC_TEXT_CHARS);
}

/**
 * 把 listSteps 的步骤投影成检索文档。
 *
 * toolName 取值顺序：本步 toolCallsJson 的第一个函数名；role=tool 的步骤再按
 * toolCallId 回查发起它的那一步（同一批 steps 内建表）。无正文的步骤跳过。
 */
export function buildSessionSearchDocs(
  sessionId: string,
  steps: readonly AgentStep[],
  now: Date = new Date(),
): SessionSearchDocDraft[] {
  const callNames = new Map<string, string>();
  for (const step of steps) {
    const calls = Array.isArray(step.toolCallsJson) ? step.toolCallsJson : [];
    for (const call of calls) {
      const id =
        call && typeof call === "object"
          ? (call as Record<string, unknown>).id
          : null;
      const name = readToolCallName(call);
      if (typeof id === "string" && name) callNames.set(id, name);
    }
  }

  const docs: SessionSearchDocDraft[] = [];
  for (const step of steps) {
    const text = buildSessionSearchDocText(step);
    if (!text) continue;
    const calls = Array.isArray(step.toolCallsJson) ? step.toolCallsJson : [];
    let toolName = calls.length > 0 ? readToolCallName(calls[0]) : null;
    if (!toolName && step.toolCallId) {
      toolName = callNames.get(step.toolCallId) ?? null;
    }
    docs.push({
      sessionId,
      seq: step.seq,
      role: String(step.role ?? "").slice(0, SESSION_QUERY_MAX_ROLE_CHARS),
      toolName,
      text,
      createdAt:
        step.createdAt instanceof Date
          ? step.createdAt
          : new Date(step.createdAt),
      updatedAt: now,
    });
  }
  return docs;
}
