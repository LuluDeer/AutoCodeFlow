import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { AppError } from "../../common/errors/app-error";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  BudgetAlertRuleDto,
  BudgetAlertRuleListDto,
  BudgetForecastOverviewDto,
  BudgetForecastQueryDto,
  DeleteBudgetAlertRuleResponseDto,
  EvaluateBudgetAlertsQueryDto,
  EvaluateBudgetAlertsResultDto,
  ListBudgetAlertRulesQueryDto,
  UpsertBudgetAlertRuleDto,
} from "./dto/budget-forecast.dto";
import {
  CostAttributionQueryDto,
  CostAttributionResultDto,
  CostAttributionSnapshotListDto,
  GenerateCostSnapshotDto,
  GenerateCostSnapshotResponseDto,
  ListCostSnapshotsQueryDto,
} from "./dto/cost-attribution.dto";
import { BudgetForecastService } from "./budget-forecast.service";
import { forbiddenCostAttribution } from "./cost-attribution.errors";
import { CostAttributionService } from "./cost-attribution.service";
import { CostAttributionSnapshotService } from "./cost-attribution-snapshot.service";

const AUDIT_RESOURCE = "cost_attribution";
const VIEW_AUDIT_ACTION = "cost_attribution.view";
const EXPORT_AUDIT_ACTION = "cost_attribution.export";
const SNAPSHOT_VIEW_AUDIT_ACTION = "cost_attribution.snapshot_view";
const SNAPSHOT_GENERATE_AUDIT_ACTION = "cost_attribution.snapshot_generate";
const FORECAST_VIEW_AUDIT_ACTION = "cost_attribution.forecast_view";
const ALERT_RULE_UPSERT_AUDIT_ACTION = "cost_attribution.alert_rule_upsert";
const ALERT_RULE_DELETE_AUDIT_ACTION = "cost_attribution.alert_rule_delete";
const ALERT_EVALUATE_AUDIT_ACTION = "cost_attribution.alert_evaluate";

@ApiTags("CostAttribution")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("cost-attribution")
export class CostAttributionController {
  private readonly logger = new Logger(CostAttributionController.name);

  constructor(
    private readonly service: CostAttributionService,
    private readonly snapshots: CostAttributionSnapshotService,
    @Optional()
    @Inject(AuditService)
    private readonly audit?: AuditService | null,
    @Optional()
    @Inject(BudgetForecastService)
    private readonly forecast?: BudgetForecastService | null,
  ) {}

  @Get("forecast")
  @ApiOperation({
    summary: "获取活跃预算池燃尽率预测、风险汇总与日消费预测序列（ADMIN）",
    description:
      "聚合网关 API Key 预算池与员工/项目周期预算池，返回燃尽率、预计耗尽时间、风险等级计数及近 N 天日消费与未来 7 天预测点。",
  })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: BudgetForecastOverviewDto })
  async getForecast(
    @Query() query: BudgetForecastQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BudgetForecastOverviewDto> {
    this.assertAdmin(user);
    const overview = await this.requireForecast().getForecastOverview({
      scope: query?.scope,
      days: query?.days,
    });
    await this.writeAudit(
      FORECAST_VIEW_AUDIT_ACTION,
      overview.scope,
      {
        scope: overview.scope,
        days: overview.days,
        totalPools: overview.summary.totalPools,
        overPaceCount: overview.summary.overPaceCount,
        atRiskCount: overview.summary.atRiskCount,
        watchCount: overview.summary.watchCount,
      },
      user,
    );
    return overview;
  }

  @Get("alert-rules")
  @ApiOperation({
    summary: "列出预算预警规则（ADMIN）",
    description: "返回多级软阈值与突增异常检测规则，可按 scope 过滤。",
  })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: BudgetAlertRuleListDto })
  async listAlertRules(
    @Query() query: ListBudgetAlertRulesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BudgetAlertRuleListDto> {
    this.assertAdmin(user);
    return this.requireForecast().listRules(query?.scope);
  }

  @Post("alert-rules/evaluate")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "手工一键巡检预算软阈值与突增异常预警（ADMIN）",
    description:
      "支持 ?dryRun=true 预览命中告警；非 dryRun 时通过唯一索引原子去重落库并触发可选通知与审计。",
  })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiOkResponse({ type: EvaluateBudgetAlertsResultDto })
  async evaluateAlertRules(
    @Query() query: EvaluateBudgetAlertsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EvaluateBudgetAlertsResultDto> {
    this.assertAdmin(user);
    const dryRun = Boolean(query?.dryRun);
    const result = await this.requireForecast().evaluateAlertsNow(dryRun);
    await this.writeAudit(
      ALERT_EVALUATE_AUDIT_ACTION,
      dryRun ? "dry_run" : "live",
      {
        dryRun,
        rulesEvaluated: result.rulesEvaluated,
        poolsChecked: result.poolsChecked,
        triggeredCount: result.triggeredCount,
        deliveredCount: result.deliveredCount,
        deduplicatedCount: result.deduplicatedCount,
      },
      user,
    );
    return result;
  }

  @Post("alert-rules")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新增或更新预算预警规则（ADMIN）",
    description:
      "传入 id 时按 ID 更新；缺省按 (scope, targetId) 幂等 Upsert 多级阈值与突增配置。",
  })
  @ApiBadRequestResponse({ description: "参数校验失败" })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "指定 id 的预算预警规则不存在" })
  @ApiOkResponse({ type: BudgetAlertRuleDto })
  async upsertAlertRule(
    @Body() dto: UpsertBudgetAlertRuleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<BudgetAlertRuleDto> {
    this.assertAdmin(user);
    const saved = await this.requireForecast().upsertRule(
      dto,
      user?.id ?? null,
    );
    await this.writeAudit(
      ALERT_RULE_UPSERT_AUDIT_ACTION,
      saved.id,
      {
        scope: saved.scope,
        targetId: saved.targetId,
        thresholdsPct: saved.thresholdsPct,
        spikeMultiplier: saved.spikeMultiplier,
        minSpikeMicroUsd: saved.minSpikeMicroUsd,
        enabled: saved.enabled,
      },
      user,
    );
    return saved;
  }

  @Delete("alert-rules/:id")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "删除指定预算预警规则（ADMIN）",
    description: "按规则 UUID 删除预算预警规则，并级联清理其历史投递台账。",
  })
  @ApiParam({ name: "id", description: "预警规则 UUID" })
  @ApiBadRequestResponse({ description: "非法规则 ID" })
  @ApiForbiddenResponse({ description: "COST_ATTRIBUTION_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "预算预警规则不存在" })
  @ApiOkResponse({ type: DeleteBudgetAlertRuleResponseDto })
  async deleteAlertRule(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteBudgetAlertRuleResponseDto> {
    this.assertAdmin(user);
    const result = await this.requireForecast().deleteRule(id);
    await this.writeAudit(
      ALERT_RULE_DELETE_AUDIT_ACTION,
      result.id,
      { deleted: result.deleted },
      user,
    );
    return result;
  }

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

  private requireForecast(): BudgetForecastService {
    if (!this.forecast) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "预算燃尽预测服务未装配",
      });
    }
    return this.forecast;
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
