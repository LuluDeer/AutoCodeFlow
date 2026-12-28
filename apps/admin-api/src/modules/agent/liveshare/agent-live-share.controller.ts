import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentLiveShareService } from "./agent-live-share.service";
import {
  AgentSessionShareViewDto,
  CreateSessionShareDto,
  CreateSessionShareResponseDto,
  ListSessionSharesQueryDto,
} from "./dto/live-share.dto";

/**
 * Wave 21（w21-liveshare）：会话只读分享管理面。
 *
 * 仅登录用户可管理；数据归属在 service 层用会话归属口径校验（ADMIN 全量，
 * USER 仅本人会话；越权与不存在同形 404）。创建响应里的明文分享码只返回
 * 一次，之后任何读面都拿不到（库内只有 sha256 摘要）。
 */
@ApiTags("Agent Live Share")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-shares")
export class AgentLiveShareController {
  constructor(private readonly shares: AgentLiveShareService) {}

  @Post()
  @ApiOperation({ summary: "创建会话只读分享链接（明文分享码仅返回一次）" })
  @ApiCreatedResponse({ type: CreateSessionShareResponseDto })
  @ApiNotFoundResponse({ description: "LIVE_SHARE_NOT_FOUND" })
  create(
    @Body() dto: CreateSessionShareDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CreateSessionShareResponseDto> {
    return this.shares.createShare(
      dto.sessionId,
      { ttlHours: dto.ttlHours, messageLimit: dto.messageLimit },
      user,
    );
  }

  @Get()
  @ApiOperation({ summary: "列出某会话的只读分享（不含分享摘要）" })
  @ApiOkResponse({ type: [AgentSessionShareViewDto] })
  @ApiNotFoundResponse({ description: "LIVE_SHARE_NOT_FOUND" })
  list(
    @Query() query: ListSessionSharesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionShareViewDto[]> {
    return this.shares.list(query.sessionId, user);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  @ApiOperation({ summary: "撤销会话只读分享链接" })
  @ApiOkResponse({ type: AgentSessionShareViewDto })
  @ApiNotFoundResponse({ description: "LIVE_SHARE_NOT_FOUND" })
  @ApiResponse({ status: 410, description: "LIVE_SHARE_GONE" })
  revoke(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionShareViewDto> {
    return this.shares.revoke(id, user);
  }
}
