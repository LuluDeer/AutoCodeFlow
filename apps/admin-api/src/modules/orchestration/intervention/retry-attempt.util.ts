/**
 * P1-1 · 重跑策略的纯函数面（attempt 记账、上限、退避、死信判据）。
 *
 * ## 缺陷现场
 *
 * 「重跑」过去只有**人工 retry** 一条路：`orchestration-intervention.service` 的
 * `apply()` 无条件把失败节点置回 `created` 并 `attempt = attempt + 1`，
 * `orchestration_node.max_attempts` 从建图起就没人读过（全仓只有 DDL / 实体 / DTO
 * 三处出现），因此：
 *
 *   · 没有 attempt 上限 —— 人点多少次就跑多少次，节点预算可以被打穿；
 *   · 没有退避 —— 重跑立即生效，下游依赖（模型、外部 API）抖动时立刻再撞一次；
 *   · 没有死信 —— 到上限之后既不留可查询的判据，也不区分「自动放弃」与「等人处理」。
 *
 * ## 两个概念必须分开记账（本文件的中心口径）
 *
 * `orchestration_node_run.attempt` 是**执行序号**（首次运行 = 1），人工重跑也会
 * 让它 +1（既有 `UPDATE_RETRY_SQL` 就是 in-place `attempt + 1`，且
 * `uq_orch_node_run_attempt` / 闸门单据身份 `<node_run_id>:a<attempt>` /
 * `agent_run` 的 `(node_run_id, attempt)` 幂等键全都挂在这个序号上，动它的
 * 语义会横向击穿审批单与检查点）。DDL 冻结在 246，不能再加一列。
 *
 * 所以本文件**不改序号语义**，而是给出两个计数的**可推导口径**：
 *
 *   · 人工重跑计数 `humanRetries` = `orchestration_intervention` 里
 *     `action='retry'` 的行数（既有审计事实源，零迁移、可 SQL 查询）；
 *   · 自动 attempt 计数 `autoAttempts` = `attempt` − `humanRetries`
 *     （首次运行 + 自动重跑跑出来的序号，人工重跑跑出来的部分被减掉）。
 *
 * 这样一来：一次次网络抖动只烧自动额度（`autoAttempts` 涨），不会吃掉用户
 * 的重试额度；反过来人点了几次也不会把自动额度烧光。两边配额都取
 * `max_attempts` 作为档位，但**判据互不影响**。
 *
 * 纯函数：不读库、不注入任何服务、不用 `Date.now()`（退避只算「延迟多少毫秒」，
 * 到期时刻由调用方用既有行的 `finished_at` 加出来）。这样单测可以逐字钉住边界。
 */

/** 自动重跑的首次退避（毫秒）：比 dispatch cron 的一拍（60s）略短，避免固定错拍。 */
export const AUTO_RETRY_BASE_DELAY_MS = 45_000;

/** 自动重跑的退避倍数：45s → 90s → 180s …（按 `autoAttempts` 递增）。 */
export const AUTO_RETRY_FACTOR = 2;

/** 退避硬上限（15 分钟）：再长的抖动让「等人」比「自动再撞」更值。 */
export const AUTO_RETRY_CAP_DELAY_MS = 15 * 60_000;

/** 抖动比例（±20%）：同一批失败节点不会在同一拍一起重跑。 */
export const AUTO_RETRY_JITTER_RATIO = 0.2;

/** `max_attempts` 的 DDL 值域（迁移 1790000000243：`CHECK ("max_attempts" BETWEEN 1 AND 5)`）。 */
export const RETRY_MAX_ATTEMPTS_MIN = 1;
export const RETRY_MAX_ATTEMPTS_MAX = 5;

/** 「显式理由」的最小长度：`reason` 是通用留痕，超出配额时要的是**说得清**的那一段。 */
export const RETRY_RATIONALE_MIN_LENGTH = 8;

