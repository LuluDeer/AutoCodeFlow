import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  actorOf,
  AuthenticatedRequest,
  InterventionBodyDto,
  ReassignBodyDto,
} from "./intervention/dto/intervention.dto";
import { OrchestrationInterventionService } from "./intervention/orchestration-intervention.service";

/**
 * ADR-053 · 人工干预 HTTP 面：角色只是粗门禁，owner/manager/ADMIN 的细粒度
 * 授权与 fencing 全在 service；类名/路径由 lead 统一注册，本文件不改 module。
 */
@ApiTags("OrchestrationIntervention")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("orchestration")
export class OrchestrationInterventionController {
  constructor(
    private readonly interventions: OrchestrationInterventionService,
  ) {}

  @Post("runs/:runId/pause")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "暂停运行：该 run 下全部在途节点置 blocked，停派发并释放租约",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description:
      "ORCH_INTERVENTION_ALREADY_RESOLVED / ORCH_NODE_NOT_RUNNABLE（run_not_pausable / run_pause_too_large）",
  })
  pauseRun(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.pauseRun({
      ...dto,
      runId,
      actor: actorOf(req),
    });
  }

  @Post("nodes/:nodeRunId/pause")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "暂停单个节点：仅该节点置 blocked（run 置 paused），并释放其租约",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description: "ORCH_NODE_NOT_RUNNABLE / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  pauseNode(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.pause(this.withNode(dto, nodeRunId, req));
  }

  @Post("nodes/:nodeRunId/retry")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "只重跑失败节点：新 attempt + 新 fencing token" })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description: "RESOURCE_LEASE_FENCED / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  retry(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.retry(this.withNode(dto, nodeRunId, req));
  }

  @Post("runs/:runId/resume")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "恢复运行：仅 paused 可恢复，全部 blocked 节点重取租约与预算后回 queued",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE（resume_not_paused / resume_no_blocked_nodes / run_resume_too_large） / RESOURCE_LEASE_FENCED / ORCH_BUDGET_REQUIRED / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  resumeRun(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.resumeRun({
      runId,
      reason: dto.reason,
      idempotencyKey: dto.idempotencyKey,
      expectedFencingToken: dto.expectedFencingToken,
      actor: actorOf(req),
    });
  }

  /** 节点级恢复：只动该节点（单节点语义），与 run 级批量恢复分开。 */
  @Post("nodes/:nodeRunId/resume")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "恢复节点：路径 nodeRunId 覆盖 body，仅恢复该节点",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description:
      "ORCH_NODE_NOT_RUNNABLE / RESOURCE_LEASE_FENCED / ORCH_BUDGET_REQUIRED",
  })
  resumeNode(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.resume(this.withNode(dto, nodeRunId, req));
  }

  @Post("nodes/:nodeRunId/reassign")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "改派：重算授权收窄；同/更低权限，跨级提权 409" })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description: "ORCH_NODE_NOT_RUNNABLE / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  reassign(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: ReassignBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.reassign(this.withNode(dto, nodeRunId, req));
  }

  @Post("nodes/:nodeRunId/takeover")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "人工接管：旧 holder 被 fencing，state=taken_over" })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description: "RESOURCE_LEASE_FENCED / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  takeover(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.takeover(this.withNode(dto, nodeRunId, req));
  }

  @Post("nodes/:nodeRunId/cancel")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "取消节点与 fork 子树：旧 holder 被 fencing，释放预留",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description:
      "RESOURCE_LEASE_FENCED / ORCH_NODE_NOT_RUNNABLE / ORCH_INTERVENTION_ALREADY_RESOLVED",
  })
  cancel(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.cancel(this.withNode(dto, nodeRunId, req));
  }

  @Post("runs/:runId/cancel")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "取消整个 run：全部在途节点置 cancelled、释放租约与预算切片",
  })
  @ApiForbiddenResponse({ description: "ORCH_INTERVENTION_UNAUTHORIZED" })
  @ApiConflictResponse({
    description:
      "ORCH_INTERVENTION_ALREADY_RESOLVED / ORCH_NODE_NOT_RUNNABLE（run_not_cancellable / run_cancel_too_large）",
  })
  cancelRun(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: InterventionBodyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.interventions.cancelRun({
      ...dto,
      runId,
      actor: actorOf(req),
    });
  }

  private withNode(
    dto: InterventionBodyDto | ReassignBodyDto,
    nodeRunId: string,
    req: AuthenticatedRequest,
  ) {
    return {
      ...dto,
      nodeRunId,
      actor: actorOf(req),
    };
  }
}
