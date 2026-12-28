/**
 * W17-3：A2A / 个人自动化回环防护（pair loop guard）常量与类型。
 *
 * 值域与迁移 1790000000335（两值）→ 1790000000364（补 `delegation`）的 CHECK
 * 约束、配置 DTO 校验同口径。
 */

/**
 * 回环防护的作用域。
 *
 *  - `a2a` / `automation`：**速率**判据（窗口计数 + 冷却），与 W17-3 同款；
 *  - `delegation`（R71）：**链路**判据——员工委派链里同一
 *    `(chainRootId, fromEmployeeId)` 第 2 次出现即拦，**与时间无关**。速率判据
 *    看不见"放慢节奏的 A↔B 无限互派"（每轮都落在新窗口里），链路判据看不见
 *    "同一条链里 A、B 各出现一次但来回很多轮"，两道都要在。
 */
export const LOOP_GUARD_SCOPES = ["a2a", "automation", "delegation"] as const;
export type LoopGuardScope = (typeof LOOP_GUARD_SCOPES)[number];

/**
 * 委派链内同一 `(chainRootId, sender)` 允许出现的次数。
 *
 * 固定 1：第一次是链的正常延伸，第二次就说明这段交接在链里又转回来了——不需要
 * 可配置的"容忍度"，任何 >1 的值都等于允许一条链里同一个人重复接收同源委派。
 */
export const LOOP_GUARD_CHAIN_MAX_TURNS = 1;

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

/**
 * 拒绝原因：
 *  - `window` / `cooldown`：速率判据（窗口内超限 / 冷却中）；
 *  - `chain`：链路判据（同一链里同一发起人已出现过），与时间无关。
 */
export type LoopGuardSuppressReason = "cooldown" | "window" | "chain";

/** checkAndHit 的返回值：allowed=true 时不带 reason。 */
export interface LoopGuardDecision {
  allowed: boolean;
  reason?: LoopGuardSuppressReason;
}

export interface LoopGuardCheckAndHitInput extends LoopGuardConfig {
  sender: string;
  receiver: string;
  scope: LoopGuardScope;
  /**
   * 委派链根（仅 `scope = "delegation"` 认它）。
   *
   * 填了就启用**与时间无关**的链路闸门：同一 `(chainRootId, sender)` 第 2 次即拒，
   * 且**先于**窗口计数判定（链路不成立时不该先去消耗窗口配额）。传了 chainRootId
   * 却不是 delegation scope，按配置错 fail-closed，不静默忽略。
   */
  chainRootId?: string | null;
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
