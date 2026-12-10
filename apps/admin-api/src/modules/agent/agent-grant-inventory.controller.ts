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
    summary: "List active session-level approval grants (global, read-only)",
    description:
      "Returns active session grants (scope=session, granted, not expired, not revoked) joined to their sessions, paginated and sorted by expiry then approval key. The optional policyState query filters items and the unpaged total only; the summary block always counts the full active set by owner/toolName and never follows that filter. Policy snapshot unavailable => every item is unknown/usable=null and the summary reports unknown=total; the endpoint still responds 200.",
  })
  @ApiOkResponse({ type: AgentGrantInventoryResponseDto })
  async listGrants(
    @Query() query: AgentGrantInventoryQueryDto,
  ): Promise<AgentGrantInventoryResponseDto> {
    return this.inventory.list(query);
  }

  @Get("grants/export")
  @ApiOkResponse({
    description:
      "CSV attachment of the current filter's full active grants (max 10 000 rows).",
    content: { "text/csv": { schema: { type: "string" } } },
  })
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Export active session-level approval grants as CSV (global, read-only)",
    description:
      "Downloads the same active session grants as GET /agent/grants, without pagination, filtered by owner/toolName/policyState. Whitelist-projected columns only; capped at 10 000 rows with a trailing truncation marker when exceeded.",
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
