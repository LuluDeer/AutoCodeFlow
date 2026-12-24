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

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { PersonalAutomationScheduleService } from "./personal-automation-schedule.service";
import {
  PersonalAutomationScheduleListDto,
  RunPersonalAutomationScheduleResultDto,
} from "./dto/personal-automation-schedule.dto";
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
  constructor(private readonly schedules: PersonalAutomationScheduleService) {}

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
