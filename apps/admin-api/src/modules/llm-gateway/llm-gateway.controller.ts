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
import { AiService } from "../ai/ai.service";
import {
  AiEmbeddingsCollaborator,
  AiEmbeddingsError,
} from "../ai/ai-embeddings.collaborator";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import { LlmGatewayPolicyService } from "./llm-gateway-policy.service";
import type { LlmGatewayKeyPolicy } from "./entities/llm-gateway-key-policy.entity";
import {
  LLM_GATEWAY_PRICING_MISSING_HEADER,
  LlmGatewayBudgetService,
  type CostEstimate,
  type CostEstimateExtraUsage,
} from "./llm-gateway-budget.service";
import { extractDetailedUsageFromResponse } from "../cost-attribution/detailed-pricing.util";
import { LlmGatewayRoutingService } from "./llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "./llm-gateway-routing-variants.service";
import type { LlmGatewayRoutingReason } from "./llm-gateway-routing-variants";
import { extractMessageFeatures } from "./llm-gateway-strategy.util";
import { LlmGatewayKeyGuard } from "./llm-gateway-key.guard";
import type { LlmGatewayPrincipal } from "./llm-gateway-key.guard";
import { LlmGatewayExceptionFilter } from "./llm-gateway.exception-filter";
import { LlmGatewayError } from "./llm-gateway.errors";
import {
  ChatCompletionRequestDto,
  ChatCompletionResponseDto,
  EmbeddingRequestDto,
  EmbeddingResponseDto,
  ModelsListResponseDto,
} from "./dto/llm-gateway.dto";
import {
  buildCompletionChunk,
  buildCompletionResponse,
  buildEmbeddingResponse,
  buildGatewayChatRequest,
  buildModelEntry,
  completionId,
  embeddingInputToText,
  mapOpenAiMessages,
  normalizeEmbeddingInput,
  normalizeResponseFormat,
  normalizeToolChoice,
  normalizeToolDefinitions,
  nowEpoch,
  resolveFinishReason,
  toAiServiceRequest,
  type GatewayChatRequest,
} from "./llm-gateway.openai";

