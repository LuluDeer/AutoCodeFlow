import { Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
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
import {
  SessionQueryResultDto,
  SessionQuerySearchDto,
  SessionQuerySyncResultDto,
} from "./dto/session-query.dto";
import { AgentSessionQueryService } from "./session-query.service";

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索的 REST 面。
 *
 * 权限：class 级 JwtAuthGuard + Roles(ADMIN, USER)。数据归属在服务层收口：
 * 搜索的 SQL 直接按 viewer 的归属 token 过滤（ADMIN 全量）；同步用
 * `assertAgentSessionAccess(viewer, session)`（非本人与不存在同形 404）。
 */
@ApiTags("会话消息检索")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-query")
export class AgentSessionQueryController {
  constructor(private readonly query: AgentSessionQueryService) {}

  @Get("search")
  @ApiOperation({
    summary: "跨会话消息全文检索",
    description:
      "按关键词检索本人可访问会话的消息正文，可按角色、工具名与时间范围过滤，返回命中片段与下一页游标；管理员可检索全部会话。",
  })
  @ApiOkResponse({ type: SessionQueryResultDto })
  search(
    @Query() dto: SessionQuerySearchDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionQueryResultDto> {
    return this.query.search(dto, user);
  }

  @Post("sessions/:id/sync")
  @ApiOperation({
    summary: "重建单个会话的检索文档",
    description:
      "按会话内步骤重建检索文档（幂等覆盖写入）；仅本人会话或管理员可执行。",
  })
  @ApiOkResponse({ type: SessionQuerySyncResultDto })
  sync(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionQuerySyncResultDto> {
    return this.query.syncSession(id, user);
  }
}
