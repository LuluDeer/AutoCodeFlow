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
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  RunPresetScheduleService,
  type RunPresetScheduleView,
} from "./run-preset-schedule.service";
import {
  CreateRunPresetScheduleDto,
  ListRunPresetSchedulesQueryDto,
  UpdateRunPresetScheduleDto,
} from "./dto/run-preset-schedule.dto";
import {
  RunPresetScheduleListResponseDto,
  RunPresetScheduleResponseDto,
} from "./dto/run-preset-schedule-response.dto";

/**
 * W5-7：运行预设周期定时触发计划 —— `/api/run-presets/schedules`。
 *
 * 独立子控制器前缀避免与 `/run-presets/:id` 路由争抢 `:id`。写面权限跟随预设：
 * 仅预设属主或 ADMIN 可建 / 改 / 启停 / 删；读面跟随预设可见性。
 */
@ApiTags("Run Preset Schedules")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("run-presets/schedules")
export class RunPresetScheduleController {
  constructor(private readonly svc: RunPresetScheduleService) {}

  @Get()
  @ApiOperation({ summary: "列出当前用户可见预设下的定时计划" })
  @ApiOkResponse({ type: RunPresetScheduleListResponseDto })
  @ApiQuery({ name: "presetId", required: false, type: String, format: "uuid" })
  async list(
    @Query() query: ListRunPresetSchedulesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{ items: RunPresetScheduleView[]; total: number }> {
    return this.svc.list(user, query);
  }

  @Post()
  @WriteGuard("run-preset", { scope: "authenticated" })
  @ApiOperation({ summary: "为某条预设新建定时计划" })
  @ApiOkResponse({ type: RunPresetScheduleResponseDto })
  async create(
    @Body() dto: CreateRunPresetScheduleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetScheduleView> {
    return this.svc.create(user, dto);
  }

  @Patch(":id")
  @WriteGuard("run-preset", { scope: "authenticated" })
  @ApiOperation({ summary: "更新定时计划的 cron 或启停状态（仅属主或管理员）" })
  @ApiOkResponse({ type: RunPresetScheduleResponseDto })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateRunPresetScheduleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetScheduleView> {
    return this.svc.update(user, id, dto);
  }

  @Post(":id/toggle")
  @WriteGuard("run-preset", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "翻转定时计划启停状态（仅属主或管理员）" })
  @ApiOkResponse({ type: RunPresetScheduleResponseDto })
  async toggle(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetScheduleView> {
    return this.svc.toggle(user, id);
  }

  @Delete(":id")
  @WriteGuard("run-preset", { scope: "authenticated" })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除定时计划（仅属主或管理员）" })
  @ApiNoContentResponse({ description: "计划已删除" })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.remove(user, id);
  }
}
