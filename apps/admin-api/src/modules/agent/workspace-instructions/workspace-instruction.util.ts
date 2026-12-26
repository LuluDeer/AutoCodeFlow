import { createHash } from "node:crypto";

import type { WorkspaceInstructionScopeType } from "./entities/workspace-instruction-doc.entity";

/** 工作区指令进入系统提示的默认总预算（64KB，按 UTF-8 字节计）。 */
export const WORKSPACE_INSTRUCTION_MAX_BYTES = 64 * 1024;
/** 工作区指令文本段的固定标题。 */
export const WORKSPACE_INSTRUCTION_BLOCK_HEADING = "## 工作区指令";
/** 超出预算时的明确截断标记。 */
export const WORKSPACE_INSTRUCTION_TRUNCATION_MARKER =
  "[已截断：原文超出预算，仅保留前文]";

/** 解析只依赖这些字段；实体行与单测对象都满足。 */
export interface WorkspaceInstructionDocLike {
  id?: string | null;
  scopeType?: string | null;
  scopeId?: string | null;
  path?: string | null;
  content?: string | null;
  enabled?: boolean | null;
}

/** 运行时注入门面的确定性返回结构（供 rebuildMessages 消费与观测）。 */
export interface InstructionPromptBlockResult {
  block: string | null;
  sha256: string | null;
  matchedDocIds: string[];
}

export interface ResolveWorkspaceInstructionsOptions {
  maxBytes?: number;
}

/**
 * resolveWorkspaceInstructions 的返回。
 *
 *  - `text`：拼好的指令正文（不含顶层标题，已按预算裁剪）；
 *  - `included`：有内容进入 text 的文档数（含被裁剪的文档）；
 *  - `dropped`：未进入 text 的文档数（同内容去重 + 预算不足）；
 *  - `truncated`：included 中被裁剪的文档数。
 */
export interface ResolvedWorkspaceInstructions {
  text: string;
  included: number;
  dropped: number;
  truncated: number;
}

/** 会话解析出的作用域引用。 */
export interface WorkspaceInstructionScopeRef {
  scopeType: WorkspaceInstructionScopeType;
  scopeId: string;
}

/** 只读会话字段的结构化接口（避免 util 依赖实体装饰器）。 */
export interface WorkspaceInstructionSessionLike {
  createdBy?: string | null;
  projectId?: string | null;
  contextJson?: Record<string, unknown> | null;
  scopeJson?: Record<string, unknown> | null;
}

/** content 的 sha256 小写十六进制摘要（contentHash 列的唯一计算点）。 */
export function sha256Content(content: string): string {
  return createHash("sha256")
    .update(
      typeof content === "string" ? content : String(content ?? ""),
      "utf8",
    )
    .digest("hex");
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * 按 UTF-8 字节裁剪，绝不把多字节字符切成两半（for-of 按码点迭代）。
 */
export function truncateUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8Bytes(text) <= maxBytes) return text;
  let used = 0;
  let out = "";
  for (const ch of text) {
    const size = utf8Bytes(ch);
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

const SCOPE_RANK: Record<string, number> = { user: 0, project: 1 };

function scopeRank(scopeType: string | null | undefined): number {
  if (!scopeType) return 2;
  const rank = SCOPE_RANK[scopeType];
  return rank === undefined ? 2 : rank;
}

function pathDepth(path: string): number {
  return path.split("/").filter(Boolean).length;
}

/**
 * 级联顺序：user 在 project 之前；同作用域先宽后窄（路径层级浅在前），
 * 同层按 path 字典序；再以 scopeId 兜底保证稳定。
 *
 * `Array.prototype.sort` 是稳定排序，本函数只做全序比较的补充。
 */
export function compareWorkspaceInstructionDocs(
  a: WorkspaceInstructionDocLike,
  b: WorkspaceInstructionDocLike,
): number {
  const byScope = scopeRank(a.scopeType) - scopeRank(b.scopeType);
  if (byScope !== 0) return byScope;
  const aScopeId = String(a.scopeId ?? "");
  const bScopeId = String(b.scopeId ?? "");
  if (aScopeId !== bScopeId) return aScopeId < bScopeId ? -1 : 1;
  const aPath = String(a.path ?? "");
  const bPath = String(b.path ?? "");
  const byDepth = pathDepth(aPath) - pathDepth(bPath);
  if (byDepth !== 0) return byDepth;
  if (aPath !== bPath) return aPath < bPath ? -1 : 1;
  const aId = String(a.id ?? "");
  const bId = String(b.id ?? "");
  if (aId !== bId) return aId < bId ? -1 : 1;
  return 0;
}

function sectionText(doc: WorkspaceInstructionDocLike): string {
  const path = typeof doc.path === "string" ? doc.path : "";
  const content = typeof doc.content === "string" ? doc.content : "";
  return `### ${path}\n${content}`;
}

/**
 * 在 room 字节内为一份放不下的文档生成「前缀 + 已截断标记」的裁剪段。
 * 连固定前缀与标记都放不下时返回 null（整条丢弃）。
 */
function clipSectionText(
  doc: WorkspaceInstructionDocLike,
  room: number,
): string | null {
  if (room <= 0) return null;
  const path = typeof doc.path === "string" ? doc.path : "";
  const prefix = `### ${path}\n`;
  const suffix = `\n${WORKSPACE_INSTRUCTION_TRUNCATION_MARKER}`;
  const fixed = utf8Bytes(prefix) + utf8Bytes(suffix);
  if (room < fixed) return null;
  const content = typeof doc.content === "string" ? doc.content : "";
  const kept = truncateUtf8ToBytes(content, room - fixed);
  return `${prefix}${kept}${suffix}`;
}

function normalizeMaxBytes(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return WORKSPACE_INSTRUCTION_MAX_BYTES;
  }
  return Math.max(0, Math.floor(raw));
}

