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
  ApiConflictResponse,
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
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ActiveWindowEvaluationDto,
  ConflictPreviewResponseDto,
  DeleteMaintenanceWindowResponseDto,
  MaintenanceCalendarResponseDto,
  MaintenanceWindowListResponseDto,
  MaintenanceWindowResponseDto,
  WindowImpactResponseDto,
} from "./dto/maintenance-window-response.dto";
import {
  ConflictPreviewRequestDto,
  CreateMaintenanceWindowDto,
  EvaluateActiveWindowQueryDto,
  ListMaintenanceWindowsQueryDto,
  MaintenanceCalendarQueryDto,
  UpdateMaintenanceWindowDto,
  WindowImpactRequestDto,
} from "./dto/maintenance-window-write.dto";
import { MaintenanceWindowsService } from "./maintenance-windows.service";

/**
 * 企业级维护窗口与发布冻结日历 HTTP 接口 —— `/api/maintenance-windows`。
 *
 * 路由与权限规范：
 * - 全部静态路由（`active`、`calendar`、`conflict-preview`）严格声明在 `:id` 参数路由之前；
 * - 写操作 CRUD（POST / PATCH / DELETE）仅限 `UserRole.ADMIN`（使用 `@Roles`，绝不与 `@WriteGuard` 共存）；
 * - 只读推演 POST（`conflict-preview`、`:id/impact`）面向已登录用户开放（`@WriteGuard(..., { scope: "authenticated" })`，不挂 `@Roles`），
 *   按项目成员身份隔离可见范围；
 * - GET 接口面向已登录用户开放，非管理员仅可见全局窗口与本人成员项目窗口。
 */
