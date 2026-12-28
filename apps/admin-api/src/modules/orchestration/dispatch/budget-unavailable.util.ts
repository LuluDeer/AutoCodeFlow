import { isObject } from "../join/orchestration-shared.util";

/**
 * P0-2 · 「预算不可用」的判据、稳定 reason code 与退避口径（纯函数，零 IO）。
 *
 * 治的是哪一格：`NodeRuntimeService.start` 在「预算预留不存在 / reserved <= 0」时抛
 * `ORCH_BUDGET_REQUIRED`（node-runtime.service.ts:419-432），dispatch worker 把它归成
 * `skipped: budget_required` 后**什么都不写**（orchestration-dispatch.service.ts:196-199）：
 * 节点留在 `queued`、没有死信、没有 SLA，而且下一拍仍然排在队首（候选 SQL 只按
 * `run.created_at` 升序，没有任何「等过了就别抢」的谓词），继续吃掉 limit 名额。
 *
 * 两种情形必须分开，本文件只做判据、不做 IO：
 *
 *   a) **预算还没预留** —— `budget_allocation_id IS NULL`，或 allocation 存在且
 *      `reserved > 0` 但这一拍落败（并发抢同一笔预留的竞态）：**暂时态**。正确动作是
 *      **不改 `state`**，只写 `result.dispatch.budget` 的退避标记，让它在
 *      `nextEligibleAt` 之前退出候选扫描（不占队首）；`deferCount` / `deferredSince`
 *      到阈值后退化成**可判定终态**（`budget_reservation_timeout`），不允许无限期排队。
 *
 *   b) **预算被拒/耗尽** —— allocation 行存在但本层 `reserved <= 0`，或节点指向的
 *      allocation 行根本不存在：**终态原因**。节点收敛到 `blocked` + `sla_at`（DDL
 *      `chk_orch_node_run_sla` 要求 blocked 必带期限）+ `result` 里的稳定 reason，
 *      由既有 SLA 扫描在期限后升级成 `escalated` 进待处置视图（人补预算后 resume）。
 *
 * 本文件不含 `DataSource` / `query` 调用：条件写 SQL 以常量导出，由调用方在既有连接上
 * 执行（事务、日志、trace 都由调用方负责）。所有判据都是纯函数，边界可单测。
 */

/** `result` 上的承载路径 `result.dispatch.budget`：沿用既有 jsonb 列，不新增列。 */
const RESULT_ROOT_KEY = "dispatch";
const RESULT_BUDGET_KEY = "budget";

/** 稳定 reason code：写进 `result.dispatch.budget.reason` 与 trace payload。 */
export const BUDGET_UNAVAILABLE_REASONS = {
  /** a) 预算还没预留：暂时态，只推迟、不判死。 */
  reservationPending: "budget_reservation_pending",
  /** a) 暂时态用尽有界重试窗口：退化成终态，请人补预算。 */
  reservationTimeout: "budget_reservation_timeout",
  /** b) allocation 行在，但本层 `reserved <= 0`：被拒 / 耗尽。 */
  exhausted: "budget_exhausted",
  /** b) 节点指向的 allocation 行不存在：没有谁会补这一行，重试无意义。 */
  allocationMissing: "budget_allocation_missing",
} as const;

export type BudgetUnavailableReason =
  (typeof BUDGET_UNAVAILABLE_REASONS)[keyof typeof BUDGET_UNAVAILABLE_REASONS];

/*************************** 退避口径（有界重试） ***************************/

/** 第一次推迟的时长：30 秒（够一拍 cron 落下，又不至于把队首让出去太久）。 */
export const BUDGET_DEFER_BASE_MS = 30_000;

/** 单次推迟的上限：10 分钟（继续翻倍会让「补了预算」的节点等太久）。 */
export const BUDGET_DEFER_MAX_MS = 10 * 60_000;

/** 最多推迟几拍；第 9 拍（`> MAX_COUNT`）退化成终态。 */
export const BUDGET_DEFER_MAX_COUNT = 8;

/** 从第一次推迟起最多等多久；与拍数阈值**谁先到算谁**（默认 30 分钟）。 */
export const BUDGET_DEFER_MAX_WAIT_MS = 30 * 60_000;

/** 终态 blocked 的兜底期限：节点没配 sla_ms 时用 30 分钟（同 intervention 的 SLA_MS 口径）。 */
export const BUDGET_BLOCK_DEFAULT_SLA_MS = 30 * 60 * 1000;

/** 终态 trace span 的事件名（span_id 前缀 + payload.event 共同承担身份）。 */
export const BUDGET_BLOCK_SPAN_EVENT = "node.budget_unavailable";