/** 稳定的机器判据（拒绝文案靠它保持可断言，不用中文句子匹配）。 */
export const RETRY_REASONS = [
  /** 放行：配额内、或超出配额但带了显式理由。 */
  "allowed",
  /** 放行但超配额：本次人工重跑用掉了「显式理由」这条口子，审计面要能看出区别。 */
  "allowed_with_rationale",
  /** 拒绝：人工重跑已超出它自己的配额，且没带 `rationale`。 */
  "human_retry_rationale_required",
  /** 拒绝：自动 attempt 已到上限 —— 进死信语义，不再自动重跑。 */
  "auto_retry_exhausted",
] as const;
export type RetryReason = (typeof RETRY_REASONS)[number];

/** 决策入参。`attempt` / `maxAttempts` 允许字符串（PG 的 int 列经某些驱动回来是 string）。 */
export interface RetryPlanInput {
  /** 节点实例的**执行序号**（`orchestration_node_run.attempt`，首次运行 = 1）。 */
  attempt: number | string;
  /** 节点定义上的自动尝试预算（`orchestration_node.max_attempts`，1..5）。 */
  maxAttempts?: number | string | null;
  /** 本次重跑由人发起（true）还是自动路径决定（false）。 */
  retriedByHuman: boolean;
  /** 该节点实例**已发生**的人工重跑次数（`orchestration_intervention` 里 action='retry' 的行数）。 */
  humanRetries?: number | string | null;
  /** 超出人工配额时必须给的显式理由；配额内可省略。 */
  rationale?: string | null;
  /** 退避抖动的稳定种子（通常传 `nodeRunId`）；缺省则不抖动。 */
  seed?: string | null;
}

/** 决策结果。`allowed=false` 时调用方必须拒绝（人工路径抛 409，自动路径进死信）。 */
export interface RetryPlan {
  /** 是否允许按本计划重跑。 */
  allowed: boolean;
  /** 重跑后应写入的**执行序号**；被拒时恒等于入参 `attempt`（不写就不动）。 */
  nextAttempt: number;
  /** 稳定判据（见 `RETRY_REASONS`）。 */
  reason: RetryReason;
  /** 本次重跑是否要求显式理由（被拒时为 true，提示调用方让用户补理由后重提）。 */
  requiresRationale: boolean;
  /** 自动尝试预算（规范化后的 `max_attempts`），回传给调用方做审计留痕。 */
  maxAttempts: number;
  /** 人工重跑计数：放行后是**下一次**的值（自动路径原样回传）。 */
  humanRetries: number;
  /** 自动 attempt 计数（含首次运行）：`attempt - 已发生的人工重跑`。 */
  autoAttempts: number;
  /** 自动预算是否已耗尽（**死信判据**，与「是否允许人工重跑」无关）。 */
  autoExhausted: boolean;
  /** 自动路径的可计算退避（毫秒）；人工路径恒 0（人点的立即生效）。 */
  delayMs: number;
}

/** 已发生的人工重跑里，有多少次算「超出配额」。 */
export interface RetryCounters {
  /** 执行序号（入参原值，规范化后）。 */
  attempt: number;
  /** 人工重跑次数（已发生）。 */
  humanRetries: number;
  /** 自动 attempt 计数（含首次运行）。 */
  autoAttempts: number;
  /** 人工配额：与 `maxAttempts` 同档（后续要独立调档时只改这里）。 */
  humanRetryAllowance: number;
}

