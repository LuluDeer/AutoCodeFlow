import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { AgentTraceWaterfallService } from "./agent-trace-waterfall.service";
import { SessionTraceWaterfallResponseDto } from "./dto/trace-waterfall.dto";

/**
 * W49-8：端到端会话执行瀑布图与瓶颈剖析器独立只读控制器（零迁移）。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET /api/agent/sessions/:sessionId/trace-waterfall`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 *  - 服务层强制经 `assertAgentSessionAccess` 做会话属主校验（非属主与不存在同形 404）；
 *  - 纯只读端点，不改写任何状态。
 */
@ApiTags("Agent Diagnostics")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId")
export class AgentTraceWaterfallController {
  constructor(private readonly waterfall: AgentTraceWaterfallService) {}

  @Get("trace-waterfall")
  @ApiOperation({
    summary:
      "获取端到端会话执行瀑布图与瓶颈剖析（LLM TTFT/生成、工具/MCP、审批等待、子代理委派）",
    description:
      "将单次会话的 ai_usage_ledger、agent_tool_calls、agent_approvals 与子代理委派会话合成为统一时间轴 Span 列表，并计算六维耗时拆解、最长关键路径与头号瓶颈 Span。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionTraceWaterfallResponseDto,
    description: "统一时间轴 Span 列表、耗时拆解与瓶颈剖析结果",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权访问" })
  getTraceWaterfall(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTraceWaterfallResponseDto> {
    return this.waterfall.getSessionTraceWaterfall(sessionId, user ?? null);
  }
}
