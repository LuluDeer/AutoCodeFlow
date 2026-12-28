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
  ApiCreatedResponse,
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
import { AgentRewindService } from "./agent-rewind.service";
import {
  AgentRewindCheckpointDto,
  AgentRewindCheckpointListResponseDto,
  CreateRewindCheckpointDto,
  ExecuteRewindDto,
  ExecuteRewindResponseDto,
  RewindImpactPreviewResponseDto,
  RewindPreviewDto,
} from "./dto/agent-rewind.dto";

/**
 * 会话检查点回溯与影响预览 HTTP 面：`/agent/sessions/:sessionId/rewind`。
 *
 * 鉴权与隔离纪律（严禁在同一端点混用 `@Roles` 与 `@WriteGuard`）：
 *  - `GET  .../checkpoints`：`@Roles(ADMIN, USER)`，服务层校验会话读归属；
 *  - `POST .../preview`：`@Roles(ADMIN, USER)`，只读非破坏性影响评估，服务层校验会话读归属；
 *  - `POST .../checkpoints`：`@WriteGuard("agent-session", { scope: "ownership" })`，
 *    服务层校验写归属并落 `recordOwnershipAssertion("agent-session", "write")` 证据；
 *  - `POST .../execute`：`@WriteGuard("agent-session", { scope: "ownership" })`，
 *    服务层校验写归属并落 `recordOwnershipAssertion("agent-session", "write")` 证据。
 */
@ApiTags("Agent Session Rewind")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId/rewind")
export class AgentRewindController {
  constructor(private readonly rewindService: AgentRewindService) {}

  @Get("checkpoints")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出会话的回溯检查点（含摘要、受影响产物与元数据）",
  })
  @ApiParam({ name: "sessionId", description: "目标 Agent 会话 ID（UUID）" })
  @ApiOkResponse({ type: AgentRewindCheckpointListResponseDto })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权读取" })
  listCheckpoints(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentRewindCheckpointListResponseDto> {
    return this.rewindService.listCheckpoints(sessionId, viewer);
  }

  @Post("checkpoints")
  @WriteGuard("agent-session", { scope: "ownership" })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "在指定 stepSeq 创建具名回溯检查点（捕获截至该步的摘要与产物）",
  })
  @ApiParam({ name: "sessionId", description: "目标 Agent 会话 ID（UUID）" })
  @ApiCreatedResponse({ type: AgentRewindCheckpointDto })
  @ApiBadRequestResponse({ description: "stepSeq、label 或元数据参数不合法" })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无写权限" })
  createCheckpoint(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: CreateRewindCheckpointDto,
  ): Promise<AgentRewindCheckpointDto> {
    return this.rewindService.createCheckpoint(sessionId, viewer, dto);
  }

  @Post("preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "非破坏性计算回溯至目标 stepSeq 的影响预览（副作用工具与后续产物）",
  })
  @ApiParam({ name: "sessionId", description: "目标 Agent 会话 ID（UUID）" })
  @ApiOkResponse({ type: RewindImpactPreviewResponseDto })
  @ApiBadRequestResponse({ description: "targetStepSeq 超出范围或不合法" })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权读取" })
  previewRewind(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: RewindPreviewDto,
  ): Promise<RewindImpactPreviewResponseDto> {
    return this.rewindService.previewRewind(sessionId, viewer, dto);
  }

  @Post("execute")
  @WriteGuard("agent-session", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "执行会话回溯（默认 fork_clean 非破坏性克隆新会话；mark_rewind 追加标记步并更新游标）",
  })
  @ApiParam({ name: "sessionId", description: "目标 Agent 会话 ID（UUID）" })
  @ApiOkResponse({ type: ExecuteRewindResponseDto })
  @ApiBadRequestResponse({
    description:
      "targetStepSeq、mode 或 reason 不合法，或终态会话不可 mark_rewind",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无写权限" })
  executeRewind(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
    @Body() dto: ExecuteRewindDto,
  ): Promise<ExecuteRewindResponseDto> {
    return this.rewindService.executeRewind(sessionId, viewer, dto);
  }
}
