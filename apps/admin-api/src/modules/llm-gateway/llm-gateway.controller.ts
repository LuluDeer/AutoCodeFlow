import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { AiService, type MultimodalRequest } from "../ai/ai.service";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import {
  LLM_GATEWAY_PRICING_MISSING_HEADER,
  LlmGatewayBudgetService,
} from "./llm-gateway-budget.service";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "./llm-gateway-routing-variants.service";
import type { LlmGatewayRoutingReason } from "./llm-gateway-routing-variants";
import { LlmGatewayKeyGuard } from "./llm-gateway-key.guard";
import type { LlmGatewayPrincipal } from "./llm-gateway-key.guard";
import { LlmGatewayExceptionFilter } from "./llm-gateway.exception-filter";
import { LlmGatewayError } from "./llm-gateway.errors";
import {
  ChatCompletionRequestDto,
  ChatCompletionResponseDto,
  ModelsListResponseDto,
} from "./dto/llm-gateway.dto";
import {
  buildCompletionChunk,
  buildCompletionResponse,
  buildModelEntry,
  completionId,
  mapOpenAiMessages,
  nowEpoch,
} from "./llm-gateway.openai";

/**
 * W5-1：OpenAI 兼容网关面。
 *
 * 对外路径：`/api/v1/chat/completions`、`/api/v1/models`（全局前缀 `/api`）。
 * 鉴权：`Authorization: Bearer <acf_...>`，由 `LlmGatewayKeyGuard` 校验；
 * 全局 JWT 闸已用 `@Public()` 跳过。模型白名单 / 并发与速率闸 / 能力筛选 /
 * 会话粘性 / 台账在本层落。
 */
@ApiTags("LLM 网关")
@ApiBearerAuth()
@Controller("v1")
@Public()
@UseGuards(LlmGatewayKeyGuard)
@UseFilters(LlmGatewayExceptionFilter)
export class LlmGatewayController {
  private readonly logger = new Logger(LlmGatewayController.name);

  constructor(
    private readonly ai: AiService,
    private readonly aliases: LlmGatewayAliasService,
    private readonly policies: LlmGatewayPolicyService,
    private readonly routing: LlmGatewayRoutingService,
    private readonly routingVariants: LlmGatewayRoutingVariantsService,
    private readonly budget: LlmGatewayBudgetService,
  ) {}

