import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { BriefingSchedulesService } from "./briefing-schedules.service";
import {
  BriefingDigestPreviewResponseDto,
  BriefingScheduleListResponseDto,
  BriefingScheduleRunNowResponseDto,
  BriefingScheduleViewDto,
  CreateBriefingScheduleDto,
  DeleteBriefingScheduleResponseDto,
  ListBriefingSchedulesQueryDto,
  UpdateBriefingScheduleDto,
} from "./dto/briefing-schedules.dto";

/**
 * 定时主动运维简报与订阅投递引擎 HTTP 接口 —— `/api/briefing-schedules`。
 *
 * 权限边界：
 * - `GET /briefing-schedules` 与零副作用试渲染 `POST /briefing-schedules/:id/preview`：
 *   允许 `ADMIN` 与 `USER`（`@Roles(UserRole.ADMIN, UserRole.USER)`）；
 * - 写操作（`POST` / `PATCH /:id` / `DELETE /:id`）与一键触发投递（`POST /:id/run-now`）：
 *   仅限 `ADMIN`（`@Roles(UserRole.ADMIN)`，绝不与 `@WriteGuard` 共存）。
 */
@ApiTags("Briefing Schedules")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("briefing-schedules")
export class BriefingSchedulesController {
  constructor(private readonly service: BriefingSchedulesService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出定时主动运维简报订阅计划",
    description:
      "支持按 digestKind、deliveryChannel、enabled、projectId 过滤与分页。响应中 deliveryTarget 均已自动脱敏，并附带 nextRunAt 及未来 3 次触发时间预览。",
  })
  @ApiOkResponse({ type: BriefingScheduleListResponseDto })
  list(
    @Query() query: ListBriefingSchedulesQueryDto,
  ): Promise<BriefingScheduleListResponseDto> {
    return this.service.list(query);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建定时主动运维简报订阅计划（ADMIN）",
    description:
      "强校验标准 5 字段 Cron 表达式、IANA 时区、统计时间窗口及渠道投递目标（Webhook 强制 SSRF 校验），落库并记录 briefing_schedules.create 审计。",
  })
  @ApiCreatedResponse({ type: BriefingScheduleViewDto })
  @ApiBadRequestResponse({
    description: "Cron / 时区 / 目标格式非法或 Webhook 被 SSRF 阻断",
  })
  @ApiForbiddenResponse({ description: "仅管理员可创建订阅" })
  create(
    @Body() dto: CreateBriefingScheduleDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<BriefingScheduleViewDto> {
    return this.service.create(dto, user);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新定时主动运维简报订阅计划（ADMIN）",
    description:
      "支持局部更新排程、窗口、静默降噪开关或投递配置；修改渠道或目标时重新执行 SSRF 与格式校验，并记录 briefing_schedules.update 审计。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "简报订阅 UUID" })
  @ApiOkResponse({ type: BriefingScheduleViewDto })
  @ApiBadRequestResponse({
    description: "Cron / 时区 / 目标格式非法或 Webhook 被 SSRF 阻断",
  })
  @ApiNotFoundResponse({ description: "BRIEFING_SCHEDULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可修改订阅" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateBriefingScheduleDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<BriefingScheduleViewDto> {
    return this.service.update(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除定时主动运维简报订阅计划（ADMIN）",
    description: "永久移除指定简报订阅并记录 briefing_schedules.delete 审计。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "简报订阅 UUID" })
  @ApiOkResponse({ type: DeleteBriefingScheduleResponseDto })
  @ApiNotFoundResponse({ description: "BRIEFING_SCHEDULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可删除订阅" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteBriefingScheduleResponseDto> {
    return this.service.remove(id, user);
  }

  @Post(":id/preview")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "试渲染简报预览（零副作用）",
    description:
      "按订阅配置实时聚合四类运行态表并渲染 Markdown 与结构化 KPI，同时计算 wouldSkipQuiet（静默降噪命中预判），绝不外发通知也不修改 last_run_at/last_status/last_summary。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "简报订阅 UUID" })
  @ApiOkResponse({ type: BriefingDigestPreviewResponseDto })
  @ApiNotFoundResponse({ description: "BRIEFING_SCHEDULE_NOT_FOUND" })
  preview(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<BriefingDigestPreviewResponseDto> {
    return this.service.preview(id);
  }

  @Post(":id/run-now")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "一键立即执行并投递简报（ADMIN）",
    description:
      "组装实时简报并按配置渠道投递；若启用 onlyIfAnomalies 且窗口无异常则静默跳过（status=skipped_quiet, reason=NO_ANOMALIES）。执行结果持久化至 last_run_at/last_status/last_summary 并记录 briefing_schedules.run 审计。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "简报订阅 UUID" })
  @ApiOkResponse({ type: BriefingScheduleRunNowResponseDto })
  @ApiNotFoundResponse({ description: "BRIEFING_SCHEDULE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可手动触发投递" })
  runNow(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<BriefingScheduleRunNowResponseDto> {
    return this.service.runNow(id, user);
  }
}
