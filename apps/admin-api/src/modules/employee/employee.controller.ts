import {
  Controller,
  Get,
  HttpCode,
  Logger,
  Optional,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
} from "@nestjs/swagger";
import type { Response } from "express";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeService } from "./employee.service";
import type { Employee, EmployeeStatus } from "./entities/employee.entity";
import { EmployeeVersionService } from "./employee-version.service";
import { EmployeeUsageService } from "./employee-usage.service";
import { EmployeeTriggerVisibilityService } from "./employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "./employee-trigger-control.service";
import {
  CreateEmployeeDto,
  UpdateEmployeeDto,
  CreateEmployeeVersionDto,
  UpdateEmployeeVersionDto,
  ListEmployeesQueryDto,
} from "./dto/employee.dto";
import {
  EmployeeResponseDto,
  EmployeeDetailResponseDto,
  EmployeeOrgTreeDto,
  EmployeeVersionResponseDto,
  EmployeePageDto,
  toEmployeeDto,
  toEmployeeDetailDto,
  toEmployeeListItemDto,
  toVersionDto,
} from "./dto/employee-response.dto";
import { AuditService } from "../audit/audit.service";
import {
  EmployeeUsageExportQueryDto,
  EmployeeUsageQueryDto,
  EmployeeUsageResponseDto,
} from "./dto/employee-usage.dto";
import {
  EmployeeRunListQueryDto,
  EmployeeRunListResponseDto,
  EmployeeTriggerDto,
  EmployeeTriggerListQueryDto,
  EmployeeTriggerRunNowResponseDto,
} from "./dto/employee-trigger-visibility.dto";

/** 导出使用情况 CSV 的审计动作（读行为，与授权导出同一口径；best-effort 写审计）。 */
const EMPLOYEE_USAGE_EXPORT_AUDIT_ACTION = "employee.usage.export";
/** 审计资源类型：员工。 */
const EMPLOYEE_AUDIT_RESOURCE = "employee";

/**
 * 非 ADMIN 的员工列表窄投影（r72 §6.2 第 2 条）。
 *
 * 非管理员读名册只有一个理由：填员工下拉。仓里三处非 ADMIN 路由都只取
 * `id` + `name` —— `/inbox` 主动汇报面板、`/employee-delegations` 发起委派、
 * `/bulk-ops` 改派动作。故非 ADMIN 只返回 `{id, name, status}`；岗位 / 项目归属 /
 * 主管 / 职级 / 创建人 / 当前版本引用（可再经 `GET /employees/:id/versions/:vid`
 * 读到配置快照）一律不外泄。
 *
 * 不按 grant 收窄列表：`EmployeeDelegationService.propose` 只对**发起方**校验
 * grant（`assertCanPropose`），接收方候选本来就跨员工（接收时才由
 * `assertCanReceive` 校验接收人自己的 grant）。按 grant 收窄会把委派目标候选清空。
 */
interface EmployeePickerItemDto {
  id: string;
  name: string;
  status: EmployeeStatus;
}

function toEmployeePickerItemDto(employee: Employee): EmployeePickerItemDto {
  return { id: employee.id, name: employee.name, status: employee.status };
}

/**
 * 切片 A：数字员工管理面。路由前缀 /api/employees（全局前缀 `api`）。
 *
 * 鉴权口径与 application.controller.ts 一致（不自造 guard）：
 *  · 写面端点 `@Roles(UserRole.ADMIN)`；
 *  · 名册 / 组织面读端点（`org-tree`、`:id/reports`）同样 `@Roles(UserRole.ADMIN)` ——
 *    它们的消费者只有 ADMIN 路由：`/employees/:id` 的 `EmployeeOrgTab`，以及
 *    `/workbench?view=cockpit` 的 `OrgPanel`（`CockpitPage` 对非 ADMIN 直接渲染
 *    `cockpit-forbidden`，面板根本不挂载）。
 *  · `GET /employees` 保留登录用户可读（`@Roles(ADMIN, USER)`）以满足上述三条
 *    非 ADMIN 下拉，但非 ADMIN 只拿到 {@link EmployeePickerItemDto} 窄投影。
 */
@ApiTags("Employee")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employees")
export class EmployeeController {
  private readonly logger = new Logger(EmployeeController.name);