/**
 * 解析工作区指令：按 user → project 级联顺序拼接，完全相同内容去重，
 * 逐条按剩余预算裁剪并带明确截断标记；返回值 text 的 UTF-8 字节数不超 maxBytes。
 *
 * 预算规则（逐层）：
 *  1. 按排序后的顺序逐条填；整条放得下就完整收下（含 `### path` 小标题）。
 *  2. 第一条放不下的文档：在剩余空间内裁出「前缀 + 原文前段 + 截断标记」，
 *     `truncated += 1`，其后的文档全部计 dropped（预算已用尽）。
 *  3. 连固定前缀与标记都放不下则整条 dropped。
 */
interface ResolvedWorkspaceInstructionsInternal extends ResolvedWorkspaceInstructions {
  matchedDocIds: string[];
}

function resolveWorkspaceInstructionsInternal(
  docs: readonly WorkspaceInstructionDocLike[] | null | undefined,
  options: ResolveWorkspaceInstructionsOptions = {},
): ResolvedWorkspaceInstructionsInternal {
  const maxBytes = normalizeMaxBytes(options?.maxBytes);
  const candidates = (docs ?? [])
    .filter((doc): doc is WorkspaceInstructionDocLike => !!doc)
    .filter((doc) => doc.enabled !== false)
    .slice()
    .sort(compareWorkspaceInstructionDocs);

  const seen = new Set<string>();
  const unique: WorkspaceInstructionDocLike[] = [];
  let dropped = 0;
  for (const doc of candidates) {
    const content = typeof doc.content === "string" ? doc.content : "";
    const fingerprint = sha256Content(content);
    if (seen.has(fingerprint)) {
      dropped += 1;
      continue;
    }
    seen.add(fingerprint);
    unique.push(doc);
  }

  let text = "";
  let included = 0;
  let truncated = 0;
  const matchedDocIds: string[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    const doc = unique[i];
    const separator = text.length > 0 ? "\n\n" : "";
    const room = maxBytes - utf8Bytes(text) - utf8Bytes(separator);
    const full = sectionText(doc);
    if (utf8Bytes(full) <= room) {
      text += separator + full;
      included += 1;
      if (typeof doc.id === "string" && doc.id.trim().length > 0) {
        matchedDocIds.push(doc.id);
      }
      continue;
    }
    const clipped = clipSectionText(doc, room);
    if (clipped !== null) {
      text += separator + clipped;
      included += 1;
      truncated += 1;
      if (typeof doc.id === "string" && doc.id.trim().length > 0) {
        matchedDocIds.push(doc.id);
      }
      dropped += unique.length - i - 1;
    } else {
      dropped += unique.length - i;
    }
    break;
  }
  return { text, included, dropped, truncated, matchedDocIds };
}

export function resolveWorkspaceInstructions(
  docs: readonly WorkspaceInstructionDocLike[] | null | undefined,
  options: ResolveWorkspaceInstructionsOptions = {},
): ResolvedWorkspaceInstructions {
  const { text, included, dropped, truncated } =
    resolveWorkspaceInstructionsInternal(docs, options);
  return { text, included, dropped, truncated };
}

/**
 * 生成注入系统提示的 `## 工作区指令` 文本段。
 *
 * 标题（`## 工作区指令\n\n`）也计入 maxBytes 总预算；没有可用指令时返回空串，
 * 调用方不应注入空段。
 */