  @Post("chat/completions")
  @WriteGuard("llm-gateway", {
    scope: "token",
    reason:
      "OpenAI 兼容机器面：@Public() 跳过全局 JWT，由 LlmGatewayKeyGuard 校验 acf_ API Key 并执行网关白名单、并发 / 速率策略与能力筛选",
  })
  @ApiOperation({ summary: "OpenAI 兼容聊天补全（非流式 / SSE 流式）" })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: 200, type: ChatCompletionResponseDto })
  async chatCompletions(
    @Req()
    req: {
      headers: Record<string, unknown>;
      gatewayPrincipal: LlmGatewayPrincipal;
    },
    @Res() res: Response,
    @Body() body: ChatCompletionRequestDto,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const started = Date.now();
    const modelRequested = (body.model ?? "").trim();
    let routingFields: RoutingLogFields = {
      routingVariant: null,
      routingReason: null,
    };

    try {
      const policy = await this.policies.getPolicy(principal.apiKeyId);

      const messages = mapOpenAiMessages(body.messages);

      // 粘性键：会话头 → 请求 user 字段 → Key 主体（前缀隔离命名空间）。
      const stickyKey = stickyKeyOf(req, body, principal);
      const sticky = await this.routing.resolveSticky(
        stickyKey,
        principal.apiKeyId,
      );

      // W17-4：别名解析时按稳定哈希键落权重桶选变体；全禁用 / 桶落空回落原 alias 解析。
      const aliasResolved = await this.routingVariants.resolveRequest(
        modelRequested,
        principal.apiKeyId,
        stickyKey,
      );
      routingFields = {
        routingVariant: aliasResolved.routingVariant,
        routingReason: aliasResolved.routingReason,
      };
      // 能力筛选；命中有效粘性绑定时复用既有目标。
      const effective = {
        providerId: aliasResolved.providerId,
        model: aliasResolved.model,
      };

      if (sticky) {
        const kept = await this.routing.assessTarget(
          sticky.providerId,
          sticky.model,
          messages,
        );
        if (kept.eligible) {
          effective.providerId = sticky.providerId;
          effective.model = sticky.model;
        } else {
          const reselection = await this.routing.assessTarget(
            effective.providerId,
            effective.model,
            messages,
          );
          if (!reselection.eligible) {
            await this.denyCapability(
              principal,
              modelRequested,
              effective.model,
              started,
              reselection.reason,
              routingFields,
            );
            return;
          }
          await this.routing.saveBinding(
            stickyKey,
            principal.apiKeyId,
            effective,
            null,
          );
        }
      } else {
        const assessment = await this.routing.assessTarget(
          effective.providerId,
          effective.model,
          messages,
        );
        if (!assessment.eligible) {
          await this.denyCapability(
            principal,
            modelRequested,
            effective.model,
            started,
            assessment.reason,
            routingFields,
          );
          return;
        }
        await this.routing.saveBinding(
          stickyKey,
          principal.apiKeyId,
          effective,
          null,
        );
      }

      const allowed = policy?.allowedModels;
      if (allowed && allowed.length > 0 && !allowed.includes(effective.model)) {
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: effective.model,
          status: "denied",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: "LLM_GATEWAY_MODEL_DENIED",
          ...routingFields,
        });
        throw new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", {
          model: effective.model,
        });
      }

      // 预算闸（X-14）：账本已到顶，或加上本次调用的预估上界就越界 ⇒ 落
      // rate_limited 台账并抛 429（OpenAI 错误体）；cap 为 NULL 时放行。
      let pricingMissing = false;
      try {
        const gate = await this.budget.checkCap(principal.apiKeyId, policy, {
          // callerRef 归因：解析后的 provider/model 目标，与事后记账同源。
          model: effective.providerId
            ? `${effective.providerId}/${effective.model}`
            : effective.model,
          maxTokens: body.max_tokens,
          messages,
        });
        pricingMissing = gate.pricingMissing;
      } catch (err) {
        if (
          err instanceof LlmGatewayError &&
          err.errorCode === "LLM_BUDGET_EXCEEDED"
        ) {
          await this.policies.recordLog({
            apiKeyId: principal.apiKeyId,
            modelRequested,
            modelResolved: effective.model,
            status: "rate_limited",
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: Date.now() - started,
            errorCode: "LLM_BUDGET_EXCEEDED",
            ...routingFields,
          });
        }
        throw err;
      }

      if (pricingMissing) {
        // 单价缺失：本次仍按账本放行（没有单价就估不出上界），但不再静默——
        // 用响应头告诉客户端这一笔不会被计入成本，服务端同时已落 warn 日志。
        res.setHeader(LLM_GATEWAY_PRICING_MISSING_HEADER, "1");
      }

      // 在途并发闸：PG 原子认领，请求结束 finally 释放（不超卖 / 不泄漏）。
      const concurrencyLimit = policy?.maxConcurrentRequests ?? null;
      const concurrencyHeld =
        concurrencyLimit != null && concurrencyLimit > 0
          ? await this.policies.claimConcurrency(
              principal.apiKeyId,
              concurrencyLimit,
            )
          : true;
      if (!concurrencyHeld) {
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: effective.model,
          status: "rate_limited",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: "LLM_GATEWAY_RATE_LIMITED",
          ...routingFields,
        });
        throw new LlmGatewayError("LLM_GATEWAY_RATE_LIMITED");
      }

      const admitted = await this.policies.reserveCall(
        principal.apiKeyId,
        policy?.requestsPerMinute ?? null,
      );
      if (!admitted) {
        await this.policies.releaseConcurrency(principal.apiKeyId);
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: effective.model,
          status: "rate_limited",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: "LLM_GATEWAY_RATE_LIMITED",
          ...routingFields,
        });
        throw new LlmGatewayError("LLM_GATEWAY_RATE_LIMITED");
      }

      const aiReq: MultimodalRequest = {
        messages,
        purpose: "agent",
        provider: effective.providerId
          ? `${effective.providerId}/${effective.model}`
          : undefined,
        maxTokens: body.max_tokens,
      };

      try {
        if (body.stream) {
          await this.streamChat(
            res,
            principal,
            modelRequested,
            effective.model,
            aiReq,
            started,
            routingFields,
          );
          return;
        }

        const result = await this.ai.chatMultimodal(aiReq);
        const estimate = await this.estimateSafe(
          result.model,
          result.usage.tokensIn,
          result.usage.tokensOut,
        );
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: result.model,
          status: "ok",
          promptTokens: result.usage.tokensIn,
          completionTokens: result.usage.tokensOut,
          latencyMs: Date.now() - started,
          errorCode: null,
          costMicroUsd: estimate.costMicroUsd,
          pricingVersion: estimate.pricingVersion,
          ...routingFields,
        });
        res.json(
          buildCompletionResponse({
            id: completionId(),
            model: result.model,
            created: nowEpoch(),
            content: result.content,
            promptTokens: result.usage.tokensIn,
            completionTokens: result.usage.tokensOut,
          }),
        );
      } finally {
        if (concurrencyHeld) {
          await this.policies.releaseConcurrency(principal.apiKeyId);
        }
      }
    } catch (err) {
      throw await this.handleCallError(
        err,
        principal,
        modelRequested,
        started,
        routingFields,
      );
    }
  }

  @Get("models")
  @ApiOperation({
    summary: "列出网关允许的模型与稳定别名（按 Key 白名单过滤）",
  })
  @ApiOkResponse({ type: ModelsListResponseDto })
  async listModels(
    @Req() req: { gatewayPrincipal: LlmGatewayPrincipal },
    @Res() res: Response,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const policy = await this.policies.getPolicy(principal.apiKeyId);
    const catalog = await this.aliases.listCatalog();
    const allowed = policy?.allowedModels;
    const entries = catalog.filter(
      (m) =>
        m.isAlias || !allowed || allowed.length === 0 || allowed.includes(m.id),
    );
    const created = nowEpoch();
    res.json({
      object: "list",
      data: entries.map((m) => buildModelEntry(m.id, m.ownedBy, created)),
    });
  }

  private async streamChat(
    res: Response,
    principal: LlmGatewayPrincipal,
    modelRequested: string,
    modelResolved: string,
    aiReq: MultimodalRequest,
    started: number,
    routingFields: RoutingLogFields,
  ): Promise<void> {
    const id = completionId();
    const created = nowEpoch();
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeChunk = (payload: Record<string, unknown>): void => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    writeChunk(
      buildCompletionChunk({
        id,
        model: modelResolved,
        created,
        delta: { role: "assistant", content: "" },
      }),
    );

    let upstreamModel = modelResolved;
    const result = await this.ai.chatMultimodalStream(aiReq, {
      onDelta: (text) => {
        writeChunk(
          buildCompletionChunk({
            id,
            model: upstreamModel,
            created,
            delta: { content: text },
          }),
        );
      },
    });
    upstreamModel = result.model;

    writeChunk(
      buildCompletionChunk({
        id,
        model: upstreamModel,
        created,
        finishReason: "stop",
        usage: {
          promptTokens: result.usage.tokensIn,
          completionTokens: result.usage.tokensOut,
        },
      }),
    );
    res.write("data: [DONE]\n\n");
    res.end();

    const estimate = await this.estimateSafe(
      upstreamModel,
      result.usage.tokensIn,
      result.usage.tokensOut,
    );
    await this.policies.recordLog({
      apiKeyId: principal.apiKeyId,
      modelRequested,
      modelResolved: upstreamModel,
      status: "ok",
      promptTokens: result.usage.tokensIn,
      completionTokens: result.usage.tokensOut,
      latencyMs: Date.now() - started,
      errorCode: null,
      costMicroUsd: estimate.costMicroUsd,
      pricingVersion: estimate.pricingVersion,
      ...routingFields,
    });
  }

  /** 目标不满足请求能力（视觉 / 上下文窗口）：落 denied 台账并抛模型拒绝。 */
  private async denyCapability(
    principal: LlmGatewayPrincipal,
    modelRequested: string,
    modelResolved: string,
    started: number,
    reason: string | null,
    routingFields: RoutingLogFields,
  ): Promise<never> {
    await this.policies.recordLog({
      apiKeyId: principal.apiKeyId,
      modelRequested,
      modelResolved,
      status: "denied",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - started,
      errorCode: "LLM_GATEWAY_MODEL_DENIED",
      ...routingFields,
    });
    throw new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", {
      model: modelResolved,
      reason: reason ?? "capability-mismatch",
    });
  }

  private async handleCallError(
    err: unknown,
    principal: LlmGatewayPrincipal,
    modelRequested: string,
    started: number,
    routingFields: RoutingLogFields,
  ): Promise<unknown> {
    if (err instanceof LlmGatewayError) {
      if (
        err.errorCode !== "LLM_GATEWAY_MODEL_DENIED" &&
        err.errorCode !== "LLM_GATEWAY_RATE_LIMITED" &&
        err.errorCode !== "LLM_BUDGET_EXCEEDED"
      ) {
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: null,
          status: "error",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: err.errorCode,
          ...routingFields,
        });
      }
      return err;
    }
    await this.policies.recordLog({
      apiKeyId: principal.apiKeyId,
      modelRequested,
      modelResolved: null,
      status: "error",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - started,
      errorCode: "LLM_GATEWAY_UPSTREAM_ERROR",
      ...routingFields,
    });
    return new LlmGatewayError("LLM_GATEWAY_UPSTREAM_ERROR", {
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  /** 成本估算 fail-open：无价格 / 查价异常一律不阻断主调用。 */
  private async estimateSafe(
    model: string,
    promptTokens: number,
    completionTokens: number,
  ): Promise<{ costMicroUsd: number; pricingVersion: string | null }> {
    try {
      return await this.budget.estimateCostMicroUsd(
        model,
        promptTokens,
        completionTokens,
      );
    } catch (err) {
      this.logger.warn(
        `网关成本估算失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return { costMicroUsd: 0, pricingVersion: null };
    }
  }
}

/** W17-4：调用台账的路由决策留痕字段（null = 未做变体决策）。 */
interface RoutingLogFields {
  routingVariant: string | null;
  routingReason: LlmGatewayRoutingReason | null;
}

/** 粘性键：会话头 `x-llm-session` → 请求 `user` → Key 主体。 */
function stickyKeyOf(
  req: { headers: Record<string, unknown> },
  body: ChatCompletionRequestDto,
  principal: LlmGatewayPrincipal,
): string {
  const header = req.headers?.["x-llm-session"];
  if (typeof header === "string" && header.trim()) return `s:${header.trim()}`;
  if (typeof body.user === "string" && body.user.trim()) {
    return `u:${body.user.trim()}`;
  }
  return `k:${principal.apiKeyId}`;
}
