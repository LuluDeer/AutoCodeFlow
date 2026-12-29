// ALLOW: Wave 59 A1 /v1/responses 网关与非流式/流式治理链路集中本文件（非注释行 950 > 900、createResponse 函数体 329 > 300），拆分属后续独立重构任务，先登记行内豁免。
import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";
import { Public } from "../../../common/decorators/public.decorator";
import { SkipTimeout } from "../../../common/decorators/skip-timeout.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { AiService } from "../../ai/ai.service";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import {
  isLlmStreamDegenerateLoopError,
  LlmStreamDegenerateLoopError,
  StreamDegenerateLoopDetector,
} from "../../ai/stream-degenerate-loop.util";
import { extractDetailedUsageFromResponse } from "../../cost-attribution/detailed-pricing.util";
import type { LlmGatewayKeyPolicy } from "../entities/llm-gateway-key-policy.entity";
import { LlmGatewayAliasService } from "../llm-gateway-alias.service";
import {
  LLM_GATEWAY_PRICING_MISSING_HEADER,
  LlmGatewayBudgetService,
  type CostEstimate,
  type CostEstimateExtraUsage,
} from "../llm-gateway-budget.service";
import {
  LlmGatewayKeyGuard,
  type LlmGatewayPrincipal,
} from "../llm-gateway-key.guard";
import {
  LlmGatewayPolicyService,
  type LlmGatewayLogEntry,
} from "../llm-gateway-policy.service";
import { LlmGatewayRoutingService } from "../llm-gateway-routing.service";
import { LlmGatewayRoutingVariantsService } from "../llm-gateway-routing-variants.service";
import type { LlmGatewayRoutingReason } from "../llm-gateway-routing-variants";
import { extractMessageFeatures } from "../llm-gateway-strategy.util";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  buildGatewayChatRequest,
  toAiServiceRequest,
  type GatewayChatRequest,
} from "../llm-gateway.openai";
import {
  LlmMaskingService,
  type MaskingRequestSession,
} from "../masking/llm-masking.service";
import {
  RESPONSES_MAX_OUTPUT_TEXT_LENGTH,
  ResponsesStreamBoundError,
  ResponsesRequestDto,
  ResponsesResponseDto,
} from "./responses-protocol.types";
import {
  ResponsesSseEncoder,
  formatResponsesSseFrame,
  type ResponsesSseFrame,
} from "./responses-sse.util";
import {
  buildResponsesErrorBody,
  buildResponsesUsage,
  classifyResponsesError,
  responsesEpoch,
  responsesId,
  responsesMessageId,
  sanitizeResponsesErrorMessage,
  translateResponsesRequest,
  type TranslatedResponsesRequest,
} from "./responses-translator.util";

export interface ResponsesHttpRequestLike {
  headers?: Record<string, unknown>;
  gatewayPrincipal?: LlmGatewayPrincipal;
  gatewayPolicy?: LlmGatewayKeyPolicy | null;
  on?: (event: string, listener: () => void) => unknown;
  off?: (event: string, listener: () => void) => unknown;
  removeListener?: (event: string, listener: () => void) => unknown;
}

interface RoutingLogFields {
  routingVariant: string | null;
  routingReason: LlmGatewayRoutingReason | null;
  providerId?: string | null;
  keyFingerprint?: string | null;
  decisionTrace?: Record<string, unknown> | null;
}

/**
 * Local exception filter for `/api/v1/responses` so guard / pipe / controller
 * errors share the OpenAI Responses error envelope `{error:{message,type,code}}`
 * and never leak stacks or upstream credentials.
 */
@Catch()
export class ResponsesExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ResponsesExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    const classified = classifyResponsesError(exception);
    this.logger.warn(
      `Responses /v1/responses error [${classified.status}/${classified.type}/${classified.code}]: ${classified.message}`,
    );
    res
      .status(classified.status)
      .json(
        buildResponsesErrorBody(
          classified.message,
          classified.type,
          classified.code,
        ),
      );
  }
}

