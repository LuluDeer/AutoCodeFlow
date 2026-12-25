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
  ApiBearerAuth,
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
import { ApplyMindMapOpsDto, MindMapGraphDto } from "./dto/mind-map.dto";
import { AgentMindMapService } from "./mind-map.service";

/**
 * Wave 20（w20-mind-map）：会话探索图（思维导图）REST 面。
 *
 * 路由：`GET /agent/session-mind-map/:sessionId` 读图，
 * `POST /agent/session-mind-map/:sessionId/ops` 追加一批 ops。
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard，`@Roles(ADMIN, USER)`；数据归属在
 * service 层用 `assertAgentSessionAccess(viewer, session)` 校验（ADMIN 全量，
 * USER 仅本人创建的会话；非本人与不存在同形 404，不泄露存在性）。
 */
@ApiTags("Agent Session Mind Map")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-mind-map")
export class AgentMindMapController {
  constructor(private readonly mindMap: AgentMindMapService) {}

  @Get(":sessionId")
  @ApiOperation({ summary: "读取会话的探索图（目标、节点与连线）" })
  @ApiOkResponse({ type: MindMapGraphDto })
  getGraph(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<MindMapGraphDto> {
    return this.mindMap.getGraph(sessionId, viewer);
  }

  @Post(":sessionId/ops")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "按顺序应用一批探索图操作并返回最新图" })
  @ApiOkResponse({ type: MindMapGraphDto })
  applyOps(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ApplyMindMapOpsDto,
    @CurrentUser() viewer: AuthUser,
  ): Promise<MindMapGraphDto> {
    return this.mindMap.applyOps(sessionId, dto.ops, viewer);
  }
}
