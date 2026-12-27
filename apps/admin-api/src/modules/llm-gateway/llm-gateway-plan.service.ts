// ALLOW: Wave 44–58 功能与测试集中本文件（simulateDryRun@L95 函数体 315 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable } from "@nestjs/common";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import type { ResolvedAlias } from "./llm-gateway-alias";
import { LlmGatewayBudgetService } from "./llm-gateway-budget.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "./llm-gateway-routing-variants.service";
import { LlmGatewayError } from "./llm-gateway.errors";
import type { LlmGatewayKeyPolicy } from "./entities/llm-gateway-key-policy.entity";
import {
  assessCandidateCapability,
  computeRequiredContextTokens,
  DEFAULT_ROUTING_STRATEGY,
  formatCanonicalTarget,
  lookupCapabilityEntry,
  type LlmGatewayRoutingStrategy,
  type StrategyCandidateEvaluation,
  type StrategyRequestProfile,
} from "./llm-gateway-strategy.util";

/** Dry-Run 模拟准入链的五个标准阶段（严格按真实准入顺序排列）。 */
export const DRY_RUN_STAGES = [
  "alias_resolve",
  "strategy_variant_pick",
  "capability_filter",
  "allowlist_check",
  "pricing_and_budget_preflight",
] as const;

export type DryRunStage = (typeof DRY_RUN_STAGES)[number];

/** 单步模拟结论状态。 */
export const DRY_RUN_STEP_OUTCOMES = [
  "ok",
  "skipped",
  "denied",
  "warning",
] as const;

export type DryRunStepOutcome = (typeof DRY_RUN_STEP_OUTCOMES)[number];

/** Dry-Run 模拟入参。 */
export interface DryRunSimulateInput {
  apiKeyId?: number;
  model: string;
  estimatedPromptTokens?: number;
  maxTokens?: number;
  hasVision?: boolean;
  hasTools?: boolean;
  stickyKey?: string;
}

/** 单个模拟步骤的结构化记录。 */
export interface DryRunStep {
  stage: DryRunStage;
  outcome: DryRunStepOutcome;
  detail: string;
}

/** Dry-Run 模拟结构化决策轨迹。 */
export interface DryRunSimulateResult {
  allowed: boolean;
  denialReason?: string;
  selectedModel: string | null;
  selectedAlias: string | null;
  strategyUsed: LlmGatewayRoutingStrategy;
  estimatedCostMicroUsd: number;
  pricingMissing: boolean;
  candidatesEvaluated: StrategyCandidateEvaluation[];
  steps: DryRunStep[];
}

/**
 * W46-2（E2）：LLM 网关零消耗、零副作用路由与准入规划服务。
 *
 * 按真实网关准入链顺序逐步模拟：
 * `alias_resolve` → `strategy_variant_pick` → `capability_filter` → `allowlist_check` → `pricing_and_budget_preflight`。
 *
 * 严格不变式：
 * - 绝不发上游推理请求（不注入 `AiService` / `AiEmbeddingsCollaborator`）；
 * - 绝不写 `llm_gateway_call_logs`、绝不扣限流/并发桶、绝不写粘性绑定、绝不写审计日志。
 */
@Injectable()
export class LlmGatewayPlanService {
  constructor(
    private readonly aliases: LlmGatewayAliasService,
    private readonly routingVariants: LlmGatewayRoutingVariantsService,
    private readonly routing: LlmGatewayRoutingService,
    private readonly policies: LlmGatewayPolicyService,
    private readonly budget: LlmGatewayBudgetService,
  ) {}

