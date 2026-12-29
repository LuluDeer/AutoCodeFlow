import type { DataSource } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { EffectiveDelegationRecord } from "../approval-delegation/approval-delegation.service";
import { UserRole } from "../users/entities/user.entity";
import {
  APPROVAL_CENTER_SOURCES,
  SOURCE_ORIGIN_PATH,
  type ApprovalCenterSource,
} from "./approval-center.constants";
import {
  buildNonAdminVisibilityParams,
  resolveApprovalDecisionAuthz,
  type ApprovalDecisionAuthzResult,
} from "./approval-decide-authz.util";
import type {
  ApprovalItemDto,
  ApprovalItemListDto,
} from "./dto/approval-center.dto";

/** dataSource.query 回读行（与 SELECT 列一一对应）。 */
interface ApprovalItemRow {
  source: string;
  id: string;
  entityId: string | null;
  title: string;
  summary: string | null;
  requesterId: string | null;
  employeeId: string | null;
  /** 仅 `app_deployment` 有值：对应 app_deployments.executorId，用于归属过滤。 */
  executorId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  escalationCount: number | string | null;
  ageSeconds: number | string | null;
}

/** LIKE 关键词转义：反斜杠 / % / _ 必须转义，避免用户输入被当通配符。 */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const LIST_UNION_SQL = `
      SELECT 'agent_approval' AS source,
             a."approvalKey" AS id,
             a."id" AS "entityId",
             a."toolName" AS title,
             left(coalesce(a."reason", ''), 200) AS summary,
              s."createdBy" AS "requesterId",
              CAST(NULL AS varchar) AS "employeeId",
              CAST(NULL AS varchar) AS "executorId",
              a."createdAt" AS "createdAt",
              a."expiresAt" AS "expiresAt"
      FROM agent_approvals a
      LEFT JOIN agent_sessions s ON s.id = a."sessionId"
      WHERE a.status = 'pending'
      UNION ALL
      SELECT 'employee_grant_request' AS source,
             r.id::varchar,
             r.id,
             coalesce(e.name, r.employee_id::varchar),
             left(coalesce(r.reason, ''), 200),
              u.username,
              r.employee_id::varchar,
              CAST(NULL AS varchar) AS "executorId",
              r.requested_at,
              CAST(NULL AS timestamptz)
      FROM employee_grant_request r
      LEFT JOIN employee e ON e.id = r.employee_id
      LEFT JOIN users u ON u.id = r.user_id
      WHERE r.status = 'pending'
      UNION ALL
      SELECT 'employee_decision' AS source,
             d.id::varchar,
             d.id,
             coalesce(e.name, d.employee_id::varchar),
             left(coalesce(d.rationale, d.question, ''), 200),
              CAST(NULL AS varchar),
              d.employee_id::varchar,
              CAST(NULL AS varchar) AS "executorId",
              d.created_at,
              d.sla_at
      FROM employee_decision d
      LEFT JOIN employee e ON e.id = d.employee_id
      WHERE d.status = 'proposed' AND d.needs_human = true
      UNION ALL
      SELECT 'app_deployment' AS source,
             ad.id::varchar,
             ad.id,
             concat_ws(' · ', coalesce(app.name, ad."applicationId"::varchar),
               nullif(ad."executorAddress", '')) AS title,
             left(coalesce(ad."approvalMeta"->>'reason', ''), 200) AS summary,
             coalesce(ad."approvalMeta"->>'requestedBy', ad.operator) AS "requesterId",
             CAST(NULL AS varchar) AS "employeeId",
             ad."executorId" AS "executorId",
             ad."createdAt" AS "createdAt",
             CAST(NULL AS timestamptz) AS "expiresAt"
      FROM app_deployments ad
      LEFT JOIN applications app ON app.id = ad."applicationId"
      WHERE ad."approvalStatus" = 'pending_approval'
    `;

export interface ListApprovalItemsOptions {
  dataSource: DataSource;
  query: {
    source?: string;
    keyword?: string;
    minAgeMinutes?: number;
    page?: number;
    pageSize?: number;
  };
  /** 当前用户；缺省 = 内部全量读面（如 IM 发卡回查）。 */
  user?: AuthUser;
  /** 非 ADMIN 用户当前生效委托（由服务层通过 ApprovalDelegationService 解析）。 */
  delegations: readonly EffectiveDelegationRecord[];
  now: Date;
}

/**
 * W41 A-2：跨源 pending 待办聚合（数据库层 UNION ALL + 排序 + LIMIT/OFFSET 分页）。
 *
 * - 空条件（`all`）允许读全部已接入来源：agent_approval / employee_grant_request /
 *   employee_decision（后者仅展示，处置跳转原页面）；
 * - 非 ADMIN 用户按 SQL 层可见性收口：本人会话的 agent_approval + 生效委托覆盖范围；
 * - 每条结果附带 `decisionBasis` / `onBehalfOfUserId` / `onBehalfOfUsername` 元数据。
 */
