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
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentCheckpointService } from "./agent-checkpoint.service";
import {
  AgentCheckpointBranchResultDto,
  AgentCheckpointDto,
  CreateAgentCheckpointDto,
  ForkAgentCheckpointDto,
  RewindAgentCheckpointDto,
} from "./dto/agent-checkpoint.dto";

/**
 * W19 checkpoint slice HTTP 面：`/agent/sessions/:id/checkpoints`。
 *
 * 归属校验同既有会话读面（ADMIN 全量；USER 仅本人会话）——
 * `AgentCheckpointService` 内统一走 `assertAgentSessionAccess`，越权与
 * 不存在同形 404（AGENT_SESSION_NOT_FOUND）。
 */
@ApiTags("Agent Session Checkpoints")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/sessions/:id/checkpoints")
export class AgentCheckpointController {
  constructor(private readonly checkpoints: AgentCheckpointService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "为会话创建一个步级检查点（快照当前 steps）" })
  @ApiCreatedResponse({ type: AgentCheckpointDto })
  create(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: CreateAgentCheckpointDto,
  ): Promise<AgentCheckpointDto> {
    return this.checkpoints.createCheckpoint(sessionId, viewer, {
      label: dto?.label,
    }) as unknown as Promise<AgentCheckpointDto>;
  }

  @Get()
  @ApiOperation({ summary: "列出会话的检查点（createdAt 倒序）" })
  @ApiOkResponse({ type: [AgentCheckpointDto] })
  list(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentCheckpointDto[]> {
    return this.checkpoints.list(sessionId, viewer) as unknown as Promise<
      AgentCheckpointDto[]
    >;
  }

  @Get(":checkpointId")
  @ApiOperation({ summary: "查看单个检查点（含 snapshotJson）" })
  @ApiOkResponse({ type: AgentCheckpointDto })
  detail(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @Param("checkpointId", ParseUuidShapePipe) checkpointId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentCheckpointDto> {
    return this.checkpoints.getCheckpoint(
      sessionId,
      checkpointId,
      viewer,
    ) as unknown as Promise<AgentCheckpointDto>;
  }

  @Post("rewind")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "从检查点 rewind：新会话承载该时点的快照前缀，原会话零改动",
  })
  @ApiOkResponse({ type: AgentCheckpointBranchResultDto })
  rewind(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: RewindAgentCheckpointDto,
  ): Promise<AgentCheckpointBranchResultDto> {
    return this.checkpoints.rewind(
      sessionId,
      { checkpointId: dto.checkpointId, label: dto.label },
      viewer,
    );
  }

  @Post("fork")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "从当前状态、任意步切片（upToStepSeq）或某个检查点 fork 前缀到新会话（原会话零改动）",
  })
  @ApiOkResponse({ type: AgentCheckpointBranchResultDto })
  fork(
    @Param("id", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: ForkAgentCheckpointDto,
  ): Promise<AgentCheckpointBranchResultDto> {
    return this.checkpoints.fork(
      sessionId,
      {
        checkpointId: dto?.checkpointId,
        label: dto?.label,
        ...(dto?.upToStepSeq !== undefined
          ? { upToStepSeq: dto.upToStepSeq }
          : {}),
        ...(dto?.followUpPrompt !== undefined
          ? { followUpPrompt: dto.followUpPrompt }
          : {}),
      },
      viewer,
    );
  }
}