  async simulateDryRun(
    input: DryRunSimulateInput,
  ): Promise<DryRunSimulateResult> {
    const steps: DryRunStep[] = [];
    const requested = (input.model ?? "").trim();

    if (!requested) {
      const denialReason = "LLM_GATEWAY_REQUEST_INVALID: model 不能为空";
      steps.push({
        stage: "alias_resolve",
        outcome: "denied",
        detail: "请求 model 不能为空",
      });
      this.appendSkippedStages(steps, [
        "strategy_variant_pick",
        "capability_filter",
        "allowlist_check",
        "pricing_and_budget_preflight",
      ]);
      return {
        allowed: false,
        denialReason,
        selectedModel: null,
        selectedAlias: null,
        strategyUsed: DEFAULT_ROUTING_STRATEGY,
        estimatedCostMicroUsd: 0,
        pricingMissing: false,
        candidatesEvaluated: [],
        steps,
      };
    }

    // ── Stage 1: alias_resolve ─────────────────────────────────────────
    let base: ResolvedAlias;
    try {
      base = await this.aliases.resolve(requested);
    } catch (err) {
      const detail =
        err instanceof LlmGatewayError
          ? `${err.errorCode}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      steps.push({
        stage: "alias_resolve",
        outcome: "denied",
        detail,
      });
      this.appendSkippedStages(steps, [
        "strategy_variant_pick",
        "capability_filter",
        "allowlist_check",
        "pricing_and_budget_preflight",
      ]);
      return {
        allowed: false,
        denialReason: detail,
        selectedModel: null,
        selectedAlias: null,
        strategyUsed: DEFAULT_ROUTING_STRATEGY,
        estimatedCostMicroUsd: 0,
        pricingMissing: false,
        candidatesEvaluated: [],
        steps,
      };
    }

    const baseTarget = formatCanonicalTarget(base.providerId, base.model);
    const selectedAlias = base.aliasKey;
    steps.push({
      stage: "alias_resolve",
      outcome: "ok",
      detail: selectedAlias
        ? `别名 "${selectedAlias}" 解析基线目标 "${baseTarget}"`
        : `显式模型 "${baseTarget}"（未命中别名）`,
    });

    // ── Stage 2: strategy_variant_pick ─────────────────────────────────
    const profile: StrategyRequestProfile = {
      estimatedPromptTokens: input.estimatedPromptTokens,
      maxTokens: input.maxTokens,
      hasVision: input.hasVision === true,
      hasTools: input.hasTools === true,
    };
    const stickyKey =
      typeof input.stickyKey === "string" && input.stickyKey.trim()
        ? input.stickyKey.trim()
        : null;

    const evaluation = await this.routingVariants.evaluateAliasVariants(
      base,
      input.apiKeyId ?? 0,
      stickyKey,
      profile,
    );
    const strategyUsed = evaluation.strategy;
    const candidatesEvaluated: StrategyCandidateEvaluation[] = [
      ...evaluation.candidatesEvaluated,
    ];

    const effective = evaluation.selected
      ? {
          providerId: evaluation.selected.providerId,
          model: evaluation.selected.model,
        }
      : {
          providerId: base.providerId,
          model: base.model,
        };
    const selectedModel = formatCanonicalTarget(
      effective.providerId,
      effective.model,
    );

    if (evaluation.selected) {
      steps.push({
        stage: "strategy_variant_pick",
        outcome: "ok",
        detail: evaluation.summary,
      });
    } else if (evaluation.hasVariants) {
      steps.push({
        stage: "strategy_variant_pick",
        outcome: "warning",
        detail: evaluation.summary,
      });
    } else {
      steps.push({
        stage: "strategy_variant_pick",
        outcome: "skipped",
        detail: evaluation.summary,
      });
    }

    // ── Stage 3: capability_filter ─────────────────────────────────────
    const caps = await this.routing.readCapabilities().catch(() => ({}));
    const capMeta = lookupCapabilityEntry(
      effective.providerId,
      effective.model,
      caps,
    );
    const capAssessment = assessCandidateCapability(capMeta, profile);

    if (candidatesEvaluated.length === 0) {
      candidatesEvaluated.push({
        target: selectedModel,
        kept: capAssessment.eligible,
        reason: capAssessment.eligible
          ? capMeta
            ? "capability-ok"
            : "capability-unregistered (conservative-allow)"
          : (capAssessment.reason ?? "capability-denied"),
      });
    }

    if (!capAssessment.eligible) {
      const denialReason = `LLM_GATEWAY_CAPABILITY_DENIED: ${capAssessment.reason ?? "capability-denied"}`;
      steps.push({
        stage: "capability_filter",
        outcome: "denied",
        detail: `目标 "${selectedModel}" 未通过能力筛选：${capAssessment.reason}`,
      });
      this.appendSkippedStages(steps, [
        "allowlist_check",
        "pricing_and_budget_preflight",
      ]);
      return {
        allowed: false,
        denialReason,
        selectedModel,
        selectedAlias,
        strategyUsed,
        estimatedCostMicroUsd: 0,
        pricingMissing: false,
        candidatesEvaluated,
        steps,
      };
    }

    const requiredTokens = computeRequiredContextTokens(
      profile.estimatedPromptTokens,
      profile.maxTokens,
    );
    const toolsNote = profile.hasTools ? "；tools 透传保守放行" : "";
    steps.push({
      stage: "capability_filter",
      outcome: "ok",
      detail: capMeta
        ? `目标 "${selectedModel}" 通过能力筛选（window=${capMeta.contextWindow ?? "unlimited"}, required=${requiredTokens}, vision=${capMeta.visionSupported}${toolsNote}）`
        : `目标 "${selectedModel}" 未登记能力元数据，按保守放行处理（required=${requiredTokens}${toolsNote}）`,
    });

    // ── Stage 4: allowlist_check ───────────────────────────────────────
    let policy: LlmGatewayKeyPolicy | null = null;
    if (input.apiKeyId == null) {
      steps.push({
        stage: "allowlist_check",
        outcome: "skipped",
        detail: "未指定 apiKeyId，跳过 Key 策略与模型白名单校验",
      });
    } else {
      policy = await this.policies.getPolicy(input.apiKeyId);
      if (policy && !policy.enabled) {
        const denialReason = `LLM_GATEWAY_POLICY_DISABLED: API Key #${input.apiKeyId} 的网关策略已停用`;
        steps.push({
          stage: "allowlist_check",
          outcome: "denied",
          detail: denialReason,
        });
        this.appendSkippedStages(steps, ["pricing_and_budget_preflight"]);
        return {
          allowed: false,
          denialReason,
          selectedModel,
          selectedAlias,
          strategyUsed,
          estimatedCostMicroUsd: 0,
          pricingMissing: false,
          candidatesEvaluated,
          steps,
        };
      }

      const allowedModels = policy?.allowedModels;
      if (
        allowedModels &&
        allowedModels.length > 0 &&
        !allowedModels.includes(effective.model) &&
        !allowedModels.includes(selectedModel)
      ) {
        const denialReason = `LLM_GATEWAY_MODEL_DENIED: 模型 "${effective.model}" 不在 API Key #${input.apiKeyId} 白名单内`;
        steps.push({
          stage: "allowlist_check",
          outcome: "denied",
          detail: denialReason,
        });
        this.appendSkippedStages(steps, ["pricing_and_budget_preflight"]);
        return {
          allowed: false,
          denialReason,
          selectedModel,
          selectedAlias,
          strategyUsed,
          estimatedCostMicroUsd: 0,
          pricingMissing: false,
          candidatesEvaluated,
          steps,
        };
      }

      steps.push({
        stage: "allowlist_check",
        outcome: "ok",
        detail:
          allowedModels && allowedModels.length > 0
            ? `模型 "${effective.model}" 命中 API Key #${input.apiKeyId} 白名单`
            : `API Key #${input.apiKeyId} 未限制模型白名单，放行`,
      });
    }

