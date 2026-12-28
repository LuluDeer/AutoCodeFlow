import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  ExecutionTriageResponseDto,
  LaunchTriageEmployeeDto,
  LaunchTriageEmployeeResponseDto,
} from "./dto/execution-triage.dto";
import { ExecutionTriageService } from "./execution-triage.service";

/**
 * W49-4：自动化任务执行异常智能归因与一键排障联动 HTTP 面（零迁移）。
 *
 * 路由（挂全局前缀 `/api`）：
 * - `GET  /api/tasks/:taskId/executions/:execId/triage`
 * - `POST /api/tasks/:taskId/executions/:execId/triage/launch-employee`
 *
 * 权限口径：
 * - GET 归因：仅需登录 + 任务读权限校验；
 * - POST 发起数字员工排障：`@WriteGuard("task", { scope: "ownership" })`（严禁与 `@Roles` 共存），
 *   由服务层校验任务写归属（落 `task:write` 证据）与目标数字员工有效授权。
 */
@ApiTags("Task Management")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("tasks")
export class ExecutionTriageController {
  constructor(private readonly triageService: ExecutionTriageService) {}

  @Get(":taskId/executions/:execId/triage")
  @ApiOperation({
    summary: "获取执行异常智能归因与修复建议",
    description:
      "一次返回确定性故障指纹（OOM/Timeout/Permission/Network/DNS/Auth/Syntax/Runtime + 脱敏错误日志尾）、连续失败与 24h 复发统计、对照最近一次成功执行的基线增量、fail-open 关联知识库与历史事故复盘 Top-3，以及确定性可执行修复建议。",
  })
  @ApiParam({ name: "taskId", description: "任务 ID（UUID）" })
  @ApiParam({ name: "execId", description: "执行记录 ID（UUID）" })
  @ApiOkResponse({
    type: ExecutionTriageResponseDto,
    description: "结构化执行异常归因报告",
  })
  @ApiBadRequestResponse({ description: "taskId 或 execId 不是合法 UUID" })
  @ApiForbiddenResponse({ description: "当前用户对该任务无读权限" })
  @ApiNotFoundResponse({ description: "任务或执行记录不存在" })
  getTriage(
    @Param("taskId", ParseUuidShapePipe) taskId: string,
    @Param("execId", ParseUuidShapePipe) execId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<ExecutionTriageResponseDto> {
    return this.triageService.getTriage(taskId, execId, user);
  }

  @Post(":taskId/executions/:execId/triage/launch-employee")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("task", { scope: "ownership" })
  @ApiOperation({
    summary: "一键联动数字员工发起排障会话",
    description:
      "校验当前用户对任务的写归属及对目标数字员工的有效授权后，生成经 RuntimeSecretScrubber 兜底脱敏的排障证据 Prompt；注入 AgentSessionService 时直接创建工作台会话并返回 sessionId/workbenchUrl，未注入时优雅降级返回预填工作台所需的 launchPrompt 与 workbenchUrl。",
  })
  @ApiParam({ name: "taskId", description: "任务 ID（UUID）" })
  @ApiParam({ name: "execId", description: "执行记录 ID（UUID）" })
  @ApiOkResponse({
    type: LaunchTriageEmployeeResponseDto,
    description: "排障会话启动结果或工作台预填降级结果",
  })
  @ApiBadRequestResponse({ description: "路径 UUID 或请求体参数校验失败" })
  @ApiForbiddenResponse({
    description: "无权操作该任务，或缺少目标数字员工的有效授权",
  })
  @ApiNotFoundResponse({ description: "任务、执行记录或目标数字员工不存在" })
  @ApiConflictResponse({ description: "目标数字员工或当前版本未发布" })
  launchEmployee(
    @Param("taskId", ParseUuidShapePipe) taskId: string,
    @Param("execId", ParseUuidShapePipe) execId: string,
    @Body() dto: LaunchTriageEmployeeDto,
    @CurrentUser() user: RequestUser,
  ): Promise<LaunchTriageEmployeeResponseDto> {
    return this.triageService.launchEmployee(taskId, execId, dto, user);
  }
}
