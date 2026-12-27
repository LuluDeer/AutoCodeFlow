import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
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
import { CompactionPreviewService } from "./compaction-preview.service";
import {
  ApplyCompactionDto,
  ApplyCompactionResponseDto,
  CompactionPreviewQueryDto,
  CompactionPreviewResponseDto,
  UpdateCompactionPinsDto,
  UpdateCompactionPinsResponseDto,
} from "./dto/compaction-preview.dto";

/**
 * 上下文压缩干跑预览与选择性置顶保留 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET  /api/agent/sessions/:sessionId/compaction/preview`
 *  - `PUT  /api/agent/sessions/:sessionId/compaction/pins`
 *  - `POST /api/agent/sessions/:sessionId/compaction/apply`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，不声明类级 `@Roles`（避免与写面 `@WriteGuard` 冲突）；
 *  - 读面 `GET preview` 声明 `@Roles(UserRole.ADMIN, UserRole.USER)`，服务层走读面归属校验；
 *  - 写面 `PUT pins` 与 `POST apply` 声明 `@WriteGuard("agent-session", { scope: "ownership" })`，
 *    服务层执行写面归属校验并落 `recordOwnershipAssertion("agent-session", "write")` 证据。
 */
@ApiTags("Agent Compaction Preview")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId/compaction")
export class CompactionPreviewController {
  constructor(private readonly compactionPreview: CompactionPreviewService) {}

  @Get("preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "上下文压缩干跑预览（逐步骤处置计划与 token 节省估算）",
    description:
      "按会话当前置顶步骤与近期保留窗口估算压缩前后 token 体积，不写入任何持久化状态。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: CompactionPreviewResponseDto,
    description: "会话上下文压缩干跑预览结果",
  })
  @ApiBadRequestResponse({
    description: "查询参数非法（targetRatio 或 keepRecentSteps 越界）",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无权访问" })
  preview(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: CompactionPreviewQueryDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<CompactionPreviewResponseDto> {
    return this.compactionPreview.preview(sessionId, query ?? {}, user ?? null);
  }

  @Put("pins")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session", { scope: "ownership" })
  @ApiOperation({
    summary: "更新会话上下文压缩的置顶保留步骤列表（零迁移，上限 50 个）",
    description:
      "校验所有步骤 UUID 归属于目标会话后，原子合并写入 agent_sessions.contextJson.compactionPinnedStepIds，不影响其它上下文字段。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: UpdateCompactionPinsDto })
  @ApiOkResponse({
    type: UpdateCompactionPinsResponseDto,
    description: "已持久化的置顶步骤列表",
  })
  @ApiBadRequestResponse({
    description:
      "pinnedStepIds 超过上限、UUID 格式非法或包含不属于当前会话的步骤",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无写权限" })
  updatePins(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: UpdateCompactionPinsDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<UpdateCompactionPinsResponseDto> {
    return this.compactionPreview.updatePins(sessionId, dto, user ?? null);
  }

  @Post("apply")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session", { scope: "ownership" })
  @ApiOperation({
    summary:
      "应用会话上下文压缩（默认 dryRun=true；dryRun=false 时落检查点并记审计）",
    description:
      "保留所有 keep_pinned 与 keep_recent 步骤；当 dryRun=false 时生成确定性脱敏摘要检查点，原子记录 contextJson.lastManualCompaction 并写入 agent.compaction.apply 审计日志。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: ApplyCompactionDto })
  @ApiOkResponse({
    type: ApplyCompactionResponseDto,
    description: "压缩执行或干跑结果",
  })
  @ApiBadRequestResponse({
    description: "请求参数非法（keepRecentSteps 越界）",
  })
  @ApiNotFoundResponse({ description: "目标会话不存在或当前用户无写权限" })
  applyCompaction(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ApplyCompactionDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ApplyCompactionResponseDto> {
    return this.compactionPreview.applyCompaction(
      sessionId,
      dto ?? {},
      user ?? null,
    );
  }
}
