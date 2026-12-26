import {
  Controller,
  Get,
  Optional,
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
} from "@nestjs/swagger";
import { Response } from "express";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AUDIT_EXPORT_ROW_CAP, AuditService } from "./audit.service";
import { AuditChainService } from "./audit-chain.service";
import {
  computeCsvSha256,
  inspectExportedAuditCsv,
} from "./audit-hash-chain.util";
import {
  AuditQueryDto,
  AuditResourceParamsDto,
  AuditResourceQueryDto,
  AuditVerifyChainQueryDto,
} from "./dto/audit-query.dto";
// ARCH-23 / N-12（2026-10-07 A1 批）：审计域响应契约。
import {
  AuditActionsDto,
  AuditVerifyChainResponseDto,
  PaginatedAuditLogsDto,
} from "./dto/audit-response.dto";

/**
 * 审计日志读面（append-only 表，无写/删端点）。
 *
 * 归口（W11-4，参考库候选 #7）：
 *   · `GET /audit`、`GET /audit/export`、`GET /audit/actions` —— 全局运维面，
 *     含跨用户的操作者/明细/IP，**恒为 ADMIN-only**（不放宽）；
 *   · `GET /audit/resource/:resource/:resourceId` —— 按单资源句柄的受控读面，
 *     登录 JWT 即可访问，但逐资源归属校验（owner / project admin / 员工 active
 *     grant / 其它仅 ADMIN），无权与不存在同形（403），不泄露存在性。
 *
 * 路由顺序：静态段 `actions` / `export` / `resource` 均在 `:id` 之前声明，
 * 避免将来新增参数路由时误捕。本控制器目前没有 `@Get(":id")`。
 */
@ApiTags("audit")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("audit")
export class AuditController {
  constructor(
    private readonly svc: AuditService,
    @Optional()
    private readonly chainSvc?: AuditChainService | null,
  ) {}

