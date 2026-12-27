import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  ApplyStepDecisionsDto,
  ApplyStepDecisionsResponseDto,
  PlanChecklistResponseDto,
  UpdateStepProgressDto,
  UpdateStepProgressResponseDto,
} from "./dto/step-decisions.dto";
import { StepDecisionsService } from "./step-decisions.service";

/**
 * 计划卡交互式逐步骤勾选审批与实时进度追踪 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET   /api/agent-plan/cards/:cardId/checklist`
 *  - `POST  /api/agent-plan/cards/:cardId/step-decisions`
 *  - `PATCH /api/agent-plan/cards/:cardId/steps/:stepId/progress`
 *
 * 鉴权说明：
 *  - 整类仅挂 `@UseGuards(JwtAuthGuard)`，不声明类级 `@Roles`（避免与写面 `@WriteGuard` 共存冲突）；
 *  - 读面 `GET checklist` 声明 `@Roles(UserRole.ADMIN, UserRole.USER)`，服务层走会话读归属校验；
 *  - 写面 `POST step-decisions` 与 `PATCH steps/:stepId/progress` 均声明
 *    `@WriteGuard("agent-session", { scope: "ownership" })`，服务层执行会话写归属校验并记录
 *    `recordOwnershipAssertion("agent-session", "write")` 证据。
 */
@ApiTags("AgentPlan")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent-plan/cards/:cardId")
export class StepDecisionsController {
  constructor(private readonly stepDecisions: StepDecisionsService) {}

  @Get("checklist")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查看计划卡逐步骤检查清单与收紧后的允许工具列表",
    description:
      "校验会话读访问权限后，规范化返回计划卡步骤清单、各状态计数、已批准步骤 SHA-256 摘要以及移除仅被跳过步骤引用工具后的允许工具列表。",
  })
  @ApiParam({ name: "cardId", description: "计划卡 ID", format: "uuid" })
  @ApiOkResponse({
    type: PlanChecklistResponseDto,
    description: "规范化后的计划步骤检查清单",
  })
  @ApiNotFoundResponse({ description: "计划卡不存在或当前用户无权查看" })
  getChecklist(
    @Param("cardId", ParseUuidShapePipe) cardId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<PlanChecklistResponseDto> {
    return this.stepDecisions.getChecklist(cardId, user ?? null);
  }

  @Post("step-decisions")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session", { scope: "ownership" })
  @ApiOperation({
    summary: "提交计划卡逐步骤勾选审批、跳过与说明修订决定",
    description:
      "校验会话写归属、步骤存在性与至少保留 1 个批准步骤；对 editedDetail 执行密钥脱敏并限长 2000 字符；通过乐观锁条件 UPDATE 原子更新 agent_plan_cards 并记录审计日志，返回最新检查清单与系统约束指令。",
  })
  @ApiParam({ name: "cardId", description: "计划卡 ID", format: "uuid" })
  @ApiBody({ type: ApplyStepDecisionsDto })
  @ApiOkResponse({
    type: ApplyStepDecisionsResponseDto,
    description: "更新后的计划步骤检查清单与显式禁止跳过步骤的系统指令",
  })
  @ApiBadRequestResponse({
    description: "存在未知/重复 stepId、批准 0 个步骤或载荷格式非法",
  })
  @ApiNotFoundResponse({ description: "计划卡不存在或当前用户无写权限" })
  @ApiConflictResponse({
    description: "计划卡处于终态、并发版本冲突或试图跳过已开始执行的步骤",
  })
  applyStepDecisions(
    @Param("cardId", ParseUuidShapePipe) cardId: string,
    @Body() dto: ApplyStepDecisionsDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ApplyStepDecisionsResponseDto> {
    return this.stepDecisions.applyStepDecisions(cardId, dto, user ?? null);
  }

  @Patch("steps/:stepId/progress")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session", { scope: "ownership" })
  @ApiOperation({
    summary: "更新单个已批准计划步骤的实时执行进度",
    description:
      "校验会话写归属后，将已批准步骤流转为 in_progress / completed / failed，并可选附带自动脱敏的进度备注；对已跳过或未批准步骤一律返回 409 拒绝。",
  })
  @ApiParam({ name: "cardId", description: "计划卡 ID", format: "uuid" })
  @ApiParam({ name: "stepId", description: "计划步骤编号（如 step-1）" })
  @ApiBody({ type: UpdateStepProgressDto })
  @ApiOkResponse({
    type: UpdateStepProgressResponseDto,
    description: "更新后的计划步骤检查清单与目标步骤最新快照",
  })
  @ApiBadRequestResponse({ description: "目标进度状态或参数非法" })
  @ApiNotFoundResponse({
    description: "计划卡/步骤不存在或当前用户无写权限",
  })
  @ApiConflictResponse({
    description: "步骤已被跳过/未批准/已完成回退，或计划卡并发版本冲突",
  })
  updateStepProgress(
    @Param("cardId", ParseUuidShapePipe) cardId: string,
    @Param("stepId") stepId: string,
    @Body() dto: UpdateStepProgressDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<UpdateStepProgressResponseDto> {
    return this.stepDecisions.updateStepProgress(
      cardId,
      stepId,
      dto,
      user ?? null,
    );
  }
}
