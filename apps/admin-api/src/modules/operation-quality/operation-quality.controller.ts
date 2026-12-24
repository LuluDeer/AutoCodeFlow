import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  GenerateSnapshotDto,
  ListSnapshotsQueryDto,
  OperationQualitySummaryQueryDto,
} from "./dto/operation-quality-request.dto";
import {
  OperationQualitySnapshotListDto,
  OperationQualitySnapshotViewDto,
  OperationQualitySummaryDto,
} from "./dto/operation-quality-view.dto";
import { OperationQualityService } from "./operation-quality.service";

/**
 * W9-6：客观运行质量汇总快照 —— `/operation-quality`。
 *
 * 权限口径：
 *  - ADMIN 可读全部快照与汇总、可生成周期快照（`@Roles(UserRole.ADMIN)`）；
 *  - 普通用户只读 `scope='user' AND scopeId=String(user.id)` 的快照与本人汇总；
 *  - 不存在与无权同形 404，不泄露存在性。
 */
@ApiTags("Operation Quality")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("operation-quality")
export class OperationQualityController {
  constructor(private readonly quality: OperationQualityService) {}

  @Get("snapshots")
  @ApiOperation({
    summary: "分页列出可见质量快照（ADMIN 全量；普通用户仅本人）",
    description: "支持 scope / status / from / to 过滤。",
  })
  @ApiOkResponse({ type: OperationQualitySnapshotListDto })
  listSnapshots(
    @CurrentUser() user: AuthUser,
    @Query() query: ListSnapshotsQueryDto,
  ): Promise<OperationQualitySnapshotListDto> {
    return this.quality.listSnapshots(user, query);
  }

  @Post("snapshots/generate")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "生成周期质量快照（管理员）",
    description:
      "从 task_executions / agent_tool_calls 真实记录聚合；时间窗 ≤ 90 天，同范围同起点唯一（409）。",
  })
  @ApiCreatedResponse({ type: OperationQualitySnapshotViewDto })
  @ApiBadRequestResponse({ description: "OPERATION_QUALITY_INVALID_PERIOD" })
  @ApiForbiddenResponse({ description: "OPERATION_QUALITY_FORBIDDEN" })
  @ApiConflictResponse({ description: "OPERATION_QUALITY_DUPLICATE_SNAPSHOT" })
  generateSnapshot(
    @CurrentUser() user: AuthUser,
    @Body() dto: GenerateSnapshotDto,
  ): Promise<OperationQualitySnapshotViewDto> {
    return this.quality.generateSnapshot(user, dto);
  }

  @Get("snapshots/:id")
  @ApiOperation({ summary: "读取质量快照详情（权限同列表）" })
  @ApiOkResponse({ type: OperationQualitySnapshotViewDto })
  @ApiNotFoundResponse({ description: "OPERATION_QUALITY_NOT_FOUND" })
  getSnapshot(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<OperationQualitySnapshotViewDto> {
    return this.quality.getSnapshot(user, id);
  }

  @Get("summary")
  @ApiOperation({
    summary: "最近 30 天客观运行质量汇总（空数据返回 0 / 空结构）",
  })
  @ApiOkResponse({ type: OperationQualitySummaryDto })
  getSummary(
    @CurrentUser() user: AuthUser,
    @Query() query: OperationQualitySummaryQueryDto,
  ): Promise<OperationQualitySummaryDto> {
    return this.quality.getSummary(user, query);
  }
}
