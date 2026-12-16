import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { ForkDto, ReportResultDto } from "./dto/join.dto";
import { OrchestrationJoinService } from "./orchestration-join.service";

/** P4-B fork/join HTTP 面；细粒度判定全部在 service，controller 只做 ID/角色门禁。 */
@ApiTags("OrchestrationJoin")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("orchestration")
export class OrchestrationJoinController {
  constructor(private readonly joins: OrchestrationJoinService) {}

  @Post("nodes/:nodeRunId/fork")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "四层快照校验 + 预算逐层预留 + 子分支整批创建" })
  @ApiConflictResponse({ description: "ORCH_FORK_SNAPSHOT_INVALID (422)" })
  fork(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: ForkDto,
  ) {
    return this.joins.fork(dto.runId, nodeRunId, dto.children);
  }

  @Post("nodes/:nodeRunId/report-result")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "分支结果上报：幂等 join 判定 + merge_decision" })
  @ApiConflictResponse({ description: "ORCH_BRAIN_DECISION_REQUIRED" })
  reportResult(
    @Param("nodeRunId", ParseUuidShapePipe) nodeRunId: string,
    @Body() dto: ReportResultDto,
  ) {
    return this.joins.reportResult(nodeRunId, dto.result, dto.idempotencyKey);
  }
}