  // R4 P1-2: filters (action/resource/username/startTime/endTime) are declared
  // on AuditQueryDto; the previous split of @Query() PaginationDto + separate
  // @Query("...") params made every filtered request fail the
  // forbidNonWhitelisted check with 400.
  //
  // R5: audit logs contain sensitive operational data (usernames, IPs,
  // resource identifiers) — both list and export are ADMIN-only. The global
  // RolesGuard reads this metadata; no extra @UseGuards entry is needed.
  @Get()
  @ApiOkResponse({ type: PaginatedAuditLogsDto })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    description:
      "分页查询审计日志。PLAN-BACKEND-ARCHITECTURE §2.1（加性过渡，与 GET /tasks、GET /tasks/:id/executions、GET /tasks/executions/all 同款）：新增可选 `cursor` 参数——省略时走既有 OFFSET 分页，响应与之前**逐字节一致**（不含 nextCursor 键）；传入上一页响应的 `data.nextCursor` 时走 keyset 分页（(createdAt,id) 元组游标，行值比较，深翻页不再随 OFFSET 变慢），并在响应中**追加** `nextCursor`（null = 已到末页）。本端点排序恒为 createdAt DESC, id DESC，故游标可与全部过滤器（action/resource/resourceId/username/startTime/endTime/userId/result）自由组合——它们与游标条件取交集。非法游标返回 400（VALIDATION_FAILED），不会静默退回第一页。首次进入 keyset 模式请传空值 `?cursor=`。",
    summary: "分页查询审计日志（仅管理员）",
  })
  findAll(@Query() query: AuditQueryDto) {
    return this.svc.findAll({
      page: query.page,
      pageSize: query.pageSize,
      action: query.action,
      actionLike: query.actionLike,
      resource: query.resource,
      // AUTH-05: (resource, resourceId) pair filter — the scoped-down
      // replacement for the planned per-Project dimension (no Project entity
      // exists yet; AUTH-01 unclaimed).
      resourceId: query.resourceId,
      username: query.username,
      startTime: query.startTime,
      endTime: query.endTime,
      userId: query.userId,
      result: query.result,
      // §2.1：`undefined` = 走 OFFSET 分支（响应不含 nextCursor 键，逐字节不变）；
      // 传了才切 keyset。**不要**写成 `?? ""`——那会把每个不带游标的请求都推进
      // keyset 分支，直接破坏加性契约。
      cursor: query.cursor,
    });
  }

  /**
   * R67-A1：审计页 action 过滤器的**可发现**清单（DB 侧 DISTINCT）。
   *
   * 为什么单开一个端点，而不是让前端从 GET /audit 的一页数据里自己收敛：
   * 一页只有 20 行，看到的动作是"最近 20 条恰好用到的"，不是"系统有这些动作"——
   * 那样筛选器会随翻页**变脸**：翻到第 5 页，下拉里少了一半选项。可发现性必须
   * 来自全集，而不是当前页。
   *
   * 守卫与 GET /audit 完全一致（类级 JwtAuthGuard + 本方法 @Roles(ADMIN)）：
   * 它虽然只回动作名字符串，但"系统里存在哪些操作"本身就是运维拓扑信息，
   * 与列表/导出同级别，不给非管理员。
   *
   * 路由顺序安全：本控制器没有 @Get(":id")，故 /audit/actions 不会被参数路由
   * 误捕；与 /audit/export 同为静态段。
   */
  @Get("actions")
  @ApiOkResponse({ type: AuditActionsDto })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    description:
      "返回 audit_logs 中出现过的所有 action（去重、字母序），供审计页的 action 过滤器渲染可发现下拉。不新增动作、不改任何既有响应形状；空库返回空数组而非 404。",
    summary: "审计动作清单（去重，仅管理员）",
  })
  async distinctActions(): Promise<{ actions: string[] }> {
    return { actions: await this.svc.listDistinctActions() };
  }

  /**
   * W41-E（r77 E-1）：防篡改审计哈希链校验端点（仅 ADMIN）。
   *
   * 静态路由段排在参数路由 `resource/:resource/:resourceId` 之前，不会被参数路由误捕。
   */
  @Get("verify-chain")
  @ApiOkResponse({ type: AuditVerifyChainResponseDto })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    description:
      "按确定性 (id ASC) 顺序，从最早一条非空 rowHash 起逐行重算 SHA-256 并校验 prevHash 衔接关系。存量旧行（rowHash IS NULL）自动跳过。仅管理员可调用。",
    summary: "校验审计日志哈希链完整性（仅管理员）",
  })
  async verifyChain(
    @Query() query?: AuditVerifyChainQueryDto,
  ): Promise<AuditVerifyChainResponseDto> {
    if (!this.chainSvc) {
      return {
        ok: true,
        checkedCount: 0,
        chainStartAt: null,
        brokenRowId: null,
        reason: null,
      };
    }
    return this.chainSvc.verifyChain(query?.limit);
  }

  /**
   * W11-4（参考库候选 #7）：按单资源句柄的受控审计读面。
   *
   * 为什么放在 `/audit/export` 之后：本控制器所有静态段均排在参数路由之前；
   * 即使将来新增 `@Get(":id")`，`/audit/resource/...` 也不会被误捕。
   *
   * 类级 `JwtAuthGuard` 保证登录态；本方法**不加** `@Roles(ADMIN)`，改为在
   * 服务层逐资源校验归属（全局列表/导出/动作清单仍为 ADMIN-only，零回归）。
   */
  @Get("resource/:resource/:resourceId")
  @ApiOkResponse({ type: PaginatedAuditLogsDto })
  @ApiOperation({
    description:
      "按 (resource, resourceId) 精确过滤审计日志（同 GET /audit 的 {data,total} 信封，排序 createdAt DESC, id DESC，复用分页与 action/actionLike/result 过滤）。登录用户可访问，但逐资源校验归属：task / task_execution 仅任务 ownerUserId 或 ADMIN；project / project_member 仅项目 admin/owner 或 ADMIN；employee / employee_grant / employee_grant_request 仅持有 status=active 的 employee_grant 或 ADMIN；其它 resource 仅 ADMIN（fail-closed）。无权与资源不存在同形返回 403，不泄露存在性。只读 append-only 审计表。",
    summary: "按单资源句柄查询审计轨迹（逐资源归属校验）",
  })
  async findByResource(
    @CurrentUser() user: AuthUser,
    @Param() params: AuditResourceParamsDto,
    @Query() query: AuditResourceQueryDto,
  ) {
    await this.svc.assertCanReadResourceAudit(
      user,
      params.resource,
      params.resourceId,
    );
    return this.svc.findByResource(params.resource, params.resourceId, {
      page: query.page,
      pageSize: query.pageSize,
      action: query.action,
      actionLike: query.actionLike,
      result: query.result,
    });
  }

  @Get("export")
  @ApiOkResponse({
    description: "CSV 文本导出（Res 直传，最多 10 000 行）",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    description: "返回 CSV 文件附件。支持与列表接口相同的过滤条件。",
    summary: "导出审计日志为 CSV（最多 10 000 行，仅管理员）",
  })
  async exportCsv(@Query() query: AuditQueryDto, @Res() res?: Response) {
    const filterOpts = {
      action: query.action,
      actionLike: query.actionLike,
      resource: query.resource,
      resourceId: query.resourceId,
      username: query.username,
      startTime: query.startTime,
      endTime: query.endTime,
      userId: query.userId,
      result: query.result,
    };
    const csv = await this.svc.exportCsv(filterOpts);
    const meta = inspectExportedAuditCsv(csv);
    let totalCount = meta.exportedRows;
    if (this.chainSvc) {
      try {
        const counted = await this.chainSvc.countForExport(filterOpts);
        if (typeof counted === "number" && Number.isFinite(counted)) {
          totalCount = Math.max(counted, meta.exportedRows);
        }
      } catch {
        // fail-open：统计总数失败不阻断 CSV 下载
      }
    }
    const truncated =
      meta.hasTruncatedMarker || totalCount > AUDIT_EXPORT_ROW_CAP;
    const digest = computeCsvSha256(csv);
    res!.setHeader("Content-Type", "text/csv; charset=utf-8");
    res!.setHeader(
      "Content-Disposition",
      'attachment; filename="audit-logs.csv"',
    );
    res!.setHeader("X-Audit-Digest", `sha256=${digest}`);
    res!.setHeader("X-Audit-Truncated", truncated ? "true" : "false");
    res!.setHeader("X-Audit-Total-Count", String(totalCount));
    res!.send(csv);
  }
}
