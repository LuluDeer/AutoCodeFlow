import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
 * W4-1：OpenAI 兼容网关面。
 *
 * 对外路径：`/api/v1/chat/completions`、`/api/v1/models`（全局前缀 `/api`）。
 * 鉴权：`Authorization: Bearer <acf_...>`，由 `LlmGatewayKeyGuard` 校验；
 * 全局 JWT 闸已用 `@Public()` 跳过。模型白名单 / 每分钟限额 / 台账在本层落。
 */
@ApiTags("LLM 网关")
@ApiBearerAuth()
@Controller("v1")
@Public()
@UseGuards(LlmGatewayKeyGuard)
@UseFilters(LlmGatewayExceptionFilter)
export class LlmGatewayController {
  constructor(
    private readonly ai: AiService,
    private readonly aliases: LlmGatewayAliasService,
    private readonly policies: LlmGatewayPolicyService,
  ) {}

  @Post("chat/completions")
  @WriteGuard("llm-gateway", {
    scope: "token",
    reason:
      "OpenAI 兼容机器面：@Public() 跳过全局 JWT，由 LlmGatewayKeyGuard 校验 acf_ API Key 并执行网关白名单与配额策略",
  })
  @ApiOperation({ summary: "OpenAI 兼容聊天补全（非流式 / SSE 流式）" })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: 200, type: ChatCompletionResponseDto })
  async chatCompletions(
    @Req() req: { gatewayPrincipal: LlmGatewayPrincipal },
    @Res() res: Response,
    @Body() body: ChatCompletionRequestDto,
  ): Promise<void> {
    const principal = req.gatewayPrincipal;
    const started = Date.now();
    const modelRequested = (body.model ?? "").trim();

    try {
      const policy = await this.policies.getPolicy(principal.apiKeyId);
      const resolved = await this.aliases.resolve(modelRequested);
      const modelResolved = resolved.model;

      const allowed = policy?.allowedModels;
      if (allowed && allowed.length > 0 && !allowed.includes(resolved.model)) {
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved,
          status: "denied",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: "LLM_GATEWAY_MODEL_DENIED",
        });
        throw new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", {
          model: resolved.model,
        });
      }

      const admitted = await this.policies.reserveCall(
        principal.apiKeyId,
        policy?.requestsPerMinute ?? null,
      );
      if (!admitted) {
        await this.policies.recordLog({
          apiKeyId: principal.apiKeyId,
          modelRequested,
          modelResolved,
          status: "rate_limited",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: Date.now() - started,
          errorCode: "LLM_GATEWAY_RATE_LIMITED",
        });
        throw new LlmGatewayError("LLM_GATEWAY_RATE_LIMITED");
      }

      const messages = mapOpenAiMessages(body.messages);
      const aiReq: MultimodalRequest = {
        messages,
        purpose: "agent",
        provider: resolved.providerId
          ? `${resolved.providerId}/${resolved.model}`
          : undefined,
        maxTokens: body.max_tokens,
      };

      if (body.stream) {
        await this.streamChat(
          res,
          principal,
          modelRequested,
          modelResolved,
          aiReq,
          started,
        );
        return;
      }

      const result = await this.ai.chatMultimodal(aiReq);
      await this.policies.recordLog({
        apiKeyId: principal.apiKeyId,
        modelRequested,
        modelResolved: result.model,
        status: "ok",
        promptTokens: result.usage.tokensIn,
        completionTokens: result.usage.tokensOut,
        latencyMs: Date.now() - started,
        errorCode: null,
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
    } catch (err) {
      throw await this.handleCallError(err, principal, modelRequested, started);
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

    await this.policies.recordLog({
      apiKeyId: principal.apiKeyId,
      modelRequested,
      modelResolved: upstreamModel,
      status: "ok",
      promptTokens: result.usage.tokensIn,
      completionTokens: result.usage.tokensOut,
      latencyMs: Date.now() - started,
      errorCode: null,
    });
  }

  private async handleCallError(
    err: unknown,
    principal: LlmGatewayPrincipal,
    modelRequested: string,
    started: number,
  ): Promise<unknown> {
    if (err instanceof LlmGatewayError) {
      if (
        err.errorCode !== "LLM_GATEWAY_MODEL_DENIED" &&
        err.errorCode !== "LLM_GATEWAY_RATE_LIMITED"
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
    });
    return new LlmGatewayError("LLM_GATEWAY_UPSTREAM_ERROR", {
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}