  constructor(
    private readonly employeeService: EmployeeService,
    private readonly versionService: EmployeeVersionService,
    private readonly usageService: EmployeeUsageService,
    private readonly triggerVisibilityService: EmployeeTriggerVisibilityService,
    /** R352 §2.1：停用 / 启用 / 立即运行三个运营动作。 */
    private readonly triggerControlService: EmployeeTriggerControlService,
    /**
     * 导出审计写入口（@Optional：既有定位参数单测不用改；缺席时导出照常返回，
     * 只在响应头标 `X-Audit-Recorded: 0`，与授权盘点导出同一口径）。
     */
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取员工列表（projectId / status / page / pageSize）",
  })
  @ApiOkResponse({ type: EmployeePageDto })
  async findAll(
    @Query() query: ListEmployeesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.employeeService.findAll({
      projectId: query.projectId,
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
    const data =
      user.role === UserRole.ADMIN
        ? result.data.map(toEmployeeListItemDto)
        : result.data.map(toEmployeePickerItemDto);
    return {
      data,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    };
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建员工" })
  @ApiCreatedResponse({ type: EmployeeResponseDto })
  async create(
    @Body() dto: CreateEmployeeDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.create(dto, user));
  }

  @Get("org-tree")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取全量组织树（只读；扁平节点 + 根节点，grade DESC / name ASC）",
  })
  @ApiOkResponse({ type: EmployeeOrgTreeDto })
  async getOrgTree(): Promise<EmployeeOrgTreeDto> {
    return this.employeeService.getOrgTree();
  }

  @Get(":id/reports")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "获取员工的直接下级列表（grade DESC / name ASC）" })
  @ApiOkResponse({ type: [EmployeeResponseDto] })
  @ApiNotFoundResponse({ description: "EMPLOYEE_NOT_FOUND：员工不存在" })
  async listReports(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeResponseDto[]> {
    const reports = await this.employeeService.listReports(id);
    return reports.map(toEmployeeDto);
  }

  @Get(":id")
  @ApiOperation({ summary: "获取员工详情（含当前版本快照）" })
  @ApiOkResponse({ type: EmployeeDetailResponseDto })
  async findById(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeDetailResponseDto> {
    const employee = await this.employeeService.findById(id);
    let currentVersion = null;
    if (employee.currentVersionId) {
      currentVersion = await this.versionService.findVersion(
        id,
        employee.currentVersionId,
      );
    }
    return toEmployeeDetailDto(employee, currentVersion);
  }

  @Get(":id/usage")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "获取员工使用情况（会话数 / 使用人数 / 决策分布 / 最近会话）",
  })
  @ApiOkResponse({ type: EmployeeUsageResponseDto })
  async getUsage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeUsageQueryDto,
  ): Promise<EmployeeUsageResponseDto> {
    return this.usageService.getUsage(id, {
      limit: query.limit,
      from: query.from,
      to: query.to,
    });
  }

  @Get(":id/triggers")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "触发器配置列表（默认仅 enabled=true；includeDisabled=true 含停用行）",
  })
  @ApiOkResponse({ type: [EmployeeTriggerDto] })
  async getTriggers(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeTriggerListQueryDto,
  ): Promise<EmployeeTriggerDto[]> {
    return this.triggerVisibilityService.listTriggers(id, {
      includeDisabled: query.includeDisabled === true,
    });
  }

  @Post(":id/triggers/:triggerId/disable")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "停用定时计划（幂等；不修改 nextRunAt/lastRunAt）",
  })
  @ApiOkResponse({ type: EmployeeTriggerDto })
  async disableTrigger(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("triggerId", ParseUuidShapePipe) triggerId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeTriggerDto> {
    return this.triggerControlService.disable(id, triggerId, user);
  }

  @Post(":id/triggers/:triggerId/enable")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "启用定时计划（幂等；重算 nextRunAt；非法 cron 409）",
  })
  @ApiOkResponse({ type: EmployeeTriggerDto })
  async enableTrigger(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("triggerId", ParseUuidShapePipe) triggerId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeTriggerDto> {
    return this.triggerControlService.enable(id, triggerId, user);
  }

  @Post(":id/triggers/:triggerId/run-now")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "立即运行一次定时计划（不推进调度拍，不改 nextRunAt/lastRunAt）",
  })
  @ApiCreatedResponse({ type: EmployeeTriggerRunNowResponseDto })
  async runTriggerNow(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("triggerId", ParseUuidShapePipe) triggerId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeTriggerRunNowResponseDto> {
    return this.triggerControlService.runNow(id, triggerId, user);
  }

  @Get(":id/runs")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "会话列表" })
  @ApiOkResponse({ type: EmployeeRunListResponseDto })
  async getRuns(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeRunListQueryDto,
  ): Promise<EmployeeRunListResponseDto> {
    return this.triggerVisibilityService.listRuns(id, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get(":id/usage/export")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "导出员工使用情况 CSV（时间窗过滤，上限 10000 行，有痕截断）",
  })
  @ApiOkResponse({
    description: "CSV 附件（UTF-8 BOM；表头中文；公式注入已转义）",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  async exportUsageCsv(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EmployeeUsageExportQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.usageService.exportUsageCsv(id, {
      limit: query.limit,
      from: query.from,
      to: query.to,
    });
    const fromDay = result.from.slice(0, 10);
    const toDay = result.to.slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="employee-usage-${id}-${fromDay}-${toDay}.csv"`,
    );
    // 导出附件不进缓存，避免筛选结果被中间层/浏览器复用串到下一次筛选。
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Result-Truncated", result.truncated ? "1" : "0");
    res.setHeader("X-Result-Limit", String(result.limit));
    const auditRecorded = await this.recordExportAudit(id, user, result);
    res.setHeader("X-Audit-Recorded", auditRecorded ? "1" : "0");
    res.send(result.csv);
  }

  /**
   * 导出是读行为，但它把**全量会话清单**（标题/发起人/状态）带出系统，合规需要
   * 知道「谁在何时导出了哪些筛选、多少行、是否截断」。append-only `audit_logs`
   * 是唯一事实源；写失败不回滚下载（文件已生成），只把 `X-Audit-Recorded: 0`
   * 回给调用方并 logger.warn，避免「审计静默缺失」。
   *
   * `detail` 只放窗口与计数：不写 CSV 行内容、不写 username 列表。
   */
  private async recordExportAudit(
    employeeId: string,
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
        action: EMPLOYEE_USAGE_EXPORT_AUDIT_ACTION,
        resource: EMPLOYEE_AUDIT_RESOURCE,
        resourceId: employeeId,
        detail: {
          employeeId,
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
        `Employee usage export audit failed: ${String(
          (err as Error)?.message ?? err,
        )}`,
      );
      return false;
    }
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "改名 / 改岗位 / 换头像" })
  @ApiOkResponse({ type: EmployeeResponseDto })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEmployeeDto,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.update(id, dto));
  }

  @Post(":id/archive")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "归档员工" })
  @ApiCreatedResponse({ type: EmployeeResponseDto })
  async archive(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeResponseDto> {
    return toEmployeeDto(await this.employeeService.archive(id, user));
  }

  @Get(":id/versions")
  @ApiOperation({ summary: "版本列表（版本号倒序）" })
  @ApiOkResponse({ type: [EmployeeVersionResponseDto] })
  async listVersions(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EmployeeVersionResponseDto[]> {
    const versions = await this.versionService.listVersions(id);
    return versions.map(toVersionDto);
  }

  @Post(":id/versions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "创建草稿版本（version 自动 +1）" })
  @ApiCreatedResponse({ type: EmployeeVersionResponseDto })
  async createVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateEmployeeVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.createDraft(id, dto, user));
  }

  @Get(":id/versions/:vid")
  @ApiOperation({ summary: "版本详情" })
  @ApiOkResponse({ type: EmployeeVersionResponseDto })
  async findVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.findVersion(id, vid));
  }

  @Patch(":id/versions/:vid")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "更新草稿版本（仅 draft 可改）" })
  @ApiOkResponse({ type: EmployeeVersionResponseDto })
  async updateVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
    @Body() dto: UpdateEmployeeVersionDto,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.updateDraft(id, vid, dto));
  }

  @Post(":id/versions/:vid/publish")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "发布版本" })
  @ApiCreatedResponse({ type: EmployeeVersionResponseDto })
  async publishVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("vid", ParseUuidShapePipe) vid: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeVersionResponseDto> {
    return toVersionDto(await this.versionService.publish(id, vid, user));
  }
}
