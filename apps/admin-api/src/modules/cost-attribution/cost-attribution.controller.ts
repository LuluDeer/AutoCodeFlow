import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  CostAttributionQueryDto,
  CostAttributionResultDto,
  CostAttributionSnapshotListDto,
  GenerateCostSnapshotDto,
  GenerateCostSnapshotResponseDto,
  ListCostSnapshotsQueryDto,
} from "./dto/cost-attribution.dto";
import { forbiddenCostAttribution } from "./cost-attribution.errors";
import { CostAttributionService } from "./cost-attribution.service";
import { CostAttributionSnapshotService } from "./cost-attribution-snapshot.service";

const AUDIT_RESOURCE = "cost_attribution";
const VIEW_AUDIT_ACTION = "cost_attribution.view";
const EXPORT_AUDIT_ACTION = "cost_attribution.export";
const SNAPSHOT_VIEW_AUDIT_ACTION = "cost_attribution.snapshot_view";
const SNAPSHOT_GENERATE_AUDIT_ACTION = "cost_attribution.snapshot_generate";

@ApiTags("CostAttribution")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("cost-attribution")
export class CostAttributionController {
  private readonly logger = new Logger(CostAttributionController.name);

  constructor(
    private readonly service: CostAttributionService,
    private readonly snapshots: CostAttributionSnapshotService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  @Get("snapshots")
  @ApiOperation({
    summary: "列出已冻结的月度成本分摊快照（ADMIN）",
    description:
      "按账期倒序返回月度冻结快照（支持按 periodMonth / groupBy 过滤）。",
  })
  @ApiBadRequestResponse({
    description:
      "COST_ATTRIBUTION_INVALID_GROUP_BY / COST_ATTRIBUTION_INVALID_RANGE",
  })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: CostAttributionSnapshotListDto })
  async listSnapshots(
    @Query() query: ListCostSnapshotsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CostAttributionSnapshotListDto> {
    this.assertAdmin(user);
    const items = await this.snapshots.listSnapshots(query);
    await this.writeAudit(
      SNAPSHOT_VIEW_AUDIT_ACTION,
      query?.periodMonth ?? "all",
      {
        periodMonth: query?.periodMonth ?? null,
        groupBy: query?.groupBy ?? null,
        limit: query?.limit ?? null,
      },
      user,
    );
    return { items, total: items.length };
  }

  @Post("snapshots/generate")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "手工生成或刷新指定月份的成本分摊冻结快照（ADMIN）",
    description:
      "按自然月计算并写入 cost_attribution_snapshots（默认生成 project / team / employee 全部维度）。",
  })
  @ApiBadRequestResponse({
    description:
      "COST_ATTRIBUTION_INVALID_GROUP_BY / COST_ATTRIBUTION_INVALID_RANGE",
  })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: GenerateCostSnapshotResponseDto })
  async generateSnapshot(
    @Body() dto: GenerateCostSnapshotDto,
    @CurrentUser() user: AuthUser,
  ): Promise<GenerateCostSnapshotResponseDto> {
    this.assertAdmin(user);
    const generated = await this.snapshots.generateForMonth(
      dto.periodMonth,
      dto.groupBy,
    );
    await this.writeAudit(
      SNAPSHOT_GENERATE_AUDIT_ACTION,
      dto.periodMonth,
      {
        periodMonth: dto.periodMonth,
        groupBy: dto.groupBy ?? "all",
        count: generated.length,
      },
      user,
    );
    return { periodMonth: dto.periodMonth, snapshots: generated };
  }

  @Get("export")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "导出成本分摊 CSV（UTF-8 BOM、字段转义，与列表同筛选）",
    description:
      "按项目 / 团队（部门） / 员工导出只读归因结果；未命中单价的行金额恒为 0，不编造金额。",
  })
  @ApiBadRequestResponse({
    description:
      "COST_ATTRIBUTION_INVALID_GROUP_BY / COST_ATTRIBUTION_INVALID_RANGE",
  })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({
    description: "CSV 附件（UTF-8 BOM；金额不编造）",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  async exportCsv(
    @Query() query: CostAttributionQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    this.assertAdmin(user);
    const csv = await this.service.exportCsv(query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="cost-attribution.csv"',
    );
    await this.writeAudit(
      EXPORT_AUDIT_ACTION,
      query?.groupBy ?? "project",
      {
        groupBy: query?.groupBy ?? "project",
        source: query?.source ?? "gateway",
        from: query?.from ?? null,
        to: query?.to ?? null,
      },
      user,
    );
    res.send(csv);
  }

  @Get()
  @ApiOperation({
    summary: "按项目 / 团队（部门） / 员工分摊 LLM 调用成本（ADMIN）",
    description:
      "聚合成功调用并按点时单价与多项目等分规则归因，可选与 Agent 步骤成本并排对账；无价格的行标记 unpricedCalls 且 cost 记 0。",
  })
  @ApiBadRequestResponse({
    description:
      "COST_ATTRIBUTION_INVALID_GROUP_BY / COST_ATTRIBUTION_INVALID_RANGE",
  })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: CostAttributionResultDto })
  async list(
    @Query() query: CostAttributionQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CostAttributionResultDto> {
    this.assertAdmin(user);
    const result = await this.service.aggregate(query);
    await this.writeAudit(
      VIEW_AUDIT_ACTION,
      query?.groupBy ?? "project",
      {
        groupBy: query?.groupBy ?? "project",
        source: query?.source ?? "gateway",
        from: query?.from ?? null,
        to: query?.to ?? null,
      },
      user,
    );
    return result;
  }

  private assertAdmin(user: AuthUser): void {
    if (user?.role !== UserRole.ADMIN) forbiddenCostAttribution();
  }

  /** 审计记录：仅记筛选范围与账期元数据，不记明细行，失败不影响读面。 */
  private async writeAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
    user: AuthUser,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: user?.id,
        username: user?.username,
        action,
        resource: AUDIT_RESOURCE,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `[cost-attribution] audit failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
