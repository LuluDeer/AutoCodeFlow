import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import type { ShadowCampaignStatus } from "./entities/employee-shadow-campaign.entity";
import type {
  ShadowComparisonVerdict,
  ShadowDivergenceSummary,
  ShadowToolCallRecord,
} from "./entities/employee-shadow-comparison.entity";

/** 未复核且差异分值达到该阈值的样本会阻断晋升放行门禁。 */
export const HIGH_DIVERGENCE_THRESHOLD = 0.5;

const MAX_TOOL_NAME_LENGTH = 128;
const MAX_ARGS_SUMMARY_LENGTH = 1000;

export interface ShadowDivergenceOptions {
  /** 是否对影子路径中的写操作调用计入拦截统计（默认 true）。 */
  interceptMutatingTools?: boolean;
}

export interface ShadowDivergenceResult {
  divergenceScore: number;
  divergenceSummary: ShadowDivergenceSummary;
}

export interface ShadowCampaignSummaryStats {
  total: number;
  pending: number;
  better: number;
  equivalent: number;
  regressed: number;
  avgDivergenceScore: number;
  readyToPromote: boolean;
}

export interface PromoteReadinessEvaluation {
  ready: boolean;
  blockers: string[];
  summary: ShadowCampaignSummaryStats;
}

function roundScore3(value: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  return Math.round(clamped * 1000) / 1000;
}

function normalizeNonNegativeNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

function normalizeArgsForCompare(argsSummary?: string): string {
  if (!argsSummary) return "";
  return argsSummary.replace(/\s+/g, " ").trim();
}

/**
 * 清洗单条工具调用记录：剔除敏感凭据并归一化可选数值字段，不修改入参对象。
 */
export function sanitizeShadowToolCall(
  raw: ShadowToolCallRecord,
): ShadowToolCallRecord {
  const toolName = sanitizeSecrets(String(raw.toolName ?? "").trim(), {
    maxLength: MAX_TOOL_NAME_LENGTH,
  }).trim();

  const out: ShadowToolCallRecord = {
    toolName: toolName || "unknown_tool",
  };

  if (typeof raw.argsSummary === "string") {
    const cleanedArgs = sanitizeSecrets(raw.argsSummary, {
      preserveDigests: true,
      maxLength: MAX_ARGS_SUMMARY_LENGTH,
    }).trim();
    if (cleanedArgs.length > 0) {
      out.argsSummary = cleanedArgs;
    }
  }

  if (typeof raw.mutating === "boolean") {
    out.mutating = raw.mutating;
  }

  if (
    typeof raw.latencyMs === "number" &&
    Number.isFinite(raw.latencyMs) &&
    raw.latencyMs >= 0
  ) {
    out.latencyMs = Math.round(raw.latencyMs);
  }

  if (
    typeof raw.costMicroUsd === "number" &&
    Number.isFinite(raw.costMicroUsd) &&
    raw.costMicroUsd >= 0
  ) {
    out.costMicroUsd = Math.round(raw.costMicroUsd);
  }

  return out;
}

/** 批量清洗工具调用数组（用于落库前与差异计算前）。 */
export function sanitizeShadowToolCalls(
  calls: readonly ShadowToolCallRecord[] | null | undefined,
): ShadowToolCallRecord[] {
  if (!Array.isArray(calls) || calls.length === 0) return [];
  return calls.map((item) => sanitizeShadowToolCall(item));
}

/** 清洗单行自由文本（事件引用、备注、活动名等）中的凭据痕迹。 */
export function sanitizeShadowText(raw: string, maxLength: number): string {
  return sanitizeSecrets(raw, {
    preserveDigests: true,
    maxLength,
  }).trim();
}

function groupCallsByTool(
  calls: readonly ShadowToolCallRecord[],
): Map<string, ShadowToolCallRecord[]> {
  const map = new Map<string, ShadowToolCallRecord[]>();
  for (const call of calls) {
    const key = call.toolName.trim();
    if (!key) continue;
    const bucket = map.get(key);
    if (bucket) {
      bucket.push(call);
    } else {
      map.set(key, [call]);
    }
  }
  return map;
}