export function buildWorkspaceInstructionBlock(
  docs: readonly WorkspaceInstructionDocLike[] | null | undefined,
  options: ResolveWorkspaceInstructionsOptions = {},
): string {
  return buildInstructionPromptBlock(docs, options).block ?? "";
}

/**
 * Wave 45（W45-4）：构造带指纹与命中文档 ID 的确定性提示词块。
 *
 * - 按 `user → project`、路径浅到深与字典序确定性拼接；
 * - 标题计入 `maxBytes`（默认 64KB），超长按 UTF-8 码点安全截断并附截断标记；
 * - 无可用文档或预算不足时返回 `{ block: null, sha256: null, matchedDocIds: [] }`。
 */
export function buildInstructionPromptBlock(
  docs: readonly WorkspaceInstructionDocLike[] | null | undefined,
  options: ResolveWorkspaceInstructionsOptions = {},
): InstructionPromptBlockResult {
  const heading = `${WORKSPACE_INSTRUCTION_BLOCK_HEADING}\n\n`;
  const budget = normalizeMaxBytes(options?.maxBytes) - utf8Bytes(heading);
  if (budget <= 0) {
    return { block: null, sha256: null, matchedDocIds: [] };
  }
  const resolved = resolveWorkspaceInstructionsInternal(docs, {
    maxBytes: budget,
  });
  if (!resolved.text) {
    return { block: null, sha256: null, matchedDocIds: [] };
  }
  const block = `${heading}${resolved.text}`;
  return {
    block,
    sha256: sha256Content(block),
    matchedDocIds: resolved.matchedDocIds,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readScopeId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function addProjectCandidate(
  out: WorkspaceInstructionScopeRef[],
  seen: Set<string>,
  value: unknown,
): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) addProjectCandidate(out, seen, item);
    return;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    addProjectCandidate(out, seen, record.projectId);
    if (record.type === "project" || record.scopeType === "project") {
      addProjectCandidate(out, seen, record.id ?? record.scopeId);
    }
    return;
  }
  let text = typeof value === "string" ? value.trim() : "";
  if (!text || text === "global" || text === "all") return;
  if (text.startsWith("project:")) text = text.slice("project:".length).trim();
  if (!text || text.length > 128) return;
  const key = `project:${text}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ scopeType: "project", scopeId: text });
}

/**
 * 从会话行推导工作区指令的作用域（loadForSession 的默认口径，纯函数可测）：
 *
 *  - 用户级：`createdBy` 形如 `user:<用户名或用户编号>` 时取冒号后的部分；
 *    无前缀时取整串；`system:*` 不猜成用户，避免把系统会话挂到别人名下。
 *    也兼容 `contextJson.userId`（数字或字符串）。
 *  - 项目级：优先 `contextJson.projectId`；也接受 `contextJson.scope`
 *    （字符串 `project:<id>` 或 `{ projectId: ... }` 对象）与 `scopeJson.projectId`。
 *
 * 返回顺序固定：用户级在前、项目级在后；同一作用域只出现一次。
 */
export function workspaceInstructionScopesForSession(
  session: WorkspaceInstructionSessionLike | null | undefined,
): WorkspaceInstructionScopeRef[] {
  const out: WorkspaceInstructionScopeRef[] = [];
  const seen = new Set<string>();

  const createdBy =
    typeof session?.createdBy === "string" ? session.createdBy.trim() : "";
  if (createdBy && !createdBy.startsWith("system:")) {
    const userId = createdBy.startsWith("user:")
      ? createdBy.slice("user:".length).trim()
      : createdBy;
    if (userId && userId.length <= 128) {
      out.push({ scopeType: "user", scopeId: userId });
      seen.add(`user:${userId}`);
    }
  }
  const context = asRecord(session?.contextJson);
  if (out.length === 0 && context) {
    const contextUser = readScopeId(context.userId ?? context.username);
    if (contextUser && contextUser.length <= 128) {
      out.push({ scopeType: "user", scopeId: contextUser });
      seen.add(`user:${contextUser}`);
    }
  }

  addProjectCandidate(out, seen, session?.projectId);
  addProjectCandidate(out, seen, context?.projectId);
  addProjectCandidate(out, seen, asRecord(context?.extra)?.projectId);
  addProjectCandidate(out, seen, context?.scope);
  addProjectCandidate(out, seen, asRecord(session?.scopeJson)?.projectId);
  addProjectCandidate(out, seen, asRecord(session?.scopeJson)?.projectIds);

  return out;
}
