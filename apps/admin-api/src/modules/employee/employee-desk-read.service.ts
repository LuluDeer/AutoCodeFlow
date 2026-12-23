import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { CONTENT_TYPE_BY_EXT } from "../artifacts/artifacts.service";
import { ACTIVE_EMPLOYEE_GRANT_SQL } from "../memory/memory.service";
import { UserRole } from "../users/entities/user.entity";
import {
  EmployeeDeskMemoriesQueryDto,
  EmployeeDeskMemoryItemDto,
  EmployeeDeskMemoryListDto,
  EmployeeDeskSessionArtifactItemDto,
  EmployeeDeskSessionArtifactListDto,
} from "./dto/employee-desk-read.dto";

/**
 * 员工二期只读面（记忆人话面 + 会话产物回流），挂 employee-desk 下。
 *
 * ## 记忆：本人可见四域聚合
 *
 * 可见性口径逐域复用既有读面，不新造规则：
 *  - private：仅 `owner_user_id = 当前用户`（D-41，ADMIN 也不例外——
 *    谓词不随角色放宽，管理员只能看到自己的 private 行）；
 *  - team / role：共享域，靠 grant 门控（与 listTeam / listRole 同口径，
 *    ADMIN 跳过 grant）；
 *  - task：仅本人线程且 TTL 未过期（与 TASK_MEMORY_PREDICATE 同口径）。
 * 全部谓词进 SQL WHERE（先过滤后召回），禁止先按员工召回再内存过滤。
 * 入口门控与 task-board 同口径：员工不存在 404 EMPLOYEE_NOT_FOUND；
 * 非 ADMIN 无 active 未过期 grant 403 EMPLOYEE_GRANT_MISSING（无授权/
 * 已撤销/已过期同码）。响应投影不含 personaPrompt 与系统域字段。
 *
 * ## 产物：经 execution 反查，无 schema 变更
 *
 * `execution_artifacts` 只挂 execution；会话关联走既有执行行：
 * `task_executions.agentSessionId` 列（迁移 1790000000040，workbench
 * 会话详情产物摘要同款反查）**或** `trigger_context->>'agentSessionId'`
 * （ADR-048 触发快照，agent 工具派发时由 buildAgentSessionTriggerContext
 * 写入——当前写路径只落 jsonb 快照、列本身无写入点，故两通道都认，
 * 只查列会恒空）。归属校验走 agent_thread 本人会话口径：
 * 非本人 / 系统主体 / 会话不存在统一 404 AGENT_SESSION_NOT_FOUND，
 * 不泄露存在性（ADMIN 同样只看本人会话，与会话历史 listHistory 一致）。
 * downloadUrl 复用既有下载端点引用，不新开通道；下载归属仍由该端点
 * 按任务属主校验。
 */

/** 本人可见四域谓词（$1=employeeId，$2=userId，$3=scope 收窄或 NULL）。 */
export const DESK_MEMORY_VISIBLE_PREDICATE = `
  m."employee_id" = $1
  AND ($3::varchar IS NULL OR m."scope" = $3)
  AND (
    (m."scope" = 'private' AND m."owner_user_id" = $2)
    OR m."scope" IN ('team', 'role')
    OR (
      m."scope" = 'task'
      AND (m."ttl_at" IS NULL OR m."ttl_at" > now())
      AND EXISTS (
        SELECT 1 FROM "agent_thread" t
         WHERE t."id" = m."thread_id"
           AND t."user_id" = $2
           AND t."principal_kind" = 'user'
      )
    )
  )
`;

export const DESK_MEMORY_LIST_SQL = `
  SELECT m."id", m."employee_id" AS "employeeId", m."scope", m."content",
         m."sensitivity", m."created_at" AS "createdAt",
         m."ttl_at" AS "ttlAt"
    FROM "memory" m
   WHERE ${DESK_MEMORY_VISIBLE_PREDICATE}
   ORDER BY m."created_at" DESC, m."id" DESC
   LIMIT $4 OFFSET $5
`;

export const DESK_MEMORY_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory" m
   WHERE ${DESK_MEMORY_VISIBLE_PREDICATE}
`;

/** 本人会话归属谓词（$1=sessionId，$2=userId）：0 行统一 404。 */
export const DESK_SESSION_OWNERSHIP_SQL = `
  SELECT t."id"
    FROM "agent_thread" t
   WHERE t."session_id" = $1
     AND t."user_id" = $2
     AND t."principal_kind" = 'user'
   LIMIT 1