export async function listApprovalItemsPage(
  opts: ListApprovalItemsOptions,
): Promise<ApprovalItemListDto> {
  const { dataSource, query, user, delegations, now } = opts;
  const page = clampPage(query.page);
  const pageSize = clampPageSize(query.pageSize, 20);
  const sourceFilter =
    query.source &&
    query.source !== "all" &&
    APPROVAL_CENTER_SOURCES.includes(query.source as ApprovalCenterSource)
      ? query.source
      : null;
  const cutoff =
    typeof query.minAgeMinutes === "number" &&
    Number.isFinite(query.minAgeMinutes)
      ? new Date(now.getTime() - query.minAgeMinutes * 60_000)
      : null;
  const like =
    query.keyword && query.keyword.trim() !== ""
      ? `%${escapeLike(query.keyword.trim())}%`
      : null;

  let where = `
      ($1::varchar IS NULL OR x.source = $1)
      AND ($2::timestamptz IS NULL OR x."createdAt" <= $2)
      AND ($3::varchar IS NULL OR x.title ILIKE $4 ESCAPE '\\' OR x.summary ILIKE $4 ESCAPE '\\')
    `;
  const whereParams: unknown[] = [sourceFilter, cutoff, like, like];
  let limitIdx = 5;
  let offsetIdx = 6;

  const isNonAdmin = Boolean(user && user.role !== UserRole.ADMIN);
  if (isNonAdmin && user) {
    const vis = buildNonAdminVisibilityParams(user, delegations, now);
    const ownerUserId =
      typeof user.id === "number" && Number.isFinite(user.id) ? user.id : null;
    where += `
        AND (
          (x.source = 'agent_approval' AND x."requesterId" = ANY($5::varchar[]))
          OR (x.source = ANY($6::varchar[]))
          OR (x.source = 'agent_approval' AND x."requesterId" = ANY($7::varchar[]))
          OR (x.source = 'app_deployment' AND x."executorId" IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM executor_user_bindings b
                 WHERE b."executorId"::varchar = x."executorId" AND b."userId" = $8::int
              ))
        )
      `;
    whereParams.push(
      vis.ownerCandidates,
      vis.delegatedFullSources,
      vis.delegatedAgentOwnerCandidates,
      ownerUserId,
    );
    limitIdx = 9;
    offsetIdx = 10;
  }

  const countRows = await dataSource.query(
    `WITH "items" AS (${LIST_UNION_SQL}) SELECT COUNT(*) AS "total" FROM "items" x WHERE ${where}`,
    whereParams,
  );
  const total = Number(countRows?.[0]?.total ?? 0);

  const offset = (page - 1) * pageSize;
  const rows = (await dataSource.query(
    `WITH "items" AS (${LIST_UNION_SQL})
       SELECT x.*,
         (SELECT COUNT(*) FROM approval_escalation_events ev
           WHERE ev.source = x.source AND ev."targetId" = x.id) AS "escalationCount",
         COALESCE(EXTRACT(EPOCH FROM now() - x."createdAt"), 0)::bigint AS "ageSeconds"
       FROM "items" x
       WHERE ${where}
       ORDER BY x."createdAt" DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    [...whereParams, pageSize, offset],
  )) as ApprovalItemRow[];

  const items: ApprovalItemDto[] = rows.map((row) => {
    const source = row.source as ApprovalCenterSource;
    const authz: ApprovalDecisionAuthzResult | null = user
      ? source === "app_deployment" && user.role !== UserRole.ADMIN
        ? // 已在 SQL 层按 executor_user_bindings 收窄，绑定设备属主可批/驳。
          { basis: "owner" as const }
        : resolveApprovalDecisionAuthz({
            actor: user,
            source,
            sessionCreatedBy: row.requesterId,
            delegations,
            now,
          })
      : null;
    return {
      source,
      id: row.id,
      entityId: row.entityId ?? null,
      title: row.title,
      summary: row.summary ?? null,
      requesterId: row.requesterId ?? null,
      employeeId: row.employeeId ?? null,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt ?? null,
      escalationCount: Number(row.escalationCount ?? 0),
      ageSeconds: Number(row.ageSeconds ?? 0),
      originPath: SOURCE_ORIGIN_PATH[source],
      ...(authz ? { decisionBasis: authz.basis } : {}),
      ...(authz?.basis === "delegation"
        ? {
            onBehalfOfUserId: String(authz.onBehalfOf),
            onBehalfOfUsername: authz.onBehalfOfUsername ?? null,
          }
        : {}),
    };
  });

  return { items, total, page, pageSize };
}