/**
 * 第 `deferCount` 次推迟（1-based）的退避时长：第 1 次 = `BASE_MS`，之后逐次翻倍，
 * 夹在 `MAX_MS` 以内。
 *
 * 指数先夹到 20 再乘，避免 `Infinity` / 非法入参参与比较（NaN 按第 1 次算）。
 */
export function budgetDeferBackoffMs(deferCount: number): number {
  const count = Number.isFinite(deferCount)
    ? Math.min(Math.max(1, Math.trunc(deferCount)), 20)
    : 1;
  return Math.min(BUDGET_DEFER_BASE_MS * 2 ** (count - 1), BUDGET_DEFER_MAX_MS);
}

/** `result.dispatch.budget` 里的既有推迟事实（没有标记 ⇒ 全零，等价于「第一次遇到」）。 */
export interface BudgetDeferralFacts {
  /** 第一次被判成「暂时态」的时刻；没有标记 ⇒ null。 */
  deferredSince: Date | null;
  /** 已经推迟过几拍（0 = 没推迟过）。 */
  deferCount: number;
}

/**
 * 读既有推迟标记。任何非法形状都退化成「没有标记」——它只是调度提示，
 * 读坏了最多多扫一拍，绝不允许把整轮扫描抛掉。
 */
export function readBudgetDeferral(result: unknown): BudgetDeferralFacts {
  const facts: BudgetDeferralFacts = { deferredSince: null, deferCount: 0 };
  if (!isObject(result)) return facts;
  const root = result[RESULT_ROOT_KEY];
  if (!isObject(root)) return facts;
  const budget = root[RESULT_BUDGET_KEY];
  if (!isObject(budget)) return facts;
  const since = budget.deferredSince;
  if (typeof since === "string" && since.trim() !== "") {
    const parsed = new Date(since);
    if (Number.isFinite(parsed.getTime())) facts.deferredSince = parsed;
  }
  const count = Number(budget.deferCount);
  if (Number.isFinite(count) && count > 0) facts.deferCount = Math.trunc(count);
  return facts;
}

/****************************** 判据（暂时 vs 终态） ******************************/

/** 预算预留探针结果：调用方按 `PROBE_BUDGET_RESERVATION_SQL` 查一次得到。 */
export interface BudgetReservationProbe {
  /** `budget_allocation` 行是否存在。 */
  found: boolean;
  /** 本层 `reserved`；numeric → number，解析不出来 ⇒ null。 */
  reserved: number | null;
}

