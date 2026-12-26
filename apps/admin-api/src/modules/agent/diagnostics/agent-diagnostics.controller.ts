import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { SkipTimeout } from "../../../common/decorators/skip-timeout.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { AgentLlmTraceService } from "./agent-llm-trace.service";
import { AgentReplayDryRunService } from "./agent-replay-dry-run.service";
import {
  ReplayDryRunDto,
  ReplayDryRunResponseDto,
  SessionLlmTraceResponseDto,
} from "./dto/agent-diagnostics.dto";

/**
 * W47-6（E7）：会话级 LLM 调用 Trace 检查器与无副作用 What-If 回放对比 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET  /api/agent/sessions/:sessionId/llm-trace`
 *  - `POST /api/agent/sessions/:sessionId/replay-dry-run`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 *  - 读面端点在 `AgentLlmTraceService` 内复用 `assertAgentSessionAccess`（非属主同形 404）；
 *  - 写面端点声明 `@WriteGuard("agent-session", { scope: "ownership" })`，服务层执行
 *    写面归属校验并落 `agent-session:write` 断言证据。
 */
@ApiTags("Agent Diagnostics")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId")
export class AgentDiagnosticsController {
  constructor(
    private readonly llmTrace: AgentLlmTraceService,
    private readonly replayDryRunService: AgentReplayDryRunService,
  ) {}

  @Get("llm-trace")
  @ApiOperation({
    summary:
      "查看会话级底层 LLM 调用 Trace（TTFT / 输出 TPS / 缓存命中 / 重试跳数 / 估算费用）",
    description:
      "聚合该会话的 ai_usage_ledger 记录与 agent_steps 摘要；outputTps 严格按 generationDurationMs 计算，绝不混用总延迟。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionLlmTraceResponseDto,
    description: "会话级 LLM Trace 汇总与逐轮调用明细",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权访问" })
  getLlmTrace(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionLlmTraceResponseDto> {
    return this.llmTrace.getSessionLlmTrace(sessionId, user ?? null);
  }

  @Post("replay-dry-run")
  @SkipTimeout()
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session", { scope: "ownership" })
  @ApiOperation({
    summary:
      "无副作用 What-If 对比回放（切换模型/温度/提示词，禁用全部工具执行）",
    description:
      "从历史 agent_steps 只读重建截至 upToStepSeq 的脱敏消息，发起一次 tools=[] 的隔离单轮预测调用，并与原历史回复并排对比；绝不改写原会话或执行任何工具。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: ReplayDryRunDto })
  @ApiOkResponse({
    type: ReplayDryRunResponseDto,
    description:
      "What-If 隔离预测与原始历史回复的并排对比结果（未配置模型时返回结构化预览与不可用说明）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（upToStepSeq 不存在或 overrideProviderRef / overrideTemperature 越界）",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权操作" })
  replayDryRun(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ReplayDryRunDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ReplayDryRunResponseDto> {
    return this.replayDryRunService.replayDryRun(sessionId, dto, user ?? null);
  }
}
