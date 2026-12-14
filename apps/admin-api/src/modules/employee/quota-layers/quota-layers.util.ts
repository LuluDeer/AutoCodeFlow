import {
  EmployeeQuotaRules,
  EmployeeQuotaUsage,
  evaluateQuota,
  type QuotaRule,
} from "../employee-quota.util";

/** 四层固定序：并列裁决与报错归属都按此顺序。 */
export const QUOTA_LAYER_ORDER = ["user", "employee", "node", "grant"] as const;

export type QuotaLayerName = (typeof QUOTA_LAYER_ORDER)[number];

/**
 * 参与一次会话判定的一个配额层：rules 为已解析的 v1 三键规则，
 * usage 为该层自己的用量分桶（不同层的计量范围不同，不能互相替代）。
 */
export interface QuotaLayerInput {
  layer: QuotaLayerName;
  rules: EmployeeQuotaRules;
  usage: EmployeeQuotaUsage;
}

/** 命中层 / 规则 / 用量 / 有效上限 / 重置时刻。 */
export interface LayeredQuotaBinding {
  layer: QuotaLayerName;
  rule: QuotaRule;
  used: number;
  /** binding.layer 自己的 limit（每层独立计量，不做跨层最小）。 */
  limit: number;
  /** 仅 dailyRuns 有固定重置时刻（下一个 UTC 00:00）；其余为 null。 */
  resetsAt: string | null;
}

export type LayeredQuotaVerdict =
  { allowed: true } | { allowed: false; binding: LayeredQuotaBinding };

function layerRank(layer: QuotaLayerName): number {
  return QUOTA_LAYER_ORDER.indexOf(layer);
}

/**
 * 四层取最小 + 独立计量（Phase 2 Q-04 / 任务书 §2）。
 *
 * **每一层先独立求值**（各自 rules + 各自 usage），任何一层耗尽即拒绝；
 * 多层同时耗尽时取 `used / limit` 最大者（即剩余比例最小的层），并列按
 * user → employee → node → grant 固定序。`limit` 返回该层自己的 limit，
 * `used` 返回该层自己的用量——不同层计量的对象不同，不能拿 A 层用量去
 * 比 B 层上限（那会把「user 99/100 + employee 0/2」误判为耗尽）。
 *
 * 零层 / 零规则 ⇒ allowed；规则解析与逐层 verdict 完全复用
 * `employee-quota.util.ts` 的 `evaluateQuota`，本函数不复制规则语法。
 */
export function evaluateLayeredQuota(
  layers: QuotaLayerInput[],
  now: Date = new Date(),
): LayeredQuotaVerdict {
  let binding: LayeredQuotaBinding | null = null;
  let bindingUsedProduct = 0;
  let bindingLimitProduct = 1;
  let bindingLayerRank = Number.POSITIVE_INFINITY;

  for (const layer of layers) {
    const verdict = evaluateQuota(layer.rules, layer.usage, now);
    if (!("binding" in verdict)) continue;
    const { rule, used, limit, resetsAt } = verdict.binding;

    // 比例比较用交叉相乘，避免 1/3 与 2/6 的浮点并列误判。
    const usedProduct = used * bindingLimitProduct;
    const limitProduct = limit * bindingUsedProduct;
    const sameRatio = binding !== null && usedProduct === limitProduct;
    const better =
      binding === null ||
      usedProduct > limitProduct ||
      (sameRatio && layerRank(layer.layer) < bindingLayerRank);
    if (!better) continue;

    binding = {
      layer: layer.layer,
      rule,
      used,
      limit,
      resetsAt,
    };
    bindingUsedProduct = used;
    bindingLimitProduct = limit;
    bindingLayerRank = layerRank(layer.layer);
  }

  return binding === null ? { allowed: true } : { allowed: false, binding };
}