/** 归一化计数：有限数 → 向下取整后夹到 [min, max]；其余（NaN/负/字符串垃圾）回落到 min。 */
function countOf(
  value: unknown,
  min: number,
  max: number = Number.MAX_SAFE_INTEGER,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return min;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/** 文本归一化：非字符串 / 空白 ⇒ null。 */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * 计数口径：把「执行序号」拆成自动 attempt 与人工重跑两个数。
 *
 * `humanRetries` 被夹到 `[0, attempt - 1]`：首次运行的序号 1 不可能是人工重跑
 * 产生的，审计表若有脏行（多算）也不会让 `autoAttempts` 掉到 0 以下。
 */
export function describeRetryCounters(input: {
  attempt: number | string;
  maxAttempts?: number | string | null;
  humanRetries?: number | string | null;
}): RetryCounters {
  const attempt = countOf(input.attempt, 1);
  const allowance = countOf(
    input.maxAttempts === null || input.maxAttempts === undefined
      ? RETRY_MAX_ATTEMPTS_MIN
      : input.maxAttempts,
    RETRY_MAX_ATTEMPTS_MIN,
    RETRY_MAX_ATTEMPTS_MAX,
  );
  const humanRetries = Math.min(
    countOf(input.humanRetries, 0),
    Math.max(0, attempt - 1),
  );
  return {
    attempt,
    humanRetries,
    autoAttempts: attempt - humanRetries,
    humanRetryAllowance: allowance,
  };
}

/** FNV-1a 32 位：稳定、无依赖、纯函数（同一 seed 永远同一抖动）。 */
function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 稳定抖动比例（[0, 1)）：`seed` 缺省返回 0.5（等于不抖动，结果可预测）。
 *
 * 抖动**必须由稳定种子决定**而不是 `Math.random()`：同一节点在同一 attempt 上
 * 的到期时刻要可重算（cron 每拍重扫、重启后重扫），否则「算出来的延迟」只是
 * 一次性假象，排障时也无法复现「为什么这次等 61 秒、那次等 96 秒」。
 */
export function stableJitterRatio(seed?: string | null): number {
  const text = textOf(seed);
  if (!text) return 0.5;
  return fnv1a32(text) / 0x1_0000_0000;
}

/**
 * 自动 attempt 的退避（毫秒）：`base * factor^(autoAttempt-1)`，封顶 `cap`，
 * 再按稳定种子做 ±`jitterRatio` 抖动，抖动后仍不得越过 `cap`。
 *
 * `autoAttempt` = **即将开始的**那次自动 attempt（首次运行 = 1，第一次自动重跑 = 2）。
 * 因此指数按 `autoAttempt − 2` 起算：第 1 次自动重跑等 `base`，第 2 次等 `base×factor`。
 * 入参非法（0 / NaN）按 2 处理，保证返回有限非负整数。
 */
export function resolveRetryBackoffMs(input: {
  autoAttempt?: number | string | null;
  baseDelayMs?: number | string | null;
  factor?: number | string | null;
  capMs?: number | string | null;
  jitterRatio?: number | string | null;
  seed?: string | null;
}): number {
  const autoAttempt = countOf(input.autoAttempt, 2);
  const base = countOf(input.baseDelayMs ?? AUTO_RETRY_BASE_DELAY_MS, 1);
  const factor = Math.max(
    1,
    Number(input.factor ?? AUTO_RETRY_FACTOR) || AUTO_RETRY_FACTOR,
  );
  const cap = countOf(input.capMs ?? AUTO_RETRY_CAP_DELAY_MS, 1);
  const jitter = Math.min(
    1,
    Math.max(0, Number(input.jitterRatio ?? AUTO_RETRY_JITTER_RATIO) || 0),
  );
  const raw = base * Math.pow(factor, Math.max(0, autoAttempt - 2));
  const capped = Math.min(cap, raw);
  const ratio = stableJitterRatio(input.seed);
  const offset = capped * jitter * (ratio * 2 - 1);
  const delayed = Math.min(cap, Math.max(0, capped + offset));
  return Math.trunc(delayed);
}

/**
 * 重跑计划：唯一决策入口（人工 retry 与自动 attempt 共用，避免两套口径漂移）。
 *
 * 判据（顺序固定，单测逐条钉住）：
 *   1. 归一化：`attempt ≥ 1`、`maxAttempts ∈ [1,5]`、`humanRetries ∈ [0, attempt-1]`；
 *   2. `autoAttempts = attempt - humanRetries`、`autoExhausted = autoAttempts >= maxAttempts`；
 *   3. 人工路径：配额是 `humanRetries < maxAttempts`；超出配额但带了
 *      ≥`RETRY_RATIONALE_MIN_LENGTH` 的 `rationale` ⇒ 放行（`allowed_with_rationale`），
 *      否则拒绝 `human_retry_rationale_required`（**人工重跑永不死信**：人还能再点）；
 *   4. 自动路径：`autoExhausted` ⇒ 拒绝 `auto_retry_exhausted`（**死信语义**，调用方
 *      必须留可查询判据，不许静默丢弃），否则放行并带可计算退避。
 */
export function resolveRetryPlan(input: RetryPlanInput): RetryPlan {
  const counters = describeRetryCounters(input);
  const maxAttempts = counters.humanRetryAllowance;
  const autoExhausted = counters.autoAttempts >= maxAttempts;
  const rationale = textOf(input.rationale);
  const rationaleProvided =
    rationale !== null && rationale.length >= RETRY_RATIONALE_MIN_LENGTH;
  const requiresRationale = counters.humanRetries >= maxAttempts;

  if (input.retriedByHuman) {
    const allowed = !requiresRationale || rationaleProvided;
    return {
      allowed,
      nextAttempt: allowed ? counters.attempt + 1 : counters.attempt,
      reason: allowed
        ? requiresRationale
          ? "allowed_with_rationale"
          : "allowed"
        : "human_retry_rationale_required",
      requiresRationale,
      maxAttempts,
      humanRetries: allowed ? counters.humanRetries + 1 : counters.humanRetries,
      autoAttempts: counters.autoAttempts,
      autoExhausted,
      delayMs: 0,
    };
  }

  const allowed = !autoExhausted;
  return {
    allowed,
    nextAttempt: allowed ? counters.attempt + 1 : counters.attempt,
    reason: allowed ? "allowed" : "auto_retry_exhausted",
    // 自动路径从不要求理由：它是机器按预算做的决定，没有「谁签字」这一说。
    requiresRationale: false,
    maxAttempts,
    humanRetries: counters.humanRetries,
    autoAttempts: counters.autoAttempts,
    autoExhausted,
    delayMs: allowed
      ? resolveRetryBackoffMs({
          autoAttempt: counters.autoAttempts + 1,
          seed: input.seed ?? null,
        })
      : 0,
  };
}

/**
 * 死信判据：自动额度耗尽就进死信语义（**可查询**，不是静默丢弃）。
 *
 * 与 `state` 无关：死信是「自动路径不再重跑」这件事，节点此刻可能还是
 * `failed`（等人处置），也可能已被人工重跑放回 `created` —— 后者由人工重跑
 * 的配额单独管，不会因为死信而拒绝人。
 */
export function isDeadLettered(input: {
  attempt: number | string;
  maxAttempts?: number | string | null;
  humanRetries?: number | string | null;
}): boolean {
  const counters = describeRetryCounters(input);
  return counters.autoAttempts >= counters.humanRetryAllowance;
}

/** 自动重跑的到期时刻（毫秒）：既有行的 `finished_at` + 退避；`finishedAt` 非法 ⇒ null。 */
export function autoRetryDueAtMs(input: {
  finishedAt: Date | string | number | null | undefined;
  delayMs: number;
}): number | null {
  const raw = input.finishedAt;
  const finished =
    raw instanceof Date
      ? raw.getTime()
      : typeof raw === "number"
        ? raw
        : typeof raw === "string"
          ? Date.parse(raw)
          : Number.NaN;
  if (!Number.isFinite(finished)) return null;
  const delay = Number.isFinite(input.delayMs) ? Math.max(0, input.delayMs) : 0;
  return finished + delay;
}