    // ── Stage 5: pricing_and_budget_preflight ──────────────────────────
    const preflight = await this.budget.previewBudgetPreflight(
      input.apiKeyId ?? null,
      input.apiKeyId != null ? policy : undefined,
      {
        model: selectedModel,
        estimatedPromptTokens: input.estimatedPromptTokens,
        maxTokens: input.maxTokens,
      },
    );

    const capInfo =
      preflight.capMicroUsd != null && preflight.period != null
        ? `（周期=${preflight.period}，已花费=${preflight.spendMicroUsd ?? 0}，预估=${preflight.estimatedCostMicroUsd}，上限=${preflight.capMicroUsd} microUsd）`
        : input.apiKeyId != null
          ? "（该 Key 未配置花费预算上限）"
          : "（未指定 apiKeyId，仅计价估算）";

    if (!preflight.allowed) {
      const denialReason = `LLM_BUDGET_EXCEEDED: ${preflight.reason} ${capInfo}`;
      steps.push({
        stage: "pricing_and_budget_preflight",
        outcome: "denied",
        detail: denialReason,
      });
      return {
        allowed: false,
        denialReason,
        selectedModel,
        selectedAlias,
        strategyUsed,
        estimatedCostMicroUsd: preflight.estimatedCostMicroUsd,
        pricingMissing: preflight.pricingMissing,
        candidatesEvaluated,
        steps,
      };
    }

    steps.push({
      stage: "pricing_and_budget_preflight",
      outcome: preflight.pricingMissing ? "warning" : "ok",
      detail: preflight.pricingMissing
        ? `模型 "${selectedModel}" 缺失单价配置，预估成本按 0 microUsd 计${capInfo}`
        : `预估本次上界成本 ${preflight.estimatedCostMicroUsd} microUsd${capInfo}`,
    });

    return {
      allowed: true,
      selectedModel,
      selectedAlias,
      strategyUsed,
      estimatedCostMicroUsd: preflight.estimatedCostMicroUsd,
      pricingMissing: preflight.pricingMissing,
      candidatesEvaluated,
      steps,
    };
  }

  private appendSkippedStages(
    steps: DryRunStep[],
    stages: readonly DryRunStage[],
  ): void {
    for (const stage of stages) {
      steps.push({
        stage,
        outcome: "skipped",
        detail: "前置阶段已拒绝，跳过",
      });
    }
  }
}
