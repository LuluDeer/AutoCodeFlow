/**
 * W17-3：A2A / 个人自动化回环防护（pair loop guard）常量与类型。
 *
 * 值域与迁移 1790000000335 的 CHECK 约束、配置 DTO 校验同口径。
 */

export const LOOP_GUARD_SCOPES = ["a2a", "automation"] as const;
export type LoopGuardScope = (typeof LOOP_GUARD_SCOPES)[number];

/** system_config 里保存配置的 key（valueType=json）。 */
export const LOOP_GUARD_CONFIG_KEY = "loop_guard.config";

/** 命中拒绝时写入审计的 action（audit_logs.action 点分标识）。 */
export const LOOP_GUARD_AUDIT_ACTION = "loop_guard.suppressed";

export interface LoopGuardConfig {
  /** 统计窗口时长（毫秒）。 */
  windowMs: number;
  /** 窗口内允许的最大回合数；超过即进入冷却。 */
  maxTurns: number;
  /** 触发后的冷却时长（毫秒）。 */
  cooldownMs: number;
}

export const LOOP_GUARD_DEFAULT_CONFIG: LoopGuardConfig = {
  windowMs: 60_000,
  maxTurns: 6,
  cooldownMs: 300_000,
};

export type LoopGuardSuppressReason = "cooldown" | "window";

/** checkAndHit 的返回值：allowed=true 时不带 reason。 */
export interface LoopGuardDecision {
  allowed: boolean;
  reason?: LoopGuardSuppressReason;
}

export interface LoopGuardCheckAndHitInput extends LoopGuardConfig {
  sender: string;
  receiver: string;
  scope: LoopGuardScope;
}

export interface LoopGuardViolationItem {
  id: number;
  scope: string;
  pairKeyHash: string;
  reason: LoopGuardSuppressReason | null;
  at: string;
  createdAt: string;
  userId: number | null;
  username: string | null;
}

export interface LoopGuardViolationList {
  items: LoopGuardViolationItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
