import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { resolveViewerUserId } from "../agent/runtime/agent-session-ownership";
import { UserRole } from "../users/entities/user.entity";
import { followupError } from "./agent-followups.errors";

/** 交接后的去重抑制窗口：14 天。 */
export const HANDOVER_DEDUPE_DAYS = 14;
export const HANDOVER_DEDUPE_WINDOW_MS =
  HANDOVER_DEDUPE_DAYS * 24 * 60 * 60 * 1000;

/** 忽略 / 软删除 / 完成后的去重抑制窗口：30 天。 */
export const DISMISSAL_DEDUPE_DAYS = 30;
export const DISMISSAL_DEDUPE_WINDOW_MS =
  DISMISSAL_DEDUPE_DAYS * 24 * 60 * 60 * 1000;

/** 自唤醒延迟下限：1 分钟（60,000 ms）。 */
export const MIN_WAKE_DELAY_MS = 60 * 1000;

/** 自唤醒延迟上限：30 天（2,592,000,000 ms）。 */
export const MAX_WAKE_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

/** 单会话最多允许同时存在的 `scheduled` 状态唤醒条数。 */
export const MAX_OPEN_WAKES_PER_SESSION = 5;

/** 连续自唤醒接力硬上限（仅人工消息可复位，彻底阻断无限自唤醒循环）。 */
export const MAX_WAKE_RELAYS = 24;

/** 唤醒备忘最大字符长度。 */
export const MAX_WAKE_NOTE_LENGTH = 2000;

/** 待办各文本字段最大长度。 */
export const MAX_TODO_GROUP_TITLE_LENGTH = 160;
export const MAX_TODO_TITLE_LENGTH = 240;
export const MAX_TODO_DETAIL_LENGTH = 8000;
export const MAX_TODO_DEDUPE_KEY_LENGTH = 180;
export const MAX_TODO_HANDOVER_PROMPT_LENGTH = 4000;
export const MAX_TODO_LINK_URL_LENGTH = 512;

export const DEFAULT_TODO_GROUP_TITLE = "General";

/** 禁止所有 ASCII 控制字符（单行字段）。 */
const SINGLE_LINE_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** 多行文本允许制表符与换行，禁止其余 ASCII 控制字符。 */
const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** 禁止 URL 中出现空白或控制字符。 */
const URL_FORBIDDEN_CHAR_RE = /[\u0000-\u0020\u007f]/;

/** 写面守卫资源域常量（与控制器 `@WriteGuard` 及 `recordOwnershipAssertion` 逐字一致）。 */
export const FOLLOWUP_TODO_WRITE_GUARD_RESOURCE = "agent_followup_todo";
export const SESSION_WAKE_WRITE_GUARD_RESOURCE = "agent_session_wake";

/** 从 `AuthUser` 解析正整数用户 ID，非法/缺失时抛出 403。 */
export function requireActorUserId(user: AuthUser | null | undefined): number {
  const userId = resolveViewerUserId(user);
  if (!user || userId === null) {
    throw followupError("AGENT_FOLLOWUP_FORBIDDEN");
  }
  return userId;
}

/** 校验当前操作者是否为资源属主或平台 ADMIN。 */
export function isOwnerOrAdmin(
  user: AuthUser | null | undefined,
  ownerUserId: number,
): boolean {
  if (!user) return false;
  if (user.role === UserRole.ADMIN) return true;
  const actorId = resolveViewerUserId(user);
  return actorId !== null && actorId === ownerUserId;
}

/** 解析目标归属用户 ID：普通用户恒为自身，仅 ADMIN 允许显式指定其他正整数用户 ID。 */
export function resolveTargetOwnerUserId(
  user: AuthUser,
  requestedOwnerUserId?: number | null,
): number {
  const actorUserId = requireActorUserId(user);
  if (requestedOwnerUserId === undefined || requestedOwnerUserId === null) {
    return actorUserId;
  }
  if (!Number.isInteger(requestedOwnerUserId) || requestedOwnerUserId <= 0) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: "ownerUserId must be a positive integer",
    });
  }
  if (requestedOwnerUserId !== actorUserId && user.role !== UserRole.ADMIN) {
    throw followupError("AGENT_FOLLOWUP_FORBIDDEN");
  }
  return requestedOwnerUserId;
}

/** 校验并归一化可选 UUID 形状字段。 */
export function normalizeOptionalUuid(
  raw: string | null | undefined,
  fieldName: string,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} must be a UUID string`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isUuidShape(trimmed)) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} must be a valid UUID`,
    });
  }
  return trimmed;
}

/** 校验必填单行文本字段。 */
export function normalizeRequiredSingleLine(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string {
  if (typeof raw !== "string") {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} is required`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} cannot be empty`,
    });
  }
  if (trimmed.length > maxLength) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} exceeds ${maxLength} characters`,
    });
  }
  if (SINGLE_LINE_CONTROL_RE.test(trimmed)) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} contains invalid control characters`,
    });
  }
  return trimmed;
}

/** 校验可选单行文本字段。 */
export function normalizeOptionalSingleLine(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} must be a string`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} exceeds ${maxLength} characters`,
    });
  }
  if (SINGLE_LINE_CONTROL_RE.test(trimmed)) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} contains invalid control characters`,
    });
  }
  return trimmed;
}

/** 校验可选多行文本字段（允许 `\n` 与 `\t`）。 */
export function normalizeOptionalMultiline(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} must be a string`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} exceeds ${maxLength} characters`,
    });
  }
  if (MULTILINE_CONTROL_RE.test(trimmed)) {
    throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
      reason: `${fieldName} contains invalid control characters`,
    });
  }
  return trimmed;
}

/**
 * 严格校验 `linkUrl`：仅接受合法的 `https://` URL，禁止控制字符、空白、
 * 非 https 协议（如 `http:` / `javascript:` / `data:` / `file:`）以及内嵌凭据。
 */
