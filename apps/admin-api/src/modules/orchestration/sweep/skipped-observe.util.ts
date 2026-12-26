/**
 * P2-4 · 「这一拍为什么跳过」的 reason code 与计数口径（纯函数，无 IO）。
 *
 * 现状问题：`OrchestrationDispatchService.dispatchQueued()` 已经把「没被拉起」的节点
 * 归进 `skipped: { nodeRunId, reason }[]`，但 cron 那一拍
 * （`handleDispatchCron → guardedCron(() => dispatchQueued())`）把返回值整个丢掉：
 * 于是「enabled 但一直不动」的排障只能靠翻日志猜，且每次 tick 的 reason 是自由文本，
 * 无法做跨拍比较。
 *
 * 本 util 只做三件事，且都可重放（无时钟、无随机、无 locale）：
 *   ① 把写者给的原始 reason 归一到**闭集** `SkipReasonCode`（未知串统一 `unknown`，
 *      原始串仍按出现次数留在 `unknownRawReasons`，不丢信息）；
 *   ② 给出**计数口径**：`total` = 本拍条目数，`byReason` 各码恒在（无跳过时为 0），
 *      `Σ byReason = total`；
 *   ③ 给出**稳定一行摘要** `formatSkipSummary`，供既有日志通道打印。
 *
 * 刻意不新增计数器名：`modules/metrics/runtime-metrics.ts` 的 `RUNTIME_COUNTERS`
 * 是闭集，本切片只消费既有通道（Logger），开新计数器要另走签名流程。
 */
export const SKIP_REASON_CODES = [
  "work_item_missing",
  "employee_missing",
  "lease_required",
  "budget_required",
  // P0-2 的三个终态 reason（budget-unavailable.util.ts 的 BUDGET_UNAVAILABLE_REASONS）。
  // 排在 `unknown` 之前：它们是**已知**码，落进 unknown 就等于跨拍统计里凭空多出一类
  // 无法解释的跳过——那正是本 util 存在要消除的东西。
  "budget_exhausted",
  "budget_allocation_missing",
  "budget_reservation_timeout",
  "validation_failed",
  "idempotent_running",
  "unknown",
] as const;

export type SkipReasonCode = (typeof SKIP_REASON_CODES)[number];

const KNOWN_REASONS = new Set<string>(
  SKIP_REASON_CODES.filter((code) => code !== "unknown"),
);

/** 写者最小形状：只认这两个字段，其余一概不看。 */
export interface SkipItemLike {
  nodeRunId?: unknown;
  reason?: unknown;
}

export interface SkipObservation {
  /** 本拍被跳过的条目数（一个节点一行，重复行也算）。 */
  readonly total: number;
  /** 每个 code 恒在：没出现就是 0，读侧不必判空。 */
  readonly byReason: Readonly<Record<SkipReasonCode, number>>;
  /** 按 `SKIP_REASON_CODES` 固定序，只列 >0 的条目。 */
  readonly orderedReasons: readonly (readonly [SkipReasonCode, number])[];
  /** 归一成 `unknown` 的原始串 → 次数（键按字典序，稳定）。 */
  readonly unknownRawReasons: Readonly<Record<string, number>>;
  /** 非空白 nodeRunId，去重后按字典序（便于跨拍 diff）。 */
  readonly nodeRunIds: readonly string[];
}

/** 原始 reason → 闭集 code。空白/非字符串一律 `unknown`。 */
export function normalizeSkipReason(raw: unknown): SkipReasonCode {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!text) return "unknown";
  if (KNOWN_REASONS.has(text)) return text as SkipReasonCode;
  // 也接受 SCREAMING_SNAKE 形式的错误码（如 ORCH_BUDGET_REQUIRED）
  const folded = text.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (KNOWN_REASONS.has(folded)) return folded as SkipReasonCode;
  return "unknown";
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 聚合一拍的 skipped 列表。输入顺序不影响任何输出字段（nodeRunIds 排序、
 * unknownRawReasons 键排序、orderedReasons 按闭集序）。
 */
export function observeSkipped(
  items: readonly (SkipItemLike | null | undefined)[] | null | undefined,
): SkipObservation {
  const list = Array.isArray(items) ? items : [];
  const counts = new Map<SkipReasonCode, number>();
  for (const code of SKIP_REASON_CODES) counts.set(code, 0);
  const rawUnknown = new Map<string, number>();
  const nodeRunIds = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const code = normalizeSkipReason(item.reason);
    counts.set(code, (counts.get(code) ?? 0) + 1);
    // nodeRunId 与 reason 归类正交：未知 reason 的条目同样要能按节点反查。
    const nodeRunId =
      typeof item.nodeRunId === "string" ? item.nodeRunId.trim() : "";
    if (nodeRunId) nodeRunIds.add(nodeRunId);
    if (code === "unknown") {
      const raw = typeof item.reason === "string" ? item.reason.trim() : "";
      const label = raw || "(missing)";
      rawUnknown.set(label, (rawUnknown.get(label) ?? 0) + 1);
    }
  }

  const byReason = {} as Record<SkipReasonCode, number>;
  const orderedReasons: (readonly [SkipReasonCode, number])[] = [];
  for (const code of SKIP_REASON_CODES) {
    const count = counts.get(code) ?? 0;
    byReason[code] = count;
    if (count > 0) orderedReasons.push([code, count]);
  }
  const unknownRawReasons: Record<string, number> = {};
  for (const key of [...rawUnknown.keys()].sort(compareText)) {
    unknownRawReasons[key] = rawUnknown.get(key) ?? 0;
  }

  return {
    total: list.length,
    byReason,
    orderedReasons,
    unknownRawReasons,
    nodeRunIds: [...nodeRunIds].sort(compareText),
  };
}

/**
 * 稳定一行摘要：`skipped=3 budget_required=2,employee_missing=1 unknown=boom:1`。
 *
 * 空拍也返回 `skipped=0`（而不是空串）：调用方可以无条件打一行。
 */
export function formatSkipSummary(observation: SkipObservation): string {
  const parts: string[] = ["skipped=" + String(observation.total)];
  if (observation.orderedReasons.length > 0) {
    parts.push(
      observation.orderedReasons
        .map(([code, count]) => code + "=" + String(count))
        .join(","),
    );
  }
  const unknownKeys = Object.keys(observation.unknownRawReasons);
  if (unknownKeys.length > 0) {
    parts.push(
      "unknown=" +
        unknownKeys
          .map((key) => key + ":" + String(observation.unknownRawReasons[key]))
          .join(","),
    );
  }
  return parts.join(" ");
}
