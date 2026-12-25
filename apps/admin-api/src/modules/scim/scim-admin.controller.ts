import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { CreateScimTokenDto } from "./dto/create-scim-token.dto";
import { ScimTokenCreatedDto, ScimTokenViewDto } from "./dto/scim-view.dto";
import { ScimService } from "./scim.service";

/** 管理面令牌签发 / 轮换 / 吊销（仅 ADMIN）。 */
@ApiTags("SCIM Admin")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("scim/admin/tokens")
export class ScimAdminController {
  constructor(private readonly scim: ScimService) {}

  @Get()
  @ApiOperation({ summary: "列出 SCIM 令牌（仅 ADMIN，不返回摘要与明文）" })
  @ApiOkResponse({ type: [ScimTokenViewDto] })
  @ApiForbiddenResponse({ description: "SCIM_FORBIDDEN" })
  list(): Promise<ScimTokenViewDto[]> {
    return this.scim.listTokens();
  }

  @Get("status")
  @ApiOperation({ summary: "查询 SCIM 同步状态概览（仅 ADMIN）" })
  @ApiOkResponse({ description: "SCIM 用户、组与令牌统计" })
  @ApiForbiddenResponse({ description: "SCIM_FORBIDDEN" })
  status(): Promise<Awaited<ReturnType<ScimService["getSyncStatus"]>>> {
    return this.scim.getSyncStatus();
  }

  @Post()
  @ApiOperation({ summary: "生成新 SCIM 令牌（明文仅创建响应返回一次）" })
  @ApiCreatedResponse({ type: ScimTokenCreatedDto })
  @ApiForbiddenResponse({ description: "SCIM_FORBIDDEN" })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateScimTokenDto,
  ): Promise<ScimTokenCreatedDto> {
    return this.scim.createToken(user, dto);
  }

  @Post(":id/revoke")
  @HttpCode(200)
  @ApiOperation({ summary: "吊销 SCIM 令牌（软禁用 enabled=false）" })
  @ApiOkResponse({ type: ScimTokenViewDto })
  @ApiNotFoundResponse({ description: "SCIM_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "SCIM_FORBIDDEN" })
  revoke(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ScimTokenViewDto> {
    return this.scim.revokeToken(user, id);
  }
}
