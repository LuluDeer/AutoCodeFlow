import { createHash } from "crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * 临时无痕（Ephemeral / Incognito）会话引擎核心契约与常量。
 *
 * 零落库保证：
 *  - 会话正文仅驻留进程内存环形存储，绝不写入 `agent_sessions`、`agent_steps`、
 *    `agent_events`、`memories` 或 `agent_session_search_docs`；
 *  - 生命周期事件仅记录纯元数据审计日志（不含任何 prompt 或回复正文）；
 *  - 显式 `promote` 动作才会把对话记录事务性转正为持久化 `AgentSession` + `AgentStep`。
 */

export const EPHEMERAL_TOKEN_PREFIX = "eph_";
export const EPHEMERAL_TOKEN_HEX_LENGTH = 32;
export const EPHEMERAL_TOKEN_RE = /^eph_[0-9a-f]{32}$/;

export const EPHEMERAL_MAX_CONCURRENT_SESSIONS = 500;
export const EPHEMERAL_MAX_SESSIONS_PER_USER = 10;
export const EPHEMERAL_DEFAULT_TTL_MINUTES = 30;
export const EPHEMERAL_MIN_TTL_MINUTES = 5;
export const EPHEMERAL_MAX_TTL_MINUTES = 120;
export const EPHEMERAL_HARD_MAX_LIFETIME_MS = 2 * 60 * 60 * 1000;
export const EPHEMERAL_MAX_TURNS_PER_SESSION = 60;

export const EPHEMERAL_TITLE_MAX_LENGTH = 200;
export const EPHEMERAL_DEFAULT_TITLE = "临时无痕会话";
export const EPHEMERAL_EMPLOYEE_ID_MAX_LENGTH = 64;
export const EPHEMERAL_MODEL_REF_MAX_LENGTH = 128;
export const EPHEMERAL_MESSAGE_MIN_LENGTH = 1;
export const EPHEMERAL_MESSAGE_MAX_LENGTH = 16_000;
export const EPHEMERAL_DEFAULT_SWEEP_INTERVAL_MS = 60_000;

export const EPHEMERAL_AUDIT_RESOURCE = "agent_ephemeral_session";

export const EPHEMERAL_AUDIT_ACTIONS = {
  CREATE: "agent.ephemeral.create",
  WIPE: "agent.ephemeral.wipe",
  PROMOTE: "agent.ephemeral.promote",
} as const;

export type EphemeralAuditAction =
  (typeof EPHEMERAL_AUDIT_ACTIONS)[keyof typeof EPHEMERAL_AUDIT_ACTIONS];

export const EPHEMERAL_STORE_OPTIONS = Symbol("EPHEMERAL_STORE_OPTIONS");

export type EphemeralTurnRole = "user" | "assistant";

/** 内存中保存的单条无痕消息记录（含用于转正与用量汇总的内部元信息）。 */
export interface EphemeralTurnRecord {
  seq: number;
  role: EphemeralTurnRole;
  content: string;
  createdAt: string;
  provider: string | null;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
}

/** 对外暴露的单条无痕消息快照视图。 */
export interface EphemeralTurnView {
  seq: number;
  role: EphemeralTurnRole;
  content: string;
  createdAt: string;
}

/** 内存环形存储中的无痕会话记录。 */
export interface EphemeralSessionRecord {
  token: string;
  ownerUserId: number;
  ownerUsername: string;
  title: string;
  titleWasExplicit: boolean;
  employeeId: string | null;
  modelRef: string | null;
  ttlMinutes: number;
  createdAtMs: number;
  lastActivityAtMs: number;
  expiresAtMs: number;
  hardExpiresAtMs: number;
  turns: EphemeralTurnRecord[];
  totalChars: number;
  zeroPersistence: true;
  memoryExtractionDisabled: true;
  inFlight: boolean;
  promoting: boolean;
  wiped: boolean;
}

/**
 * 严格纯元数据审计载荷。
 * 绝不允许包含任何用户输入文本、模型回复正文、会话标题或原始令牌。
 */
export interface EphemeralAuditMetadata {
  userId: number;
  modelRef: string | null;
  turnCount: number;
  totalChars: number;
}

export interface CreateEphemeralStoreInput {
  ownerUserId: number;
  ownerUsername: string;
  title: string;
  titleWasExplicit: boolean;
  employeeId: string | null;
  modelRef: string | null;
  ttlMinutes: number;
}

export interface AppendEphemeralTurnInput {
  role: EphemeralTurnRole;
  content: string;
  provider?: string | null;
  model?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
  nowMs?: number;
}

export interface EphemeralSessionStoreOptions {
  maxSessions?: number;
  maxSessionsPerUser?: number;
  defaultTtlMinutes?: number;
  minTtlMinutes?: number;
  maxTtlMinutes?: number;
  hardMaxLifetimeMs?: number;
  maxTurnsPerSession?: number;
  /** 周期清扫间隔（毫秒）；传入 0 禁用定时器（便于确定性测试）。 */
  sweepIntervalMs?: number;
  /** 可注入时钟函数（便于确定性 TTL / 硬上限测试）。 */
  now?: () => number;
}

/** 仅含计数指标的诊断统计快照（零正文、零令牌）。 */
export interface EphemeralStoreDiagnosticStats {
  activeSessions: number;
  maxSessions: number;
  totalTurnsInMemory: number;
  evictedCount: number;
  expiredSweepCount: number;
  wipedCount: number;
}

export function isValidEphemeralToken(token: unknown): token is string {
  return typeof token === "string" && EPHEMERAL_TOKEN_RE.test(token);
}

/**
 * 计算无痕令牌的不可逆短指纹（用于审计关联，绝不把活跃原始令牌写入数据库）。
 */
export function fingerprintEphemeralToken(token: string): string {
  const digest = createHash("sha256").update(token).digest("hex").slice(0, 16);
  return `eph_fp_${digest}`;
}

export function toEphemeralTurnView(
  turn: EphemeralTurnRecord,
): EphemeralTurnView {
  return {
    seq: turn.seq,
    role: turn.role,
    content: turn.content,
    createdAt: turn.createdAt,
  };
}

/**
 * 构造安全的单行诊断预览：先通过全仓唯一的 `sanitizeSecrets` 脱敏再截断，
 * 避免凭据在截断边界处半截泄漏。
 */
export function buildDiagnosticPreview(raw: string, maxLength = 160): string {
  if (!raw) return "";
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return sanitizeSecrets(normalized, { maxLength });
}
