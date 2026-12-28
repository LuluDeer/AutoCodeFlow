import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  BlackboardDeleteResponseDto,
  BlackboardEntryViewDto,
  BlackboardListResponseDto,
  BlackboardSummaryResponseDto,
  ListBlackboardEntriesQueryDto,
  UpsertBlackboardEntryDto,
} from "./dto/orchestration-blackboard.dto";
import { OrchestrationBlackboardService } from "./orchestration-blackboard.service";

/**
 * Multi-Agent Blackboard & Structured Peer-Review HTTP controller
 * (`/api/orchestrations/runs/:runId/blackboard`).
 *
 * Security & routing invariants:
 *  - Protected by `JwtAuthGuard` and explicit method-level `@Roles(...)` only
 *    (never combined with `@WriteGuard`);
 *  - Static route `GET summary` is declared strictly BEFORE parameterized
 *    `:key` routes.
 */
@ApiTags("OrchestrationBlackboard")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("orchestrations/runs/:runId/blackboard")
export class OrchestrationBlackboardController {
  constructor(private readonly blackboard: OrchestrationBlackboardService) {}

  // ─── Collection & Static Routes (strictly BEFORE parameterized :key) ─────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出编排运行的共享黑板条目（支持按类型、评审裁决与产出节点过滤）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiOkResponse({ type: BlackboardListResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该编排运行" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  list(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Query() query: ListBlackboardEntriesQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<BlackboardListResponseDto> {
    return this.blackboard.listEntries(runId, query, user);
  }

  @Get("summary")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "聚合黑板条目分布、评审裁决计数、阻塞项与共识合入就绪度",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiOkResponse({ type: BlackboardSummaryResponseDto })
  @ApiForbiddenResponse({ description: "无权访问该编排运行" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  summary(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<BlackboardSummaryResponseDto> {
    return this.blackboard.getSummary(runId, user);
  }

  // ─── Parameterized :key Routes ───────────────────────────────────────────

  @Put(":key")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "写入或更新黑板条目（支持 expectedVersion 乐观并发校验、32 KiB 上限与自动脱敏）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiParam({ name: "key", description: "黑板条目键（1–120 字符）" })
  @ApiOkResponse({ type: BlackboardEntryViewDto })
  @ApiBadRequestResponse({ description: "参数校验失败或非法键/载荷" })
  @ApiForbiddenResponse({
    description:
      "无权写入该编排运行黑板（仅管理员、编排创建者或节点归属人可写）",
  })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND" })
  @ApiConflictResponse({
    description: "乐观并发版本冲突（expectedVersion 失配）",
  })
  @ApiPayloadTooLargeResponse({
    description: "valueJson 超过 32 KiB UTF-8 上限",
  })
  upsert(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Param("key") key: string,
    @Body() dto: UpsertBlackboardEntryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<BlackboardEntryViewDto> {
    return this.blackboard.upsertEntry(runId, key, dto, user);
  }

  @Delete(":key")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除黑板条目（仅 ADMIN）",
  })
  @ApiParam({ name: "runId", description: "编排运行 UUID" })
  @ApiParam({ name: "key", description: "黑板条目键（1–120 字符）" })
  @ApiOkResponse({ type: BlackboardDeleteResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可删除黑板条目" })
  @ApiNotFoundResponse({ description: "ORCH_RUN_NOT_FOUND 或目标条目不存在" })
  remove(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Param("key") key: string,
    @CurrentUser() user: RequestUser,
  ): Promise<BlackboardDeleteResponseDto> {
    return this.blackboard.deleteEntry(runId, key, user);
  }
}
