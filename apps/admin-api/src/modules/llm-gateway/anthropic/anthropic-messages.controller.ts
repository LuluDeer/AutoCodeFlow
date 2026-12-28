// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1077 > 900、createMessage@L288 函数体 335 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  HttpCode,
  HttpException,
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
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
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
import { toAiServiceRequest } from "../llm-gateway.openai";
import {
  LlmMaskingService,
  type MaskingRequestSession,
} from "../masking/llm-masking.service";
import { StreamingUnmasker } from "../masking/reversible-masker.util";
import {
  AnthropicMessagesRequestDto,
  type AnthropicErrorType,
  type CanonicalAnthropicChatRequest,
} from "./anthropic-protocol.types";
import {
  AnthropicSseStreamEncoder,
  buildAnthropicErrorBody,
  buildAnthropicMessageResponse,
  clampReasoningEffort,
  extractGatewayCredential,
  formatAnthropicSseFrame,
  translateAnthropicRequest,
} from "./anthropic-translator.util";

export { extractGatewayCredential };

export interface AnthropicHttpRequestLike {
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

const MAX_ERROR_MESSAGE_LENGTH = 500;
const GATEWAY_KEY_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;
const X_API_KEY_HEADER_RE = /(x-api-key\s*[:=]\s*)\S+/gi;

function sanitizeErrorMessage(err: unknown, fallback: string): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const preScrubbed = trimmed
    .replace(GATEWAY_KEY_RE, "[REDACTED]")
    .replace(X_API_KEY_HEADER_RE, "$1[REDACTED]");
  return sanitizeSecrets(preScrubbed, { maxLength: MAX_ERROR_MESSAGE_LENGTH });
}

export function classifyAnthropicError(err: unknown): {
  status: number;
  type: AnthropicErrorType;
  message: string;
} {
  if (isLlmStreamDegenerateLoopError(err)) {
    return {
      status: HttpStatus.BAD_GATEWAY,
      type: "api_error",
      message: sanitizeErrorMessage(
        err,
        "Upstream stream aborted due to degenerate repetition",
      ),
    };
  }

  if (err instanceof LlmGatewayError) {
    const status = err.getStatus();
    let type: AnthropicErrorType = "invalid_request_error";
    switch (err.errorCode) {
      case "LLM_GATEWAY_KEY_INVALID":
        type = "authentication_error";
        break;
      case "LLM_GATEWAY_POLICY_DISABLED":
      case "LLM_GATEWAY_MODEL_DENIED":
      case "LLM_BUDGET_FORBIDDEN":
      case "MODEL_ROUTING_FORBIDDEN":
        type = "permission_error";
        break;
      case "LLM_GATEWAY_RATE_LIMITED":
      case "LLM_BUDGET_EXCEEDED":
        type = "rate_limit_error";
        break;
      case "LLM_GATEWAY_TARGET_UNKNOWN":
      case "MODEL_ROUTING_ALIAS_NOT_FOUND":
        type = status === 404 ? "not_found_error" : "invalid_request_error";
        break;
      case "LLM_GATEWAY_UPSTREAM_ERROR":
        type = "api_error";
        break;
      default:
        type = status >= 500 ? "api_error" : "invalid_request_error";
        break;
    }
    return {
      status,
      type,
      message: sanitizeErrorMessage(err, "Invalid Anthropic gateway request"),
    };
  }

  if (err instanceof HttpException) {
    const status = err.getStatus();
    const type: AnthropicErrorType =
      status === 401
        ? "authentication_error"
        : status === 403
          ? "permission_error"
          : status === 404
            ? "not_found_error"
            : status === 429
              ? "rate_limit_error"
              : status === 529
                ? "overloaded_error"
                : status >= 500
                  ? "api_error"
                  : "invalid_request_error";
    return {
      status,
      type,
      message: sanitizeErrorMessage(err, "Gateway request failed"),
    };
  }

  return {
    status: HttpStatus.BAD_GATEWAY,
    type: "api_error",
    message: sanitizeErrorMessage(err, "Upstream model call failed"),
  };
}

/**
 * Local exception filter for `/api/v1/messages` so guard / pipe / controller
 * errors always return Anthropic wire format `{ type: "error", error: { type, message } }`.
 */
