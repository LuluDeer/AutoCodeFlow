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
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../../common/decorators/write-guard.decorator";
import { PageQueryDto } from "../../../../common/dto/pagination.dto";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../../common/pipes/parse-uuid-shape.pipe";
import { KbIngestScheduleService } from "./kb-ingest-schedule.service";
import { CreateKbIngestScheduleDto } from "./dto/create-kb-ingest-schedule.dto";
import { UpdateKbIngestScheduleDto } from "./dto/update-kb-ingest-schedule.dto";
import {
  KbIngestScheduleListDto,
  KbIngestScheduleRunListDto,
  KbIngestScheduleViewDto,
  RunKbIngestScheduleResultDto,
} from "./dto/kb-ingest-schedule-view.dto";

/**
 * 知识库采集定时同步计划面（W7-2）——`/kb-ingest-schedules`。
 *
 * ## 路由前缀
 * 使用独立前缀（不挂在 `/kb-docs` 下），避免与既有 `GET /kb-docs/:id` 同形
 * 冲突，因此不依赖模块 `controllers` 数组顺序。
 *
 * ## 鉴权口径
 * - 类级 `JwtAuthGuard`；读面按 JWT 当前用户隔离（非 ADMIN 只看自己创建的）。
 * - 写端点声明 `@WriteGuard("kb-ingest-schedules", { scope: "authenticated" })`；
 *   真实归属校验在 service 内完成（创建者或 ADMIN，越权统一 404）。
 * - 立即运行成功 / 失败都返回 `{ run }`（HTTP 200），抓取失败不冒泡 500。
 */
@ApiTags("KB Ingest Schedules")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-ingest-schedules")
export class KbIngestScheduleController {
  constructor(private readonly schedules: KbIngestScheduleService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出采集定时同步计划",
    description: "非管理员只返回自己创建的计划；ADMIN 可看全部。",
  })
  @ApiOkResponse({ type: KbIngestScheduleListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: PageQueryDto,
  ): Promise<KbIngestScheduleListDto> {
    return this.schedules.list(user, query);
  }

  @Post()
  @WriteGuard("kb-ingest-schedules", { scope: "authenticated" })
  @ApiOperation({
    summary: "为网页来源创建定时同步计划",
    description:
      "来源需存在且归属当前用户（或 ADMIN）；同一来源已有计划返回 409。" +
      "下次运行时间 = 当前时间 + intervalMinutes。",
  })
  @ApiCreatedResponse({ type: KbIngestScheduleViewDto })
  @ApiNotFoundResponse({ description: "KB_INGEST_SCHEDULE_SOURCE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "KB_INGEST_SCHEDULE_FORBIDDEN" })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateKbIngestScheduleDto,
  ): Promise<KbIngestScheduleViewDto> {
    return this.schedules.create(user, dto);
  }

  @Patch(":id")
  @WriteGuard("kb-ingest-schedules", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新计划的同步间隔 / 启停 / 下次运行时间",
    description:
      "仅创建者或 ADMIN；enabled 重新开启且 nextRunAt 已过期时重算为 now + intervalMinutes。",
  })
  @ApiOkResponse({ type: KbIngestScheduleViewDto })
  @ApiNotFoundResponse({ description: "KB_INGEST_SCHEDULE_NOT_FOUND" })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateKbIngestScheduleDto,
  ): Promise<KbIngestScheduleViewDto> {
    return this.schedules.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("kb-ingest-schedules", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除计划及其运行记录（事务）",
    description: "仅创建者或 ADMIN；越权 / 不存在统一 404。",
  })
  @ApiNoContentResponse({ description: "已删除" })
  @ApiNotFoundResponse({ description: "KB_INGEST_SCHEDULE_NOT_FOUND" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.schedules.remove(user, id);
  }

  @Post(":id/run")
  @WriteGuard("kb-ingest-schedules", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "立即运行一次同步",
    description:
      "成功 / 失败都写一条运行记录并更新计划摘要，返回 { run }；抓取失败不抛 500。",
  })
  @ApiOkResponse({ type: RunKbIngestScheduleResultDto })
  @ApiNotFoundResponse({ description: "KB_INGEST_SCHEDULE_NOT_FOUND" })
  runNow(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<RunKbIngestScheduleResultDto> {
    return this.schedules.runNow(user, id);
  }

  @Get(":id/runs")
  @ApiOperation({
    summary: "分页列出某计划的运行记录（时间倒序）",
    description: "仅创建者或 ADMIN；计划不存在 / 不可见 404。",
  })
  @ApiOkResponse({ type: KbIngestScheduleRunListDto })
  @ApiNotFoundResponse({ description: "KB_INGEST_SCHEDULE_NOT_FOUND" })
  listRuns(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: PageQueryDto,
  ): Promise<KbIngestScheduleRunListDto> {
    return this.schedules.listRuns(user, id, query);
  }
}
