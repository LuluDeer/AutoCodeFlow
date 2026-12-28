import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuditService } from "../audit/audit.service";
import { sanitizeDoctorText } from "./doctor.util";
import {
  DEFAULT_RESUME_MARKER_TTL_HOURS,
  DOCTOR_FIX_ACTION_IDS,
  MAX_RESUME_MARKER_TTL_HOURS,
  MIN_RESUME_MARKER_TTL_HOURS,
  type DoctorFixActionId,
  type DoctorFixActionResultDto,
  type DoctorFixCatalogItemDto,
  type DoctorFixCatalogResponseDto,
  type DoctorFixReportDto,
  type DoctorFixRequestDto,
} from "./dto/doctor-fix.dto";

const HOUR_MS = 60 * 60 * 1_000;
const DOCTOR_FIX_ACTION_ID_SET: ReadonlySet<string> = new Set(
  DOCTOR_FIX_ACTION_IDS,
);

export const DOCTOR_FIX_AUDIT_ACTION = "health.doctor.fix";
export const DOCTOR_FIX_AUDIT_RESOURCE = "health_doctor";
const DURABLE_APPROVAL_EXPIRED_REASON = "doctor_auto_fix:expired";

export interface DoctorFixActor {
  id?: number;
  username?: string;
}

const DOCTOR_FIX_CATALOG: readonly DoctorFixCatalogItemDto[] = [
  {
    actionId: "expire_stale_im_pairings",
    title: "收敛已过期 IM 配对请求",
    description:
      "将 im_pairing_requests 中已过 expires_at 但仍为 pending 的记录原子收敛为 expired；表尚未迁移时安全跳过。",
    targetTable: "im_pairing_requests",
    idempotent: true,
    defaultDryRun: true,
  },
  {
    actionId: "expire_stale_node_pairings",
    title: "收敛已过期个人节点配对请求",
    description:
      "将 node_pairing_requests 中已过 expires_at 但仍为 pending 的记录原子收敛为 expired；表尚未迁移时安全跳过。",
    targetTable: "node_pairing_requests",
    idempotent: true,
    defaultDryRun: true,
  },
  {
    actionId: "clear_stale_resume_markers",
    title: "清理超龄会话恢复标记",
    description:
      "清理 agent_session_resume_markers 中超过保留窗口（默认 168 小时）的已结算、已续跑或长期陈旧未结算恢复标记，不触碰活跃窗口内记录。",
    targetTable: "agent_session_resume_markers",
    idempotent: true,
    defaultDryRun: true,
  },
  {
    actionId: "prune_expired_durable_approvals",
    title: "收口已过期持久化审批票据",
    description:
      "将 agent_durable_approvals 中已过 expires_at 且尚未撤销（revoked_at IS NULL）的票据标记为已撤销，保留审计行不做物理删除。",
    targetTable: "agent_durable_approvals",
    idempotent: true,
    defaultDryRun: true,
  },
];

const ACTION_TARGET_TABLES: Record<DoctorFixActionId, string> = {
  expire_stale_im_pairings: "im_pairing_requests",
  expire_stale_node_pairings: "node_pairing_requests",
  clear_stale_resume_markers: "agent_session_resume_markers",
  prune_expired_durable_approvals: "agent_durable_approvals",
};

function parseRequestedFixActions(
  raw?: readonly string[] | null,
): DoctorFixActionId[] {
  if (!raw || raw.length === 0) {
    return [...DOCTOR_FIX_ACTION_IDS];
  }

  const normalized = raw
    .map((entry) =>
      String(entry ?? "")
        .trim()
        .toLowerCase(),
    )
    .filter((entry) => entry.length > 0);

  if (normalized.length === 0) {
    return [...DOCTOR_FIX_ACTION_IDS];
  }

  const unknown = normalized.filter(
    (entry) => !DOCTOR_FIX_ACTION_ID_SET.has(entry),
  );
  if (unknown.length > 0) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `未知自愈动作：${unknown.slice(0, 10).join(", ")}；可选值：${DOCTOR_FIX_ACTION_IDS.join(", ")}`,
    });
  }

  const picked = new Set(normalized);
  return DOCTOR_FIX_ACTION_IDS.filter((id) => picked.has(id));
}

