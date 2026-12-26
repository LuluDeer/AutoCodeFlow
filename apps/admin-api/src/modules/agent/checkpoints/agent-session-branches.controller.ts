import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentCheckpointService } from "./agent-checkpoint.service";
import { AgentSessionBranchesResponseDto } from "./dto/agent-checkpoint.dto";

/**
 * 会话兄弟分支读面：`GET /api/agent/sessions/:id/branches`。
 *
 * 归属校验与既有会话/检查点读面一致（ADMIN 全量；USER 仅本人或交接可见会话），
 * 越权或不存在同形返回 404（AGENT_SESSION_NOT_FOUND）。
 */
@ApiTags("Agent Session Checkpoints")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/sessions/:id/branches")
export class AgentSessionBranchesController {
  constructor(private readonly checkpoints: AgentCheckpointService) {}

  @Get()
  @ApiOperation({
    summary: "列出会话及其父会话 / 所有可见同源兄弟分支摘要",
  })
  @ApiOkResponse({ type: AgentSessionBranchesResponseDto })
  listBranches(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentSessionBranchesResponseDto> {
    return this.checkpoints.listBranches(
      sessionId,
      viewer,
    ) as unknown as Promise<AgentSessionBranchesResponseDto>;
  }
}