/**
 * 确定性影子演练差异评分器：
 *
 * 给定生产工具调用列表与影子候选版本意图工具调用列表，计算：
 *  - `addedTools`：仅出现在影子路径中的去重工具名（字典序稳定排序）；
 *  - `removedTools`：生产调用了但影子路径未调用的去重工具名（字典序稳定排序）；
 *  - `argDiffCount`：共有工具中参数摘要不同或调用次数不对齐的槽位数；
 *  - `mutatingInterceptedCount`：影子路径中被安全拦截的写操作工具调用数；
 *  - `latencyDeltaMs`：`sum(shadow.latencyMs) - sum(prod.latencyMs)`；
 *  - `costDeltaMicroUsd`：`sum(shadow.costMicroUsd) - sum(prod.costMicroUsd)`；
 *  - `divergenceScore`：归一化至 `[0, 1]`（保留 3 位小数）的综合行为差异分值：
 *      - 工具集 Jaccard 距离权重 `0.55`；
 *      - 逐槽位调用/参数偏离率权重 `0.45`；
 *      - 影子路径引入额外写操作意图或变更写操作参数时附加风险惩罚（每项 +0.15，上限 0.25）。
 */
export function computeShadowDivergence(
  prodToolCalls: readonly ShadowToolCallRecord[],
  shadowIntendedToolCalls: readonly ShadowToolCallRecord[],
  options: ShadowDivergenceOptions = {},
): ShadowDivergenceResult {
  const prod = sanitizeShadowToolCalls(prodToolCalls);
  const shadow = sanitizeShadowToolCalls(shadowIntendedToolCalls);
  const interceptMutatingTools = options.interceptMutatingTools !== false;

  const prodByTool = groupCallsByTool(prod);
  const shadowByTool = groupCallsByTool(shadow);

  const prodTools = new Set(prodByTool.keys());
  const shadowTools = new Set(shadowByTool.keys());
  const unionTools = new Set<string>([...prodTools, ...shadowTools]);

  const addedTools = [...shadowTools]
    .filter((tool) => !prodTools.has(tool))
    .sort();
  const removedTools = [...prodTools]
    .filter((tool) => !shadowTools.has(tool))
    .sort();

  let argDiffCount = 0;
  let totalSlots = 0;
  let mismatchedSlots = 0;
  let riskMutatingDiffCount = 0;

  for (const tool of unionTools) {
    const pCalls = prodByTool.get(tool) ?? [];
    const sCalls = shadowByTool.get(tool) ?? [];
    const slots = Math.max(pCalls.length, sCalls.length);
    totalSlots += slots;

    if (pCalls.length === 0) {
      // 工具仅在影子中新增
      mismatchedSlots += slots;
      for (const s of sCalls) {
        if (s.mutating === true) {
          riskMutatingDiffCount += 1;
        }
      }
      continue;
    }

    if (sCalls.length === 0) {
      // 工具在影子中被移除
      mismatchedSlots += slots;
      continue;
    }

    // 双方均调用了该工具：按调用序逐槽位比对参数与写操作标志
    for (let i = 0; i < slots; i += 1) {
      const pCall = pCalls[i];
      const sCall = sCalls[i];
      if (!pCall || !sCall) {
        argDiffCount += 1;
        mismatchedSlots += 1;
        if (sCall?.mutating === true) {
          riskMutatingDiffCount += 1;
        }
        continue;
      }

      const pArgs = normalizeArgsForCompare(pCall.argsSummary);
      const sArgs = normalizeArgsForCompare(sCall.argsSummary);
      const pMutating = Boolean(pCall.mutating);
      const sMutating = Boolean(sCall.mutating);

      if (pArgs !== sArgs) {
        argDiffCount += 1;
        mismatchedSlots += 1;
        if (sMutating || pMutating) {
          riskMutatingDiffCount += 1;
        }
      } else if (pMutating !== sMutating) {
        mismatchedSlots += 0.5;
        if (sMutating) {
          riskMutatingDiffCount += 1;
        }
      }
    }
  }

  const mutatingInterceptedCount = interceptMutatingTools
    ? shadow.filter((call) => call.mutating === true).length
    : 0;

  const prodLatencyMs = prod.reduce(
    (acc, call) => acc + normalizeNonNegativeNumber(call.latencyMs),
    0,
  );
  const shadowLatencyMs = shadow.reduce(
    (acc, call) => acc + normalizeNonNegativeNumber(call.latencyMs),
    0,
  );
  const latencyDeltaMs = Math.round(shadowLatencyMs - prodLatencyMs);

  const prodCostMicroUsd = prod.reduce(
    (acc, call) => acc + normalizeNonNegativeNumber(call.costMicroUsd),
    0,
  );
  const shadowCostMicroUsd = shadow.reduce(
    (acc, call) => acc + normalizeNonNegativeNumber(call.costMicroUsd),
    0,
  );
  const costDeltaMicroUsd = Math.round(shadowCostMicroUsd - prodCostMicroUsd);

  const toolSetDistance =
    unionTools.size === 0
      ? 0
      : (addedTools.length + removedTools.length) / unionTools.size;
  const callDivergence = totalSlots === 0 ? 0 : mismatchedSlots / totalSlots;
  const mutatingRiskPenalty = Math.min(0.25, riskMutatingDiffCount * 0.15);

  const divergenceScore = roundScore3(
    0.55 * toolSetDistance + 0.45 * callDivergence + mutatingRiskPenalty,
  );

  return {
    divergenceScore,
    divergenceSummary: {
      addedTools,
      removedTools,
      argDiffCount,
      mutatingInterceptedCount,
      latencyDeltaMs,
      costDeltaMicroUsd,
      prodToolCount: prod.length,
      shadowToolCount: shadow.length,
    },
  };
}