/** `numeric(18,4)` 原文（driver 给字符串）→ number；非法 ⇒ null（不抛）。 */
export function parseReservedRu(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export interface BudgetUnavailableInput {
  /** `node_run.budget_allocation_id`：null = 这一拍还没预留。 */
  budgetAllocationId: string | null;
  /** 只有 `budgetAllocationId` 非空时才查的探针；null = 没查 / 查不出来。 */
  probe: BudgetReservationProbe | null;
  /** 既有推迟标记。 */
  deferral: BudgetDeferralFacts;
  /** 本拍时刻（调用方注入，便于单测边界）。 */
  now: Date;
}

/** 暂时态：不改 state，只写退避标记让节点退出队首竞争。 */
export interface BudgetDeferredVerdict {
  kind: "deferred";
  reason: BudgetUnavailableReason;
  /** 本次是第几拍（1-based）。 */
  deferCount: number;
  deferredSince: Date;
  nextEligibleAt: Date;
}

/** 终态：节点收敛到 blocked + sla_at，reason 稳定可查。 */
export interface BudgetTerminalVerdict {
  kind: "terminal";
  reason: BudgetUnavailableReason;
  needsHuman: boolean;
  /** 写进 result 的一句话说明（不含凭据 / 正文），供待处置视图直接展示。 */
  detail: string;
}

export type BudgetUnavailableVerdict =
  BudgetDeferredVerdict | BudgetTerminalVerdict;

/**
 * 判据入口：预算不可用时该「推迟」还是「判死」。
 *
 * 优先级（先终态、后暂时态，避免把该判死的当成还能等）：
 *   ① allocation 行不存在 ⇒ 终态 `budget_allocation_missing`；
 *   ② allocation 行存在且 `reserved <= 0` ⇒ 终态 `budget_exhausted`；
 *   ③ 其余（没预留 / reserved > 0 但这一拍落败 / 探针没查出来）⇒ 暂时态；
 *   ④ 暂时态累计到 `MAX_COUNT` / `MAX_WAIT_MS` ⇒ 终态 `budget_reservation_timeout`。
 */
export function classifyBudgetUnavailable(
  input: BudgetUnavailableInput,
): BudgetUnavailableVerdict {
  const probe = input.probe;
  if (input.budgetAllocationId !== null && probe !== null && !probe.found) {
    return {
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.allocationMissing,
      needsHuman: true,
      detail: "节点指向的预算分配行不存在，需要人修复预算绑定后 resume",
    };
  }
  if (
    probe !== null &&
    probe.found &&
    probe.reserved !== null &&
    probe.reserved <= 0
  ) {
    return {
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.exhausted,
      needsHuman: true,
      detail: "预算分配的 reserved 已为 0，需要人补充/重新预留后 resume",
    };
  }

  const deferCount = input.deferral.deferCount + 1;
  const deferredSince = input.deferral.deferredSince ?? input.now;
  const waitedMs = input.now.getTime() - deferredSince.getTime();
  if (
    deferCount > BUDGET_DEFER_MAX_COUNT ||
    waitedMs >= BUDGET_DEFER_MAX_WAIT_MS
  ) {
    return {
      kind: "terminal",
      reason: BUDGET_UNAVAILABLE_REASONS.reservationTimeout,
      needsHuman: true,
      detail: `预算预留 ${deferCount} 拍 / 等待超过阈值仍未就绪，退化为终态交人处置`,
    };
  }
  return {
    kind: "deferred",
    reason: BUDGET_UNAVAILABLE_REASONS.reservationPending,
    deferCount,
    deferredSince,
    nextEligibleAt: new Date(
      input.now.getTime() + budgetDeferBackoffMs(deferCount),
    ),
  };
}

/************************ 写入口的数据形状（调用方执行） ************************/

/**
 * 暂时态的 `result.dispatch.budget` 标记。
 *
 * 刻意不带终态键（`detail` / `blockedAt` / `slaAt`）：终态 patch 一旦覆盖上来，
 * `deferCount` / `deferredSince` 就归零 —— resume 之后重新计数，而不是继承旧账。
 */
export function budgetDeferralPatch(
  verdict: BudgetDeferredVerdict,
): Record<string, unknown> {
  return {
    reason: verdict.reason,
    needsHuman: false,
    deferCount: verdict.deferCount,
    deferredSince: verdict.deferredSince.toISOString(),
    nextEligibleAt: verdict.nextEligibleAt.toISOString(),
    nextEligibleAtMs: verdict.nextEligibleAt.getTime(),
  };
}

/** 终态的 `result.dispatch.budget` 标记（不含 deferCount ⇒ 下一次失败重新计数）。 */
export function budgetTerminalPatch(
  verdict: BudgetTerminalVerdict,
  blockedAt: Date,
  slaAt: Date,
): Record<string, unknown> {
  return {
    reason: verdict.reason,
    needsHuman: verdict.needsHuman,
    detail: verdict.detail,
    blockedAt: blockedAt.toISOString(),
    slaAt: slaAt.toISOString(),
  };
}

/** 终态 blocked 的期限解析结果（`source` 写进 span，生产上能回答「这个期限哪来的」）。 */
export interface BudgetBlockDeadline {
  at: Date;
  source: "config" | "node_sla_ms" | "default";
}

/**
 * 终态期限，顺序与「最初登记时」同源：
 *   ① 节点 config 的 `slaMs`（与 gate / intervention 同键）；
 *   ② `orchestration_node.sla_ms`（`NodeRuntimeService.start` 写 `sla_at` 的同款锚点）；
 *   ③ 兜底 `BUDGET_BLOCK_DEFAULT_SLA_MS`。
 *
 * 最后一档是兜底而不是首选：blocked 不带期限会被 DDL 拒（23514，`chk_orch_node_run_sla`），
 * 「宁可给一个显式期限」与 intervention 的 pause_default 同一取舍。
 */
export function budgetBlockDeadline(
  config: Record<string, unknown> | null | undefined,
  anchor: Date,
  options: { nodeSlaMs?: unknown; defaultMs?: number } = {},
): BudgetBlockDeadline {
  const configured = Number(config?.slaMs);
  if (Number.isFinite(configured) && configured > 0) {
    return { at: new Date(anchor.getTime() + configured), source: "config" };
  }
  const nodeSlaMs = Number(options.nodeSlaMs);
  if (Number.isFinite(nodeSlaMs) && nodeSlaMs > 0) {
    return {
      at: new Date(anchor.getTime() + nodeSlaMs),
      source: "node_sla_ms",
    };
  }
  const defaultMs = options.defaultMs ?? BUDGET_BLOCK_DEFAULT_SLA_MS;
  return { at: new Date(anchor.getTime() + defaultMs), source: "default" };
}

/** 只读探针：allocation 行是否存在 + 本层 reserved（调用方不写、不加锁）。 */
export const PROBE_BUDGET_RESERVATION_SQL = `
  SELECT "reserved"::text AS "reserved"
    FROM "budget_allocation"
   WHERE "id" = $1::uuid
   LIMIT 1
`;

/**
 * `result` 上写入 `dispatch.<key>` 的统一表达式。
 *
 * 为什么用 `||` 而不是 `jsonb_set("result", '{dispatch,budget}', …)`:
 * **`jsonb_set` 不创建中间层** —— `jsonb_set('{}'::jsonb, '{dispatch,budget}', …, true)`
 * 在 PG 里**静默返回 `{}`**（实测：多级路径里前一级不存在时既不报错也不写）。
 * 那会让退避标记永远写不进去、节点下一拍继续占队首 —— 正是本切片要治的病，
 * 只不过换成在 SQL 层面复发。`||` + `jsonb_build_object` 逐层建对象，行为可预测。
 *
 * 两层都只在「是对象」时复用既有值：`result` 是共享 jsonb（完成回写也合并键），
 * 标量/数组等历史形状直接重建，不让合并把别人的字段带走。
 */
function resultPatchSql(key: string, param: string): string {
  const base = `(CASE WHEN jsonb_typeof("result") = 'object' THEN "result" ELSE '{}'::jsonb END)`;
  const dispatch = `(CASE WHEN jsonb_typeof("result" -> 'dispatch') = 'object' THEN "result" -> 'dispatch' ELSE '{}'::jsonb END)`;
  return `${base} || jsonb_build_object('dispatch', ${dispatch} || jsonb_build_object('${key}', ${param}::jsonb))`;
}

/**
 * 暂时态条件写：只写 `result.dispatch.budget`，`state` 不动。
 *
 * 幂等判据：`deferCount` 单调（库里既有的拍数 < 本拍才写）。同一拍被两个 worker 扫到、
 * 或同一 node_run 被重复扫到，第二个 UPDATE 命中 0 行 ⇒ 不重复写、不重复记日志。
 * `$1` = nodeRunId、`$2` = 标记 jsonb、`$3` = 本拍 deferCount。
 */
export const MARK_BUDGET_DEFERRAL_SQL = `
  UPDATE "orchestration_node_run"
     SET "result" = ${resultPatchSql("budget", "$2")}
   WHERE "id" = $1::uuid
     AND "state" = 'queued'
     AND CASE
           WHEN jsonb_typeof("result" #> '{dispatch,budget,deferCount}') = 'number'
             THEN ("result" #>> '{dispatch,budget,deferCount}')::numeric < $3::numeric
           ELSE true
         END
  RETURNING "id"
`;

/**
 * 终态条件写：`queued → blocked`，同一语句落 `sla_at`（DDL 硬约束）与稳定 reason。
 *
 * 幂等判据：`state = 'queued'`。重复扫到 / 并发两侧都命中不到 ⇒ 0 行，
 * 不再改状态、不再写 trace（调用方只在拿到 RETURNING 行时写 span）。
 * `$1` = nodeRunId、`$2` = sla_at、`$3` = 终态标记 jsonb。
 */
export const BLOCK_NODE_ON_BUDGET_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'blocked',
         "sla_at" = $2::timestamptz,
         "result" = ${resultPatchSql("budget", "$3")}
   WHERE "id" = $1::uuid
     AND "state" = 'queued'
  RETURNING "id"
`;

/**
 * 候选扫描的「退避未到就别抢」谓词（拼进 SELECT_DISPATCH_CANDIDATES_SQL，别名 `n`）。
 *
 * 这是 P0-2 的队首治理本体：暂时态的节点在 `nextEligibleAt` 之前**不进入候选集**，
 * 不再占用每拍的 limit 名额；时间比较交给 DB `now()`，不加参数、不动既有 `$1`。
 * `jsonb_typeof(...) = 'number'` 是防呆：`result` 是共享 jsonb，只有本文件写过的数字
 * 才参与比较，历史 / 手工内容一律按「没标记」处理。
 */
export const DISPATCH_BUDGET_DEFER_PREDICATE_SQL = `CASE
           WHEN jsonb_typeof(n."result" #> '{dispatch,budget,nextEligibleAtMs}') = 'number'
             THEN (n."result" #>> '{dispatch,budget,nextEligibleAtMs}')::numeric
                  <= (extract(epoch FROM now()) * 1000)
           ELSE true
         END`;