function resolveResumeMarkerTtlHours(raw?: number | null): number {
  if (raw === undefined || raw === null) {
    return DEFAULT_RESUME_MARKER_TTL_HOURS;
  }
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < MIN_RESUME_MARKER_TTL_HOURS ||
    raw > MAX_RESUME_MARKER_TTL_HOURS
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `resumeMarkerTtlHours 必须是 ${MIN_RESUME_MARKER_TTL_HOURS}..${MAX_RESUME_MARKER_TTL_HOURS} 之间的整数`,
    });
  }
  return raw;
}

function extractScalarCount(raw: unknown): number {
  const rows =
    Array.isArray(raw) && Array.isArray(raw[0])
      ? (raw[0] as unknown[])
      : Array.isArray(raw)
        ? raw
        : [];
  const first = rows[0] as { count?: unknown } | undefined;
  const parsed = Number(first?.count ?? 0);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.trunc(parsed);
}

/**
 * 兼容 TypeORM postgres `dataSource.query` 对 `UPDATE/DELETE ... RETURNING "id"` 的两种返回形态：
 * 直接返回 `rows` 数组，或返回 `[rows, affected]` 元组。
 */
function extractReturningCount(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  if (Array.isArray(raw[0])) {
    return (raw[0] as unknown[]).length;
  }
  return raw.length;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  if (candidate.code === "42P01" || candidate.driverError?.code === "42P01") {
    return true;
  }
  const msg = `${typeof candidate.message === "string" ? candidate.message : ""} ${typeof candidate.driverError?.message === "string" ? candidate.driverError.message : ""}`;
  return (
    /relation\s+["']?[^"']+["']?\s+does not exist/i.test(msg) ||
    /undefined_table/i.test(msg) ||
    /no such table/i.test(msg)
  );
}

/**
 * 控制面自愈自动修复服务（`POST /api/health/doctor/fix` & `GET /api/health/doctor/fix-catalog`）。
 *
 * ## 安全与治理不变量
 * - **默认干跑（`dryRun: true`）**：省略 `dryRun` 时绝不执行任何写库 SQL，也绝不写入审计表；
 * - **严格幂等**：重复执行不会产生重复副作用，第二轮命中数为 0 并返回 `noop`；
 * - **单项容错与未迁移表 fail-open**：单表尚未迁移（PG `42P01`）或局部查询异常时仅将该动作记为 `skipped`，不中断其余动作；
 * - **实跑必留审计**：`dryRun: false` 时向 `AuditService` 落一条脱敏审计记录（审计故障 fail-open，不回滚已落库修复）。
 */
@Injectable()
export class ControlPlaneDoctorFixService {
  private readonly logger = new Logger(ControlPlaneDoctorFixService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly auditService: AuditService | null = null,
  ) {}

  getCatalog(): DoctorFixCatalogResponseDto {
    return {
      defaultDryRun: true,
      actions: DOCTOR_FIX_CATALOG.map((item) => ({ ...item })),
    };
  }

  async runFix(
    input?: DoctorFixRequestDto,
    actor?: DoctorFixActor,
  ): Promise<DoctorFixReportDto> {
    const dryRun = input?.dryRun !== false;
    const selectedActions = parseRequestedFixActions(input?.actions);
    const resumeMarkerTtlHours = resolveResumeMarkerTtlHours(
      input?.resumeMarkerTtlHours,
    );
    const now = new Date();

    const results: DoctorFixActionResultDto[] = [];
    for (const actionId of selectedActions) {
      results.push(
        await this.executeAction(
          actionId,
          dryRun,
          now,
          resumeMarkerTtlHours,
          actor,
        ),
      );
    }

    const executedAt = new Date().toISOString();
    const report: DoctorFixReportDto = {
      dryRun,
      executedAt,
      actions: results,
    };

    if (!dryRun) {
      await this.writeLiveAudit(report, selectedActions, actor);
    }

    return report;
  }

