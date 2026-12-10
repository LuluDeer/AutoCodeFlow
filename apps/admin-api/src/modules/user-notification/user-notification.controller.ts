import {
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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { PageQueryDto } from "../../common/dto/pagination.dto";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import {
  UserNotificationListDto,
  UserNotificationReadAllResultDto,
  UserNotificationReadResultDto,
  UserNotificationUnreadCountDto,
} from "./dto/user-notification.dto";
import { UserNotificationService } from "./user-notification.service";

/**
 * 站内通知收件箱（R359 切片 A，契约 §2.1 A-2）。
 *
 * 全部端点只认 JWT 当前用户（`user.id`），不接受任何形式的 `userId` 入参——
 * 归属过滤由 service 的每条 WHERE 条件承担，他人通知恒 404/零影响。
 */
@ApiTags("UserNotifications")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("user-notifications")
export class UserNotificationController {
  constructor(private readonly service: UserNotificationService) {}

  @Get()
  @ApiOperation({ summary: "我的站内通知收件箱（createdAt 倒序分页）" })
  @ApiOkResponse({ type: UserNotificationListDto })
  list(@Query() query: PageQueryDto, @CurrentUser() user: AuthUser) {
    return this.service.list(user.id, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get("unread-count")
  @ApiOperation({ summary: "我的未读通知数" })
  @ApiOkResponse({ type: UserNotificationUnreadCountDto })
  unreadCount(@CurrentUser() user: AuthUser) {
    return this.service.unreadCount(user.id);
  }

  @Post("read-all")
  @HttpCode(200)
  @ApiOperation({ summary: "我的通知全部标记已读（仅本人，幂等）" })
  @ApiOkResponse({ type: UserNotificationReadAllResultDto })
  readAll(@CurrentUser() user: AuthUser) {
    return this.service.markAllRead(user.id);
  }

  @Post(":id/read")
  @HttpCode(200)
  @ApiOperation({ summary: "单条标记已读（仅本人，幂等）" })
  @ApiOkResponse({ type: UserNotificationReadResultDto })
  markRead(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.markRead(user.id, id);
  }
}
