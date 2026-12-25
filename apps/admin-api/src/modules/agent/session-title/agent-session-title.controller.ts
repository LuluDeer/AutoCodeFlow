import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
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
  AgentSessionTitleService,
  type SessionTitleView,
} from "./agent-session-title.service";
import { SetSessionTitleDto } from "./dto/session-title.dto";

/**
 * Wave 20（w20-session-title）：会话标题 HTTP 面。
 *
 * 路由段：`/api/agent/session-title`
 *  - GET   /:sessionId             → { title, titleSource, titleGeneratedAt }
 *  - PATCH /:sessionId { title }   → 用户手工改名（titleSource=user，钉住）
 *  - POST  /:sessionId/regenerate  → 清 auto 重新生成（不覆盖用户 pin）
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard，角色放行 ADMIN/USER；行级归属由
 * service 层 `assertAgentSessionAccess(viewer, session)` 校验（非本人同形 404）。
 */
@ApiTags("会话标题")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-title")
export class AgentSessionTitleController {
  constructor(private readonly titles: AgentSessionTitleService) {}

  @Get(":sessionId")
  @ApiOperation({ summary: "读取会话标题、标题来源与生成时间" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "会话标题视图" })
  getTitle(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTitleView> {
    return this.titles.getTitle(sessionId, user);
  }

  @Patch(":sessionId")
  @ApiOperation({ summary: "用户手工设置会话标题并钉住，不再自动覆盖" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "设置后的会话标题视图" })
  setUserTitle(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SetSessionTitleDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTitleView> {
    return this.titles.setUserTitle(sessionId, dto.title, user);
  }

  @Post(":sessionId/regenerate")
  @ApiOperation({ summary: "重新生成会话标题（不覆盖用户手工设置的标题）" })
  @ApiParam({ name: "sessionId", description: "会话编号" })
  @ApiOkResponse({ description: "重新生成后的会话标题视图" })
  regenerate(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTitleView> {
    return this.titles.regenerate(sessionId, user);
  }
}