`;

/**
 * 会话→执行关联谓词（$1=sessionId）：列与 trigger_context 快照双通道，
 * 理由见类头注。两条 SQL 共用同一谓词，count 与行集不可能漂移。
 */
export const DESK_SESSION_EXECUTION_PREDICATE = `(
  e."agentSessionId" = $1
  OR e."trigger_context"->>'agentSessionId' = $1::text
)`;

/** 会话产物反查（$1=sessionId，$2=limit，$3=offset）。 */
export const DESK_SESSION_ARTIFACTS_SQL = `
  SELECT a."id", a."executionId", a."name", a."size", a."createdAt"
    FROM "execution_artifacts" a
    JOIN "task_executions" e ON e."id" = a."executionId"
   WHERE ${DESK_SESSION_EXECUTION_PREDICATE}
   ORDER BY a."createdAt" DESC, a."id" DESC
   LIMIT $2 OFFSET $3
`;

export const DESK_SESSION_ARTIFACTS_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "execution_artifacts" a
    JOIN "task_executions" e ON e."id" = a."executionId"
   WHERE ${DESK_SESSION_EXECUTION_PREDICATE}
`;

interface DeskMemoryRow {
  id: string;
  employeeId: string;
  scope: EmployeeDeskMemoryItemDto["scope"];
  content: string;
  sensitivity: string;
  createdAt: Date;
  ttlAt: Date | null;
}

interface DeskArtifactRow {
  id: string;
  executionId: string;
  name: string;
  size: number;
  createdAt: Date;
}

@Injectable()
export class EmployeeDeskReadService {
  constructor(private readonly dataSource: DataSource) {}

  /** GET /api/employee-desk/:employeeId/memories：本人可见记忆聚合。 */
  async listMemories(
    employeeId: string,
    user: AuthUser,
    query: EmployeeDeskMemoriesQueryDto = {},
  ): Promise<EmployeeDeskMemoryListDto> {
    await this.requireDeskAccess(employeeId, user);
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const scope = query.scope ?? null;
    const rows = (await this.dataSource.query(DESK_MEMORY_LIST_SQL, [
      employeeId,
      user.id,
      scope,
      pageSize,
      (page - 1) * pageSize,
    ])) as DeskMemoryRow[];
    const counts = (await this.dataSource.query(DESK_MEMORY_COUNT_SQL, [
      employeeId,
      user.id,
      scope,
    ])) as { total: number }[];
    return {
      data: rows.map((row) => ({
        id: row.id,
        employeeId: row.employeeId,
        scope: row.scope,
        content: row.content,
        sensitivity: row.sensitivity,
        createdAt: row.createdAt,
        // memory 行不可变、无 updated_at 列：同值下发，不伪造变更时刻。
        updatedAt: row.createdAt,
        ttlAt: row.ttlAt ?? null,
      })),
      total: counts[0]?.total ?? 0,
      page,
      pageSize,
    };
  }

  /** GET /api/employee-desk/sessions/:sessionId/artifacts：会话产物列表。 */
  async listSessionArtifacts(
    sessionId: string,
    user: AuthUser,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<EmployeeDeskSessionArtifactListDto> {
    const owned = (await this.dataSource.query(DESK_SESSION_OWNERSHIP_SQL, [
      sessionId,
      user.id,
    ])) as unknown[];
    if (owned.length === 0) {
      // 非本人 / 系统主体 / 不存在同码 404，不泄露存在性。
      throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, { sessionId });
    }
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize);
    const rows = (await this.dataSource.query(DESK_SESSION_ARTIFACTS_SQL, [
      sessionId,
      pageSize,
      (page - 1) * pageSize,
    ])) as DeskArtifactRow[];
    const counts = (await this.dataSource.query(
      DESK_SESSION_ARTIFACTS_COUNT_SQL,
      [sessionId],
    )) as { total: number }[];
    return {
      data: rows.map((row) => this.toArtifactItem(row)),
      total: counts[0]?.total ?? 0,
      page,
      pageSize,
    };
  }

  /** 与 task-board requireAccess 同口径：员工 404 / ADMIN 放行 / grant 403。 */
  private async requireDeskAccess(
    employeeId: string,
    user: AuthUser,
  ): Promise<void> {
    const employees = (await this.dataSource.query(
      `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [employeeId],
    )) as unknown[];
    if (employees.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (user.role === UserRole.ADMIN) return;
    const grants = (await this.dataSource.query(ACTIVE_EMPLOYEE_GRANT_SQL, [
      employeeId,
      user.id,
    ])) as unknown[];
    if (grants.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }
  }

  private toArtifactItem(
    row: DeskArtifactRow,
  ): EmployeeDeskSessionArtifactItemDto {
    const dot = row.name.lastIndexOf(".");
    const ext = dot >= 0 ? row.name.slice(dot).toLowerCase() : "";
    return {
      id: row.id,
      executionId: row.executionId,
      name: row.name,
      size: Number(row.size),
      contentType: CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream",
      createdAt: row.createdAt,
      downloadUrl: `/api/tasks/executions/${encodeURIComponent(row.executionId)}/artifacts/${encodeURIComponent(row.name)}`,
    };
  }
}
