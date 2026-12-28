import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { Public } from "../../common/decorators/public.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { A2A_WORDS } from "./a2a.constants";
import { A2aAuthGuard, A2aRequires } from "./a2a-auth.guard";
import { requireA2aPrincipal } from "./a2a-auth.util";
import { A2aCardService } from "./a2a-card.service";
import { A2A_TOKEN_GUARD_REASON } from "./a2a.constants";
import { A2aTaskService } from "./a2a-task.service";
import {
  A2aAgentCardDto,
  A2aCancelTaskRequestDto,
  A2aCancelTaskResponseDto,
  A2aCreateTaskRequestDto,
  A2aCreateTaskResponseDto,
  A2aTaskStatusResponseDto,
} from "./dto/a2a-task.dto";

/**
 * A2A 任务面（R38 · P0-1）：受理 / 查状态 / 取消 + 员工能力卡（P0-3）。
 *
 * ## 为什么是 `@Public() + @WriteGuard(scope:'token')`
 *
 * 这是本仓既有的**机器面**形态（`declared-token`，与 P4-E gate 面、执行器面同款）：
 * 全局 `JwtAuthGuard` 让路，鉴权由 `A2aAuthGuard` 承担——因为它要的判定
 * （`api_keys.scopes` 能力词）不是「JWT 还是 API Key」，而是「这把 key 有没有
 * 这个域」。若走全局守卫的 acf_ 分支，POST 会一律被要求 `manage`，那是 §5.2
 * 明令禁止的粗桶放行。
 *
 * ## 状态码语义
 *
 * · 受理 = `202`（活已排队，不是「已完成」）；幂等重放同样 202 + `deduplicated:true`；
 * · 状态读 = `200`；取消 = `200`（返回取消后的最终状态，含「本来就终态」的幂等情形）；
 * · 红档等人工 **不是错误**：状态读返回 `state=escalated`（§5.5 关键一条）。
 */
@ApiTags("A2A")
@ApiBearerAuth()
@Controller("a2a")
@Public()
@UseGuards(A2aAuthGuard)
export class A2aTaskController {
  constructor(
    private readonly tasks: A2aTaskService,
    private readonly cards: A2aCardService,
  ) {}

  @Post("tasks")
  @HttpCode(202)
  @WriteGuard("a2a", {
    scope: "token",
    reason: A2A_TOKEN_GUARD_REASON,
  })
  @A2aRequires(A2A_WORDS.create)
  @ApiOperation({
    summary: "受理一次委派（202 + 任务句柄；同幂等键重放不新建行）",
    description:
      "受理后立即返回 taskId 与轮询/取消地址；同一 API Key + 同一 idempotencyKey 只产生一条任务，同键不同体返回 409。",
  })
  @ApiAcceptedResponse({ type: A2aCreateTaskResponseDto })
  @ApiUnauthorizedResponse({
    description: "API_KEY_INVALID（凭据无效/吊销/过期）",
  })
  @ApiForbiddenResponse({
    description:
      "API_KEY_SCOPE_DENIED / EMPLOYEE_GRANT_MISSING / EMPLOYEE_NO_EFFECTIVE_CAPABILITY",
  })
  @ApiConflictResponse({
    description:
      "A2A_IDEMPOTENCY_CONFLICT / EMPLOYEE_NOT_PUBLISHED / EMPLOYEE_BUDGET_EXHAUSTED",
  })
  create(
    @Body() dto: A2aCreateTaskRequestDto,
    @Req() req: Record<string, unknown>,
  ): Promise<A2aCreateTaskResponseDto> {
    return this.tasks.create(dto, requireA2aPrincipal(req));
  }

  @Get("tasks/:taskId")
  @WriteGuard("a2a", { scope: "token", reason: A2A_TOKEN_GUARD_REASON })
  @A2aRequires(A2A_WORDS.read)
  @ApiOperation({
    summary:
      "按句柄查状态（O(1) 读；state 为 work_item 八态，escalated 不是错误）",
  })
  @ApiParam({ name: "taskId", format: "uuid" })
  @ApiOkResponse({ type: A2aTaskStatusResponseDto })
  @ApiNotFoundResponse({ description: "A2A_TASK_NOT_FOUND" })
  get(
    @Param("taskId", ParseUuidShapePipe) taskId: string,
    @Req() req: Record<string, unknown>,
  ): Promise<A2aTaskStatusResponseDto> {
    return this.tasks.get(taskId, requireA2aPrincipal(req));
  }

  @Post("tasks/:taskId/cancel")
  @HttpCode(200)
  @WriteGuard("a2a", { scope: "token", reason: A2A_TOKEN_GUARD_REASON })
  @A2aRequires(A2A_WORDS.cancel)
  @ApiOperation({
    summary: "取消（复用既有会话中止；已终态则幂等返回 cancelled=false）",
  })
  @ApiParam({ name: "taskId", format: "uuid" })
  @ApiOkResponse({ type: A2aCancelTaskResponseDto })
  @ApiNotFoundResponse({ description: "A2A_TASK_NOT_FOUND" })
  cancel(
    @Param("taskId", ParseUuidShapePipe) taskId: string,
    @Body() dto: A2aCancelTaskRequestDto,
    @Req() req: Record<string, unknown>,
  ): Promise<A2aCancelTaskResponseDto> {
    return this.tasks.cancel(taskId, dto, requireA2aPrincipal(req));
  }

  @Get("agents/:employeeId/card")
  @WriteGuard("a2a", { scope: "token", reason: A2A_TOKEN_GUARD_REASON })
  @A2aRequires(A2A_WORDS.read)
  @ApiOperation({
    summary: "员工能力卡（只列已发布 ∧ 我有授权的员工，能力为 E ∩ G）",
  })
  @ApiParam({ name: "employeeId", format: "uuid" })
  @ApiOkResponse({ type: A2aAgentCardDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "EMPLOYEE_GRANT_MISSING" })
  card(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Req() req: Record<string, unknown>,
  ): Promise<A2aAgentCardDto> {
    return this.cards.employeeCard(employeeId, requireA2aPrincipal(req).userId);
  }
}
