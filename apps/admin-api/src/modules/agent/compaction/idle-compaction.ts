/**
 * W60-R16：缓存窗口感知的主动空闲压缩调度器（纯函数 + 有界状态门，不触 DB/不调模型）。
 *
 * 净室借鉴（只取语义、独立命名重写）：
 *  - 锚点 lastWork：从最后一次真实模型循环结束计时，而不是会话创建/空闲时间；
 *    冷会话（lastWorkAt 为空，从未在本进程跑过真实请求）永不触发。
 *  - revision 守卫：新输入 / 原生历史加载会递增 revision，旧定时器必须重排；
 *    attemptedRevision 记录上次尝试时的 revision，同一 revision 不重复空转
 *    （失败命令 / 过期用量读数也不重试），revision 回退视为过期读数直接跳过。
 *  - lateFireGraceMs：定时器晚到超过 grace 说明宿主休眠 / 冻结，窗口已失效，
 *    返回 late-fire-recompute 让调用方以 scheduledAt=null 重新计算，而不是在
 *    唤醒瞬间压缩。
 *  - 缓存窗口剩余寿命：lastRequestAt 距 now 超过 cacheWindowMs 说明 prompt 缓存
 *    已冷，跳过（cache-expired），交回既有 token 阈值被动路径。
 */

/** 空闲压缩策略默认值（毫秒 / token）。 */
export const IDLE_COMPACTION_DEFAULTS = {
  /** 距最后一次真实模型循环结束多久算「空闲」（50 分钟，与缓存 TTL 留出余量）。 */
  idleMs: 50 * 60 * 1000,
  /** prompt 缓存 TTL：lastRequestAt 超过该窗口即视为缓存已冷。 */
  cacheWindowMs: 60 * 60 * 1000,
  /** 定时器晚到超过该宽限即判定宿主休眠 / 冻结，先重算而非立刻压缩。 */
  lateFireGraceMs: 5_000,
  /** 额外 token 下限；0 = 不设下限（是否真正压缩仍由 runCompaction 的窗口余量阈值决定）。 */
  minTokens: 0,
} as const;

/** 单次 sweep 最多评估的候选会话数（有界，防止一次 tick 扫全表）。 */
export const IDLE_COMPACTION_MAX_SWEEP = 50;

export type IdleCompactionReason =
  | "fired"
  | "disabled"
  | "invalid-input"
  | "cold-session"
  | "already-attempted"
  | "stale-revision"
  | "late-fire-recompute"
  | "not-idle"
  | "cache-expired"
  | "below-tokens"
  | "unknown-tokens";

export interface IdleCompactionInput {
  /** 当前时刻（epoch ms）。 */
  now: number;
  /** 最后一次真实模型循环结束时刻（epoch ms）；null = 冷会话。 */
  lastWorkAt: number | null;
  /** 当前会话工作 revision（新输入 / 历史加载递增）。 */
  revision: number;
  /** 上次尝试时的 revision；null/缺省 = 尚未尝试。 */
  attemptedRevision?: number | null;
  /** 最后一次真实请求时刻（epoch ms）；用于判断缓存是否仍热。 */
  lastRequestAt?: number | null;
  /** 本次定时器排定时刻（epoch ms）；用于检测 late fire。 */
  scheduledAt?: number | null;
  /** 当前估算 token；缺省时若设了 minTokens>0 则记 unknown-tokens。 */
  estimatedTokens?: number;
  idleMs?: number;
  cacheWindowMs?: number;
  lateFireGraceMs?: number;
  minTokens?: number;
  /** false = 关闭主动空闲压缩（默认开启）。 */
  enabled?: boolean;
}

export interface IdleCompactionDecision {
  fire: boolean;
  reason: IdleCompactionReason;
  /** 建议的下次检查延迟（毫秒）；不适用为 null。late-fire-recompute 时为 0（立即重算）。 */
  nextDelayMs: number | null;
  /** 解析后的 idle 阈值（便于日志与断言）。 */
  idleMs: number;
  /** 距 lastWorkAt 的已空闲时长（毫秒）；冷会话为 0。 */
  idleForMs: number;
}