function stickyKeyOf(
  req: ResponsesHttpRequestLike,
  userId: string | undefined,
  principal: LlmGatewayPrincipal,
): string {
  const header = req.headers?.["x-llm-session"];
  if (typeof header === "string" && header.trim()) return `s:${header.trim()}`;
  if (typeof userId === "string" && userId.trim()) {
    return `u:${userId.trim()}`;
  }
  return `k:${principal.apiKeyId}`;
}

/**
 * Wave 59 A1：OpenAI `/v1/responses` compatible gateway bridge.
 *
 * Exposes `POST /api/v1/responses` (under the global `/api` prefix), governed
 * identically to `LlmGatewayController` / `AnthropicMessagesController`:
 * `@Public()` + `LlmGatewayKeyGuard` (`Authorization: Bearer acf_*`), key policy
 * (`enabled`, `allowedModels`), routing variant / sticky / capability checks,
 * spend budget caps, concurrency + per-minute rate limits, reversible PII/secret
 * masking, usage/cost ledger logging, and single-pass stream degenerate-loop
 * protection. Request / response / SSE events are all hard-bounded.
 */
@ApiTags("LLM 网关")
@ApiBearerAuth()
@Controller("v1/responses")
@Public()
@UseGuards(LlmGatewayKeyGuard)
@UseFilters(ResponsesExceptionFilter)
export class ResponsesController {
  private readonly logger = new Logger(ResponsesController.name);

  constructor(
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly masking?: LlmMaskingService,
    @Optional() private readonly aliases?: LlmGatewayAliasService,
    @Optional() private readonly policies?: LlmGatewayPolicyService,
    @Optional() private readonly budget?: LlmGatewayBudgetService,
    @Optional() private readonly routing?: LlmGatewayRoutingService,
    @Optional()
    private readonly routingVariants?: LlmGatewayRoutingVariantsService,
  ) {}

  @Post()
  @SkipTimeout()
  @WriteGuard("llm-gateway", {
    scope: "token",
    reason:
      "OpenAI Responses /v1/responses gateway endpoint authenticated via LlmGatewayKeyGuard (Bearer acf_*); enforces gateway key policy, budget, rate limits and masking",
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "OpenAI /v1/responses compatible gateway endpoint (non-stream / SSE)",
  })
  @ApiResponse({
    status: 200,
    type: ResponsesResponseDto,
    description:
      "OpenAI Responses JSON response or text/event-stream SSE event sequence",
  })
  async createResponse(
    @Body() body: ResponsesRequestDto,
    @Req() req: ResponsesHttpRequestLike,
    @Res() res: Response,
  ): Promise<void> {
    const started = Date.now();
    const principal = req?.gatewayPrincipal;
    const hasGovernanceServices = Boolean(
      this.policies || this.budget || this.routing,
    );
    const modelRequested =
      typeof body?.model === "string" ? body.model.trim() : "";
    const keyFingerprint = principal?.keyPrefix
      ? principal.keyPrefix.slice(0, 16)
      : null;

    let routingFields: RoutingLogFields = {
      routingVariant: null,
      routingReason: null,
      providerId: null,
      keyFingerprint,
      decisionTrace: { protocol: "openai_responses" },
    };
    let maskingSession: MaskingRequestSession | null = null;
    let concurrencyHeld = false;

    try {
      // Fail-closed when governance services are wired and principal is absent.
      if (!principal && hasGovernanceServices) {
        throw new LlmGatewayError("LLM_GATEWAY_KEY_INVALID");
      }

      const policy =
        req?.gatewayPolicy !== undefined
          ? req.gatewayPolicy
          : principal && this.policies
            ? await this.policies.getPolicy(principal.apiKeyId)
            : null;

      if (policy && !policy.enabled) {
        throw new LlmGatewayError("LLM_GATEWAY_POLICY_DISABLED");
      }

      const translated = translateResponsesRequest(body);

      if (!this.ai) {
        res
          .status(HttpStatus.SERVICE_UNAVAILABLE)
          .json(
            buildResponsesErrorBody(
              "AI service is currently unavailable",
              "api_error",
              "gateway_unavailable",
            ),
          );
        return;
      }

      const features = extractMessageFeatures(translated.messages);
      const target = await this.resolveTarget(
        req,
        translated.model,
        translated.userId,
        translated.messages,
        {
          estimatedPromptTokens: features.estimatedPromptTokens,
          maxTokens: translated.maxTokens,
          hasVision: features.hasVision,
          hasTools: false,
        },
        principal,
        policy,
        started,
        keyFingerprint,
      );
      routingFields = target.routingFields;

      const allowed = policy?.allowedModels;
      const isModelAllowed = (
        model: string,
        providerId?: string | null,
      ): boolean =>
        !allowed ||
        allowed.length === 0 ||
        allowed.includes(model) ||
        (providerId ? allowed.includes(`${providerId}/${model}`) : false);

      if (!isModelAllowed(target.model, target.providerId)) {
        if (principal && this.policies) {
          await this.recordLogSafe({
            apiKeyId: principal.apiKeyId,
            modelRequested: translated.model,
            modelResolved: target.model,
            status: "denied",
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: Date.now() - started,
            errorCode: "LLM_GATEWAY_MODEL_DENIED",
            ...routingFields,
          });
        }
        throw new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", {
          model: target.model,
        });
      }

