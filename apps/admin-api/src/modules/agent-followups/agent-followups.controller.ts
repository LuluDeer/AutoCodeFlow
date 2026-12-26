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
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { AgentFollowupTodosService } from "./agent-followup-todos.service";
import { AgentSelfWakeService } from "./agent-self-wake.service";
import {
  AgentFollowupTodoListResponseDto,
  AgentFollowupTodoViewDto,
  CreateAgentFollowupTodoDto,
  CreateAgentFollowupTodoResponseDto,
  DeleteAgentFollowupTodoResponseDto,
  HandoverAgentFollowupTodoDto,
  HandoverAgentFollowupTodoResponseDto,
  ListAgentFollowupTodosQueryDto,
  UpdateAgentFollowupTodoStatusDto,
} from "./dto/agent-followup-todo.dto";
import {
  AgentSessionWakeListResponseDto,
  AgentSessionWakeViewDto,
  CancelAgentSessionWakeResponseDto,
  ListAgentSessionWakesQueryDto,
  ResetAgentSessionWakeRelayResponseDto,
  ScheduleAgentSessionWakeDto,
} from "./dto/agent-session-wake.dto";

/**
 * 跨会话可操作跟进待办（Follow-Up Todos）与有界会话自唤醒调度（Bounded Self-Wake）HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET    /api/agent-followups/todos`
 *  - `POST   /api/agent-followups/todos`
 *  - `PATCH  /api/agent-followups/todos/:id/status`
 *  - `POST   /api/agent-followups/todos/:id/handover`
 *  - `DELETE /api/agent-followups/todos/:id`
 *  - `GET    /api/agent-followups/wakes`
 *  - `POST   /api/agent-followups/wakes`
 *  - `POST   /api/agent-followups/wakes/reset-relay/:sessionId`
 *  - `DELETE /api/agent-followups/wakes/:id`
 *
 * 鉴权与路由纪律：
 *  - 类级仅挂 `@UseGuards(JwtAuthGuard)`，不挂 `@Roles(...)`，确保与 `@WriteGuard` 永不共存；
 *  - 全部写端点声明 `@WriteGuard("<resource>", { scope: "ownership" })`，服务层强制属主/ADMIN
 *    校验并记录对应的 `recordOwnershipAssertion("<resource>", "write")` 证据；
 *  - 静态/嵌套路径（如 `wakes/reset-relay/:sessionId`、`todos/:id/status`、`todos/:id/handover`）
 *    均注册于单段 `:id` 参数路径之前。
 */
@ApiTags("Agent Follow-Ups & Self-Wakes")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent-followups")
export class AgentFollowupsController {
  constructor(
    private readonly todos: AgentFollowupTodosService,
    private readonly wakes: AgentSelfWakeService,
  ) {}

  // ── Follow-Up Todos ────────────────────────────────────────────────────────

  @Get("todos")
  @ApiOperation({
    summary:
      "列出当前用户的跨会话跟进待办（支持扁平或按组折叠，按状态/员工/负责方过滤）",
  })
  @ApiOkResponse({ type: AgentFollowupTodoListResponseDto })
  @ApiBadRequestResponse({ description: "查询过滤参数非法" })
  @ApiForbiddenResponse({ description: "非管理员不得指定查看其他用户待办" })
  listTodos(
    @CurrentUser() user: AuthUser,
    @Query() query: ListAgentFollowupTodosQueryDto,
  ): Promise<AgentFollowupTodoListResponseDto> {
    return this.todos.list(user, query);
  }

  @Post("todos")
  @WriteGuard("agent_followup_todo", { scope: "ownership" })
  @ApiOperation({
    summary:
      "创建跟进待办（携带 dedupeKey 时自动执行打开态去重与 14d 交接 / 30d 忽略抑制）",
    description:
      "若命中已有 open 待办或未过期的去重抑制窗口，返回 `{ created: false, skippedReason }` 而不重复建单。",
  })
  @ApiCreatedResponse({ type: CreateAgentFollowupTodoResponseDto })
  @ApiBadRequestResponse({
    description: "待办参数或 linkUrl（仅允许 https://）非法",
  })
  @ApiForbiddenResponse({ description: "无权代其他用户登记待办" })
  createTodo(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateAgentFollowupTodoDto,
  ): Promise<CreateAgentFollowupTodoResponseDto> {
    return this.todos.create(user, dto);
  }