/**
 * 统一计算演练活动的样本统计汇总与晋升放行门禁（`GET /comparisons` 与 `POST /promote-check` 共用）。
 */
export function evaluatePromoteReadiness(
  campaignStatus: ShadowCampaignStatus,
  comparisons: ReadonlyArray<{
    verdict: ShadowComparisonVerdict;
    divergenceScore: number | string;
  }>,
): PromoteReadinessEvaluation {
  let pending = 0;
  let better = 0;
  let equivalent = 0;
  let regressed = 0;
  let scoreSum = 0;
  let unreviewedHighDivergence = 0;

  for (const row of comparisons) {
    const score = Number(row.divergenceScore);
    const normalizedScore = Number.isFinite(score) ? score : 0;
    scoreSum += normalizedScore;

    switch (row.verdict) {
      case "better":
        better += 1;
        break;
      case "equivalent":
        equivalent += 1;
        break;
      case "regressed":
        regressed += 1;
        break;
      case "pending":
      default:
        pending += 1;
        if (normalizedScore >= HIGH_DIVERGENCE_THRESHOLD) {
          unreviewedHighDivergence += 1;
        }
        break;
    }
  }

  const total = comparisons.length;
  const avgDivergenceScore = total === 0 ? 0 : roundScore3(scoreSum / total);

  const blockers: string[] = [];

  if (campaignStatus === "aborted") {
    blockers.push("Campaign is aborted and cannot be promoted.");
  } else if (campaignStatus === "promoted") {
    blockers.push("Campaign has already been promoted.");
  }

  if (total === 0) {
    blockers.push(
      "At least 1 shadow comparison sample is required before promotion.",
    );
  }

  if (regressed > 0) {
    blockers.push(
      `${regressed} regressed comparison sample(s) block promotion.`,
    );
  }

  if (unreviewedHighDivergence > 0) {
    blockers.push(
      `${unreviewedHighDivergence} unreviewed high-divergence (>= ${HIGH_DIVERGENCE_THRESHOLD}) comparison sample(s) require manual review before promotion.`,
    );
  }

  const ready = blockers.length === 0;

  return {
    ready,
    blockers,
    summary: {
      total,
      pending,
      better,
      equivalent,
      regressed,
      avgDivergenceScore,
      readyToPromote: ready,
    },
  };
}
