import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  AgentCompactionService,
  type CompactionRunResult,
} from "./agent-compaction.service";
import {
  CompactionListResponseDto,
  CompactionRunResponseDto,
  CompactionViewDto,
  ListCompactionsQueryDto,
  RunCompactionDto,
} from "./dto/compaction.dto";
import type { AgentSessionCompaction } from "./entities/agent-session-compaction.entity";

function toCompactionView(row: AgentSessionCompaction): CompactionViewDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    startSeq: row.startSeq,
    endSeq: row.endSeq,
    shadowedSeqs: Array.isArray(row.shadowedSeqs) ? row.shadowedSeqs : [],
    summaryText: row.summaryText,
    tokenBefore: row.tokenBefore,
    tokenAfter: row.tokenAfter,
    model: row.model,
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function toRunResponse(result: CompactionRunResult): CompactionRunResponseDto {
  return {
    status: result.status,
    skipped: result.skipped,
    reason: result.reason,
    plan: result.plan,
    compaction: result.compaction ? toCompactionView(result.compaction) : null,
    dryRun: result.dryRun,
  };
}

/**
 * W19-compaction：模型摘要式上下文压缩账本的 HTTP 面——
 * `/agent/sessions/:id/compactions`。
 *
 * 归属：先 `AgentSessionService.requireById` 取会话，再走既有
 * `assertAgentSessionAccess(viewer, session)`（ADMIN 全量 / USER 仅本人；
 * 非本人与不存在同形 404，不泄漏存在性）。全部查询都带 sessionId 过滤。
 */
@ApiTags("Agent Compaction")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/sessions/:id/compactions")
export class AgentCompactionController {
  constructor(
    private readonly compactions: AgentCompactionService,
    private readonly sessions: AgentSessionService,
  ) {}

  @Get()
  @ApiOperation({ summary: "列出某会话的上下文压缩账本" })
  @ApiOkResponse({ type: CompactionListResponseDto })
  async list(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
    @Query() query: ListCompactionsQueryDto = {},
  ): Promise<CompactionListResponseDto> {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session);
    const items = await this.compactions.list(id, {
      limit: query.limit,
      offset: query.offset,
    });
    return { items: items.map(toCompactionView), total: items.length };
  }

  @Post("run")
  @HttpCode(200)
  @ApiOperation({ summary: "触发一次上下文压缩判定（达到阈值才写账本）" })
  @ApiOkResponse({ type: CompactionRunResponseDto })
  @ApiBadRequestResponse({ description: "参数非法：COMPACTION_INVALID_INPUT" })
  async run(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() body: RunCompactionDto = {},
    @CurrentUser() user?: AuthUser | null,
  ): Promise<CompactionRunResponseDto> {
    const session = await this.sessions.requireById(id);
    assertAgentSessionAccess(user, session);
    const result = await this.compactions.runCompaction(id, {
      summaryText: body.summaryText,
      model: body.model,
      thresholdRatio: body.thresholdRatio,
      retainTail: body.retainTail,
      dryRun: body.dryRun,
      createdBy: user?.username ? `user:${user.username}` : undefined,
    });
    return toRunResponse(result);
  }
}
