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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { OrchestrationSwimlaneService } from "./orchestration-swimlane.service";
import {
  HandoffContractValidationResponseDto,
  OrchestrationReplayDossierResponseDto,
  OrchestrationSwimlaneResponseDto,
  ValidateHandoffContractDto,
  type HandoffContractValidationResult,
  type OrchestrationReplayDossierResponse,
  type OrchestrationSwimlaneResponse,
} from "./orchestration-swimlane.types";

/**
 * Multi-Agent Swimlane Sequence Timeline, Redacted Replay Dossier & Typed
 * Handoff Contract Dry-Run HTTP controller (`/api/orchestrations/runs/:runId`).
 *
 * Security & routing invariants:
 *  - Protected by `JwtAuthGuard` and explicit method-level
 *    `@Roles(UserRole.ADMIN, UserRole.USER)` only (never combined with
 *    `@WriteGuard`);
 *  - All routes are static subpaths (`swimlane`, `replay`, `validate-handoff`)
 *    and enforce run existence (`404`) plus caller visibility (`403`) in the
 *    service layer.
 */
@ApiTags("OrchestrationSwimlane")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestrations/runs/:runId")
export class OrchestrationSwimlaneController {
  constructor(private readonly swimlane: OrchestrationSwimlaneService) {}

  @Get("swimlane")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "获取多智能体编排运行的泳道时序图读模型（含关键路径高亮、交接箭头与里程碑）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiOkResponse({ type: OrchestrationSwimlaneResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该编排运行" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  getSwimlane(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<OrchestrationSwimlaneResponse> {
    return this.swimlane.getSwimlane(runId, user);
  }

  @Get("replay")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "导出脱敏的 Markdown 回放复盘档案（包含运行 KPI、关键路径、按泳道执行时序及错误/干预记录）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiOkResponse({ type: OrchestrationReplayDossierResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该编排运行" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  getReplayDossier(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<OrchestrationReplayDossierResponse> {
    return this.swimlane.getReplayDossier(runId, user);
  }

  @Post("validate-handoff")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "干跑校验多智能体交接载荷（多阶段安全 JSON 提取、防原型污染并按安全 JSON Schema 子集校验）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiOkResponse({ type: HandoffContractValidationResponseDto })
  @ApiBadRequestResponse({ description: "请求体格式非法" })
  @ApiForbiddenResponse({ description: "无权访问该编排运行" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  validateHandoff(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: ValidateHandoffContractDto,
    @CurrentUser() user: RequestUser,
  ): Promise<HandoffContractValidationResult> {
    return this.swimlane.validateHandoffDryRun(
      runId,
      dto.payload,
      dto.contract,
      user,
    );
  }
}
