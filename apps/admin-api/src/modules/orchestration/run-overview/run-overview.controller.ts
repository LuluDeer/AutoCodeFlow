import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { Roles } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import type { RunOverviewResponse } from "./run-overview.types";
import { RunOverviewResponseDto } from "./run-overview.dto";
import { RunOverviewService } from "./run-overview.service";

/**
 * W43-D（X-21）「一次 run 一张图」只读聚合面。
 *
 * 鉴权沿用既有 run / 会话读面：JwtAuthGuard + `@Roles(ADMIN, USER)`；归属判定
 * 在 service 内按会话读面口径（read）做。读面，无 @WriteGuard。
 */
@ApiTags("RunOverview")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("runs")
export class RunOverviewController {
  constructor(private readonly overviewService: RunOverviewService) {}

  @Get(":runId/overview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "聚合一次 agent_run 的会话 / 工具调用计数 / 工作项 / 产物 / 成本，各分段独立降级",
  })
  @ApiOkResponse({
    type: RunOverviewResponseDto,
    description: "聚合概览（分段信封，degraded 段 data 为 null）",
  })
  @ApiNotFoundResponse({ description: "ORCH_AGENT_RUN_NOT_FOUND" })
  overview(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @CurrentUser() viewer?: AuthUser | null,
  ): Promise<RunOverviewResponse> {
    return this.overviewService.getRunOverview(runId, viewer);
  }
}
