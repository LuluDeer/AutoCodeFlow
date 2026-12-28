import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import {
  ScheduleHeatmapQueryDto,
  ScheduleHeatmapResponseDto,
} from "./dto/schedule-advisor.dto";
import { ScheduleAdvisorService } from "./schedule-advisor.service";

/**
 * INNOV-3：企业定时任务并发热力图与智能错峰顾问 HTTP 面（纯只读、零迁移）。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `GET /api/tasks/schedule-advisor/heatmap?hours=24&executorId=<uuid>`
 *
 * ⚠️ 装配顺序说明：
 * `TaskController` 声明了参数化路由 `GET /api/tasks/:id`。
 * 在 `AppModule.imports` 中必须将 `ScheduleAdvisorModule` 注册在 `TaskModule` **之前**，
 * 以确保静态路由优先匹配而不会被 `:id` 参数路由拦截。
 */
@ApiTags("Task Management")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("tasks/schedule-advisor")
export class ScheduleAdvisorController {
  constructor(
    private readonly scheduleAdvisorService: ScheduleAdvisorService,
  ) {}

  @Get("heatmap")
  @ApiOperation({
    summary: "获取定时任务未来并发热力图与智能错峰建议",
    description:
      "推演未来 1..48 小时（默认 24 小时）内当前用户可见的启用态 Cron 任务的分钟级触发时刻，" +
      "输出 24 小时聚合与 24×4 刻钟（96 槽位）热力图、同执行器/同互斥组/全局峰值碰撞热点，" +
      "以及严格保持原调度频次的可执行错峰 Cron 建议与预计削峰百分比。ADMIN 看全局，普通用户仅看本人及成员项目任务。",
  })
  @ApiOkResponse({
    type: ScheduleHeatmapResponseDto,
    description: "定时任务并发热力图与错峰优化建议报告",
  })
  @ApiBadRequestResponse({
    description: "hours 超出 1..48 范围或 executorId 非合法 UUID 形态",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  getHeatmap(
    @Query() query: ScheduleHeatmapQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ScheduleHeatmapResponseDto> {
    return this.scheduleAdvisorService.getHeatmap(query, user);
  }
}
