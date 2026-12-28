import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  NotificationPrefsViewDto,
  UpdateNotificationPrefsDto,
} from "./dto/notification-prefs.dto";
import { NotificationPrefsService } from "./notification-prefs.service";

/**
 * 个人通知偏好（DND / 摘要）——`/notification-prefs/me`。
 *
 * 全部端点只认 JWT 当前用户（`user.id`），不接受任何 `userId` 入参；偏好行按
 * 当前用户归属，越权读写在 service 层无入口（无他人 id 可传）。
 */
@ApiTags("NotificationPrefs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("notification-prefs")
export class NotificationPrefsController {
  constructor(private readonly service: NotificationPrefsService) {}

  @Get("me")
  @ApiOperation({ summary: "我的通知偏好（无记录返回默认值）" })
  @ApiOkResponse({ type: Object })
  async getMe(
    @CurrentUser() user: AuthUser,
  ): Promise<NotificationPrefsViewDto> {
    return this.service.getPrefsView(user.id);
  }

  @Put("me")
  @WriteGuard("notification-prefs", { scope: "authenticated" })
  @ApiOperation({ summary: "新建 / 全量更新我的通知偏好" })
  @ApiOkResponse({ type: Object })
  async upsertMe(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNotificationPrefsDto,
  ): Promise<NotificationPrefsViewDto> {
    return this.service.upsertPrefs(user.id, dto);
  }

  @Patch("me")
  @WriteGuard("notification-prefs", { scope: "authenticated" })
  @ApiOperation({ summary: "局部更新我的通知偏好" })
  @ApiOkResponse({ type: Object })
  async patchMe(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateNotificationPrefsDto,
  ): Promise<NotificationPrefsViewDto> {
    return this.service.upsertPrefs(user.id, dto);
  }

  @Post("me/clear-manual-dnd")
  @WriteGuard("notification-prefs", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "清除手动临时免打扰（dndUntil 置 NULL，窗口规则不变）",
  })
  @ApiOkResponse({ type: Object })
  async clearManualDnd(
    @CurrentUser() user: AuthUser,
  ): Promise<NotificationPrefsViewDto> {
    return this.service.clearManualDnd(user.id);
  }
}
