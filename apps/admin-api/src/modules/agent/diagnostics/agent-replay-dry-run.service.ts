import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  AiService,
  type MultimodalRequest,
  type MultimodalResponse,
  type ToolCall,
} from "../../ai/ai.service";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import type { AgentStep } from "../entities/agent-step.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { sanitizeString } from "../tools/agent-sanitize.util";
import {
  computeCacheHitRate,
  computeOutputTps,
  computeTextDiffSummary,
  estimateCostMicroUsdFromBook,
  extractStepToolCallNames,
  loadDiagnosticsPriceBook,
  reconstructDryRunMessages,
  roundTo,
  sanitizePreview,
  toNonNegativeInt,
  toNullableNonNegativeInt,
} from "./agent-diagnostics.metrics.util";
import type {
  ReplayAppliedOverridesDto,
  ReplayCandidateReplyDto,
  ReplayComparisonDto,
  ReplayDryRunDto,
  ReplayDryRunResponseDto,
  ReplayObservedToolCallDto,
  ReplayOriginalReplyDto,
  ReplaySideEffectsGuardDto,
} from "./dto/agent-diagnostics.dto";

const OBSERVED_TOOL_ARGS_MAX_CHARS = 320;
const ERROR_MESSAGE_MAX_CHARS = 320;

const ZERO_SIDE_EFFECTS_GUARD: ReplaySideEffectsGuardDto = Object.freeze({
  databaseMutations: 0,
  toolExecutions: 0,
  toolsDisabled: true,
  ledgerSessionPolluted: false,
});

interface StepLedgerMetrics {
  ttftMs: number | null;
  generationDurationMs: number | null;
  cachedTokens: number;
}

/** 扩展请求形态：在兼容现有 `MultimodalRequest` 的前提下透传可选温度参数。 */
type DryRunMultimodalRequest = MultimodalRequest & {
  temperature?: number;
};

function isEmptyModelResponse(res: MultimodalResponse): boolean {
  const hasContent = Boolean(res.content && res.content.length > 0);
  const hasTools = Boolean(res.toolCalls && res.toolCalls.length > 0);
  const hasModel = Boolean(res.model && res.model.trim().length > 0);
  const tokensIn = toNonNegativeInt(res.usage?.tokensIn);
  const tokensOut = toNonNegativeInt(res.usage?.tokensOut);
  return (
    !hasContent && !hasTools && !hasModel && tokensIn === 0 && tokensOut === 0
  );
}

function projectObservedToolCalls(
  toolCalls: readonly ToolCall[] | undefined,
): ReplayObservedToolCallDto[] {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return [];
  return toolCalls.map((call, idx) => ({
    id: call?.id || `observed_${idx + 1}`,
    name: call?.function?.name || "unknown_tool",
    argumentsPreview: sanitizePreview(
      call?.function?.arguments ?? "",
      OBSERVED_TOOL_ARGS_MAX_CHARS,
    ),
  }));
}

