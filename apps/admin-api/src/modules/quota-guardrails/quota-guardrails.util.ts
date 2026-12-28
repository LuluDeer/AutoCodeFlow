import {
  DEFAULT_QUOTA_SOFT_WARN_PCT,
  MAX_QUOTA_SOFT_WARN_PCT,
  MIN_QUOTA_SOFT_WARN_PCT,
  type QuotaBudgetDecision,
  type QuotaBudgetHardAction,
  type QuotaBudgetPeriod,
  type QuotaBudgetScopeType,
  type QuotaBudgetStatus,
  type QuotaGuardrailBudget,
} from "./entities/quota-guardrail-budget.entity";

/** UTC+8 偏移（毫秒），与 `ai-quota.util.ts` / `ai-provider-budget.service.ts` 保持同口径。 */
export const QUOTA_WINDOW_UTC8_OFFSET_MS = 8 * 3_600_000;

/**
 * 预测分母下限（1/1440 ≈ 1 分钟占全天比例），避免周期起始第 0 秒出现除零或 `Infinity`。
 */
export const MIN_ELAPSED_FRACTION_FOR_PROJECTION = 1 / 1440;

/** 严格优先序（fail-closed）：`block > require_approval > downgrade_model > warn_only > allow`。 */
export const QUOTA_DECISION_PRECEDENCE: Readonly<
  Record<QuotaBudgetDecision, number>
> = {
  allow: 0,
  warn_only: 1,
  downgrade_model: 2,
  require_approval: 3,
  block: 4,
};

/** 同级决策 tie-break 时的作用域细粒度排序：`user > employee > project > org`。 */
export const QUOTA_SCOPE_SPECIFICITY: Readonly<
  Record<QuotaBudgetScopeType, number>
> = {
  org: 0,
  project: 1,
  employee: 2,
  user: 3,
};

export interface QuotaPeriodWindow {
  periodStart: Date;
  periodEnd: Date;
  elapsedFractionOfPeriod: number;
}

export interface EvaluateBudgetUtilizationInput {
  spentMicroUsd: number;
  spentTokens: number;
  limitMicroUsd: number;
  limitTokens?: number | null;
  softWarnPct: number;
  elapsedFractionOfPeriod: number;
  hardAction?: QuotaBudgetHardAction;
}

export interface BudgetUtilizationEvaluation {
  utilizationPct: number;
  tokenUtilizationPct: number | null;
  projectedEndOfPeriodMicroUsd: number;
  projectedEndOfPeriodTokens: number;
  projectedBreach: boolean;
  status: QuotaBudgetStatus;
  recommendedAction: QuotaBudgetDecision;
}

export interface StrictestDecisionCandidate {
  recommendedAction: QuotaBudgetDecision;
  downgradeTargetModel?: string | null;
  utilizationPct?: number;
  tokenUtilizationPct?: number | null;
  scopeType?: QuotaBudgetScopeType;
  budgetId?: string;
}

export interface StrictestBudgetDecisionResult {
  decision: QuotaBudgetDecision;
  downgradeTargetModel: string | null;
}

export interface QuotaEvaluationScopeContext {
  projectId?: string | null;
  employeeId?: string | null;
  userId?: string | null;
}

function toNonNegativeInt(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(value));
}

function roundPct(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  return Math.round(pct * 100) / 100;
}

/**
 * 计算当前时刻所属的 `daily` / `monthly` 窗口起止与已流逝比例（`0..1`）。
 */