  private async executeAction(
    actionId: DoctorFixActionId,
    dryRun: boolean,
    now: Date,
    resumeMarkerTtlHours: number,
    actor?: DoctorFixActor,
  ): Promise<DoctorFixActionResultDto> {
    try {
      switch (actionId) {
        case "expire_stale_im_pairings":
          return await this.runExpireStalePairings(
            actionId,
            "im_pairing_requests",
            "过期未处理的 IM 配对请求",
            dryRun,
            now,
          );
        case "expire_stale_node_pairings":
          return await this.runExpireStalePairings(
            actionId,
            "node_pairing_requests",
            "过期未处理的节点配对请求",
            dryRun,
            now,
          );
        case "clear_stale_resume_markers":
          return await this.runClearStaleResumeMarkers(
            dryRun,
            now,
            resumeMarkerTtlHours,
          );
        case "prune_expired_durable_approvals":
          return await this.runPruneExpiredDurableApprovals(dryRun, now, actor);
      }
    } catch (err: unknown) {
      const targetTable = ACTION_TARGET_TABLES[actionId];
      if (isMissingTableError(err)) {
        this.logger.debug(
          `Doctor fix action "${actionId}" skipped: table "${targetTable}" is not migrated yet`,
        );
        return {
          actionId,
          status: "skipped",
          affectedCount: 0,
          summary: `表 "${targetTable}" 尚未迁移，已安全跳过。`,
        };
      }
      const message = sanitizeDoctorText(
        err instanceof Error ? err.message : String(err),
        200,
      );
      this.logger.warn(
        `Doctor fix action "${actionId}" failed (isolated as skipped): ${message}`,
      );
      return {
        actionId,
        status: "skipped",
        affectedCount: 0,
        summary: `执行异常已安全跳过：${message || "未知错误"}`,
      };
    }
  }

  private async runExpireStalePairings(
    actionId: "expire_stale_im_pairings" | "expire_stale_node_pairings",
    tableName: "im_pairing_requests" | "node_pairing_requests",
    label: string,
    dryRun: boolean,
    now: Date,
  ): Promise<DoctorFixActionResultDto> {
    if (dryRun) {
      const raw: unknown = await this.dataSource.query(
        `SELECT COUNT(*)::int AS "count"
         FROM "${tableName}"
         WHERE "status" = 'pending'
           AND "expires_at" <= $1`,
        [now],
      );
      const count = extractScalarCount(raw);
      return this.formatResult(
        actionId,
        dryRun,
        count,
        `将标记 ${count} 条${label}为 expired`,
        `未发现${label}`,
      );
    }

    const raw: unknown = await this.dataSource.query(
      `UPDATE "${tableName}"
       SET "status" = 'expired',
           "updated_at" = $1
       WHERE "status" = 'pending'
         AND "expires_at" <= $1
       RETURNING "id"`,
      [now],
    );
    const count = extractReturningCount(raw);
    return this.formatResult(
      actionId,
      dryRun,
      count,
      `已将 ${count} 条${label}标记为 expired`,
      `未发现${label}`,
    );
  }

  private async runClearStaleResumeMarkers(
    dryRun: boolean,
    now: Date,
    ttlHours: number,
  ): Promise<DoctorFixActionResultDto> {
    const cutoff = new Date(now.getTime() - ttlHours * HOUR_MS);
    const whereClause = `
      WHERE ("settledAt" IS NOT NULL AND "settledAt" <= $1)
         OR ("resumedAt" IS NOT NULL AND "resumedAt" <= $1)
         OR ("settledAt" IS NULL AND "resumedAt" IS NULL AND "startedAt" <= $1)
    `;

    if (dryRun) {
      const raw: unknown = await this.dataSource.query(
        `SELECT COUNT(*)::int AS "count"
         FROM "agent_session_resume_markers"
         ${whereClause}`,
        [cutoff],
      );
      const count = extractScalarCount(raw);
      return this.formatResult(
        "clear_stale_resume_markers",
        dryRun,
        count,
        `将清理 ${count} 条超过 ${ttlHours} 小时的过期/已结算会话恢复标记`,
        `未发现超过 ${ttlHours} 小时的过期/已结算会话恢复标记`,
      );
    }

    const raw: unknown = await this.dataSource.query(
      `DELETE FROM "agent_session_resume_markers"
       ${whereClause}
       RETURNING "id"`,
      [cutoff],
    );
    const count = extractReturningCount(raw);
    return this.formatResult(
      "clear_stale_resume_markers",
      dryRun,
      count,
      `已清理 ${count} 条超过 ${ttlHours} 小时的过期/已结算会话恢复标记`,
      `未发现超过 ${ttlHours} 小时的过期/已结算会话恢复标记`,
    );
  }

