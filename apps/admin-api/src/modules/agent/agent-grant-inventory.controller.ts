/**
 * R309 · Global read-only inventory of active session-level approval grants.
 *
 * Registered as a **separate controller**: `agent.controller.ts` is already at the
 * size-caps ratchet ceiling, so new read routes land here (same precedent as
 * `agent-interaction.controller.ts`). Permission matches the other agent surfaces:
 * class-level `JwtAuthGuard` + `@Roles(ADMIN)`.
 *
 * The controller is a thin wiring layer: filtering, pagination, aggregation and
 * policy-state classification live in `AgentGrantInventoryService`. No write path,
 * no migration, no new dependency.
 */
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
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { Response } from "express";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_SESSION_GRANT_EXPORT_AUDIT_ACTION,
} from "../../common/constants/agent-audit-actions";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { AgentGrantInventoryService } from "./runtime/agent-grant-inventory.service";
import {
  AgentGrantInventoryExportQueryDto,
  AgentGrantInventoryQueryDto,
  AgentGrantInventoryResponseDto,
} from "./dto/agent-grant-inventory.dto";

@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("agent")
export class AgentGrantInventoryController {
  private readonly logger = new Logger(AgentGrantInventoryController.name);

  constructor(
    private readonly inventory: AgentGrantInventoryService,
    /**
     * R315：导出行为的 append-only 审计写入口。追加在末尾且 `@Optional`，既有
     * 定位参数单测不用改；缺席时导出照常返回，只在日志里标注 `X-Audit-Recorded: 0`。
     */
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  @Get("grants")
  @ApiOperation({
    summary: "列出活跃的会话级审批授权（全局，只读）",
    description:
      "返回活跃的会话级授权（scope=session、已批准、未过期、未撤销）及其关联会话，分页并按到期时间、审批键排序。可选的 policyState 查询仅过滤条目与未分页总数；汇总块始终按属主/工具名统计完整活跃集合，从不遵循该过滤。策略快照不可用时，每个条目的状态为 unknown、usable=null，汇总报告 unknown=total；端点仍返回 200。",
  })
  @ApiOkResponse({ type: AgentGrantInventoryResponseDto })
  async listGrants(
    @Query() query: AgentGrantInventoryQueryDto,
  ): Promise<AgentGrantInventoryResponseDto> {
    return this.inventory.list(query);
  }

  @Get("grants/export")
  @ApiOkResponse({
    description: "当前筛选条件下全部活跃授权的 CSV 附件（最多 10 000 行）。",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "导出活跃的会话级审批授权为 CSV（全局，只读）",
    description:
      "下载与 GET /agent/grants 相同的活跃会话级授权，不分页，按属主/工具名/策略状态过滤。仅导出白名单投影列；超过 10 000 行时封顶并附加截断标记。",
  })
  async exportGrantsCsv(
    @Query() query: AgentGrantInventoryExportQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.inventory.exportCsv(query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="agent-session-grants.csv"',
    );
    // 导出附件不进缓存，避免筛选结果被中间层/浏览器复用串到下一次筛选。
    res.setHeader("Cache-Control", "no-store");
    // R315：复用既有 `X-Result-Truncated` / `X-Result-Limit` 约定（main.ts 已把它们
    // 加进 CORS exposedHeaders），前端据此提示「已截断」而不是让用户误当全量。
    res.setHeader("X-Result-Truncated", result.truncated ? "1" : "0");
    res.setHeader("X-Result-Limit", String(result.limit));
    const auditRecorded = await this.recordGrantExportAudit(
      query,
      user,
      result,
    );
    res.setHeader("X-Audit-Recorded", auditRecorded ? "1" : "0");
    res.send(result.csv);
  }

  /**
   * R315：导出是读行为，但它把**全量授权清单**（含会话标题/发起人/工具名）带出
   * 系统，企业合规需要知道「谁在何时导出了哪些筛选、多少行、是否截断」。
   * append-only `audit_logs` 是唯一事实源；写失败不回滚下载（文件已生成），只把
   * `X-Audit-Recorded: 0` 回给调用方并 logger.warn，避免「审计静默缺失」。
   *
   * `detail` 只放脱敏后的筛选值与计数：不写 CSV 内容、不写 `policyFingerprint`、
   * 不写任何授权原始参数；筛选值仍可能被管理员误填密钥，故统一过
   * `sanitizeSecrets`（与撤销原因同一口径）。
   */
  private async recordGrantExportAudit(
    query: AgentGrantInventoryExportQueryDto,
    user: AuthUser,
    result: { rowCount: number; limit: number; truncated: boolean },
  ): Promise<boolean> {
    try {
      if (!this.audit) throw new Error("AuditService unavailable");
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action: AGENT_SESSION_GRANT_EXPORT_AUDIT_ACTION,
        resource: AGENT_SESSION_GRANT_AUDIT_RESOURCE,
        resourceId: "agent-session-grants",
        detail: {
          filters: {
            username: this.auditFilterValue(query.username),
            toolName: this.auditFilterValue(query.toolName),
            policyState: query.policyState ?? null,
          },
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
        `Agent grant inventory export audit failed: ${String(
          (err as Error)?.message ?? err,
        )}`,
      );
      return false;
    }
  }

  private auditFilterValue(value?: string): string | null {
    return value ? sanitizeSecrets(value, { maxLength: 200 }) : null;
  }
}
