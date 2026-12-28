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
  TaskFlakinessQueryDto,
  TaskFlakinessReportDto,
} from "./dto/task-reliability.dto";
import { TaskReliabilityService } from "./task-reliability.service";

/**
 * INNOV-15：定时任务抖动/脆弱度评分与执行器偏斜诊断引擎 HTTP 面（纯只读、零迁移）。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `GET /api/tasks/reliability/flakiness?days=14&limit=20`
 *
 * ⚠️ 装配顺序说明：
 * `TaskController` 声明了参数化路由 `GET /api/tasks/:id`。
 * 在 `AppModule.imports` 中必须将 `TaskReliabilityModule` 注册在 `TaskModule` **之前**，
 * 以确保静态路由优先匹配而不会被 `:id` 参数路由拦截。
 */
@ApiTags("Task Management")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("tasks/reliability")
export class TaskReliabilityController {
  constructor(
    private readonly taskReliabilityService: TaskReliabilityService,
  ) {}

  @Get("flakiness")
  @ApiOperation({
    summary: "获取定时任务抖动/脆弱度评分与执行器偏斜诊断报告",
    description:
      "基于近 N 天（1..90，默认 14）内当前用户权限可见任务的非合成终态执行（synthetic = false），" +
      "计算状态翻转率（success↔failed）、失败率、超时率与综合抖动/脆弱度评分（0..100），" +
      "自动识别同一任务跨执行器的偏斜故障（执行器 A 失败率 ≥60% 且执行器 B ≤15%），" +
      "并结合当前任务配置输出可直接落地的重试次数、退避间隔、超时阈值与执行器固定调优建议。" +
      "ADMIN 看全局，普通用户及 API Key 仅看本人创建或具备成员权限项目的任务。",
  })
  @ApiOkResponse({
    type: TaskFlakinessReportDto,
    description: "定时任务抖动/脆弱度评分与执行器偏斜诊断报告",
  })
  @ApiBadRequestResponse({
    description:
      "查询参数超出合法范围（days 需为 1..90 整数，limit 需为 1..100 整数）",
  })
  @ApiUnauthorizedResponse({
    description: "未登录或令牌无效",
  })
  getFlakinessReport(
    @Query() query: TaskFlakinessQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<TaskFlakinessReportDto> {
    return this.taskReliabilityService.getFlakinessReport(query, user);
  }
}
