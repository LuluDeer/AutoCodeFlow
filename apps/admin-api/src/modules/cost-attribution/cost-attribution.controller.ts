import {
  Controller,
  Get,
  Header,
  Logger,
  Optional,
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
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  CostAttributionQueryDto,
  CostAttributionResultDto,
} from "./dto/cost-attribution.dto";
import { forbiddenCostAttribution } from "./cost-attribution.errors";
import { CostAttributionService } from "./cost-attribution.service";

const AUDIT_RESOURCE = "cost_attribution";
const VIEW_AUDIT_ACTION = "cost_attribution.view";
const EXPORT_AUDIT_ACTION = "cost_attribution.export";

@ApiTags("CostAttribution")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("cost-attribution")
export class CostAttributionController {
  private readonly logger = new Logger(CostAttributionController.name);

  constructor(
    private readonly service: CostAttributionService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  @Get("export")
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "导出成本分摊 CSV（UTF-8 BOM、字段转义，与列表同筛选）",
    description:
      "按项目 / 团队 / 员工导出只读归因结果；未命中单价的行金额恒为 0，不编造金额。",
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
    await this.writeAudit(EXPORT_AUDIT_ACTION, query, user);
    res.send(csv);
  }

  @Get()
  @ApiOperation({
    summary: "按项目 / 团队 / 员工分摊 LLM 调用成本（ADMIN，只读查询时归因）",
    description:
      "聚合成功调用并按既有归属链归因；无价格的行标记 unpricedCalls 且 cost 记 0。",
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
    await this.writeAudit(VIEW_AUDIT_ACTION, query, user);
    return result;
  }

  private assertAdmin(user: AuthUser): void {
    if (user?.role !== UserRole.ADMIN) forbiddenCostAttribution();
  }

  /** 只读审计：只记 groupBy / 筛选范围，不记明细行，失败不影响读面。 */
  private async writeAudit(
    action: string,
    query: CostAttributionQueryDto,
    user: AuthUser,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: user?.id,
        username: user?.username,
        action,
        resource: AUDIT_RESOURCE,
        resourceId: query?.groupBy ?? "project",
        detail: {
          groupBy: query?.groupBy ?? "project",
          from: query?.from ?? null,
          to: query?.to ?? null,
        },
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
