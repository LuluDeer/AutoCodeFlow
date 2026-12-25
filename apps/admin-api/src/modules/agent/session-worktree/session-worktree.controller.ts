import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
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
  CreateSessionWorktreeDto,
  ListSessionWorktreesQueryDto,
} from "./dto/session-worktree.dto";
import { AgentSessionWorktree } from "./entities/agent-session-worktree.entity";
import { AgentSessionWorktreeService } from "./session-worktree.service";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树 REST 面。
 *
 * 权限：class 级 JwtAuthGuard + Roles(ADMIN, USER)；数据归属在 service 层用
 * `assertAgentSessionAccess(viewer, session)` 校验（ADMIN 全量，USER 仅本人
 * 创建的会话；非本人与不存在同形 404，不泄露存在性）。
 */
@ApiTags("Agent Session Worktrees")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-worktrees")
export class AgentSessionWorktreeController {
  constructor(private readonly worktrees: AgentSessionWorktreeService) {}

  @Post()
  @ApiOperation({ summary: "为会话创建隔离工作树（已有 active 时幂等返回）" })
  @ApiCreatedResponse({ description: "创建后的工作树视图" })
  create(
    @Body() dto: CreateSessionWorktreeDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionWorktree> {
    return this.worktrees.create(dto.sessionId, dto, user);
  }

  @Get()
  @ApiOperation({ summary: "列出会话的工作树（含已移除的软删记录）" })
  @ApiOkResponse({ description: "工作树视图列表" })
  list(
    @Query() query: ListSessionWorktreesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionWorktree[]> {
    return this.worktrees.list(query.sessionId, user);
  }

  @Delete(":id")
  @ApiOperation({ summary: "移除工作树并把记录软删为 removed" })
  @ApiOkResponse({ description: "移除后的工作树视图" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionWorktree> {
    return this.worktrees.remove(id, user);
  }
}
