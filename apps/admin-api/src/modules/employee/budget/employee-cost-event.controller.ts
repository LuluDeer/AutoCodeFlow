import {
  Controller,
  Get,
  Logger,
  Optional,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { Roles } from "../../../common/decorators/roles.decorator";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeCostEventExportQueryDto,
  EmployeeCostEventListDto,
  EmployeeCostEventListQueryDto,
  EmployeeCostEventSummaryDto,
  EmployeeCostEventSummaryQueryDto,
} from "./dto/employee-cost-event.dto";
import { EmployeeCostEventService } from "./employee-cost-event.service";

/** 成本事件 CSV 导出的审计动作（读行为，best-effort 写 `audit_logs`）。 */
const EMPLOYEE_COST_EVENT_EXPORT_AUDIT_ACTION = "employee.cost_event.export";
/** 审计资源类型：成本事件。 */
const EMPLOYEE_COST_EVENT_AUDIT_RESOURCE = "employee_cost_event";
/** 审计 resourceId：全局报表导出没有单行对象，用固定端点标识。 */
const EMPLOYEE_COST_EVENT_EXPORT_RESOURCE_ID = "employee-cost-events";

/**
 * P3-C · 决策 D-39「先做成本可见」：成本事件**只读**报表 HTTP 面（ADMIN-only）。
 *
 * 与 `WorkItemBudgetAutomationController`（写面 reserve/settle）刻意分成两个文件：
 * 路由鉴权矩阵按 controller 文件分级，读写面一个文件会让「只读」这条边界在
 * 矩阵里说不清；本控制器**没有任何写路由**，全部 GET。
 *
 * 鉴权口径与 `EmployeeBudgetController` 一致：类级 `JwtAuthGuard` +
 * `@Roles(UserRole.ADMIN)`，不挂 `@WriteGuard`（只读面无需写声明）。
 *
 * 错误口径：查询参数非法一律 400 `VALIDATION_FAILED`（时间窗解析在服务层抛
 * `AppError`，DTO 层由全局 ValidationPipe 抛），不新增错误码、不加新响应头。
 */
@ApiTags("EmployeeCostEvents")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-cost-events")
export class EmployeeCostEventController {
  private readonly logger = new Logger(EmployeeCostEventController.name);

  constructor(
    private readonly costEvents: EmployeeCostEventService,
    /**
     * 导出审计写入口（`@Optional`：既有定位参数单测不用改；缺席时导出照常返回，
     * 只在响应头标 `X-Audit-Recorded: 0`，与员工使用情况导出同口径）。
     */
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      "成本事件列表（scope / scopeId / workItemId / 时间窗 / 分页，只读）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（VALIDATION_FAILED）：scope 非法、id 不是 UUID 形状、时间窗不可解析 / 起始晚于结束 / 跨度超过 366 天、分页越界",
  })
  @ApiOkResponse({ type: EmployeeCostEventListDto })
  list(
    @Query() query: EmployeeCostEventListQueryDto,
  ): Promise<EmployeeCostEventListDto> {
    return this.costEvents.list(query);
  }

  @Get("export")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "导出成本事件 CSV（与列表同一过滤条件，默认上限 10000 行，有痕截断）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（VALIDATION_FAILED）：过滤参数非法（与列表同一套时间窗口径）；limit 非 1..10000 的整数",
  })
  @ApiOkResponse({
    description:
      "CSV 附件（UTF-8 BOM；表头中文；公式注入已转义；超限有截断标记；X-Result-Truncated / X-Result-Limit 响应头）",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  async exportCsv(
    @Query() query: EmployeeCostEventExportQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.costEvents.exportCsv(query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="employee-cost-events.csv"',
    );
    // 导出附件不进缓存，避免筛选结果被中间层/浏览器复用串到下一次筛选。
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Result-Truncated", result.truncated ? "1" : "0");
    res.setHeader("X-Result-Limit", String(result.limit));
    const auditRecorded = await this.recordExportAudit(query, user, result);
    res.setHeader("X-Audit-Recorded", auditRecorded ? "1" : "0");
    res.send(result.csv);
  }

  /**
   * 导出是读行为，但它把全量成本事件带出系统，合规需要知道「谁在何时导出了
   * 哪些筛选、多少行、是否截断」。append-only `audit_logs` 是唯一事实源；
   * 写失败不回滚下载（文件已生成），只把 `X-Audit-Recorded: 0` 回给调用方并
   * logger.warn，避免「审计静默缺失」。
   *
   * `detail` 只放过滤条件与窗口 / 计数：不写 CSV 行内容。
   */
  private async recordExportAudit(
    query: EmployeeCostEventExportQueryDto,
    user: AuthUser,
    result: {
      from: string;
      to: string;
      rowCount: number;
      limit: number;
      truncated: boolean;
    },
  ): Promise<boolean> {
    try {
      if (!this.audit) throw new Error("AuditService unavailable");
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action: EMPLOYEE_COST_EVENT_EXPORT_AUDIT_ACTION,
        resource: EMPLOYEE_COST_EVENT_AUDIT_RESOURCE,
        resourceId: EMPLOYEE_COST_EVENT_EXPORT_RESOURCE_ID,
        detail: {
          filters: {
            scope: query?.scope ?? null,
            scopeId: query?.scopeId ?? null,
            workItemId: query?.workItemId ?? null,
            from: query?.from ?? null,
            to: query?.to ?? null,
          },
          from: result.from,
          to: result.to,
          rowCount: result.rowCount,
          limit: result.limit,
          truncated: result.truncated,
          exportedBy: user.username,
        },
        result: "success",
      });
      return true;
    } catch (err) {
      this.logger.warn(
        `Employee cost event export audit failed: ${String(
          (err as Error)?.message ?? err,
        )}`,
      );
      return false;
    }
  }

  @Get("summary")
  @ApiOperation({
    summary:
      "成本事件汇总（总额 / 条数 / 按 scope / 按天，同一过滤条件下 SQL 聚合）",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（VALIDATION_FAILED）：过滤参数非法（与列表同一套时间窗口径）",
  })
  @ApiOkResponse({ type: EmployeeCostEventSummaryDto })
  summary(
    @Query() query: EmployeeCostEventSummaryQueryDto,
  ): Promise<EmployeeCostEventSummaryDto> {
    return this.costEvents.summary(query);
  }
}
