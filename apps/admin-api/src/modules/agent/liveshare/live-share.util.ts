import { createHash, randomBytes } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentSessionShare } from "./entities/agent-session-share.entity";

/** 分享链接默认有效期（小时）与允许区间。 */
export const LIVE_SHARE_TTL_DEFAULT_HOURS = 24;
export const LIVE_SHARE_TTL_MIN_HOURS = 1;
export const LIVE_SHARE_TTL_MAX_HOURS = 720;

/** 一条分享可读消息数的默认值与允许区间。 */
export const LIVE_SHARE_MESSAGE_LIMIT_DEFAULT = 100;
export const LIVE_SHARE_MESSAGE_LIMIT_MIN = 1;
export const LIVE_SHARE_MESSAGE_LIMIT_MAX = 1000;

/** 明文分享码：32 字节随机数的 64 位小写十六进制形态。 */
export const LIVE_SHARE_TOKEN_BYTES = 32;
export const LIVE_SHARE_TOKEN_RE = /^[0-9a-f]{64}$/;

/** 目前唯一的分享档位：只读。 */
export const LIVE_SHARE_TIER_VIEW = "view";

/** 明文分享码的 sha256 摘要（64 位小写十六进制）。库内只存这份摘要。 */
export function hashShareToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** 生成 32 字节随机分享码（64 位小写十六进制）。只应在创建时调用一次。 */
export function generateShareToken(): string {
  return randomBytes(LIVE_SHARE_TOKEN_BYTES).toString("hex");
}

type ShareUsableState = Pick<AgentSessionShare, "revokedAt" | "expiresAt">;

/** 未撤销且未过期（到点即不可用）才可读。 */
export function isShareUsable(
  share: ShareUsableState,
  now: Date = new Date(),
): boolean {
  if (share.revokedAt) return false;
  const expiresAt =
    share.expiresAt instanceof Date
      ? share.expiresAt
      : new Date(share.expiresAt);
  return (
    Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() > now.getTime()
  );
}

export interface SharedStepView {
  seq: number;
  role: string;
  content: string | null;
  createdAt: Date;
}

export type ShareableStep = Pick<
  AgentStep,
  "seq" | "role" | "content" | "createdAt"
>;

/**
 * 公开只读面的步骤投影**唯一出口**：逐字段白名单构造新对象。
 *
 * 只给 seq / role / content / createdAt。绝不复制 toolCallsJson、toolCallId、
 * reasoning、tokens、model 等任何其它列——工具调用参数（命令、路径、审批载荷）
 * 绝不进入公开读面。`messageLimit` 是分享层的消息条数预算，由 readShared
 * 在切片时执行，不改变单步投影的形状。
 */
export function stripStepForShare(
  step: ShareableStep,
  messageLimit: number = LIVE_SHARE_MESSAGE_LIMIT_DEFAULT,
): SharedStepView {
  void messageLimit;
  return {
    seq: step.seq,
    role: step.role,
    content: step.content ?? null,
    createdAt: step.createdAt,
  };
}

/** 分享有效期小时数是否合法（1..720 的整数）。 */
export function isValidShareTtlHours(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= LIVE_SHARE_TTL_MIN_HOURS &&
    value <= LIVE_SHARE_TTL_MAX_HOURS
  );
}

/** 分享消息数上限是否合法（1..1000 的整数）。 */
export function isValidShareMessageLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= LIVE_SHARE_MESSAGE_LIMIT_MIN &&
    value <= LIVE_SHARE_MESSAGE_LIMIT_MAX
  );
}

/** 创建者主体令牌（与 AgentSession.createdBy 同口径：`user:<username>`）。 */
export function shareActor(viewer: AuthUser | null | undefined): string | null {
  if (!viewer) return null;
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) return `user:${username}`;
  if (viewer.id !== undefined && viewer.id !== null) {
    return `user:${viewer.id}`;
  }
  return null;
}