  @Patch("todos/:id/status")
  @WriteGuard("agent_followup_todo", { scope: "ownership" })
  @ApiOperation({
    summary:
      "更新跟进待办状态（open / done / handed_over / dismissed），并按需写入抑制窗口",
  })
  @ApiParam({ name: "id", format: "uuid", description: "跟进待办 ID" })
  @ApiOkResponse({ type: AgentFollowupTodoViewDto })
  @ApiBadRequestResponse({ description: "目标状态非法" })
  @ApiNotFoundResponse({ description: "待办不存在或当前用户无权访问" })
  updateTodoStatus(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAgentFollowupTodoStatusDto,
  ): Promise<AgentFollowupTodoViewDto> {
    return this.todos.updateStatus(user, id, dto);
  }

  @Post("todos/:id/handover")
  @WriteGuard("agent_followup_todo", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "一键交接给数字员工（写 14 天去重窗口并返回工作台预填载荷，绝不自动发送）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "跟进待办 ID" })
  @ApiOkResponse({ type: HandoverAgentFollowupTodoResponseDto })
  @ApiBadRequestResponse({
    description: "可选 employeeId 或 customPrompt 非法",
  })
  @ApiNotFoundResponse({ description: "待办不存在或当前用户无权访问" })
  handoverTodo(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto?: HandoverAgentFollowupTodoDto,
  ): Promise<HandoverAgentFollowupTodoResponseDto> {
    return this.todos.handover(user, id, dto ?? {});
  }

  @Delete("todos/:id")
  @WriteGuard("agent_followup_todo", { scope: "ownership" })
  @ApiOperation({
    summary: "软忽略跟进待办（置为 dismissed 并写入 30 天去重抑制窗口）",
  })
  @ApiParam({ name: "id", format: "uuid", description: "跟进待办 ID" })
  @ApiOkResponse({ type: DeleteAgentFollowupTodoResponseDto })
  @ApiNotFoundResponse({ description: "待办不存在或当前用户无权访问" })
  dismissTodo(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<DeleteAgentFollowupTodoResponseDto> {
    return this.todos.softDismiss(user, id);
  }

  // ── Bounded Session Self-Wakes ─────────────────────────────────────────────

  @Get("wakes")
  @ApiOperation({
    summary: "列出会话自唤醒计划（支持按 sessionId / status 过滤）",
  })
  @ApiOkResponse({ type: AgentSessionWakeListResponseDto })
  @ApiBadRequestResponse({ description: "查询过滤参数非法" })
  @ApiNotFoundResponse({ description: "指定 sessionId 不存在或无权访问" })
  listWakes(
    @CurrentUser() user: AuthUser,
    @Query() query: ListAgentSessionWakesQueryDto,
  ): Promise<AgentSessionWakeListResponseDto> {
    return this.wakes.list(user, query);
  }

  @Post("wakes")
  @WriteGuard("agent_session_wake", { scope: "ownership" })
  @ApiOperation({
    summary:
      "调度有界会话自唤醒（强制 1 分钟..30 天、单会话最多 5 条、连续接力上限 24 次）",
  })
  @ApiCreatedResponse({ type: AgentSessionWakeViewDto })
  @ApiBadRequestResponse({
    description: "延迟超出 1 分钟..30 天区间或 note/参数非法",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权操作" })
  @ApiConflictResponse({
    description: "单会话打开态唤醒已达 5 条或连续接力已达 24 次硬上限",
  })
  scheduleWake(
    @CurrentUser() user: AuthUser,
    @Body() dto: ScheduleAgentSessionWakeDto,
  ): Promise<AgentSessionWakeViewDto> {
    return this.wakes.scheduleWake(user, dto);
  }

  @Post("wakes/reset-relay/:sessionId")
  @WriteGuard("agent_session_wake", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "在人工发送消息后复位指定会话的连续自唤醒接力计数",
  })
  @ApiParam({
    name: "sessionId",
    format: "uuid",
    description: "目标 Agent 会话 ID",
  })
  @ApiOkResponse({ type: ResetAgentSessionWakeRelayResponseDto })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权操作" })
  resetWakeRelay(
    @CurrentUser() user: AuthUser,
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
  ): Promise<ResetAgentSessionWakeRelayResponseDto> {
    return this.wakes.resetRelayStreak(user, sessionId);
  }

  @Delete("wakes/:id")
  @WriteGuard("agent_session_wake", { scope: "ownership" })
  @ApiOperation({
    summary: "取消尚处于 scheduled 状态的会话自唤醒计划",
  })
  @ApiParam({ name: "id", format: "uuid", description: "自唤醒计划 ID" })
  @ApiOkResponse({ type: CancelAgentSessionWakeResponseDto })
  @ApiNotFoundResponse({ description: "自唤醒计划不存在或当前用户无权访问" })
  @ApiConflictResponse({
    description: "自唤醒计划已触发或非 scheduled 状态，无法取消",
  })
  cancelWake(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<CancelAgentSessionWakeResponseDto> {
    return this.wakes.cancelWake(user, id);
  }
}
