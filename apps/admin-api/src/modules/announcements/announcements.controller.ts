import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { AnnouncementsService } from "./announcements.service";
import { CreateAnnouncementDto } from "./dto/create-announcement.dto";
import { UpdateAnnouncementDto } from "./dto/update-announcement.dto";
import { ListAnnouncementsQueryDto } from "./dto/list-announcements-query.dto";
import {
  AnnouncementListDto,
  AnnouncementReadResultDto,
  AnnouncementUnreadCountDto,
  AnnouncementViewDto,
} from "./dto/announcement-view.dto";

/**
 * 公司公告与已读回执（W7-1）——`/announcements`。
 *
 * 鉴权口径：
 *  - 读面（列表 / 未读数 / 详情）与已读回执：JWT 登录用户；普通用户只可见
 *    「published + 未过期 + 受众匹配」的公告，不可见与不存在同形 404；
 *  - 管理面（创建 / 更新 / 发布 / 归档 / 删除）：`@Roles(UserRole.ADMIN)`；
 *  - ADMIN 列表默认同样走可见过滤，显式传 `scope=all` 才查看全部（含草稿 / 归档）。
 */
@ApiTags("Announcements")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("announcements")
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出公告（默认只返回当前用户可见的已发布公告）",
    description:
      "普通用户只返回 published 且未过期且受众匹配的公告；ADMIN 传 `scope=all` 可看全部含草稿 / 归档。支持 `status` / `category` / `pinned` / `page` / `pageSize`。",
  })
  @ApiOkResponse({ type: AnnouncementListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListAnnouncementsQueryDto,
  ): Promise<AnnouncementListDto> {
    return this.announcements.list(user, query);
  }

  @Get("unread-count")
  @ApiOperation({
    summary: "当前用户可见公告的未读数量",
    description:
      "只统计已发布、未过期且受众匹配的公告中当前用户尚未写已读回执的条数。",
  })
  @ApiOkResponse({ type: AnnouncementUnreadCountDto })
  unreadCount(
    @CurrentUser() user: AuthUser,
  ): Promise<AnnouncementUnreadCountDto> {
    return this.announcements.unreadCount(user);
  }

  @Get(":id")
  @ApiOperation({
    summary: "读取公告详情",
    description:
      "普通用户对不可见公告一律 404（不泄露存在性）；ADMIN 可见任意。",
  })
  @ApiOkResponse({ type: AnnouncementViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AnnouncementViewDto> {
    return this.announcements.get(user, id);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建公告草稿（仅管理员）",
    description:
      "校验受众字段：role 受众须提供 audienceRoles，project 受众须提供 audienceProjectIds；expiresAt 若提供须晚于当前时间。",
  })
  @ApiCreatedResponse({ type: AnnouncementViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateAnnouncementDto,
  ): Promise<AnnouncementViewDto> {
    return this.announcements.create(user, dto);
  }

  @Post(":id/publish")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "发布公告（draft → published，仅管理员）",
    description: "条件写 status='draft' 并写 publishedAt；非 draft 返回 409。",
  })
  @ApiOkResponse({ type: AnnouncementViewDto })
  publish(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AnnouncementViewDto> {
    return this.announcements.publish(user, id);
  }

  @Post(":id/archive")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "归档公告（draft/published → archived，仅管理员）",
    description: "条件写 status IN ('draft','published')；重复归档返回 409。",
  })
  @ApiOkResponse({ type: AnnouncementViewDto })
  archive(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AnnouncementViewDto> {
    return this.announcements.archive(user, id);
  }

  @Post(":id/read")
  @WriteGuard("announcements", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "标记公告已读（幂等）",
    description:
      "仅对当前用户可见的公告生效；不可见与不存在同形 404。重复调用返回首次已读时间。",
  })
  @ApiOkResponse({ type: AnnouncementReadResultDto })
  markRead(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<AnnouncementReadResultDto> {
    return this.announcements.markRead(user, id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新公告（仅管理员）",
    description: "字段缺省保留旧值；已归档（archived）公告一律 409。",
  })
  @ApiOkResponse({ type: AnnouncementViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAnnouncementDto,
  ): Promise<AnnouncementViewDto> {
    return this.announcements.update(user, id, dto);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    summary: "删除公告及其已读回执（仅管理员）",
    description: "事务内先删已读回执再删公告。",
  })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.announcements.remove(user, id);
  }
}
