import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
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
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { ContextPinsService } from "./context-pins.service";
import {
  PackPreviewDto,
  PackPreviewResponseDto,
  SessionBreakdownQueryDto,
  SessionBreakdownResponseDto,
  UpdateContextPinsDto,
  UpdateContextPinsResponseDto,
} from "./dto/context-pins.dto";

/**
 * 上下文预算置顶、分层 token 拆解与多窗口智能装箱模拟 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`，静态路由声明在参数路由之前）：
 *  - `POST /api/agent/context-pins/pack-preview`
 *  - `GET  /api/agent/context-pins/sessions/:sessionId/breakdown`
 *  - `PUT  /api/agent/context-pins/sessions/:sessionId/pins`
 *
 * 鉴权说明：
 *  - 整类使用 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，不使用 `@WriteGuard`；
 *  - `pack-preview`（带 `sessionId`）与 `GET breakdown` 在服务层执行读归属校验
 *    `assertAgentSessionAccess(user ?? null, session, { mode: "read" })`；
 *  - `PUT pins` 在服务层执行写归属校验 `assertAgentSessionOperate(user ?? null, session)`，
 *    无权与不存在统一返回同形 404（`AGENT_SESSION_NOT_FOUND`）。
 */
@ApiTags("Agent Context Pins")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/context-pins")
export class ContextPinsController {
  constructor(private readonly contextPins: ContextPinsService) {}

  @Post("pack-preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "多窗口上下文智能装箱模拟（32k / 64k / 128k / 200k）",
    description:
      "按严格优先级（pinned > system > recent_turns > kb_rag > old_tool_outputs）对既有会话（读归属校验，支持 pinsOverride 干跑）或内联条目执行多窗口装箱模拟，返回每条目的 survive / truncated / evicted 结论、余量与利用率。",
  })
  @ApiBody({ type: PackPreviewDto })
  @ApiOkResponse({
    type: PackPreviewResponseDto,
    description: "多窗口装箱模拟与 8 层 token 拆解结果",
  })
  @ApiBadRequestResponse({
    description: "既未提供 sessionId 也未提供 items，或窗口/条目参数越界",
  })
  @ApiNotFoundResponse({
    description: "指定的 sessionId 不存在或当前用户无权读取",
  })
  packPreview(
    @Body() dto: PackPreviewDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<PackPreviewResponseDto> {
    return this.contextPins.packPreview(dto, user ?? null);
  }

  @Get("sessions/:sessionId/breakdown")
  @ApiOperation({
    summary: "查看会话 8 层上下文 token 拆解、置顶项与多窗口存活汇总",
    description:
      "校验会话读归属后，拆解 systemPrompt / workspaceRules / toolSchemas / pinnedContext / kbRag / conversationHistory / toolOutputs / reservedOutput 八层估算 token，并附当前已脱敏置顶项与 32k/64k/128k/200k 装箱汇总。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: SessionBreakdownResponseDto,
    description: "会话 8 层 token 拆解、置顶清单与多窗口存活汇总",
  })
  @ApiBadRequestResponse({
    description: "sessionId UUID 格式非法或 reservedOutputTokens 越界",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无权读取",
  })
  getSessionBreakdown(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: SessionBreakdownQueryDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionBreakdownResponseDto> {
    return this.contextPins.getSessionBreakdown(
      sessionId,
      query ?? {},
      user ?? null,
    );
  }

  @Put("sessions/:sessionId/pins")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "原子更新会话置顶上下文列表（零迁移，上限 20 项，自动脱敏）",
    description:
      "校验写归属（仅原发起人或 ADMIN）后，对置顶条目执行格式校验与 sanitizeSecrets 脱敏，通过单语句 jsonb_set 原子写入 agent_sessions.contextJson.pinnedContextItems 并落 agent_context.pins_update 审计日志。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: UpdateContextPinsDto })
  @ApiOkResponse({
    type: UpdateContextPinsResponseDto,
    description: "已脱敏持久化的置顶项与最新 8 层 token 拆解结果",
  })
  @ApiBadRequestResponse({
    description:
      "置顶数量超过 20、存在重复 id、正文超过 8000 字符或枚举字段非法",
  })
  @ApiNotFoundResponse({
    description: "目标会话不存在或当前用户无写权限",
  })
  updateSessionPins(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: UpdateContextPinsDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<UpdateContextPinsResponseDto> {
    return this.contextPins.updateSessionPins(sessionId, dto, user ?? null);
  }
}