@ApiTags("Maintenance Windows")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("maintenance-windows")
export class MaintenanceWindowsController {
  constructor(private readonly service: MaintenanceWindowsService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出企业维护窗口与发布冻结规则",
    description:
      "支持按 projectId（默认含全局窗口）、mode、scheduleType、enabled 及关键字筛选。ADMIN 查看全量，普通用户仅查看全局与成员项目窗口。",
  })
  @ApiOkResponse({ type: MaintenanceWindowListResponseDto })
  list(
    @Query() query: ListMaintenanceWindowsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<MaintenanceWindowListResponseDto> {
    return this.service.list(query, user);
  }

  @Get("active")
  @ApiOperation({
    summary: "评估当前（或指定时刻）激活的维护窗口与生效策略",
    description:
      "根据 projectId、tags（OR 交集匹配）与 at（默认当前时刻）判断任务/编排是否落入维护窗口，按 freeze_block > require_approval > advisory 严格度输出最终策略与可覆盖性。",
  })
  @ApiOkResponse({ type: ActiveWindowEvaluationDto })
  evaluateActive(
    @Query() query: EvaluateActiveWindowQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ActiveWindowEvaluationDto> {
    const at = query.at ? new Date(query.at) : new Date();
    return this.service.evaluateWindowForTask(
      query.projectId ?? null,
      query.tags ?? [],
      at,
      user,
    );
  }

  @Get("calendar")
  @ApiOperation({
    summary: "获取维护窗口日历时间轴与定时任务碰撞总览（最长 31 天）",
    description:
      "展开指定时间段（默认 7 天，最长 31 天）内所有适用维护窗口实例，并扫描 tasks 表中启用态 Cron / FixedRate 定时任务，输出窗口实例碰撞计数、受影响任务明细及按 UTC 日汇总的日历桶。",
  })
  @ApiOkResponse({ type: MaintenanceCalendarResponseDto })
  @ApiBadRequestResponse({
    description: "时间范围无效或超过 31 天上限",
  })
  getCalendar(
    @Query() query: MaintenanceCalendarQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<MaintenanceCalendarResponseDto> {
    return this.service.getCalendar(query, user);
  }

  @Post("conflict-preview")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("maintenance-windows", { scope: "authenticated" })
  @ApiOperation({
    summary: "预演维护窗口与定时任务排程冲突（只读，不落库）",
    description:
      "支持在创建或调整维护窗口前传入 candidateWindow 草稿（或按 windowIds / 既有启用窗口），在最长 31 天区间内精确计算与之碰撞的 Cron / FixedRate 任务列表、策略分布与执行次数。",
  })
  @ApiOkResponse({ type: ConflictPreviewResponseDto })
  @ApiBadRequestResponse({
    description: "时间范围超过 31 天或草稿窗口排程配置非法",
  })
  previewConflicts(
    @Body() dto: ConflictPreviewRequestDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ConflictPreviewResponseDto> {
    return this.service.previewConflicts(dto, user);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "创建维护窗口（仅 ADMIN）",
    description:
      "支持一次性（startsAt + endsAt）或周期性（cronExpr + durationMinutes + timezone）维护窗口，可配置全局、项目级或标签级作用域与紧急覆盖策略。",
  })
  @ApiCreatedResponse({ type: MaintenanceWindowResponseDto })
  @ApiBadRequestResponse({ description: "排程参数或 Cron/时区校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可创建维护窗口" })
  @ApiNotFoundResponse({ description: "指定的 projectId 不存在" })
  create(
    @Body() dto: CreateMaintenanceWindowDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<MaintenanceWindowResponseDto> {
    return this.service.create(dto, user);
  }

  @Get(":id")
  @ApiParam({ name: "id", format: "uuid", description: "维护窗口 UUID" })
  @ApiOperation({ summary: "获取单条维护窗口详情" })
  @ApiOkResponse({ type: MaintenanceWindowResponseDto })
  @ApiNotFoundResponse({ description: "维护窗口不存在或无权限查看" })
  getById(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<MaintenanceWindowResponseDto> {
    return this.service.getById(id, user);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiParam({ name: "id", format: "uuid", description: "维护窗口 UUID" })
  @ApiOperation({
    summary: "更新维护窗口（仅 ADMIN）",
    description:
      "支持启停切换、策略模式调整、一次性/周期性排程修改及作用域变更；底层按乐观并发条件更新，冲突时返回 409。",
  })
  @ApiOkResponse({ type: MaintenanceWindowResponseDto })
  @ApiBadRequestResponse({ description: "合并后的排程配置无效" })
  @ApiForbiddenResponse({ description: "仅管理员可更新维护窗口" })
  @ApiNotFoundResponse({ description: "维护窗口或指定项目不存在" })
  @ApiConflictResponse({ description: "并发修改冲突，请刷新后重试" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateMaintenanceWindowDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<MaintenanceWindowResponseDto> {
    return this.service.update(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiParam({ name: "id", format: "uuid", description: "维护窗口 UUID" })
  @ApiOperation({ summary: "删除维护窗口（仅 ADMIN）" })
  @ApiOkResponse({ type: DeleteMaintenanceWindowResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可删除维护窗口" })
  @ApiNotFoundResponse({ description: "维护窗口不存在" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteMaintenanceWindowResponseDto> {
    return this.service.remove(id, user);
  }

  @Post(":id/impact")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("maintenance-windows", { scope: "authenticated" })
  @ApiParam({ name: "id", format: "uuid", description: "维护窗口 UUID" })
  @ApiOperation({
    summary: "干跑预估指定维护窗口在未来 7 / 30 天内受影响的定时任务运行次数",
    description:
      "只读推演（即便目标窗口当前处于 disabled 状态亦按启用态估算），同时返回未来 7 天与未来 30 天汇总，以及指定 horizonDays（默认 30 天）内的受影响任务明细与窗口展开实例。",
  })
  @ApiOkResponse({ type: WindowImpactResponseDto })
  @ApiNotFoundResponse({ description: "维护窗口不存在或无权限查看" })
  estimateImpact(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: WindowImpactRequestDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<WindowImpactResponseDto> {
    return this.service.estimateImpact(id, dto ?? {}, user);
  }
}