function isConfigUnavailableError(err: unknown): boolean {
  const e = err as {
    code?: unknown;
    errorCode?: unknown;
    status?: unknown;
  } | null;
  const code = String(e?.errorCode ?? e?.code ?? "");
  if (
    code === "AI_PROVIDER_INVALID" ||
    code === "AI_PROVIDER_DISABLED" ||
    code === "AI_NOT_CONFIGURED"
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /AI_PROVIDER_INVALID|disabled|未配置|未知 provider|被禁用/i.test(msg);
}

/**
 * W47-6（E7）：无副作用 What-If 回放对比服务。
 *
 * 硬性隔离不变量：
 *  1. 严格校验会话写面归属并落 `agent-session:write` 断言证据（非属主同形 404）；
 *  2. 只读重建截至 `upToStepSeq` 的脱敏消息数组，绝不修改 `agent_steps` 等任何会话表；
 *  3. 隔离单轮预测调用强制 `tools: []`、`toolChoice: "none"` 且 `sessionId: null`（既绝不执行
 *     任何工具，也绝不污染原会话的 `ai_usage_ledger` 台账）；
 *  4. 当前环境未注入 `AiService` 或未配置可用模型路由时，优雅返回脱敏上下文预览、原始历史快照
 *     及结构化不可用说明，永不产生外部副作用。
 */
@Injectable()
export class AgentReplayDryRunService {
  private readonly logger = new Logger(AgentReplayDryRunService.name);

  constructor(
    private readonly sessions: AgentSessionService,
    @Optional() private readonly aiService?: AiService,
    @Optional() @InjectDataSource() private readonly dataSource?: DataSource,
  ) {}

  async replayDryRun(
    sessionId: string,
    dto: ReplayDryRunDto,
    viewer: AuthUser | null | undefined,
  ): Promise<ReplayDryRunResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session, { mode: "write" });
    recordOwnershipAssertion("agent-session", "write");

    const upToStepSeq = dto?.upToStepSeq;
    if (
      typeof upToStepSeq !== "number" ||
      !Number.isSafeInteger(upToStepSeq) ||
      upToStepSeq < 1
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "upToStepSeq 必须是 >= 1 的正整数",
      });
    }

    const overrideProviderRef = (dto.overrideProviderRef ?? "").trim() || null;
    if (overrideProviderRef && /[/#]/.test(overrideProviderRef)) {
      if (!parseProviderModelVariant(overrideProviderRef)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "overrideProviderRef 格式非法，应为 providerId、providerId/model 或 providerId/model#variant",
        });
      }
    }

    const overrideTemperature =
      dto.overrideTemperature !== undefined ? dto.overrideTemperature : null;
    if (
      overrideTemperature !== null &&
      (typeof overrideTemperature !== "number" ||
        !Number.isFinite(overrideTemperature) ||
        overrideTemperature < 0 ||
        overrideTemperature > 2)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "overrideTemperature 必须位于 [0, 2] 区间内",
      });
    }

    const overrideSystemPrompt = (dto.overrideSystemPrompt ?? "").trim();
    const maxTokens = dto.maxTokens !== undefined ? dto.maxTokens : null;

    const [steps, toolCalls] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.sessions.listToolCalls(sessionId),
    ]);

    if (steps.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "该会话尚无历史步骤，无法执行 What-If 回放",
      });
    }
    const hasTarget = steps.some((s) => s.seq === upToStepSeq);
    if (!hasTarget) {
      const seqs = steps.map((s) => s.seq);
      const minSeq = seqs[0];
      const maxSeq = seqs[seqs.length - 1];
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `步骤序号 upToStepSeq=${upToStepSeq} 不存在（可用范围：${minSeq}..${maxSeq}）`,
      });
    }

    const reconstructed = reconstructDryRunMessages(
      session,
      steps,
      toolCalls,
      upToStepSeq,
      overrideSystemPrompt || undefined,
    );

    const original = reconstructed.originalAssistantStep
      ? await this.buildOriginalReplySnapshot(
          sessionId,
          reconstructed.originalAssistantStep,
        )
      : null;

    const warnings: string[] = [];
    if (!original) {
      warnings.push(
        `步骤 seq=${upToStepSeq} 之后暂无对应的历史 assistant 回复，本次仅返回隔离预测结果与上下文预览，不含对比差值。`,
      );
    }
    if (overrideTemperature !== null) {
      warnings.push(
        `已请求 overrideTemperature=${overrideTemperature}；若底层路由层尚未开启请求级温度透传，上游将沿用路由默认温度配置。`,
      );
    }

    const appliedOverrides: ReplayAppliedOverridesDto = {
      providerRef: overrideProviderRef,
      temperature: overrideTemperature,
      systemPromptOverridden: Boolean(overrideSystemPrompt),
      maxTokens,
    };

    const baseResponse = {
      sessionId: session.id,
      upToStepSeq,
      warnings,
      appliedOverrides,
      sideEffects: { ...ZERO_SIDE_EFFECTS_GUARD },
      promptPreview: reconstructed.preview,
      original,
    };

    if (!this.aiService) {
      return {
        ...baseResponse,
        executed: false,
        status: "unavailable",
        unavailableReason:
          "当前运行环境未装配 AiService 上游模型服务；已返回脱敏上下文预览与历史快照，未产生任何外部调用或副作用。",
        candidate: null,
        comparison: null,
      };
    }

    let activeRouteFallback: { provider: string; model: string } | null = null;
    if (
      !overrideProviderRef &&
      typeof this.aiService.getActiveRoute === "function"
    ) {
      try {
        activeRouteFallback = await this.aiService.getActiveRoute("agent");
        if (
          !activeRouteFallback.provider ||
          activeRouteFallback.provider === "disabled" ||
          !activeRouteFallback.model
        ) {
          return {
            ...baseResponse,
            executed: false,
            status: "unavailable",
            unavailableReason:
              "当前环境尚未配置可用的 Agent 上游模型路由（ai.provider 为 disabled 或缺少模型配置）；已返回脱敏上下文预览与历史快照，未产生任何外部副作用。",
            candidate: null,
            comparison: null,
          };
        }
      } catch (err: unknown) {
        this.logger.warn(
          `replayDryRun getActiveRoute precheck failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const request: DryRunMultimodalRequest = {
      messages: reconstructed.messages,
      tools: [],
      toolChoice: "none",
      purpose: "agent",
      ...(overrideProviderRef ? { provider: overrideProviderRef } : {}),
      ...(maxTokens !== null ? { maxTokens } : {}),
      ...(overrideTemperature !== null
        ? { temperature: overrideTemperature }
        : {}),
      // 关键隔离：绝不传入原 sessionId，防止向原会话的 ai_usage_ledger 污染写行
      sessionId: null,
    };

    const startedAt = Date.now();
    let firstTokenAt: number | null = null;
    const markFirstToken = () => {
      if (firstTokenAt === null) firstTokenAt = Date.now();
    };

    let response: MultimodalResponse;
    try {
      if (typeof this.aiService.chatMultimodalStream === "function") {
        response = await this.aiService.chatMultimodalStream(request, {
          onDelta: (text) => {
            if (text) markFirstToken();
          },
          onReasoningDelta: (text) => {
            if (text) markFirstToken();
          },
          onToolCallDelta: () => {
            markFirstToken();
          },
        });
      } else {
        response = await this.aiService.chatMultimodal(request);
      }
    } catch (err: unknown) {
      const safeErr = sanitizePreview(
        err instanceof Error ? err.message : String(err),
        ERROR_MESSAGE_MAX_CHARS,
      );
      const unavailable = isConfigUnavailableError(err);
      this.logger.warn(
        `replayDryRun(${session.id}, step=${upToStepSeq}) ${
          unavailable ? "unavailable" : "failed"
        }: ${safeErr}`,
      );
      return {
        ...baseResponse,
        executed: false,
        status: unavailable ? "unavailable" : "failed",
        unavailableReason: unavailable
          ? `上游模型不可用：${safeErr}`
          : `隔离预测调用失败：${safeErr}`,
        candidate: null,
        comparison: null,
      };
    }

    const finishedAt = Date.now();
    const durationMs = Math.max(0, finishedAt - startedAt);
    const ttftMs =
      firstTokenAt !== null ? Math.max(0, firstTokenAt - startedAt) : null;
    const generationDurationMs =
      firstTokenAt !== null ? Math.max(0, finishedAt - firstTokenAt) : null;

    if (isEmptyModelResponse(response)) {
      const targetDesc = overrideProviderRef
        ? `指定模型引用「${overrideProviderRef}」`
        : "当前默认 Agent 模型路由";
      return {
        ...baseResponse,
        executed: false,
        status: "unavailable",
        unavailableReason: `${targetDesc}不可用（未配置 API Key、Provider 已禁用或不支持 OpenAI 兼容对话面）；已返回脱敏上下文预览与历史快照，未产生任何副作用。`,
        candidate: null,
        comparison: null,
      };
    }

    const tokensIn = toNonNegativeInt(response.usage?.tokensIn);
    const tokensOut = toNonNegativeInt(response.usage?.tokensOut);
    const cachedTokens = toNonNegativeInt(response.usage?.cachedTokens);
    const resolvedProvider =
      response.provider ?? activeRouteFallback?.provider ?? null;
    const resolvedModel =
      response.model || activeRouteFallback?.model || "unknown";

    const priceBook = await loadDiagnosticsPriceBook(
      this.dataSource,
      this.logger,
    );
    const estimatedCostMicroUsd = estimateCostMicroUsdFromBook(
      priceBook,
      resolvedProvider,
      resolvedModel,
      tokensIn,
      tokensOut,
      new Date(),
    );

    const safeCandidateContent = sanitizeString(response.content ?? "");
    const observedToolCalls = projectObservedToolCalls(response.toolCalls);

    const candidate: ReplayCandidateReplyDto = {
      provider: resolvedProvider,
      model: resolvedModel,
      content: safeCandidateContent,
      observedToolCalls,
      durationMs,
      ttftMs,
      generationDurationMs,
      outputTps: computeOutputTps(tokensOut, generationDurationMs),
      cacheHitRate: computeCacheHitRate(cachedTokens, tokensIn),
      tokensIn,
      tokensOut,
      cachedTokens,
      estimatedCostMicroUsd,
    };

    const comparison = original
      ? this.buildComparison(original, candidate)
      : null;

    return {
      ...baseResponse,
      executed: true,
      status: "completed",
      unavailableReason: null,
      candidate,
      comparison,
    };
  }

  private async buildOriginalReplySnapshot(
    sessionId: string,
    step: AgentStep,
  ): Promise<ReplayOriginalReplyDto> {
    const ledgerMetrics = await this.lookupOriginalStepLedgerMetrics(
      sessionId,
      step.seq,
    );
    const tokensIn = toNonNegativeInt(step.tokensIn);
    const tokensOut = toNonNegativeInt(step.tokensOut);
    const generationDurationMs = ledgerMetrics?.generationDurationMs ?? null;

    return {
      stepSeq: step.seq,
      provider: step.provider ?? null,
      model: step.model ?? null,
      content: sanitizeString(step.content ?? ""),
      toolCallCount: Array.isArray(step.toolCallsJson)
        ? step.toolCallsJson.length
        : 0,
      toolCallNames: extractStepToolCallNames(step),
      latencyMs: toNonNegativeInt(step.latencyMs),
      ttftMs: ledgerMetrics?.ttftMs ?? null,
      generationDurationMs,
      outputTps: computeOutputTps(tokensOut, generationDurationMs),
      tokensIn,
      tokensOut,
      cachedTokens: ledgerMetrics?.cachedTokens ?? 0,
      costMicroUsd: toNullableNonNegativeInt(step.costMicroUsd),
      createdAt:
        step.createdAt instanceof Date
          ? step.createdAt.toISOString()
          : new Date(step.createdAt).toISOString(),
    };
  }

  private async lookupOriginalStepLedgerMetrics(
    sessionId: string,
    stepSeq: number,
  ): Promise<StepLedgerMetrics | null> {
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return null;
    }
    try {
      const rows = (await this.dataSource.query(
        `SELECT "ttftMs", "generationDurationMs", "cachedTokens"
         FROM "ai_usage_ledger"
         WHERE "sessionId" = $1 AND "stepSeq" = $2 AND "status" = 'succeeded'
         ORDER BY "createdAt" DESC
         LIMIT 1`,
        [sessionId, stepSeq],
      )) as
        | Array<{
            ttftMs?: unknown;
            generationDurationMs?: unknown;
            cachedTokens?: unknown;
          }>
        | undefined;
      const row = rows?.[0];
      if (!row) return null;
      return {
        ttftMs: toNullableNonNegativeInt(row.ttftMs),
        generationDurationMs: toNullableNonNegativeInt(
          row.generationDurationMs,
        ),
        cachedTokens: toNonNegativeInt(row.cachedTokens),
      };
    } catch {
      // 存量库未迁移新列或单测无 DB 时静默降级，绝不阻断回放对比
      return null;
    }
  }

  private buildComparison(
    original: ReplayOriginalReplyDto,
    candidate: ReplayCandidateReplyDto,
  ): ReplayComparisonDto {
    const latencyDeltaMs = candidate.durationMs - original.latencyMs;
    const latencyDeltaPct =
      original.latencyMs > 0
        ? roundTo((latencyDeltaMs / original.latencyMs) * 100, 2)
        : null;
    const costDeltaMicroUsd =
      candidate.estimatedCostMicroUsd !== null && original.costMicroUsd !== null
        ? candidate.estimatedCostMicroUsd - original.costMicroUsd
        : null;

    return {
      latencyDeltaMs,
      latencyDeltaPct,
      tokensInDelta: candidate.tokensIn - original.tokensIn,
      tokensOutDelta: candidate.tokensOut - original.tokensOut,
      costDeltaMicroUsd,
      textDiff: computeTextDiffSummary(original.content, candidate.content),
    };
  }
}
