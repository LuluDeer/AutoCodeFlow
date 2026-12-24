import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { CreatePrivacyRequestDto } from "./dto/create-privacy-request.dto";
import { ListPrivacyRequestsQueryDto } from "./dto/list-privacy-requests.dto";
import {
  PrivacyRequestListDto,
  PrivacyRequestViewDto,
} from "./dto/privacy-request-view.dto";
import { PrivacyService } from "./privacy.service";

/**
 * 数据合规导出 / 匿名化删除（W6-9）——`/privacy-requests`。
 *
 * 权限口径：
 *  - 读面（列表 / 详情 / 下载）：JWT 登录即可，服务层按「数据主体 / 发起人 /
 *    ADMIN」过滤，越权一律 404；
 *  - 创建：登录即可。本人可申请 export；erasure 仅 ADMIN，且必须带
 *    `confirm = "ERASE <subjectUserId>"`；
 *  - 审批 / 驳回：ADMIN（@Roles 门控），erasure 还必须由另一位管理员审批；
 *  - 执行：ADMIN 或发起人本人（export），erasure 仅 ADMIN。
 */
@ApiTags("Privacy")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("privacy-requests")
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Get()
  @ApiOperation({
    summary: "查询隐私请求（本人看与自己相关的；ADMIN 看全部）",
    description:
      "ADMIN 可用 status / type 过滤；普通用户恒按 subjectUserId / requestedByUserId 收口到本人。",
  })
  @ApiOkResponse({ type: PrivacyRequestListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListPrivacyRequestsQueryDto,
  ): Promise<PrivacyRequestListDto> {
    return this.privacy.list(user, query);
  }

  @Post()
  @WriteGuard("privacy-requests", { scope: "authenticated" })
  @ApiOperation({
    summary: "发起隐私请求（export 本人可申请；erasure 仅 ADMIN）",
    description:
      'erasure 必须带 confirm = "ERASE <subjectUserId>"，不匹配 400；同一数据主体同时只允许一条 pending / approved / processing（409）。',
  })
  @ApiCreatedResponse({ type: PrivacyRequestViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePrivacyRequestDto,
  ): Promise<PrivacyRequestViewDto> {
    return this.privacy.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "隐私请求详情（含导出快照 / 删除摘要）" })
  @ApiParam({ name: "id", description: "隐私请求 ID" })
  @ApiOkResponse({ type: PrivacyRequestViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PrivacyRequestViewDto> {
    return this.privacy.get(user, id);
  }

  @Post(":id/approve")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "审批通过（ADMIN；erasure 必须另一名管理员审批）",
    description:
      "只有 pending 可批（否则 409）。erasure 的审批人不能是发起人（403 SELF_APPROVAL）；export 允许自批，便于同一管理员申请 — 审批 — 执行。",
  })
  @ApiParam({ name: "id", description: "隐私请求 ID" })
  @ApiOkResponse({ type: PrivacyRequestViewDto })
  approve(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PrivacyRequestViewDto> {
    return this.privacy.approve(user, id);
  }

  @Post(":id/reject")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "驳回隐私请求（ADMIN；仅 pending 可驳）" })
  @ApiParam({ name: "id", description: "隐私请求 ID" })
  @ApiOkResponse({ type: PrivacyRequestViewDto })
  reject(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PrivacyRequestViewDto> {
    return this.privacy.reject(user, id);
  }

  @Post(":id/execute")
  @WriteGuard("privacy-requests", { scope: "authenticated" })
  @ApiOperation({
    summary: "执行已审批的请求（export 生成 JSON 快照；erasure 匿名化）",
    description:
      "只有 approved 可执行（否则 409）。export 生成白名单字段的 JSON 快照（单条截断、总量 5MB 上限）；erasure 在单事务内匿名化目标用户并把请求标记 completed，失败记 failed + errorMessage。",
  })
  @ApiParam({ name: "id", description: "隐私请求 ID" })
  @ApiOkResponse({ type: PrivacyRequestViewDto })
  execute(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PrivacyRequestViewDto> {
    return this.privacy.execute(user, id);
  }

  @Get(":id/download")
  @ApiProduces("application/json")
  @ApiOperation({
    summary: "下载导出快照（export 且 completed；本人 / 数据主体 / ADMIN）",
    description:
      "以附件形式返回导出 JSON（Content-Disposition: attachment）。非导出请求或未完成返回 409。",
  })
  @ApiParam({ name: "id", description: "隐私请求 ID" })
  // 附件直写字节流（@Res），没有可引用的 JSON 响应 DTO；用二进制字符串 schema
  // 显式声明载荷形态，避免响应 schema 守卫把它判成「新增无 schema 响应」。
  @ApiOkResponse({
    description: "application/json 附件",
    schema: { type: "string", format: "binary" },
  })
  async download(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, payload } = await this.privacy.download(user, id);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(JSON.stringify(payload, null, 2));
  }
}