  private async runPruneExpiredDurableApprovals(
    dryRun: boolean,
    now: Date,
    actor?: DoctorFixActor,
  ): Promise<DoctorFixActionResultDto> {
    if (dryRun) {
      const raw: unknown = await this.dataSource.query(
        `SELECT COUNT(*)::int AS "count"
         FROM "agent_durable_approvals"
         WHERE "revoked_at" IS NULL
           AND "expires_at" <= $1`,
        [now],
      );
      const count = extractScalarCount(raw);
      return this.formatResult(
        "prune_expired_durable_approvals",
        dryRun,
        count,
        `将收口 ${count} 条已过 expires_at 的持久化审批票据（标记 revoked_at）`,
        "未发现已过期的未撤销持久化审批票据",
      );
    }

    const actorId =
      typeof actor?.id === "number" && Number.isInteger(actor.id)
        ? actor.id
        : null;
    const raw: unknown = await this.dataSource.query(
      `UPDATE "agent_durable_approvals"
       SET "revoked_at" = $1,
           "revoked_by" = COALESCE("revoked_by", $2),
           "reason" = COALESCE(NULLIF(TRIM("reason"), ''), $3)
       WHERE "revoked_at" IS NULL
         AND "expires_at" <= $1
       RETURNING "id"`,
      [now, actorId, DURABLE_APPROVAL_EXPIRED_REASON],
    );
    const count = extractReturningCount(raw);
    return this.formatResult(
      "prune_expired_durable_approvals",
      dryRun,
      count,
      `已收口 ${count} 条已过 expires_at 的持久化审批票据（标记 revoked_at）`,
      "未发现已过期的未撤销持久化审批票据",
    );
  }

  private formatResult(
    actionId: DoctorFixActionId,
    dryRun: boolean,
    affectedCount: number,
    activeSummary: string,
    noopSummary: string,
  ): DoctorFixActionResultDto {
    if (affectedCount === 0) {
      return {
        actionId,
        status: "noop",
        affectedCount: 0,
        summary: noopSummary,
      };
    }
    return {
      actionId,
      status: dryRun ? "would_fix" : "fixed",
      affectedCount,
      summary: dryRun ? `[干跑] ${activeSummary}` : activeSummary,
    };
  }

  private async writeLiveAudit(
    report: DoctorFixReportDto,
    requestedActions: readonly DoctorFixActionId[],
    actor?: DoctorFixActor,
  ): Promise<void> {
    if (!this.auditService) return;
    const totalAffected = report.actions.reduce(
      (sum, item) => sum + item.affectedCount,
      0,
    );
    try {
      await this.auditService.log({
        userId: actor?.id,
        username: actor?.username,
        action: DOCTOR_FIX_AUDIT_ACTION,
        resource: DOCTOR_FIX_AUDIT_RESOURCE,
        resourceId: "control-plane",
        result: "success",
        detail: {
          dryRun: false,
          executedAt: report.executedAt,
          requestedActions: [...requestedActions],
          totalAffected,
          actions: report.actions.map((item) => ({
            actionId: item.actionId,
            status: item.status,
            affectedCount: item.affectedCount,
          })),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${DOCTOR_FIX_AUDIT_ACTION}: ${sanitizeDoctorText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
    }
  }
}
