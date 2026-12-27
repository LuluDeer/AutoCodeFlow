import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  ArchiveStaleMemoriesDto,
  ArchiveStaleMemoriesResultDto,
  CrystallizedSopDraftDto,
  MemoryDecayRadarResponseDto,
  MemoryRadarQueryDto,
  PreviewSopFromMemoryDto,
} from "./dto/memory-crystallizer.dto";
import { MemoryCrystallizerService } from "./memory-crystallizer.service";

/**
 * Memory Decay Radar, Contradiction Auto-Triage & Episodic-to-Procedural Skill
 * Crystallizer REST API (`/api/memory-governance/crystallizer/*`).
 *
 * Security & route-authz-matrix invariants:
 *  - Guarded by `@UseGuards(JwtAuthGuard)` + explicit per-route `@Roles(...)`;
 *  - NEVER combines `@Roles` and `@WriteGuard` on any route;
 *  - All routes are static (no `:id` parameter shadowing risk);
 *  - Read/preview endpoints (`radar`, `preview-sop`) allow `ADMIN` and `USER`
 *    and enforce active `employee_grant` + D-41 private isolation in SQL;
 *  - Mutation endpoint (`archive-stale`) is strictly `@Roles(UserRole.ADMIN)`,
 *    defaults to `dryRun: true`, caps batch size at 50, and audits writes.
 */
@ApiTags("Memory Governance Crystallizer")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("memory-governance/crystallizer")
export class MemoryCrystallizerController {
  constructor(private readonly service: MemoryCrystallizerService) {}

  @Get("radar")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "记忆衰减雷达、矛盾自动分诊与情景结晶候选总览",
    description:
      "按指数衰减模型计算活跃记忆保留分（fresh / aging / stale_candidate），执行零 LLM 语义矛盾检测，并聚类可结晶为 SOP 的高频情景记忆；非管理员仅限已授权员工且遵循 D-41 私有隔离。",
  })
  @ApiOkResponse({ type: MemoryDecayRadarResponseDto })
  @ApiBadRequestResponse({ description: "查询参数不合法" })
  @ApiForbiddenResponse({
    description: "非管理员请求了未获有效 employee_grant 授权的员工",
  })
  getRadar(
    @Query() query: MemoryRadarQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<MemoryDecayRadarResponseDto> {
    return this.service.getRadar(query, user);
  }

  @Post("preview-sop")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "情景记忆结晶 SOP 草案干跑预览（零写库、自动脱敏）",
    description:
      "将选定或聚类的情景/经验记忆确定性提炼为带触发条件、分阶段步骤、置信度与 contentSha256 指纹的脱敏 SOP 草案，全程只读不写库。",
  })
  @ApiBody({ type: PreviewSopFromMemoryDto })
  @ApiOkResponse({ type: CrystallizedSopDraftDto })
  @ApiBadRequestResponse({ description: "请求参数或 memoryIds 不合法" })
  @ApiForbiddenResponse({
    description: "非管理员无权访问请求的员工或记忆范围",
  })
  @ApiNotFoundResponse({
    description: "未找到符合条件且可见的活跃情景记忆",
  })
  previewSop(
    @Body() dto: PreviewSopFromMemoryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<CrystallizedSopDraftDto> {
    return this.service.previewSop(dto, user);
  }

  @Post("archive-stale")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "批量归档陈旧候选记忆（仅管理员，默认 dryRun=true，单次上限 50 条）",
    description:
      "默认 dryRun=true 仅预览待归档列表与跳过原因；显式传 dryRun=false 时执行参数化条件归档并写入 memory_crystallizer.archive_stale 审计日志。",
  })
  @ApiBody({ type: ArchiveStaleMemoriesDto })
  @ApiOkResponse({ type: ArchiveStaleMemoriesResultDto })
  @ApiBadRequestResponse({
    description: "请求参数不合法或 memoryIds 超过 50 条上限",
  })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可执行陈旧记忆归档" })
  archiveStale(
    @Body() dto: ArchiveStaleMemoriesDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ArchiveStaleMemoriesResultDto> {
    return this.service.archiveStale(dto, user);
  }
}
