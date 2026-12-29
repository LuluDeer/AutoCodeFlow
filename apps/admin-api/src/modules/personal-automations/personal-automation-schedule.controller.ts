import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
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

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { PersonalAutomationScheduleService } from "./personal-automation-schedule.service";
import { PersonalAutomationEmployeeSessionService } from "./personal-automation-employee-session.service";
import {
  PersonalAutomationScheduleListDto,
  RunPersonalAutomationScheduleResultDto,
} from "./dto/personal-automation-schedule.dto";
import {
  CreateEmployeeSessionScheduleDto,
  EmployeeSessionScheduleListDto,
  EmployeeSessionScheduleViewDto,
  ListEmployeeSessionSchedulesQueryDto,
} from "./dto/personal-automation-employee-session.dto";
import { QueryPersonalAutomationSchedulesDto } from "./dto/query-personal-automation-schedules.dto";

/**
 * Wave 10 (R47)：个人自动化 cron 调度计划读 / 手动触发端点。
 *
 * 全部端点只认 JWT 当前用户，按 `ownerUserId = String(user.id)` 隔离；
 * 计划不存在与非本人一律 404（不泄露存在性）。
 */
@ApiTags("Personal Automations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("personal-automation-schedules")
export class PersonalAutomationScheduleController {
  constructor(
    private readonly schedules: PersonalAutomationScheduleService,
    private readonly employeeSessions: PersonalAutomationEmployeeSessionService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "列出当前用户的个人自动化 cron 调度计划（分页，创建时间倒序）",
    description: "只返回当前 JWT 用户的计划，不接受调用方传入的用户标识。",
  })
  @ApiOkResponse({ type: PersonalAutomationScheduleListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: QueryPersonalAutomationSchedulesDto,
  ): Promise<PersonalAutomationScheduleListDto> {
    return this.schedules.list(user, query);
  }

  // ── 员工会话定时回流（Wave 59）：静态 `session` 段声明在 `:id` 之前 ──

  @Get("session")
  @ApiOperation({
    summary: "列出当前用户在本员工会话内创建的定时（只认调用者自己的会话）",
    description:
      "强制 automation.employeeSessionId === sessionId 且规则归当前用户；会话不存在或越权一律 404。",
  })
  @ApiOkResponse({ type: EmployeeSessionScheduleListDto })
  listSessionSchedules(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEmployeeSessionSchedulesQueryDto,
  ): Promise<EmployeeSessionScheduleListDto> {
    return this.employeeSessions.listForSession({
      sessionId: query.sessionId,
      user,
    });
  }

  @Post("session")
  @WriteGuard("personal-automation-schedules", { scope: "authenticated" })
  @ApiOperation({
    summary: "在员工会话内创建回流定时（到期送回原会话，不新建会话）",
    description:
      "每会话活跃上限 50 条；拒绝没有下一次落点的 cron；创建即预排下一次 run 并冻结触发快照。",
  })
  @ApiCreatedResponse({ type: EmployeeSessionScheduleViewDto })
  createSessionSchedule(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEmployeeSessionScheduleDto,
  ): Promise<EmployeeSessionScheduleViewDto> {
    return this.employeeSessions.createForSession(
      { sessionId: dto.sessionId, user },
      dto,
    );
  }

  @Delete("session/:sessionId/:id")
  @WriteGuard("personal-automation-schedules", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "取消本员工会话内的一条定时（跨会话 / 非本人 / 不存在同形 404）",
  })
  @ApiNoContentResponse({ description: "已取消" })
  async cancelSessionSchedule(
    @CurrentUser() user: AuthUser,
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.employeeSessions.cancelForSession({ sessionId, user }, id);
  }

  @Post(":id/run")
  @WriteGuard("personal-automation-schedules", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "立即运行一次个人自动化调度计划（仅本人）",
    description:
      "推进 nextRunAt 并分发一次 schedule 事件；执行失败记 failed 摘要并返回 200（不抛 500）。",
  })
  @ApiOkResponse({ type: RunPersonalAutomationScheduleResultDto })
  runNow(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<RunPersonalAutomationScheduleResultDto> {
    return this.schedules.runNow(user, id);
  }
}