export function computePeriodWindow(
  period: QuotaBudgetPeriod,
  now: Date = new Date(),
): QuotaPeriodWindow {
  const shifted = new Date(now.getTime() + QUOTA_WINDOW_UTC8_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const localStartMs =
    period === "monthly"
      ? Date.UTC(year, month, 1)
      : Date.UTC(year, month, day);
  const localEndMs =
    period === "monthly"
      ? Date.UTC(year, month + 1, 1)
      : Date.UTC(year, month, day + 1);

  const periodStart = new Date(localStartMs - QUOTA_WINDOW_UTC8_OFFSET_MS);
  const periodEnd = new Date(localEndMs - QUOTA_WINDOW_UTC8_OFFSET_MS);
  const totalMs = Math.max(1, periodEnd.getTime() - periodStart.getTime());
  const rawElapsed = (now.getTime() - periodStart.getTime()) / totalMs;
  const elapsedFractionOfPeriod = Math.min(1, Math.max(0, rawElapsed));

  return {
    periodStart,
    periodEnd,
    elapsedFractionOfPeriod,
  };
}

/**
 * 纯函数：计算单条预算的实时使用率、周期末燃烧率预测（burn-rate forecast）与推荐动作。
 *
 * - `utilizationPct` / `tokenUtilizationPct`：百分比 `0..N`（保留 2 位小数）；
 * - `projectedEndOfPeriodMicroUsd` / `projectedEndOfPeriodTokens`：按当前消耗速率线性外推至周期末；
 * - `projectedBreach`：金额预测 >= `limitMicroUsd` 或（存在 Token 上限时）Token 预测 >= `limitTokens`；
 * - `status`：任一维度达到硬上限 → `'hard_breach'`；否则达到软阈值 → `'soft_warn'`；其余 `'ok'`；
 * - `recommendedAction`：`hard_breach` → `hardAction ?? 'block'`，`soft_warn` → `'warn_only'`，`ok` → `'allow'`。
 */
export function evaluateBudgetUtilization(
  input: EvaluateBudgetUtilizationInput,
): BudgetUtilizationEvaluation {
  const spentMicroUsd = toNonNegativeInt(input.spentMicroUsd);
  const spentTokens = toNonNegativeInt(input.spentTokens);
  const limitMicroUsd = Math.max(1, toNonNegativeInt(input.limitMicroUsd));
  const limitTokens =
    input.limitTokens !== null &&
    input.limitTokens !== undefined &&
    Number.isFinite(input.limitTokens) &&
    input.limitTokens > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(input.limitTokens))
      : null;

  const rawSoftWarn = Number.isFinite(input.softWarnPct)
    ? Math.round(input.softWarnPct)
    : DEFAULT_QUOTA_SOFT_WARN_PCT;
  const softWarnPct = Math.min(
    MAX_QUOTA_SOFT_WARN_PCT,
    Math.max(MIN_QUOTA_SOFT_WARN_PCT, rawSoftWarn),
  );

  const utilizationPct = roundPct((spentMicroUsd / limitMicroUsd) * 100);
  const tokenUtilizationPct =
    limitTokens !== null ? roundPct((spentTokens / limitTokens) * 100) : null;

  const rawElapsed = Number.isFinite(input.elapsedFractionOfPeriod)
    ? input.elapsedFractionOfPeriod
    : 1;
  const effectiveElapsed = Math.min(
    1,
    Math.max(MIN_ELAPSED_FRACTION_FOR_PROJECTION, rawElapsed),
  );

  const projectedEndOfPeriodMicroUsd =
    spentMicroUsd <= 0
      ? 0
      : Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.round(spentMicroUsd / effectiveElapsed),
        );
  const projectedEndOfPeriodTokens =
    spentTokens <= 0
      ? 0
      : Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.round(spentTokens / effectiveElapsed),
        );

  const projectedBreach =
    projectedEndOfPeriodMicroUsd >= limitMicroUsd ||
    (limitTokens !== null && projectedEndOfPeriodTokens >= limitTokens);

  const hardBreached =
    spentMicroUsd >= limitMicroUsd ||
    (limitTokens !== null && spentTokens >= limitTokens);
  const peakUtilizationPct = Math.max(utilizationPct, tokenUtilizationPct ?? 0);
  const softWarned = !hardBreached && peakUtilizationPct >= softWarnPct;

  let status: QuotaBudgetStatus;
  let recommendedAction: QuotaBudgetDecision;
  if (hardBreached) {
    status = "hard_breach";
    recommendedAction = input.hardAction ?? "block";
  } else if (softWarned) {
    status = "soft_warn";
    recommendedAction = "warn_only";
  } else {
    status = "ok";
    recommendedAction = "allow";
  }

  return {
    utilizationPct,
    tokenUtilizationPct,
    projectedEndOfPeriodMicroUsd,
    projectedEndOfPeriodTokens,
    projectedBreach,
    status,
    recommendedAction,
  };
}

/**
 * 纯函数：跨重叠作用域（`org` / `project` / `employee` / `user`）汇总最严决策（fail-closed）。
 *
 * 严格优先序：`block > require_approval > downgrade_model > warn_only > allow`。
 * 当最终决策为 `downgrade_model` 时，按峰值使用率降序 → 作用域细粒度降序 → `budgetId` 字典序
 * 确定性地挑选 `downgradeTargetModel`。
 */
