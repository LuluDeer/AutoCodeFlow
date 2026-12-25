import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  BlockSessionGoalDto,
  CreateSessionGoalDto,
  ReplaceSessionGoalDto,
  SessionGoalActionDto,
  UpdateSessionGoalDto,
} from "./dto/session-goal.dto";
import {
  AgentSessionGoalService,
  type SessionGoalAdmitResult,
  type SessionGoalView,
} from "./session-goal.service";

/**
 * Wave 21（w21-session-goal）：会话级目标 HTTP 面。
 *
 * 路由段 `/api/agent/session-goal`：
 *  - GET    /:sessionId                 → 当前目标视图（无目标返回 null）
 *  - POST   /:sessionId                 → 首建（已存在 409）
 *  - PUT    /:sessionId                 → 有则替换、无则首建
 *  - PATCH  /:sessionId                 → 改 objective / maxGoalRounds（revision CAS）
 *  - DELETE /:sessionId                 → 清除（revision CAS）
 *  - POST   /:sessionId/pause|resume|block|complete → 状态机转移
 *  - POST   /:sessionId/admit-round     → 轮次准入（active 且未到 cap 才 admitted）
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard，角色放行 ADMIN/USER；行级归属由
 * service 层 `assertAgentSessionAccess(viewer, session)` 校验（非本人同形 404）。
 */
@ApiTags("Agent Session Goals")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-goal")
export class AgentSessionGoalController {
  constructor(private readonly goals: AgentSessionGoalService) {}

  @Get(":sessionId")
  @ApiOperation({ summary: "读取会话级目标（无目标返回 null）" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "会话级目标视图或 null" })
  get(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView | null> {
    return this.goals.get(sessionId, user);
  }

  @Post(":sessionId")
  @ApiOperation({ summary: "为会话创建会话级目标（首建，已存在 409）" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "创建后的会话级目标视图" })
  create(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: CreateSessionGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.create(sessionId, dto, user);
  }

  @Put(":sessionId")
  @ApiOperation({ summary: "创建或替换会话级目标（已有目标走 revision CAS）" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "创建或替换后的会话级目标视图" })
  put(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ReplaceSessionGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.upsert(sessionId, dto, user);
  }

  @Patch(":sessionId")
  @ApiOperation({
    summary: "更新会话级目标的 objective / maxGoalRounds（CAS）",
  })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "更新后的会话级目标视图" })
  patch(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: UpdateSessionGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.patch(sessionId, dto, user);
  }

  @Delete(":sessionId")
  @HttpCode(204)
  @ApiOperation({ summary: "清除会话级目标（revision CAS 删除）" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  async clear(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SessionGoalActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.goals.clear(sessionId, dto ?? {}, user);
  }

  @Post(":sessionId/pause")
  @HttpCode(200)
  @ApiOperation({ summary: "暂停会话级目标：active → paused" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "暂停后的会话级目标视图" })
  pause(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SessionGoalActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.pause(sessionId, dto ?? {}, user);
  }

  @Post(":sessionId/resume")
  @HttpCode(200)
  @ApiOperation({ summary: "恢复会话级目标：paused | blocked → active" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "恢复后的会话级目标视图" })
  resume(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SessionGoalActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.resume(sessionId, dto ?? {}, user);
  }

  @Post(":sessionId/block")
  @HttpCode(200)
  @ApiOperation({
    summary: "阻塞会话级目标：active → blocked（带 blockedReason）",
  })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "阻塞后的会话级目标视图" })
  block(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: BlockSessionGoalDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.block(sessionId, dto, user);
  }

  @Post(":sessionId/complete")
  @HttpCode(200)
  @ApiOperation({ summary: "完成会话级目标：active → complete" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "完成后的会话级目标视图" })
  complete(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SessionGoalActionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalView> {
    return this.goals.complete(sessionId, dto ?? {}, user);
  }

  @Post(":sessionId/admit-round")
  @HttpCode(200)
  @ApiOperation({
    summary: "轮次准入：仅 active 且未达 maxGoalRounds 时 admitted",
  })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "admitted true 或 admitted false + reason" })
  admitRound(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionGoalAdmitResult> {
    return this.goals.admitRound(sessionId, user);
  }
}