/**
 * W5-1：OpenAI 兼容网关面。
 *
 * 对外路径：`/api/v1/chat/completions`、`/api/v1/embeddings`、`/api/v1/models`
 * （全局前缀 `/api`）。鉴权：`Authorization: Bearer <acf_...>`，由
 * `LlmGatewayKeyGuard` 校验；全局 JWT 闸已用 `@Public()` 跳过。模型白名单 /
 * 并发与速率闸 / 能力筛选 / 会话粘性 / 台账在本层落。
 *
 * Wave 42 GW-1：chat 面补齐 tools / tool_calls / tool_choice / response_format
 * 与 finish_reason 透传（流式 delta.tool_calls 直出）；新增 `/v1/embeddings`
 * 透传（复用同一套鉴权 / 白名单 / 预算 / 限流 / 台账）。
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
    private readonly embeddings: AiEmbeddingsCollaborator,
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
      gatewayPolicy?: LlmGatewayKeyPolicy | null;
    },
    @Res() res: Response,
    @Body() body: ChatCompletionRequestDto,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const started = Date.now();
    const modelRequested = (body.model ?? "").trim();
    const keyFingerprint = principal.keyPrefix
      ? principal.keyPrefix.slice(0, 16)
      : null;
    let routingFields: RoutingLogFields = {
      routingVariant: null,
      routingReason: null,
      providerId: null,
      keyFingerprint,
      decisionTrace: null,
    };

    try {
      const policy =
        req.gatewayPolicy !== undefined
          ? req.gatewayPolicy
          : await this.policies.getPolicy(principal.apiKeyId);

      const messages = mapOpenAiMessages(body.messages);
      const tools = normalizeToolDefinitions(body.tools);
      const toolChoice = normalizeToolChoice(body.tool_choice);
      if (toolChoice !== undefined && tools.length === 0) {
        throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
          detail: "tool_choice 需要同时提供 tools",
        });
      }
      const responseFormat = normalizeResponseFormat(body.response_format);
      const features = extractMessageFeatures(messages);

      // 粘性键：会话头 → 请求 user 字段 → Key 主体（前缀隔离命名空间）。
      const stickyKey = stickyKeyOf(req, body, principal);
      const sticky = await this.routing.resolveSticky(
        stickyKey,
        principal.apiKeyId,
      );

      // W17-4 / W46-2：别名解析 + 智能策略/加权变体选择；全禁用 / 桶落空 / 无合格变体回落原 alias 解析。
      const aliasResolved = await this.routingVariants.resolveRequest(
        modelRequested,
        principal.apiKeyId,
        stickyKey,
        {
          estimatedPromptTokens: features.estimatedPromptTokens,
          maxTokens: body.max_tokens,
          hasVision: features.hasVision,
          hasTools: tools.length > 0,
        },
      );
      // 能力筛选；命中有效粘性绑定时复用既有目标。
      const effective = {
        providerId: aliasResolved.providerId,
        model: aliasResolved.model,
      };
      let stickyHit = false;
      routingFields = {
        routingVariant: aliasResolved.routingVariant,
        routingReason: aliasResolved.routingReason,
        providerId: effective.providerId,
        keyFingerprint,
        decisionTrace: {
          aliasKey: aliasResolved.aliasKey,
          routingVariant: aliasResolved.routingVariant,
          routingReason: aliasResolved.routingReason,
          stickyHit: false,
          estimatedPromptTokens: features.estimatedPromptTokens,
          hasVision: features.hasVision,
          hasTools: tools.length > 0,
        },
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
          stickyHit = true;
          routingFields = {
            ...routingFields,
            providerId: effective.providerId,
            decisionTrace: {
              ...routingFields.decisionTrace,
              stickyHit,
            },
          };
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

      // 在途并发闸 + 每分钟速率闸（拒绝时已落台账并抛 LLM_GATEWAY_RATE_LIMITED）。
      const concurrencyHeld = await this.admitOrDeny(
        principal,
        policy,
        modelRequested,
        effective.model,
        started,
        routingFields,
      );

      // GW-1：tools / tool_choice / response_format / temperature / top_p 归一后
      // 随请求交给 AiService（流式与非流式同一份请求体）。
      const aiReq = buildGatewayChatRequest({
        messages,
        provider: effective.providerId
          ? `${effective.providerId}/${effective.model}`
          : undefined,
        maxTokens: body.max_tokens,
        tools,
        toolChoice,
        responseFormat,
        temperature: body.temperature,
        topP: body.top_p,
      });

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

        const result = await this.ai.chatMultimodal(toAiServiceRequest(aiReq));
        const usageDetail = extractDetailedUsageFromResponse(result.usage);
        const pricingRef =
          result.provider && !result.model.includes("/")
            ? `${result.provider}/${result.model}`
            : result.model;
        const estimate = await this.estimateSafe(
          pricingRef,
          usageDetail.promptTokens,
          usageDetail.completionTokens,
          {
            cachedInputTokens: usageDetail.cachedInputTokens,
            cacheWriteTokens: usageDetail.cacheWriteTokens,
            reasoningTokens: usageDetail.reasoningTokens,
          },
        );
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: result.model,
          status: "ok",
          promptTokens: usageDetail.promptTokens,
          completionTokens: usageDetail.completionTokens,
          cachedInputTokens: usageDetail.cachedInputTokens,
          cacheWriteTokens: usageDetail.cacheWriteTokens,
          reasoningTokens: usageDetail.reasoningTokens,
          latencyMs: Date.now() - started,
          errorCode: null,
          costMicroUsd: estimate.costMicroUsd,
          cacheSavingsMicroUsd: estimate.cacheSavingsMicroUsd ?? 0,
          pricingVersion: estimate.pricingVersion,
          ...routingFields,
        });
        res.json(
          buildCompletionResponse({
            id: completionId(),
            model: result.model,
            created: nowEpoch(),
            content: result.content,
            toolCalls: result.toolCalls,
            finishReason: resolveFinishReason({
              toolCalls: result.toolCalls,
              completionTokens: result.usage.tokensOut,
              maxTokens: aiReq.maxTokens,
            }),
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

  /**
   * GW-1：`POST /v1/embeddings`（OpenAI 兼容向量透传）。
   *
   * 复用 chat 面完全相同的准入链：API Key 鉴权（Guard）→ 别名/变体解析 →
   * Key 模型白名单 → 花费预算闸（预授权）→ 并发 / 每分钟速率闸 → 调用上游
   * `/embeddings` → 成本估算 + 台账落账（promptTokens / completionTokens=0）。
   */
  @Post("embeddings")
  @WriteGuard("llm-gateway", {
    scope: "token",
    reason:
      "OpenAI 兼容机器面：@Public() 跳过全局 JWT，由 LlmGatewayKeyGuard 校验 acf_ API Key 并执行网关白名单、并发 / 速率策略与预算闸",
  })
  @ApiOperation({ summary: "OpenAI 兼容文本向量（/v1/embeddings 透传）" })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: 200, type: EmbeddingResponseDto })
  async createEmbeddings(
    @Req()
    req: {
      headers: Record<string, unknown>;
      gatewayPrincipal: LlmGatewayPrincipal;
      gatewayPolicy?: LlmGatewayKeyPolicy | null;
    },
    @Res() res: Response,
    @Body() body: EmbeddingRequestDto,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const started = Date.now();
    const modelRequested = (body.model ?? "").trim();
    const keyFingerprint = principal.keyPrefix
      ? principal.keyPrefix.slice(0, 16)
      : null;
    let routingFields: RoutingLogFields = {
      routingVariant: null,
      routingReason: null,
      providerId: null,
      keyFingerprint,
      decisionTrace: null,
    };

    try {
      const policy =
        req.gatewayPolicy !== undefined
          ? req.gatewayPolicy
          : await this.policies.getPolicy(principal.apiKeyId);
      const input = normalizeEmbeddingInput(body.input);

      const stickyKey = stickyKeyOf(req, body, principal);
      const aliasResolved = await this.routingVariants.resolveRequest(
        modelRequested,
        principal.apiKeyId,
        stickyKey,
      );
      routingFields = {
        routingVariant: aliasResolved.routingVariant,
        routingReason: aliasResolved.routingReason,
        providerId: aliasResolved.providerId,
        keyFingerprint,
        decisionTrace: {
          aliasKey: aliasResolved.aliasKey,
          routingVariant: aliasResolved.routingVariant,
          routingReason: aliasResolved.routingReason,
          endpoint: "embeddings",
        },
      };
      const effective = {
        providerId: aliasResolved.providerId,
        model: aliasResolved.model,
      };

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

      let pricingMissing = false;
      try {
        const gate = await this.budget.checkCap(principal.apiKeyId, policy, {
          model: effective.providerId
            ? `${effective.providerId}/${effective.model}`
            : effective.model,
          messages: [{ role: "user", content: embeddingInputToText(input) }],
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
        res.setHeader(LLM_GATEWAY_PRICING_MISSING_HEADER, "1");
      }

      const concurrencyHeld = await this.admitOrDeny(
        principal,
        policy,
        modelRequested,
        effective.model,
        started,
        routingFields,
      );
      try {
        const result = await this.embeddings.createEmbeddings({
          providerId: effective.providerId,
          model: effective.model,
          input,
          encodingFormat: body.encoding_format,
          dimensions: body.dimensions,
          user: body.user,
        });
        const estimate = await this.estimateSafe(
          result.provider ? `${result.provider}/${result.model}` : result.model,
          result.usage.promptTokens,
          0,
        );
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: result.model,
          status: "ok",
          promptTokens: result.usage.promptTokens,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: null,
          costMicroUsd: estimate.costMicroUsd,
          pricingVersion: estimate.pricingVersion,
          ...routingFields,
        });
        res.json(
          buildEmbeddingResponse({
            model: result.model,
            data: result.data,
            promptTokens: result.usage.promptTokens,
            totalTokens: result.usage.totalTokens,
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
    @Req()
    req: {
      gatewayPrincipal: LlmGatewayPrincipal;
      gatewayPolicy?: LlmGatewayKeyPolicy | null;
    },
    @Res() res: Response,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const policy =
      req.gatewayPolicy !== undefined
        ? req.gatewayPolicy
        : await this.policies.getPolicy(principal.apiKeyId);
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
    aiReq: GatewayChatRequest,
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
    const result = await this.ai.chatMultimodalStream(
      toAiServiceRequest(aiReq),
      {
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
        // GW-1：流式工具调用增量直出 OpenAI `delta.tool_calls[i]`（index / id /
        // name / arguments 增量均不丢）。
        onToolCallDelta: (toolCallDelta) => {
          writeChunk(
            buildCompletionChunk({
              id,
              model: upstreamModel,
              created,
              toolCallDelta,
            }),
          );
        },
      },
    );
    upstreamModel = result.model;

    writeChunk(
      buildCompletionChunk({
        id,
        model: upstreamModel,
        created,
        finishReason: resolveFinishReason({
          toolCalls: result.toolCalls,
          completionTokens: result.usage.tokensOut,
          maxTokens: aiReq.maxTokens,
        }),
        usage: {
          promptTokens: result.usage.tokensIn,
          completionTokens: result.usage.tokensOut,
        },
      }),
    );
    res.write("data: [DONE]\n\n");
    res.end();

    const usageDetail = extractDetailedUsageFromResponse(result.usage);
    const pricingRef =
      result.provider && !upstreamModel.includes("/")
        ? `${result.provider}/${upstreamModel}`
        : upstreamModel;
    const estimate = await this.estimateSafe(
      pricingRef,
      usageDetail.promptTokens,
      usageDetail.completionTokens,
      {
        cachedInputTokens: usageDetail.cachedInputTokens,
        cacheWriteTokens: usageDetail.cacheWriteTokens,
        reasoningTokens: usageDetail.reasoningTokens,
      },
    );
    await this.policies.recordLog({
      apiKeyId: principal.apiKeyId,
      modelRequested,
      modelResolved: upstreamModel,
      status: "ok",
      promptTokens: usageDetail.promptTokens,
      completionTokens: usageDetail.completionTokens,
      cachedInputTokens: usageDetail.cachedInputTokens,
      cacheWriteTokens: usageDetail.cacheWriteTokens,
      reasoningTokens: usageDetail.reasoningTokens,
      latencyMs: Date.now() - started,
      errorCode: null,
      costMicroUsd: estimate.costMicroUsd,
      cacheSavingsMicroUsd: estimate.cacheSavingsMicroUsd ?? 0,
      pricingVersion: estimate.pricingVersion,
      ...routingFields,
    });
  }

  /**
   * 在途并发闸 + 每分钟速率闸（chat / embeddings 共用）。
   * 放行返回并发是否占用（调用方 finally 释放）；拒绝落 rate_limited 台账并抛错。
   */
  private async admitOrDeny(
    principal: LlmGatewayPrincipal,
    policy: {
      requestsPerMinute?: number | null;
      maxConcurrentRequests?: number | null;
    } | null,
    modelRequested: string,
    modelResolved: string,
    started: number,
    routingFields: RoutingLogFields,
  ): Promise<boolean> {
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
        modelResolved,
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
        modelResolved,
        status: "rate_limited",
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        errorCode: "LLM_GATEWAY_RATE_LIMITED",
        ...routingFields,
      });
      throw new LlmGatewayError("LLM_GATEWAY_RATE_LIMITED");
    }
    return concurrencyHeld;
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
    // GW-1：embeddings 协作者错误换算为网关错误（统一走下方台账与 OpenAI 错误体）。
    if (err instanceof AiEmbeddingsError) {
      if (
        err.code === "EMBEDDINGS_TARGET_UNKNOWN" ||
        err.code === "EMBEDDINGS_TARGET_UNAVAILABLE"
      ) {
        err = new LlmGatewayError("LLM_GATEWAY_TARGET_UNKNOWN", {
          providerId: err.providerId ?? "",
          model: err.model ?? modelRequested,
        });
      } else if (err.code === "EMBEDDINGS_REQUEST_INVALID") {
        err = new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
          detail: err.message,
        });
      } else {
        err = new LlmGatewayError("LLM_GATEWAY_UPSTREAM_ERROR", {
          detail: err.message,
        });
      }
    }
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
    extraUsage?: CostEstimateExtraUsage,
  ): Promise<CostEstimate> {
    try {
      return await this.budget.estimateCostMicroUsd(
        model,
        promptTokens,
        completionTokens,
        extraUsage,
      );
    } catch (err) {
      this.logger.warn(
        `网关成本估算失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return { costMicroUsd: 0, pricingVersion: null, cacheSavingsMicroUsd: 0 };
    }
  }
}

/** W17-4 / W46-2：调用台账的路由与决策留痕字段（null = 未做变体决策）。 */
interface RoutingLogFields {
  routingVariant: string | null;
  routingReason: LlmGatewayRoutingReason | null;
  providerId?: string | null;
  keyFingerprint?: string | null;
  decisionTrace?: Record<string, unknown> | null;
}

/** 粘性键：会话头 `x-llm-session` → 请求 `user` → Key 主体。 */
function stickyKeyOf(
  req: { headers: Record<string, unknown> },
  body: { user?: string },
  principal: LlmGatewayPrincipal,
): string {
  const header = req.headers?.["x-llm-session"];
  if (typeof header === "string" && header.trim()) return `s:${header.trim()}`;
  if (typeof body.user === "string" && body.user.trim()) {
    return `u:${body.user.trim()}`;
  }
  return `k:${principal.apiKeyId}`;
}
