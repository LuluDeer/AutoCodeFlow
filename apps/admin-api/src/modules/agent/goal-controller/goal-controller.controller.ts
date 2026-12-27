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
  ApiBody,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  EvaluateGoalTurnDto,
  EvaluateGoalTurnResponseDto,
  GoalControllerStatusResponseDto,
  NudgeGoalControllerDto,
  StartGoalControllerDto,
  StopGoalControllerDto,
} from "./dto/goal-controller.dto";
import { GoalControllerService } from "./goal-controller.service";

/**
 * 自主目标执行控制器 HTTP 面（`/api/agent/goal-controller`）。
 *
 * 路由清单：
 *  - `GET  /api/agent/goal-controller/:sessionId/status`        读当前自主目标状态与预算（无目标行 fail-open）
 *  - `POST /api/agent/goal-controller/:sessionId/start`         显式确认并启动/重装自主目标推进（HTTP 200）
 *  - `POST /api/agent/goal-controller/:sessionId/nudge`         写入脱敏运行中人工微调指令（HTTP 200）
 *  - `POST /api/agent/goal-controller/:sessionId/stop`          安全停用自主续航（HTTP 200，幂等）
 *  - `POST /api/agent/goal-controller/:sessionId/evaluate-turn` 判定最新一轮回复并落库快照（HTTP 200）
 *
 * 鉴权纪律：
 *  - 类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，绝不混用 `@WriteGuard`；
 *  - 服务层在 `GET` 上执行读归属校验 `assertAgentSessionAccess(user ?? null, session, { mode: "read" })`，
 *    在所有 `POST` 上执行写归属校验 `assertAgentSessionOperate(user ?? null, session)`，无权与不存在同形 404。
 */
@ApiTags("Agent Goal Controller")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/goal-controller")
export class GoalControllerController {
  constructor(private readonly goalController: GoalControllerService) {}

  @Get(":sessionId/status")
  @ApiOperation({
    summary: "读取会话自主目标执行状态、轮次/墙钟余量与最近判定",
    description:
      "校验会话读归属后返回自主目标配置、剩余轮次与墙钟预算、待消费 pendingNudge、最近判定快照及关联数字员工目标 ID；尚无目标行时 fail-open 返回未启用状态。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: GoalControllerStatusResponseDto,
    description: "自主目标执行状态",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权访问" })
  getStatus(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<GoalControllerStatusResponseDto> {
    return this.goalController.getStatus(sessionId, user ?? null);
  }

  @Post(":sessionId/start")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "显式确认并启动自主目标多轮执行",
    description:
      "要求显式传入 confirmed: true、非空 objective、轮次预算（1..20）与墙钟上限（5..240 分钟），原子 upsert 并武装 agent_session_goals，记录审计 agent_goal_controller.start。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: StartGoalControllerDto })
  @ApiOkResponse({
    type: GoalControllerStatusResponseDto,
    description: "已启动的自主目标执行状态",
  })
  @ApiBadRequestResponse({
    description: "未传 confirmed: true 或目标/轮次/墙钟/关联目标 ID 参数非法",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权操作" })
  @ApiConflictResponse({ description: "并发修改引发乐观锁 revision 冲突" })
  start(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: StartGoalControllerDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<GoalControllerStatusResponseDto> {
    return this.goalController.start(sessionId, dto, user ?? null);
  }

  @Post(":sessionId/nudge")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "写入运行中人工微调指令（不污染原始对话历史）",
    description:
      "对人工指令脱敏并截断至 1500 字后暂存到 agent_session_goals.pending_nudge，待下次 continue 判定时注入续推提示词并清空；记录审计 agent_goal_controller.nudge。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: NudgeGoalControllerDto })
  @ApiOkResponse({
    type: GoalControllerStatusResponseDto,
    description: "已写入 pendingNudge 的目标状态",
  })
  @ApiBadRequestResponse({ description: "nudge 为空或超过长度上限" })
  @ApiNotFoundResponse({ description: "会话无权访问或尚未创建会话目标" })
  @ApiConflictResponse({ description: "并发修改引发乐观锁 revision 冲突" })
  nudge(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: NudgeGoalControllerDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<GoalControllerStatusResponseDto> {
    return this.goalController.nudge(sessionId, dto, user ?? null);
  }

  @Post(":sessionId/stop")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "安全停用自主目标续航（auto_continue = false）",
    description:
      "幂等关闭 agent_session_goals.auto_continue，保留已有目标与判定记录（可选清空 pendingNudge），记录审计 agent_goal_controller.stop。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: StopGoalControllerDto, required: false })
  @ApiOkResponse({
    type: GoalControllerStatusResponseDto,
    description: "停用后的自主目标状态",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权操作" })
  @ApiConflictResponse({ description: "并发修改引发乐观锁 revision 冲突" })
  stop(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: StopGoalControllerDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<GoalControllerStatusResponseDto> {
    return this.goalController.stop(sessionId, dto ?? {}, user ?? null);
  }

  @Post(":sessionId/evaluate-turn")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "评估最新一轮回复并决定是否入队下一自主轮次",
    description:
      "依次检查墙钟与轮次硬停闸门、人工审批/输入等待、实证目标达成，否则生成非破坏性续推提示词并消费脱敏后的 pendingNudge，持久化 last_verdict_json。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: EvaluateGoalTurnDto, required: false })
  @ApiOkResponse({
    type: EvaluateGoalTurnResponseDto,
    description: "本轮回复判定结果与最新状态快照",
  })
  @ApiBadRequestResponse({ description: "轮次或工具计数参数非法" })
  @ApiNotFoundResponse({ description: "会话无权访问或尚未创建会话目标" })
  @ApiConflictResponse({ description: "并发修改引发乐观锁 revision 冲突" })
  evaluateTurn(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: EvaluateGoalTurnDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<EvaluateGoalTurnResponseDto> {
    return this.goalController.evaluateTurn(sessionId, dto ?? {}, user ?? null);
  }
}