export function isStrictHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_TODO_LINK_URL_LENGTH ||
    URL_FORBIDDEN_CHAR_RE.test(trimmed)
  ) {
    return false;
  }
  if (!trimmed.toLowerCase().startsWith("https://")) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (!parsed.hostname) return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/** 归一化可选 `linkUrl`；非法时抛 `AGENT_FOLLOWUP_INVALID_LINK_URL`（400）。 */
export function normalizeHttpsLinkUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw followupError("AGENT_FOLLOWUP_INVALID_LINK_URL");
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isStrictHttpsUrl(trimmed)) {
    throw followupError("AGENT_FOLLOWUP_INVALID_LINK_URL");
  }
  // 规范化协议前缀为小写 `https://`，满足数据库 `LIKE 'https://%'` 约束
  return `https://${trimmed.slice("https://".length)}`;
}

/** 校验并归一化唤醒备忘文本（必填，1..2000 字符）。 */
export function normalizeWakeNote(raw: unknown): string {
  if (typeof raw !== "string") {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason: "note is required",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason: "note cannot be empty",
    });
  }
  if (trimmed.length > MAX_WAKE_NOTE_LENGTH) {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason: `note exceeds ${MAX_WAKE_NOTE_LENGTH} characters`,
    });
  }
  if (MULTILINE_CONTROL_RE.test(trimmed)) {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason: "note contains invalid control characters",
    });
  }
  return trimmed;
}

/**
 * 解析并强校验自唤醒目标时刻（支持 `wakeAt` ISO 时间戳或 `delaySeconds` / `delayMinutes`）。
 * 强制约束延迟落在 `[1 min, 30 days]` 闭区间内。
 */
export function resolveAndValidateWakeAt(
  input: {
    wakeAt?: string | Date | null;
    delaySeconds?: number | null;
    delayMinutes?: number | null;
  },
  now: Date,
): Date {
  const providedCount =
    (input.wakeAt !== undefined && input.wakeAt !== null && input.wakeAt !== ""
      ? 1
      : 0) +
    (input.delaySeconds !== undefined && input.delaySeconds !== null ? 1 : 0) +
    (input.delayMinutes !== undefined && input.delayMinutes !== null ? 1 : 0);

  if (providedCount === 0) {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason: "one of wakeAt, delaySeconds, or delayMinutes is required",
    });
  }
  if (providedCount > 1) {
    throw followupError("AGENT_WAKE_INVALID_INPUT", {
      reason:
        "specify only one of wakeAt, delaySeconds, or delayMinutes per request",
    });
  }

  let targetMs: number;
  if (
    input.wakeAt !== undefined &&
    input.wakeAt !== null &&
    input.wakeAt !== ""
  ) {
    const parsed =
      input.wakeAt instanceof Date
        ? input.wakeAt.getTime()
        : Date.parse(String(input.wakeAt));
    if (!Number.isFinite(parsed)) {
      throw followupError("AGENT_WAKE_INVALID_INPUT", {
        reason: "wakeAt must be a valid ISO-8601 timestamp",
      });
    }
    targetMs = parsed;
  } else if (input.delaySeconds !== undefined && input.delaySeconds !== null) {
    if (!Number.isFinite(input.delaySeconds)) {
      throw followupError("AGENT_WAKE_INVALID_INPUT", {
        reason: "delaySeconds must be a finite number",
      });
    }
    targetMs = now.getTime() + Math.round(input.delaySeconds * 1000);
  } else {
    const mins = input.delayMinutes as number;
    if (!Number.isFinite(mins)) {
      throw followupError("AGENT_WAKE_INVALID_INPUT", {
        reason: "delayMinutes must be a finite number",
      });
    }
    targetMs = now.getTime() + Math.round(mins * 60 * 1000);
  }

  const delayMs = targetMs - now.getTime();
  if (delayMs < MIN_WAKE_DELAY_MS || delayMs > MAX_WAKE_DELAY_MS) {
    throw followupError("AGENT_WAKE_DELAY_OUT_OF_RANGE");
  }

  return new Date(targetMs);
}

/** 构造一键交接预填提示词（仅用于前端预填输入框，绝不自动发送）。 */
export function buildHandoverPrefillPrompt(input: {
  title: string;
  detail?: string | null;
  handoverPrompt?: string | null;
  linkUrl?: string | null;
  customPrompt?: string | null;
}): string {
  const custom = input.customPrompt?.trim();
  if (custom) {
    return custom.slice(0, MAX_TODO_HANDOVER_PROMPT_LENGTH);
  }
  const preset = input.handoverPrompt?.trim();
  if (preset) {
    return preset.slice(0, MAX_TODO_HANDOVER_PROMPT_LENGTH);
  }
  const lines: string[] = [`请协助跟进处理以下待办事项：${input.title}`];
  const detail = input.detail?.trim();
  if (detail) {
    lines.push("", `背景与细节：\n${detail}`);
  }
  const link = input.linkUrl?.trim();
  if (link) {
    lines.push("", `参考链接：${link}`);
  }
  return lines.join("\n").slice(0, MAX_TODO_HANDOVER_PROMPT_LENGTH);
}

/** 将 Date | string | null 规范为 ISO 字符串或 null。 */
export function toIsoOrNull(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
