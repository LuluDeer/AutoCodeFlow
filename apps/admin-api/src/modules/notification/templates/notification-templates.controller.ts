import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  ListNotificationTemplatesQueryDto,
  NotificationTemplateListResponseDto,
  NotificationTemplateViewDto,
  PreviewNotificationTemplateDto,
  PreviewNotificationTemplateResponseDto,
  ResetNotificationTemplateResponseDto,
  UpsertNotificationTemplateDto,
} from "./dto/notification-template.dto";
import { NOTIFICATION_TEMPLATE_CHANNELS } from "./notification-template.types";
import { NotificationTemplatesService } from "./notification-templates.service";

/**
 * W44-10（r78 K8）：企业通知模板与多渠道内容管理面 —— `/api/notification-templates`。
 *
 * 权限策略：
 *  - 全部读/写端点均为管理面配置能力，在类级统一声明 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`；
 *  - 遵循仓库 `write-guard-coverage.spec.ts` 约束：`@Roles` 与 `@WriteGuard` 不得共存，
 *    类级 `@Roles(UserRole.ADMIN)` 自动覆盖所有写端点并纳入 `adminClass` 守卫基线。
 */
@ApiTags("Notification Templates")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("notification-templates")
export class NotificationTemplatesController {
  constructor(private readonly templates: NotificationTemplatesService) {}

  @Get()
  @ApiOperation({
    summary: "获取通知模板列表与事件变量目录（合并已定制与内置默认模板）",
    description:
      "返回全部已定制模板与 7 大核心事件内置默认模板的合并视图，同时附带 eventCatalog 标准可插入变量目录。",
  })
  @ApiOkResponse({ type: NotificationTemplateListResponseDto })
  @ApiForbiddenResponse({ description: "仅 ADMIN 角色可访问" })
  list(
    @Query() query: ListNotificationTemplatesQueryDto,
  ): Promise<NotificationTemplateListResponseDto> {
    return this.templates.listTemplates(query);
  }

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "实时预览通知模板渲染结果（不落库）",
    description:
      "按指定事件与格式安全渲染 {{variable}}（HTML 格式自动转义防注入），自动返回缺失变量与未定义变量清单。",
  })
  @ApiBody({ type: PreviewNotificationTemplateDto })
  @ApiOkResponse({ type: PreviewNotificationTemplateResponseDto })
  @ApiBadRequestResponse({ description: "事件类型、渠道、格式或变量体不合法" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 角色可访问" })
  preview(
    @Body() dto: PreviewNotificationTemplateDto,
  ): PreviewNotificationTemplateResponseDto {
    return this.templates.previewTemplate(dto);
  }

  @Put(":eventType/:channel")
  @ApiOperation({
    summary: "保存或更新指定事件与渠道的通知模板（幂等 Upsert）",
    description:
      "支持为单个渠道（email / feishu / dingtalk / wecom / slack / webhook）或全局（all）定制标题、正文与格式，并可独立启停。",
  })
  @ApiParam({
    name: "eventType",
    description: "事件类型标识，如 task.failed / approval.pending",
    example: "task.failed",
  })
  @ApiParam({
    name: "channel",
    enum: NOTIFICATION_TEMPLATE_CHANNELS,
    description: "目标渠道（all 表示事件全局默认覆盖）",
    example: "feishu",
  })
  @ApiBody({ type: UpsertNotificationTemplateDto })
  @ApiOkResponse({ type: NotificationTemplateViewDto })
  @ApiBadRequestResponse({ description: "参数或模板内容校验失败" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 角色可访问" })
  upsert(
    @Param("eventType") eventType: string,
    @Param("channel") channel: string,
    @Body() dto: UpsertNotificationTemplateDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NotificationTemplateViewDto> {
    return this.templates.upsertTemplate(eventType, channel, dto, user);
  }

  @Delete(":eventType/:channel")
  @ApiOperation({
    summary: "删除定制模板并恢复为默认模板（幂等）",
    description:
      "移除指定事件+渠道的定制覆盖，恢复后将回落至该事件的 all 模板或内置默认模板。",
  })
  @ApiParam({
    name: "eventType",
    description: "事件类型标识，如 task.failed",
    example: "task.failed",
  })
  @ApiParam({
    name: "channel",
    enum: NOTIFICATION_TEMPLATE_CHANNELS,
    description: "目标渠道",
    example: "feishu",
  })
  @ApiOkResponse({ type: ResetNotificationTemplateResponseDto })
  @ApiBadRequestResponse({ description: "事件类型或渠道不合法" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 角色可访问" })
  reset(
    @Param("eventType") eventType: string,
    @Param("channel") channel: string,
  ): Promise<ResetNotificationTemplateResponseDto> {
    return this.templates.resetTemplate(eventType, channel);
  }
}
