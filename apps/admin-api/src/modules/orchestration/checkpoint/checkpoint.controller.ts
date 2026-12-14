import {
  Controller,
  Get,
  Param,
  Post,
  Body,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentCheckpointService } from "./agent-checkpoint.service";
import {
  CommitCheckpointDto,
  LatestCheckpointQueryDto,
} from "./dto/checkpoint.dto";

/**
 * P4-B 检查点 HTTP 面：写面 ADMIN，读面只需 JWT。
 * 一条 controller 文件一个 @Controller（route-authz-matrix 约束）。
 */
@ApiTags("OrchestrationCheckpoints")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestration-node-runs")
export class CheckpointController {
  constructor(private readonly checkpoints: AgentCheckpointService) {}

  @Post(":id/checkpoints")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "提交 agent 节点检查点（ADR-049 唯一写入口）" })
  @ApiCreatedResponse({ description: "已提交检查点" })
  @ApiConflictResponse({
    description: "ORCH_CHECKPOINT_SEQ_CONFLICT / ORCH_CHECKPOINT_FENCED",
  })
  commit(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CommitCheckpointDto,
  ) {
    return this.checkpoints.commit({ ...dto, nodeRunId: id });
  }

  @Get(":id/checkpoints/latest")
  @ApiOperation({ summary: "读节点已提交的最大 seq 检查点" })
  @ApiOkResponse({ description: "最近检查点；无提交时返回 null" })
  @ApiNotFoundResponse({ description: "节点实例不存在" })
  findLatest(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: LatestCheckpointQueryDto,
  ) {
    return this.checkpoints.findLatest(id, Number(query.attempt));
  }
}