function nonNegative(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 纯决策：给定会话的 lastWork 锚点 / revision / 缓存年龄，判断此刻是否应触发
 * 一次空闲压缩；不读库、不调模型、无副作用（同输入必同输出）。
 */
export function planIdleCompaction(
  input: IdleCompactionInput,
): IdleCompactionDecision {
  const idleMs = nonNegative(input.idleMs, IDLE_COMPACTION_DEFAULTS.idleMs);
  const cacheWindowMs = nonNegative(
    input.cacheWindowMs,
    IDLE_COMPACTION_DEFAULTS.cacheWindowMs,
  );
  const lateFireGraceMs = nonNegative(
    input.lateFireGraceMs,
    IDLE_COMPACTION_DEFAULTS.lateFireGraceMs,
  );
  const minTokens = nonNegative(
    input.minTokens,
    IDLE_COMPACTION_DEFAULTS.minTokens,
  );
  const base = { idleMs, nextDelayMs: null as number | null, idleForMs: 0 };

  if (input.enabled === false) {
    return { ...base, fire: false, reason: "disabled" };
  }
  if (!isFiniteNumber(input.now) || !isFiniteNumber(input.revision)) {
    return { ...base, fire: false, reason: "invalid-input" };
  }
  if (!isFiniteNumber(input.lastWorkAt)) {
    // 冷会话：从未在本进程跑过真实模型循环 → 永远不触发空闲压缩。
    return { ...base, fire: false, reason: "cold-session" };
  }

  const idleForMs = Math.max(0, input.now - input.lastWorkAt);
  const attemptedRevision = isFiniteNumber(input.attemptedRevision)
    ? input.attemptedRevision
    : null;
  if (attemptedRevision !== null) {
    if (attemptedRevision === input.revision) {
      return { ...base, idleForMs, fire: false, reason: "already-attempted" };
    }
    if (attemptedRevision > input.revision) {
      // revision 应单调递增；回退说明读到了过期快照，不据此触发。
      return { ...base, idleForMs, fire: false, reason: "stale-revision" };
    }
  }

  if (isFiniteNumber(input.scheduledAt)) {
    const lateBy = input.now - input.scheduledAt;
    if (lateBy > lateFireGraceMs) {
      // 宿主休眠 / 冻结：窗口已失效，要求调用方立即以 scheduledAt=null 重算。
      return {
        ...base,
        idleForMs,
        fire: false,
        reason: "late-fire-recompute",
        nextDelayMs: 0,
      };
    }
  }

  if (idleForMs < idleMs) {
    return {
      ...base,
      idleForMs,
      fire: false,
      reason: "not-idle",
      nextDelayMs: idleMs - idleForMs,
    };
  }

  if (
    isFiniteNumber(input.lastRequestAt) &&
    input.now - input.lastRequestAt > cacheWindowMs
  ) {
    // prompt 缓存已冷：空闲压缩省不下钱，交回 token 阈值被动路径。
    return { ...base, idleForMs, fire: false, reason: "cache-expired" };
  }

  if (!isFiniteNumber(input.estimatedTokens)) {
    if (minTokens > 0) {
      return { ...base, idleForMs, fire: false, reason: "unknown-tokens" };
    }
  } else if (input.estimatedTokens < minTokens) {
    return { ...base, idleForMs, fire: false, reason: "below-tokens" };
  }

  return { ...base, idleForMs, fire: true, reason: "fired" };
}

/**
 * 会话级空闲压缩状态门（进程内、有界）：
 *  - 记住每个会话上次尝试的 revision（同一 revision 不重复触发）；
 *  - 以 LRU 式的插入序淘汰最旧条目，防止长进程下 Map 无限增长；
 *  - 不落库：进程重启后允许对同一 revision 重新尝试一次（安全，因为
 *    runCompaction 自身有账本与 in-flight 互斥）。
 */
export class IdleCompactionGate {
  private readonly attempted = new Map<string, number>();

  constructor(private readonly maxEntries = 512) {}

  attemptedRevisionOf(sessionId: string): number | null {
    return this.attempted.get(sessionId) ?? null;
  }

  /** 纯决策入口：自动补全本会话已记录的 attemptedRevision（显式传入优先）。 */
  decide(
    sessionId: string,
    input: IdleCompactionInput,
  ): IdleCompactionDecision {
    const attemptedRevision =
      input.attemptedRevision !== undefined && input.attemptedRevision !== null
        ? input.attemptedRevision
        : this.attemptedRevisionOf(sessionId);
    return planIdleCompaction({ ...input, attemptedRevision });
  }

  /** 记录一次尝试（成功 / skipped / 失败均记，防同 revision 空转）。 */
  markAttempted(sessionId: string, revision: number): void {
    if (!isFiniteNumber(revision)) return;
    this.attempted.delete(sessionId);
    this.attempted.set(sessionId, revision);
    while (this.attempted.size > Math.max(1, this.maxEntries)) {
      const oldest = this.attempted.keys().next().value;
      if (oldest === undefined) break;
      this.attempted.delete(oldest);
    }
  }

  clear(sessionId?: string): void {
    if (sessionId === undefined) this.attempted.clear();
    else this.attempted.delete(sessionId);
  }

  size(): number {
    return this.attempted.size;
  }
}

/** sweep 候选：一条会话的调度输入 + 透传给 runCompaction 的选项。 */
export interface IdleCompactionCandidate {
  sessionId: string;
  lastWorkAt: number | null;
  revision: number;
  lastRequestAt?: number | null;
  scheduledAt?: number | null;
  estimatedTokens?: number;
  contextWindow?: number;
  thresholdRatio?: number;
  headroomTokens?: number;
  retainTail?: number;
  summaryText?: string;
  model?: string;
  provider?: string;
  createdBy?: string;
}

export interface IdleCompactionSweepOptions {
  enabled?: boolean;
  idleMs?: number;
  cacheWindowMs?: number;
  lateFireGraceMs?: number;
  minTokens?: number;
  /** 单次 sweep 上限；缺省 IDLE_COMPACTION_MAX_SWEEP。 */
  maxPerSweep?: number;
}

/** 解析 sweep 上限（非法值回退默认，且不超过硬上限）。 */
export function resolveIdleSweepLimit(value?: number): number {
  if (!isFiniteNumber(value) || value <= 0) return IDLE_COMPACTION_MAX_SWEEP;
  return Math.min(Math.floor(value), IDLE_COMPACTION_MAX_SWEEP);
}