      let outboundMessages = translated.messages;
      if (this.masking) {
        maskingSession = await this.masking.createRequestSession();
        if (maskingSession.enabled) {
          const masked = maskingSession.maskMessages(outboundMessages);
          routingFields = {
            ...routingFields,
            decisionTrace: {
              ...(routingFields.decisionTrace ?? {}),
              masking: masked.stats,
            },
          };
          if (masked.blocked) {
            const safeReason = sanitizeResponsesErrorMessage(
              masked.blockedReason,
              "Request blocked by gateway masking policy",
            );
            throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
              detail: safeReason,
            });
          }
          outboundMessages = masked.masked;
        }
      }

      // Spend budget cap pre-check (identically to LlmGatewayController).
      if (principal && this.budget) {
        let pricingMissing = false;
        try {
          const gate = await this.budget.checkCap(principal.apiKeyId, policy, {
            model: target.providerId
              ? `${target.providerId}/${target.model}`
              : target.model,
            maxTokens: translated.maxTokens,
            messages: outboundMessages,
          });
          pricingMissing = gate.pricingMissing;
        } catch (err) {
          if (
            err instanceof LlmGatewayError &&
            err.errorCode === "LLM_BUDGET_EXCEEDED"
          ) {
            await this.recordLogSafe({
              apiKeyId: principal.apiKeyId,
              modelRequested: translated.model,
              modelResolved: target.model,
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
      }

      // Concurrency + per-minute rate admission guard.
      if (principal && this.policies) {
        concurrencyHeld = await this.admitOrDeny(
          principal,
          policy,
          translated.model,
          target.model,
          started,
          routingFields,
        );
      }

      const aiReq = buildGatewayChatRequest({
        messages: outboundMessages,
        provider: target.providerId
          ? `${target.providerId}/${target.model}`
          : undefined,
        maxTokens: translated.maxTokens,
        temperature: translated.temperature,
        topP: translated.topP,
      });

      if (translated.stream) {
        await this.streamResponses(
          req,
          res,
          translated.model,
          target.model,
          aiReq,
          maskingSession,
          principal,
          started,
          routingFields,
        );
        return;
      }

      const result = await this.ai.chatMultimodal(toAiServiceRequest(aiReq));
      const restoredContent = maskingSession?.enabled
        ? maskingSession.unmaskText(result.content)
        : result.content;
      if (restoredContent.length > RESPONSES_MAX_OUTPUT_TEXT_LENGTH) {
        throw new LlmGatewayError("LLM_GATEWAY_UPSTREAM_ERROR", {
          detail: `模型输出超过长度上限 ${RESPONSES_MAX_OUTPUT_TEXT_LENGTH} 字符`,
        });
      }

      const detailedUsage = extractDetailedUsageFromResponse(result.usage);
      const resolvedModelName =
        result.model || target.model || translated.model;

      if (principal && this.policies) {
        const pricingRef =
          result.provider && !resolvedModelName.includes("/")
            ? `${result.provider}/${resolvedModelName}`
            : target.providerId && !resolvedModelName.includes("/")
              ? `${target.providerId}/${resolvedModelName}`
              : resolvedModelName;
        const estimate = await this.estimateSafe(
          pricingRef,
          detailedUsage.promptTokens,
          detailedUsage.completionTokens,
          {
            cachedInputTokens: detailedUsage.cachedInputTokens,
            cacheWriteTokens: detailedUsage.cacheWriteTokens,
            reasoningTokens: detailedUsage.reasoningTokens,
          },
        );
        await this.recordLogSafe({
          apiKeyId: principal.apiKeyId,
          modelRequested: translated.model,
          modelResolved: resolvedModelName,
          status: "ok",
          promptTokens: detailedUsage.promptTokens,
          completionTokens: detailedUsage.completionTokens,
          cachedInputTokens: detailedUsage.cachedInputTokens,
          cacheWriteTokens: detailedUsage.cacheWriteTokens,
          reasoningTokens: detailedUsage.reasoningTokens,
          latencyMs: Date.now() - started,
          errorCode: null,
          costMicroUsd: estimate.costMicroUsd,
          cacheSavingsMicroUsd: estimate.cacheSavingsMicroUsd ?? 0,
          pricingVersion: estimate.pricingVersion,
          ...routingFields,
        });
      }

      const usage = buildResponsesUsage({
        inputTokens: detailedUsage.promptTokens,
        outputTokens: detailedUsage.completionTokens,
        cachedInputTokens: detailedUsage.cachedInputTokens,
        reasoningTokens: detailedUsage.reasoningTokens,
      });
      res.status(HttpStatus.OK).json({
        id: responsesId(),
        object: "response",
        created_at: responsesEpoch(),
        status: "completed",
        model: resolvedModelName,
        output: [
          {
            id: responsesMessageId(),
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              { type: "output_text", text: restoredContent, annotations: [] },
            ],
          },
        ],
        output_text: restoredContent,
        usage,
        error: null,
      });
    } catch (err) {
      const errCode = err instanceof LlmGatewayError ? err.errorCode : null;
      if (
        principal &&
        this.policies &&
        errCode !== "LLM_GATEWAY_MODEL_DENIED" &&
        errCode !== "LLM_GATEWAY_RATE_LIMITED" &&
        errCode !== "LLM_BUDGET_EXCEEDED"
      ) {
        await this.recordLogSafe({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved: null,
          status: "error",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: errCode ?? "LLM_GATEWAY_UPSTREAM_ERROR",
          ...routingFields,
        });
      }

      const classified = classifyResponsesError(err);
      this.logger.warn(
        `Responses /v1/responses error [${classified.status}/${classified.type}/${classified.code}]: ${classified.message}`,
      );
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      res
        .status(classified.status)
        .json(
          buildResponsesErrorBody(
            classified.message,
            classified.type,
            classified.code,
          ),
        );
    } finally {
      if (concurrencyHeld && principal && this.policies) {
        try {
          await this.policies.releaseConcurrency(principal.apiKeyId);
        } catch (releaseErr) {
          this.logger.warn(
            `Responses /v1/responses concurrency release failed: ${sanitizeResponsesErrorMessage(releaseErr, "release error")}`,
          );
        }
      }
      maskingSession?.destroy();
    }
  }

  private async resolveTarget(
    req: ResponsesHttpRequestLike,
    requestedModel: string,
    userId: string | undefined,
    messages: TranslatedResponsesRequest["messages"],
    features: {
      estimatedPromptTokens: number;
      maxTokens?: number;
      hasVision: boolean;
      hasTools: boolean;
    },
    principal: LlmGatewayPrincipal | undefined,
    policy: LlmGatewayKeyPolicy | null,
    started: number,
    keyFingerprint: string | null,
  ): Promise<{
    providerId: string | null;
    model: string;
    explicitVariant?: string;
    routingFields: RoutingLogFields;
  }> {
    let providerId: string | null = null;
    let model = requestedModel;
    let aliasKey: string | null = null;
    let explicitVariant: string | undefined;
    let routingVariant: string | null = null;
    let routingReason: LlmGatewayRoutingReason | null = null;

    const baseStickyKey = principal
      ? stickyKeyOf(req, userId, principal)
      : undefined;

    const directRef = parseProviderModelVariant(requestedModel);
    if (directRef) {
      providerId = directRef.provider;
      model = directRef.model;
      explicitVariant = directRef.variant;
    } else if (principal && this.routingVariants && baseStickyKey) {
      const resolved = await this.routingVariants.resolveRequest(
        requestedModel,
        principal.apiKeyId,
        baseStickyKey,
        features,
      );
      providerId = resolved.providerId;
      model = resolved.model;
      aliasKey = resolved.aliasKey;
      routingVariant = resolved.routingVariant;
      routingReason = resolved.routingReason;
    } else if (this.aliases) {
      try {
        const resolved = await this.aliases.resolve(requestedModel);
        providerId = resolved.providerId;
        model = resolved.model;
        aliasKey = resolved.aliasKey;
      } catch (err) {
        this.logger.debug(
          `Responses alias lookup skipped for "${requestedModel}": ${sanitizeResponsesErrorMessage(err, "alias error")}`,
        );
      }
    }

    let routingFields: RoutingLogFields = {
      routingVariant,
      routingReason,
      providerId,
      keyFingerprint,
      decisionTrace: {
        protocol: "openai_responses",
        aliasKey,
        routingVariant,
        routingReason,
        stickyHit: false,
        estimatedPromptTokens: features.estimatedPromptTokens,
        hasVision: features.hasVision,
        hasTools: features.hasTools,
      },
    };

    if (principal && this.routing && baseStickyKey) {
      const allowed = policy?.allowedModels;
      const isModelAllowed = (
        candidateModel: string,
        candidateProvider?: string | null,
      ): boolean =>
        !allowed ||
        allowed.length === 0 ||
        allowed.includes(candidateModel) ||
        (candidateProvider
          ? allowed.includes(`${candidateProvider}/${candidateModel}`)
          : false);

      const stickyKey = `${baseStickyKey}:m:${aliasKey ?? requestedModel}`;
      const sticky = await this.routing.resolveSticky(
        stickyKey,
        principal.apiKeyId,
      );
      let stickyHit = false;

      if (sticky && isModelAllowed(sticky.model, sticky.providerId)) {
        const kept = await this.routing.assessTarget(
          sticky.providerId,
          sticky.model,
          messages,
        );
        if (kept.eligible) {
          providerId = sticky.providerId;
          model = sticky.model;
          stickyHit = true;
          routingFields = {
            ...routingFields,
            providerId,
            decisionTrace: {
              ...(routingFields.decisionTrace ?? {}),
              stickyHit: true,
            },
          };
        }
      }

      if (!stickyHit) {
        const assessment = await this.routing.assessTarget(
          providerId,
          model,
          messages,
        );
        if (!assessment.eligible) {
          if (this.policies) {
            await this.recordLogSafe({
              apiKeyId: principal.apiKeyId,
              modelRequested: requestedModel,
              modelResolved: model,
              status: "denied",
              promptTokens: 0,
              completionTokens: 0,
              latencyMs: Date.now() - started,
              errorCode: "LLM_GATEWAY_MODEL_DENIED",
              ...routingFields,
            });
          }
          throw new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", {
            model,
            reason: assessment.reason ?? "capability-mismatch",
          });
        }
        if (isModelAllowed(model, providerId)) {
          await this.routing.saveBinding(
            stickyKey,
            principal.apiKeyId,
            { providerId, model },
            null,
          );
        }
      }
    }

    return {
      providerId,
      model,
      explicitVariant,
      routingFields,
    };
  }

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
    if (!this.policies) return false;
    const concurrencyLimit = policy?.maxConcurrentRequests ?? null;
    let concurrencyHeld = false;
    if (concurrencyLimit != null && concurrencyLimit > 0) {
      concurrencyHeld = await this.policies.claimConcurrency(
        principal.apiKeyId,
        concurrencyLimit,
      );
      if (!concurrencyHeld) {
        await this.recordLogSafe({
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
    }

    let admitted: boolean;
    try {
      admitted = await this.policies.reserveCall(
        principal.apiKeyId,
        policy?.requestsPerMinute ?? null,
      );
    } catch (err) {
      if (concurrencyHeld) {
        await this.policies.releaseConcurrency(principal.apiKeyId);
      }
      throw err;
    }

    if (!admitted) {
      if (concurrencyHeld) {
        await this.policies.releaseConcurrency(principal.apiKeyId);
      }
      await this.recordLogSafe({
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

  private async estimateSafe(
    model: string,
    promptTokens: number,
    completionTokens: number,
    extraUsage?: CostEstimateExtraUsage,
  ): Promise<CostEstimate> {
    if (!this.budget) {
      return { costMicroUsd: 0, pricingVersion: null, cacheSavingsMicroUsd: 0 };
    }
    try {
      return await this.budget.estimateCostMicroUsd(
        model,
        promptTokens,
        completionTokens,
        extraUsage,
      );
    } catch (err) {
      this.logger.warn(
        `Responses /v1/responses cost estimate failed: ${sanitizeResponsesErrorMessage(err, "estimate error")}`,
      );
      return { costMicroUsd: 0, pricingVersion: null, cacheSavingsMicroUsd: 0 };
    }
  }

  private async recordLogSafe(entry: LlmGatewayLogEntry): Promise<void> {
    if (!this.policies) return;
    try {
      await this.policies.recordLog(entry);
    } catch (err) {
      this.logger.warn(
        `Responses /v1/responses call log failed: ${sanitizeResponsesErrorMessage(err, "log error")}`,
      );
    }
  }

  private async streamResponses(
    req: ResponsesHttpRequestLike,
    res: Response,
    requestedModel: string,
    modelResolved: string,
    aiReq: GatewayChatRequest,
    maskingSession: MaskingRequestSession | null,
    principal: LlmGatewayPrincipal | undefined,
    started: number,
    routingFields: RoutingLogFields,
  ): Promise<void> {
    if (!this.ai) return;

    res.status(HttpStatus.OK);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const encoder = new ResponsesSseEncoder({
      model: modelResolved || requestedModel,
    });
    // Single-pass degenerate loop detection at the controller layer:
    // disable AiService's inner detector (`degenerateLoopGuard: false`) so
    // each token is scanned strictly once rather than twice.
    const loopDetector = new StreamDegenerateLoopDetector();
    const abortController = new AbortController();
    let loopAbortError: LlmStreamDegenerateLoopError | null = null;
    let boundError: ResponsesStreamBoundError | null = null;
    let unsupportedToolError: LlmGatewayError | null = null;
    let upstreamModel = modelResolved || requestedModel;
    let accumulatedText = "";

    const writeFrames = (frames: ResponsesSseFrame[]): void => {
      if (res.writableEnded) return;
      for (const frame of frames) {
        res.write(formatResponsesSseFrame(frame));
      }
    };

    const onClientClose = (): void => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        abortController.abort(new Error("Client disconnected"));
      }
    };
    req?.on?.("close", onClientClose);

    const textUnmasker = maskingSession?.enabled
      ? maskingSession.createStreamingUnmasker()
      : null;

    const checkLoop = (fn: () => void): boolean => {
      if (loopAbortError) return false;
      try {
        fn();
        return true;
      } catch (err) {
        if (isLlmStreamDegenerateLoopError(err)) {
          loopAbortError = err;
          if (!abortController.signal.aborted) {
            abortController.abort(err);
          }
          return false;
        }
        throw err;
      }
    };

    let result: Awaited<ReturnType<AiService["chatMultimodalStream"]>>;

    try {
      writeFrames(encoder.start());

      result = await this.ai.chatMultimodalStream(toAiServiceRequest(aiReq), {
        signal: abortController.signal,
        degenerateLoopGuard: false,
        onDelta: (chunk) => {
          if (boundError || loopAbortError) return;
          if (!checkLoop(() => loopDetector.pushText(chunk))) return;
          const out = textUnmasker ? textUnmasker.push(chunk) : chunk;
          if (!out) return;
          accumulatedText += out;
          try {
            writeFrames(encoder.pushTextDelta(out));
          } catch (err) {
            if (err instanceof ResponsesStreamBoundError) {
              boundError = err;
              if (!abortController.signal.aborted) {
                abortController.abort(err);
              }
              return;
            }
            throw err;
          }
        },
        // Responses text-only bridge: an upstream tool-call delta is a protocol
        // violation (no tools were offered) and must not be silently dropped.
        onToolCallDelta: () => {
          if (!unsupportedToolError) {
            unsupportedToolError = new LlmGatewayError(
              "LLM_GATEWAY_UPSTREAM_ERROR",
              { detail: "上游返回了不受支持的工具调用" },
            );
            if (!abortController.signal.aborted) {
              abortController.abort(unsupportedToolError);
            }
          }
        },
      });

      if (loopAbortError) throw loopAbortError;
      if (boundError) throw boundError;
      if (unsupportedToolError) throw unsupportedToolError;
      loopDetector.flush();

      if (result.model) {
        upstreamModel = result.model;
        encoder.setModel(result.model);
      }

      if (textUnmasker) {
        const flushedText = textUnmasker.flush();
        if (flushedText) {
          accumulatedText += flushedText;
          writeFrames(encoder.pushTextDelta(flushedText));
        }
      }

      const detailedUsage = extractDetailedUsageFromResponse(result.usage);
      const usage = buildResponsesUsage({
        inputTokens: detailedUsage.promptTokens,
        outputTokens: detailedUsage.completionTokens,
        cachedInputTokens: detailedUsage.cachedInputTokens,
        reasoningTokens: detailedUsage.reasoningTokens,
      });
      writeFrames(encoder.finish({ text: accumulatedText, usage }));

      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      const effectiveErr =
        loopAbortError ?? boundError ?? unsupportedToolError ?? err;
      const classified = classifyResponsesError(effectiveErr);
      this.logger.warn(
        `Responses /v1/responses stream error [${classified.type}/${classified.code}]: ${classified.message}`,
      );
      if (!res.writableEnded) {
        try {
          writeFrames(
            encoder.fail({
              code: classified.code,
              message: classified.message,
              type: classified.type,
            }),
          );
          res.end();
        } catch {
          // Bound / client-closed: cannot emit another frame safely; just end.
          try {
            res.end();
          } catch {
            // Client already closed connection; ignore.
          }
        }
      }
      if (principal && this.policies) {
        const errCode =
          effectiveErr instanceof LlmGatewayError
            ? effectiveErr.errorCode
            : isLlmStreamDegenerateLoopError(effectiveErr)
              ? effectiveErr.code
              : effectiveErr instanceof ResponsesStreamBoundError
                ? effectiveErr.code
                : "LLM_GATEWAY_UPSTREAM_ERROR";
        await this.recordLogSafe({
          apiKeyId: principal.apiKeyId,
          modelRequested: requestedModel,
          modelResolved: upstreamModel,
          status: "error",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: errCode,
          ...routingFields,
        });
      }
      return;
    } finally {
      if (typeof req?.off === "function") {
        req.off("close", onClientClose);
      } else if (typeof req?.removeListener === "function") {
        req.removeListener("close", onClientClose);
      }
    }

    if (principal && this.policies) {
      const detailedUsage = extractDetailedUsageFromResponse(result.usage);
      const pricingRef =
        result.provider && !upstreamModel.includes("/")
          ? `${result.provider}/${upstreamModel}`
          : routingFields.providerId && !upstreamModel.includes("/")
            ? `${routingFields.providerId}/${upstreamModel}`
            : upstreamModel;
      const estimate = await this.estimateSafe(
        pricingRef,
        detailedUsage.promptTokens,
        detailedUsage.completionTokens,
        {
          cachedInputTokens: detailedUsage.cachedInputTokens,
          cacheWriteTokens: detailedUsage.cacheWriteTokens,
          reasoningTokens: detailedUsage.reasoningTokens,
        },
      );
      await this.recordLogSafe({
        apiKeyId: principal.apiKeyId,
        modelRequested: requestedModel,
        modelResolved: upstreamModel,
        status: "ok",
        promptTokens: detailedUsage.promptTokens,
        completionTokens: detailedUsage.completionTokens,
        cachedInputTokens: detailedUsage.cachedInputTokens,
        cacheWriteTokens: detailedUsage.cacheWriteTokens,
        reasoningTokens: detailedUsage.reasoningTokens,
        latencyMs: Date.now() - started,
        errorCode: null,
        costMicroUsd: estimate.costMicroUsd,
        cacheSavingsMicroUsd: estimate.cacheSavingsMicroUsd ?? 0,
        pricingVersion: estimate.pricingVersion,
        ...routingFields,
      });
    }
  }
}