@Catch()
export class AnthropicMessagesExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<{
      headersSent?: boolean;
      writableEnded?: boolean;
      end?: () => void;
      status: (code: number) => { json: (body: unknown) => void };
    }>();
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.end?.();
      }
      return;
    }
    const classified = classifyAnthropicError(exception);
    res
      .status(classified.status)
      .json(buildAnthropicErrorBody(classified.type, classified.message));
  }
}

function stickyKeyOf(
  req: AnthropicHttpRequestLike,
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
 * Anthropic `/v1/messages` multi-protocol gateway bridge.
 *
 * Exposes `POST /api/v1/messages` (under the global `/api` prefix), authenticated
 * identically to `LlmGatewayController` via `@Public()` + `LlmGatewayKeyGuard`
 * (`x-api-key: acf_*` or `Authorization: Bearer acf_*`), enforcing key policy
 * (`enabled`, `allowedModels`), routing capability/sticky checks, spend budget
 * caps, rate & concurrency limits, reversible PII/secret masking, usage/cost
 * ledger logging, and single-pass stream degenerate-loop protection.
 */
@ApiTags("LLM 网关")
@ApiBearerAuth()
@Controller("v1/messages")
@Public()
@UseGuards(LlmGatewayKeyGuard)
@UseFilters(AnthropicMessagesExceptionFilter)
export class AnthropicMessagesController {
  private readonly logger = new Logger(AnthropicMessagesController.name);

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
      "Anthropic /v1/messages gateway endpoint authenticated via LlmGatewayKeyGuard (x-api-key or Bearer acf_*)",
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Anthropic /v1/messages compatible multi-protocol gateway endpoint",
  })
  @ApiResponse({
    status: 200,
    description:
      "Anthropic message JSON response or text/event-stream SSE event sequence",
  })
  async createMessage(
    @Body() body: AnthropicMessagesRequestDto,
    @Req() req: AnthropicHttpRequestLike,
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
      decisionTrace: { protocol: "anthropic_messages" },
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

      const translated = translateAnthropicRequest(body);

      if (!this.ai) {
        res
          .status(HttpStatus.SERVICE_UNAVAILABLE)
          .json(
            buildAnthropicErrorBody(
              "api_error",
              "AI service is currently unavailable",
            ),
          );
        return;
      }

      const features = extractMessageFeatures(translated.request.messages);
      const target = await this.resolveTarget(
        req,
        translated.model,
        translated.userId,
        translated.request.messages,
        {
          estimatedPromptTokens: features.estimatedPromptTokens,
          maxTokens: translated.request.maxTokens,
          hasVision: features.hasVision,
          hasTools: (translated.request.tools?.length ?? 0) > 0,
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

      let outboundMessages = translated.request.messages;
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
            const safeReason = sanitizeErrorMessage(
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
            maxTokens: translated.request.maxTokens,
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

      // `provider-ref.ts` accepts `low | medium | high` as `#variant`; clamp `max` -> `high`.
      const variantSuffix = target.explicitVariant
        ? `#${target.explicitVariant}`
        : translated.reasoningEffort
          ? `#${clampReasoningEffort(translated.reasoningEffort, "high")}`
          : "";
      const resolvedProvider = target.providerId
        ? `${target.providerId}/${target.model}${variantSuffix}`
        : undefined;

      const canonicalReq: CanonicalAnthropicChatRequest = {
        ...translated.request,
        messages: outboundMessages,
        ...(resolvedProvider ? { provider: resolvedProvider } : {}),
        ...(translated.userId ? { stickyKey: translated.userId } : {}),
      };

      if (translated.stream) {
        await this.streamMessages(
          req,
          res,
          translated.model,
          target.model,
          canonicalReq,
          maskingSession,
          principal,
          started,
          routingFields,
        );
        return;
      }

      const result = await this.ai.chatMultimodal(
        toAiServiceRequest(canonicalReq),
      );
      const rawReasoning =
        typeof (result as { reasoning?: unknown }).reasoning === "string"
          ? ((result as { reasoning?: string }).reasoning as string)
          : undefined;
      const restoredContent = maskingSession?.enabled
        ? maskingSession.unmaskText(result.content)
        : result.content;
      const restoredReasoning =
        rawReasoning && maskingSession?.enabled
          ? maskingSession.unmaskText(rawReasoning)
          : rawReasoning;
      const restoredToolCalls = maskingSession?.enabled
        ? maskingSession.unmaskToolCalls(result.toolCalls)
        : result.toolCalls;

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

      const responsePayload = buildAnthropicMessageResponse({
        model: resolvedModelName,
        content: restoredContent,
        ...(restoredReasoning ? { reasoning: restoredReasoning } : {}),
        ...(restoredToolCalls ? { toolCalls: restoredToolCalls } : {}),
        maxTokens: canonicalReq.maxTokens,
        usage: {
          tokensIn: detailedUsage.promptTokens,
          tokensOut: detailedUsage.completionTokens,
          ...(detailedUsage.cachedInputTokens > 0
            ? { cachedTokens: detailedUsage.cachedInputTokens }
            : {}),
          ...(detailedUsage.cacheWriteTokens > 0
            ? { cacheCreationTokens: detailedUsage.cacheWriteTokens }
            : {}),
        },
      });

      res.status(HttpStatus.OK).json(responsePayload);
    } catch (err) {
      if (principal && this.policies) {
        const errCode =
          err instanceof LlmGatewayError
            ? err.errorCode
            : "LLM_GATEWAY_UPSTREAM_ERROR";
        if (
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
            errorCode: errCode,
            ...routingFields,
          });
        }
      }

      const classified = classifyAnthropicError(err);
      this.logger.warn(
        `Anthropic /v1/messages error [${classified.status}/${classified.type}]: ${classified.message}`,
      );
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      res
        .status(classified.status)
        .json(buildAnthropicErrorBody(classified.type, classified.message));
    } finally {
      if (concurrencyHeld && principal && this.policies) {
        try {
          await this.policies.releaseConcurrency(principal.apiKeyId);
        } catch (releaseErr) {
          this.logger.warn(
            `Anthropic /v1/messages concurrency release failed: ${sanitizeErrorMessage(releaseErr, "release error")}`,
          );
        }
      }
      maskingSession?.destroy();
    }
  }

  private async resolveTarget(
    req: AnthropicHttpRequestLike,
    requestedModel: string,
    userId: string | undefined,
    messages: CanonicalAnthropicChatRequest["messages"],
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
          `Alias lookup skipped for "${requestedModel}": ${sanitizeErrorMessage(err, "alias error")}`,
        );
      }
    }

    let routingFields: RoutingLogFields = {
      routingVariant,
      routingReason,
      providerId,
      keyFingerprint,
      decisionTrace: {
        protocol: "anthropic_messages",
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
        `Anthropic /v1/messages cost estimate failed: ${sanitizeErrorMessage(err, "estimate error")}`,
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
        `Anthropic /v1/messages call log failed: ${sanitizeErrorMessage(err, "log error")}`,
      );
    }
  }

  private async streamMessages(
    req: AnthropicHttpRequestLike,
    res: Response,
    requestedModel: string,
    modelResolved: string,
    canonicalReq: CanonicalAnthropicChatRequest,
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

    const encoder = new AnthropicSseStreamEncoder({ model: requestedModel });
    // Single-pass degenerate loop detection at the controller layer:
    // disable AiService's inner detector (`degenerateLoopGuard: false`) so
    // each token is scanned strictly once rather than twice.
    const loopDetector = new StreamDegenerateLoopDetector();
    const abortController = new AbortController();
    let loopAbortError: LlmStreamDegenerateLoopError | null = null;
    let upstreamModel = modelResolved || requestedModel;

    const writeFrames = (frames: ReturnType<typeof encoder.start>): void => {
      if (res.writableEnded) return;
      for (const frame of frames) {
        res.write(formatAnthropicSseFrame(frame));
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
    const reasoningUnmasker = maskingSession?.enabled
      ? maskingSession.createStreamingUnmasker()
      : null;
    const toolArgUnmaskers = new Map<number, StreamingUnmasker>();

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

      result = await this.ai.chatMultimodalStream(
        toAiServiceRequest(canonicalReq),
        {
          signal: abortController.signal,
          degenerateLoopGuard: false,
          onReasoningDelta: (chunk) => {
            if (!checkLoop(() => loopDetector.pushReasoning(chunk))) return;
            const out = reasoningUnmasker
              ? reasoningUnmasker.push(chunk)
              : chunk;
            if (out) {
              writeFrames(encoder.pushReasoningDelta(out));
            }
          },
          onDelta: (chunk) => {
            if (!checkLoop(() => loopDetector.pushText(chunk))) return;
            const out = textUnmasker ? textUnmasker.push(chunk) : chunk;
            if (out) {
              writeFrames(encoder.pushTextDelta(out));
            }
          },
          onToolCallDelta: (tcDelta) => {
            if (
              typeof tcDelta.argumentsDelta === "string" &&
              tcDelta.argumentsDelta.length > 0 &&
              !checkLoop(() =>
                loopDetector.pushToolCallArgs(
                  tcDelta.argumentsDelta as string,
                  tcDelta.index,
                ),
              )
            ) {
              return;
            }

            if (
              !maskingSession?.enabled ||
              tcDelta.argumentsDelta === undefined
            ) {
              writeFrames(encoder.pushToolCallDelta(tcDelta));
              return;
            }

            let argUnmasker = toolArgUnmaskers.get(tcDelta.index);
            if (!argUnmasker) {
              argUnmasker = maskingSession.ctx
                ? new StreamingUnmasker(maskingSession.ctx, {
                    jsonStringEscape: true,
                  })
                : maskingSession.createStreamingUnmasker();
              toolArgUnmaskers.set(tcDelta.index, argUnmasker);
            }
            const outArgs = argUnmasker.push(tcDelta.argumentsDelta);
            if (outArgs || tcDelta.id || tcDelta.name) {
              writeFrames(
                encoder.pushToolCallDelta({
                  ...tcDelta,
                  argumentsDelta: outArgs,
                }),
              );
            }
          },
        },
      );

      if (loopAbortError) {
        throw loopAbortError;
      }
      loopDetector.flush();

      if (result.model) {
        upstreamModel = result.model;
        encoder.setModel(result.model);
      }

      if (reasoningUnmasker) {
        const flushedReasoning = reasoningUnmasker.flush();
        if (flushedReasoning) {
          writeFrames(encoder.pushReasoningDelta(flushedReasoning));
        }
      }
      if (textUnmasker) {
        const flushedText = textUnmasker.flush();
        if (flushedText) {
          writeFrames(encoder.pushTextDelta(flushedText));
        }
      }
      for (const [index, argUnmasker] of toolArgUnmaskers.entries()) {
        const flushedArgs = argUnmasker.flush();
        if (flushedArgs) {
          writeFrames(
            encoder.pushToolCallDelta({
              index,
              argumentsDelta: flushedArgs,
            }),
          );
        }
      }

      const detailedUsage = extractDetailedUsageFromResponse(result.usage);
      writeFrames(
        encoder.finish({
          toolCalls: result.toolCalls,
          maxTokens: canonicalReq.maxTokens,
          usage: {
            tokensIn: detailedUsage.promptTokens,
            tokensOut: detailedUsage.completionTokens,
            ...(detailedUsage.cachedInputTokens > 0
              ? { cachedTokens: detailedUsage.cachedInputTokens }
              : {}),
            ...(detailedUsage.cacheWriteTokens > 0
              ? { cacheCreationTokens: detailedUsage.cacheWriteTokens }
              : {}),
          },
        }),
      );

      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      const effectiveErr = loopAbortError ?? err;
      const classified = classifyAnthropicError(effectiveErr);
      this.logger.warn(
        `Anthropic /v1/messages stream error [${classified.type}]: ${classified.message}`,
      );
      if (!res.writableEnded) {
        try {
          res.write(
            formatAnthropicSseFrame(
              encoder.error(classified.type, classified.message),
            ),
          );
          res.end();
        } catch {
          // Client already closed connection; ignore write failure.
        }
      }
      if (principal && this.policies) {
        const errCode =
          effectiveErr instanceof LlmGatewayError
            ? effectiveErr.errorCode
            : isLlmStreamDegenerateLoopError(effectiveErr)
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
