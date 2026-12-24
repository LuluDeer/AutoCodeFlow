import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  AutoScoreMemoriesDto,
  AutoScoreResultDto,
  ConflictPairListDto,
  GovernanceMemoriesPageDto,
  GovernanceMemorySummaryDto,
  GovernanceStatsDto,
  ListConflictsQueryDto,
  ListGovernanceMemoriesDto,
  MergeMemoriesDto,
  MergeResultDto,
} from "./dto/memory-governance.dto";
import { MemoryGovernanceService } from "./memory-governance.service";

/**
 * W4-8 · 记忆治理面，路由前缀 `memory-governance`。
 *
 * 读面（统计 / 冲突对 / 治理列表）只要求登录；写面（打分 / 合并 / 归档 / 恢复）
 * 由 `@WriteGuard` 声明为已登录即可（authenticated 口径，无资源归属断言）。
 */
@ApiTags("Memory Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("memory-governance")
export class MemoryGovernanceController {
  constructor(private readonly service: MemoryGovernanceService) {}

  @Get("stats")
  @ApiOperation({
    summary: "记忆治理概览统计",
    description:
      "按状态统计记忆数量、平均重要性与低重要性数量，并给出可候选合并的分组概览。",
  })
  @ApiOkResponse({ type: GovernanceStatsDto })
  @ApiQuery({
    name: "employeeId",
    required: false,
    type: String,
    description: "只统计指定员工的记忆（UUID 形态）",
  })
  getStats(@Query("employeeId") employeeId: string | undefined) {
    return this.service.getStats(employeeId);
  }

  @Post("auto-score")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("memory-governance", { scope: "authenticated" })
  @ApiOperation({
    summary: "一键智能打分",
    description:
      "按确定性规则批量重算 active 记忆的重要性；dryRun 为真时只预览不写库。",
  })
  @ApiOkResponse({ type: AutoScoreResultDto })
  autoScore(@Body() dto: AutoScoreMemoriesDto) {
    return this.service.autoScore(dto);
  }

  @Get("conflicts")
  @ApiOperation({
    summary: "潜在重复 / 冲突记忆对",
    description:
      "同员工同范围内内容相似度达阈值的 active 记忆对，按相似度返回。",
  })
  @ApiOkResponse({ type: ConflictPairListDto })
  @ApiQuery({
    name: "employeeId",
    required: false,
    type: String,
    description: "只检查指定员工的记忆（UUID 形态）",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "返回冲突对条数上限，缺省 20，上限 100",
  })
  listConflicts(@Query() query: ListConflictsQueryDto) {
    return this.service.listConflicts(query);
  }

  @Post("merge")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("memory-governance", { scope: "authenticated" })
  @ApiOperation({
    summary: "合并两条记忆",
    description:
      "事务内锁定两条 active 记忆，按策略确定保留项，被合并项置为 superseded 并指向保留项。",
  })
  @ApiOkResponse({ type: MergeResultDto })
  merge(@Body() dto: MergeMemoriesDto, @CurrentUser() user: AuthUser) {
    return this.service.merge(dto, user);
  }

  @Post(":id/archive")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("memory-governance", { scope: "authenticated" })
  @ApiOperation({
    summary: "归档一条记忆",
    description:
      "仅 active 记忆可归档；已被合并或已归档的记忆返回明确业务冲突。",
  })
  @ApiOkResponse({ type: GovernanceMemorySummaryDto })
  archive(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.archive(id, user);
  }

  @Post(":id/restore")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("memory-governance", { scope: "authenticated" })
  @ApiOperation({
    summary: "恢复一条归档记忆",
    description:
      "仅 archived 记忆可恢复为 active；已被合并的记忆不能直接恢复。",
  })
  @ApiOkResponse({ type: GovernanceMemorySummaryDto })
  restore(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.restore(id, user);
  }

  @Get("memories")
  @ApiOperation({
    summary: "治理视角记忆列表",
    description:
      "按状态、员工、重要性区间过滤的分页列表，按重要性与创建时间倒序。",
  })
  @ApiOkResponse({ type: GovernanceMemoriesPageDto })
  listMemories(@Query() query: ListGovernanceMemoriesDto) {
    return this.service.listMemories(query);
  }
}