export function resolveStrictestBudgetDecision(
  evaluations: readonly StrictestDecisionCandidate[],
): StrictestBudgetDecisionResult {
  if (!Array.isArray(evaluations) || evaluations.length === 0) {
    return {
      decision: "allow",
      downgradeTargetModel: null,
    };
  }

  const isKnownDecision = (val: unknown): val is QuotaBudgetDecision =>
    typeof val === "string" && val in QUOTA_DECISION_PRECEDENCE;

  let winningDecision: QuotaBudgetDecision = "allow";
  let winningRank = QUOTA_DECISION_PRECEDENCE.allow;

  for (const item of evaluations) {
    const action = item?.recommendedAction;
    const rank = isKnownDecision(action)
      ? QUOTA_DECISION_PRECEDENCE[action]
      : QUOTA_DECISION_PRECEDENCE.block;
    if (rank > winningRank) {
      winningRank = rank;
      winningDecision = isKnownDecision(action) ? action : "block";
    }
  }

  if (winningDecision !== "downgrade_model") {
    return {
      decision: winningDecision,
      downgradeTargetModel: null,
    };
  }

  const resolveScopeSpecificity = (
    scope: QuotaBudgetScopeType | undefined,
  ): number => {
    switch (scope) {
      case "user":
        return QUOTA_SCOPE_SPECIFICITY.user;
      case "employee":
        return QUOTA_SCOPE_SPECIFICITY.employee;
      case "project":
        return QUOTA_SCOPE_SPECIFICITY.project;
      case "org":
        return QUOTA_SCOPE_SPECIFICITY.org;
      default:
        return 0;
    }
  };

  const downgradeCandidates = evaluations
    .filter(
      (item) =>
        item.recommendedAction === "downgrade_model" &&
        typeof item.downgradeTargetModel === "string" &&
        item.downgradeTargetModel.trim().length > 0,
    )
    .sort((a, b) => {
      const utilA = Math.max(a.utilizationPct ?? 0, a.tokenUtilizationPct ?? 0);
      const utilB = Math.max(b.utilizationPct ?? 0, b.tokenUtilizationPct ?? 0);
      if (utilB !== utilA) return utilB - utilA;

      const specA = resolveScopeSpecificity(a.scopeType);
      const specB = resolveScopeSpecificity(b.scopeType);
      if (specB !== specA) return specB - specA;

      return (a.budgetId ?? "").localeCompare(b.budgetId ?? "");
    });

  return {
    decision: "downgrade_model",
    downgradeTargetModel:
      downgradeCandidates[0]?.downgradeTargetModel?.trim() ?? null,
  };
}

/**
 * 归一化作用域标识：
 *  - `org` → 恒为 `null`；
 *  - `user` → 剥离可选 `user:` 前缀并 trim（保持数字/用户名统一对齐）；
 *  - `project` / `employee` → trim 并转小写（UUID 大小写无关对齐）。
 */
export function normalizeScopeKey(
  scopeType: QuotaBudgetScopeType,
  rawScopeId: string | number | null | undefined,
): string | null {
  if (scopeType === "org") return null;
  if (rawScopeId === null || rawScopeId === undefined) return null;
  const trimmed = String(rawScopeId).trim();
  if (!trimmed) return null;
  if (scopeType === "user") {
    const stripped = trimmed.replace(/^user:/i, "").trim();
    return stripped.length > 0 ? stripped : null;
  }
  return trimmed.toLowerCase();
}

/** 判断一条已启用预算是否命中指定调用上下文。 */
export function budgetMatchesContext(
  budget: Pick<QuotaGuardrailBudget, "scopeType" | "scopeId" | "enabled">,
  ctx: QuotaEvaluationScopeContext,
): boolean {
  if (!budget.enabled) return false;
  switch (budget.scopeType) {
    case "org":
      return true;
    case "project": {
      const target = normalizeScopeKey("project", budget.scopeId);
      const actual = normalizeScopeKey("project", ctx.projectId);
      return target !== null && actual !== null && target === actual;
    }
    case "employee": {
      const target = normalizeScopeKey("employee", budget.scopeId);
      const actual = normalizeScopeKey("employee", ctx.employeeId);
      return target !== null && actual !== null && target === actual;
    }
    case "user": {
      const target = normalizeScopeKey("user", budget.scopeId);
      const actual = normalizeScopeKey("user", ctx.userId);
      return target !== null && actual !== null && target === actual;
    }
    default:
      return false;
  }
}
