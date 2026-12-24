import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH,
  MEMORY_SENSITIVITIES,
  ROLE_MEMORY_SENSITIVITIES,
  TASK_MEMORY_TTL_DEFAULT_SECONDS,
  TASK_MEMORY_TTL_MAX_SECONDS,
} from "./dto/memory.dto";
import { Memory, MemorySensitivity } from "./entities/memory.entity";

/** 返回值/查询行：只含私人记忆允许暴露给调用方的列。 */
export interface MemoryReadRow {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: MemorySensitivity;
  createdAt: Date;
  /** 仅 task 域非 NULL；private / role / team 恒 NULL。 */
  ttlAt?: Date | null;
}

export type PrivateMemoryRow = MemoryReadRow;

/** role / task 读面与 private 同形（响应统一复用 MemoryResponseDto）。 */
export type RoleMemoryRow = MemoryReadRow;
export type TaskMemoryRow = MemoryReadRow;

export interface PrivateMemoryPage {
  data: PrivateMemoryRow[];
  total: number;
  page: number;
  pageSize: number;
}

export type RoleMemoryPage = PrivateMemoryPage;
export type TaskMemoryPage = PrivateMemoryPage;

/** 团队读面返回行：scope 永为 team，promotedFrom 为升格来源（直写团队记忆为 NULL）。 */
export interface TeamMemoryRow {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: MemorySensitivity;
  createdAt: Date;
  promotedFrom: string | null;
}

export interface TeamMemoryPage {
  data: TeamMemoryRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 团队读面授权谓词（R355 §2.1 A-2）：ADMIN 跳过；其余用户必须持有该员工
 * user 主体、active、未过期的授权。无命中统一 403 EMPLOYEE_GRANT_MISSING，
 * 不泄露「无授权 / 已撤销 / 已过期」差异（与工位同口径）。
 */
export const ACTIVE_EMPLOYEE_GRANT_SQL = `
  SELECT 1
    FROM "employee_grant"
   WHERE "employee_id" = $1
     AND "user_id" = $2
     AND "principal_kind" = 'user'
     AND "status" = 'active'
     AND ("expiry_at" IS NULL OR "expiry_at" > now())
   LIMIT 1
`;

/** 团队记忆谓词：`scope='team'` 是 SQL 字面量，调用方无法传参改写为 private。 */
// W4-8：召回 / 注入谓词统一排除 superseded / archived（DB 列非空默认 'active'，
// 存量行零破坏）；谓词进 SQL WHERE，count SQL 共用同一谓词。
export const TEAM_MEMORY_PREDICATE = `"employee_id" = $1 AND "scope" = 'team' AND "status" = 'active'`;

export const TEAM_MEMORY_LIST_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt",
         "promoted_from" AS "promotedFrom"
    FROM "memory"
   WHERE ${TEAM_MEMORY_PREDICATE}
   ORDER BY "created_at" DESC, "importance" DESC, "id" DESC
   LIMIT $2 OFFSET $3
`;

export const TEAM_MEMORY_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory"
   WHERE ${TEAM_MEMORY_PREDICATE}
`;

/**
 * 私人记忆的隔离谓词（**唯一**入口）。
 *
 * D-41 / ADR-047 §2.4 机制 3：private 记忆的检索路径前缀固定为
 * `(employee_id, owner_user_id)`，并且 `scope='private'` 必须同时出现。
 * 这里抽成常量是为了让 list / search / count 三类 SQL **不可能**各写一份
 * 少一列的谓词——历史上「先按员工召回、再在内存里按 owner 过滤」就是泄漏
 * 形态；谓词进了 SQL 的 WHERE 才算数。
 */
const PRIVATE_MEMORY_PREDICATE = `"employee_id" = $1 AND "owner_user_id" = $2 AND "scope" = 'private' AND "status" = 'active'`;

/** 列表 SELECT（排序含 id 决胜，保证同 created_at 行稳定翻页）。 */
export const MEMORY_LIST_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt"
    FROM "memory"
   WHERE ${PRIVATE_MEMORY_PREDICATE}
   ORDER BY "created_at" DESC, "importance" DESC, "id" DESC
   LIMIT $3 OFFSET $4
`;

/** 列表 count：与 SELECT 共用同一谓词。 */
export const MEMORY_LIST_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory"
   WHERE ${PRIVATE_MEMORY_PREDICATE}
`;

/**
 * 关键词搜索 SELECT：`content ILIKE '%' || $3 || '%'`。
 *
 * `$3` 必须是 `escapeLikePattern(keyword)` 的结果，且 SQL 显式 `ESCAPE '\'`：
 * `%` / `_` / `\` 一律按字面量匹配（`%` 不转义会命中全部行，`_` 会命中任意
 * 单字符——两者都会让「搜索结果」静默多出不该看到的行）。
 */
export const MEMORY_SEARCH_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt"
    FROM "memory"
   WHERE ${PRIVATE_MEMORY_PREDICATE}
     AND "content" ILIKE '%' || $3 || '%' ESCAPE '\\'
   ORDER BY "created_at" DESC, "importance" DESC, "id" DESC
   LIMIT $4 OFFSET $5
`;

/** 搜索 count：与搜索 SELECT 共用同一谓词与同一关键词参数。 */
export const MEMORY_SEARCH_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory"
   WHERE ${PRIVATE_MEMORY_PREDICATE}
     AND "content" ILIKE '%' || $3 || '%' ESCAPE '\\'
`;

/**
 * 私写 INSERT：scope / team_id / thread_id 全部是**字面量**，不是调用方可控
 * 参数——即使将来 service 参数被误传，也不可能写出非 private 域或挂团队/会话
 * 的记忆行。DB 的 `chk_memory_owner_by_scope` 是第二道闸。
 */
export const MEMORY_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "tags")
  VALUES ($1, 'private', $2, NULL, NULL, $3, $4, $5)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "content",
            "sensitivity", "tags", "created_at" AS "createdAt"
`;

/**
 * 删除仅本人可见的私人记忆：`id + owner_user_id + scope='private'` 三谓词。
 * `owner_user_id` 只从当前 JWT 取；0 行即 404（不区分「不存在」与「别人的」，
 * 不泄露存在性）。
 */
export const MEMORY_DELETE_SQL = `
  DELETE FROM "memory"
   WHERE "id" = $1 AND "owner_user_id" = $2 AND "scope" = 'private'
   RETURNING "id", "employee_id" AS "employeeId", "sensitivity"
`;

/**
 * 私人记忆条件 UPDATE：`id + owner_user_id + scope='private'` 三谓词在 SQL WHERE。
 * 可更新字段由 service 按 patch 是否提供动态拼 SET（未提供的字段保留原值）；
 * RETURNING 投影新列，供 controller 返回与审计使用。
 */
export const MEMORY_UPDATE_RETURNING = `
  RETURNING "id", "employee_id" AS "employeeId", "scope", "content",
            "sensitivity", "tags", "kind", "outcome",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
`;

/* ───────────────────────── role 域（岗位共享只读）───────────────────────── */

/** role 读面谓词：`employee_id` + scope='role' 同时进 SQL WHERE（先过滤后召回）。 */
export const ROLE_MEMORY_PREDICATE = `"employee_id" = $1 AND "scope" = 'role' AND "status" = 'active'`;

export const ROLE_MEMORY_LIST_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt", "ttl_at" AS "ttlAt"
    FROM "memory"
   WHERE ${ROLE_MEMORY_PREDICATE}
   ORDER BY "created_at" DESC, "importance" DESC, "id" DESC
   LIMIT $2 OFFSET $3
`;

export const ROLE_MEMORY_LIST_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory"
   WHERE ${ROLE_MEMORY_PREDICATE}
`;

export const ROLE_MEMORY_SEARCH_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt", "ttl_at" AS "ttlAt"
    FROM "memory"
   WHERE ${ROLE_MEMORY_PREDICATE}
     AND "content" ILIKE '%' || $2 || '%' ESCAPE '\\'
   ORDER BY "created_at" DESC, "importance" DESC, "id" DESC
   LIMIT $3 OFFSET $4
`;

export const ROLE_MEMORY_SEARCH_COUNT_SQL = `
  SELECT count(*)::int AS "total"
    FROM "memory"
   WHERE ${ROLE_MEMORY_PREDICATE}
     AND "content" ILIKE '%' || $2 || '%' ESCAPE '\\'
`;

/** role 写 INSERT：scope / owner / team / thread 全是 SQL 字面量，调用方无法改写。 */
export const ROLE_MEMORY_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity")
  VALUES ($1, 'role', NULL, NULL, NULL, $2, $3)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "content",
            "sensitivity", "created_at" AS "createdAt", "ttl_at" AS "ttlAt"
`;

/* ───────────────────────── task 域（线程级 TTL）───────────────────────── */

/**
 * task 读面隔离谓词（先过滤后召回）：employee + scope + 线程归属 + TTL 同时在
 * SQL WHERE。禁止先按员工召回 task 行再在内存里按 user_id / ttl 过滤。
 * `t` 是 `agent_thread` 的别名，所有权通过它只读投影（memory 本身 owner_user_id 为 NULL）。
 */
export const TASK_MEMORY_PREDICATE = `
  m."employee_id" = $1
  AND m."scope" = 'task'
  AND t."user_id" = $2
  AND t."principal_kind" = 'user'
  AND (m."ttl_at" IS NULL OR m."ttl_at" > now())
  AND m."status" = 'active'
`;

const TASK_MEMORY_FROM = `FROM "memory" m JOIN "agent_thread" t ON t."id" = m."thread_id"`;

const TASK_MEMORY_SELECT = `
  SELECT m."id", m."employee_id" AS "employeeId", m."scope", m."content",
         m."sensitivity", m."created_at" AS "createdAt", m."ttl_at" AS "ttlAt"
`;

/** 无 threadId / 无关键词：params = [employeeId, userId, pageSize, offset]。 */
export const TASK_MEMORY_LIST_SQL = `
  ${TASK_MEMORY_SELECT}
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
  ORDER BY m."created_at" DESC, m."importance" DESC, m."id" DESC
  LIMIT $3 OFFSET $4
`;

export const TASK_MEMORY_LIST_COUNT_SQL = `
  SELECT count(*)::int AS "total"
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
`;

/** params = [employeeId, userId, escaped, pageSize, offset]。 */
export const TASK_MEMORY_SEARCH_SQL = `
  ${TASK_MEMORY_SELECT}
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."content" ILIKE '%' || $3 || '%' ESCAPE '\\'
  ORDER BY m."created_at" DESC, m."importance" DESC, m."id" DESC
  LIMIT $4 OFFSET $5
`;

export const TASK_MEMORY_SEARCH_COUNT_SQL = `
  SELECT count(*)::int AS "total"
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."content" ILIKE '%' || $3 || '%' ESCAPE '\\'
`;

/** params = [employeeId, userId, threadId, pageSize, offset]。 */
export const TASK_MEMORY_THREAD_LIST_SQL = `
  ${TASK_MEMORY_SELECT}
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."thread_id" = $3
  ORDER BY m."created_at" DESC, m."importance" DESC, m."id" DESC
  LIMIT $4 OFFSET $5
`;

export const TASK_MEMORY_THREAD_LIST_COUNT_SQL = `
  SELECT count(*)::int AS "total"
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."thread_id" = $3
`;

/** params = [employeeId, userId, threadId, escaped, pageSize, offset]。 */
export const TASK_MEMORY_THREAD_SEARCH_SQL = `
  ${TASK_MEMORY_SELECT}
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."thread_id" = $3
    AND m."content" ILIKE '%' || $4 || '%' ESCAPE '\\'
  ORDER BY m."created_at" DESC, m."importance" DESC, m."id" DESC
  LIMIT $5 OFFSET $6
`;

export const TASK_MEMORY_THREAD_SEARCH_COUNT_SQL = `
  SELECT count(*)::int AS "total"
  ${TASK_MEMORY_FROM}
  WHERE ${TASK_MEMORY_PREDICATE}
    AND m."thread_id" = $3
    AND m."content" ILIKE '%' || $4 || '%' ESCAPE '\\'
`;

/** task 写 INSERT：thread_id / source_thread_id 同源；owner / team 为 NULL。 */
export const TASK_MEMORY_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "source_thread_id", "content", "sensitivity", "ttl_at")
  VALUES ($1, 'task', NULL, NULL, $2, $2, $3, $4, $5)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "content",
            "sensitivity", "created_at" AS "createdAt", "ttl_at" AS "ttlAt"
`;

/** 写前归属校验：0 行统一 404，不区分「线程不存在 / 别人的 / 系统主体」。 */
export const TASK_THREAD_OWNERSHIP_SQL = `
  SELECT t."id"
    FROM "agent_thread" t
   WHERE t."id" = $1
     AND t."employee_id" = $2
     AND t."user_id" = $3
     AND t."principal_kind" = 'user'
   LIMIT 1
`;

/** LIKE 元字符转义（先 `\` 再 `%`/`_`，顺序不能反）。与 audit/project 同口径。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

/**
 * 标签串归一化（R40-S3）：统一逗号分隔口径。
 * 入参 undefined → undefined（调用方表示「不改」）；其余按 `,` 切分、逐项 trim、
 * 丢弃空串后重新 join；全部为空 → NULL。
 */
export function normalizeTags(
  input: string | undefined,
): string | undefined | null {
  if (input === undefined) return undefined;
  const parts = input
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length === 0 ? null : parts.join(",");
}

/** 私人记忆 PATCH 的返回行（含新增 kind/tags/outcome/updatedAt 投影）。 */
export interface PrivateMemoryUpdateRow {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: MemorySensitivity;
  tags: string | null;
  kind: string;
  outcome: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function isMemorySensitivity(value: unknown): value is MemorySensitivity {
  return (
    typeof value === "string" &&
    (MEMORY_SENSITIVITIES as readonly string[]).includes(value)
  );
}

/** role / task 共用的正文校验：trim、非空、≤4000（private 的 8000 不受影响）。 */
function normalizeRoleTaskContent(content: unknown): string {
  const value = typeof content === "string" ? content.trim() : "";
  if (!value) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "content 不能为空",
    });
  }
  if (value.length > MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `content 长度不能超过 ${MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH}`,
    });
  }
  return value;
}

interface TaskQueryPlan {
  listSql: string;
  countSql: string;
  params: unknown[];
  countParams: unknown[];
}

/**
 * 按可选的 threadId / 关键词挑出对应的 task SQL 与绑定参数。
 * 四种组合共用同一段 TASK_MEMORY_PREDICATE，归属与 TTL 谓词不可能漏挂。
 */
function buildTaskQuery(
  employeeId: string,
  userId: number,
  threadId: string | undefined,
  escaped: string,
  limit: number,
  offset: number,
): TaskQueryPlan {
  if (threadId && escaped) {
    return {
      listSql: TASK_MEMORY_THREAD_SEARCH_SQL,
      countSql: TASK_MEMORY_THREAD_SEARCH_COUNT_SQL,
      params: [employeeId, userId, threadId, escaped, limit, offset],
      countParams: [employeeId, userId, threadId, escaped],
    };
  }
  if (threadId) {
    return {
      listSql: TASK_MEMORY_THREAD_LIST_SQL,
      countSql: TASK_MEMORY_THREAD_LIST_COUNT_SQL,
      params: [employeeId, userId, threadId, limit, offset],
      countParams: [employeeId, userId, threadId],
    };
  }
  if (escaped) {
    return {
      listSql: TASK_MEMORY_SEARCH_SQL,
      countSql: TASK_MEMORY_SEARCH_COUNT_SQL,
      params: [employeeId, userId, escaped, limit, offset],
      countParams: [employeeId, userId, escaped],
    };
  }
  return {
    listSql: TASK_MEMORY_LIST_SQL,
    countSql: TASK_MEMORY_LIST_COUNT_SQL,
    params: [employeeId, userId, limit, offset],
    countParams: [employeeId, userId],
  };
}

/**
 * 私人记忆服务（Phase 1 切片 5，ADR-047 §2.4 / D-41）。
 *
 * ## 隔离纪律（本服务的唯一硬约束）
 *
 * 所有读/删 SQL 的 WHERE **必须同时**出现 `employee_id`、`owner_user_id` 与
 * `scope='private'`（见 `PRIVATE_MEMORY_PREDICATE`）。禁止「先按员工召回、
 * 再在内存里过滤」——那正是 Phase 2 风险条目点名的泄漏形态。`ownerUserId`
 * 从 controller 的 `@CurrentUser()` 透传进来，**任何 DTO 都不接受该字段**；
 * ADMIN 角色在本服务没有任何旁路。
 *
 * ## 为什么 private 记忆的写入也用裸 SQL
 *
 * scope / team_id / thread_id 写成**字面量**比走实体默认值更难被将来误改：
 * private 域不允许挂 team/thread，DB CHECK 再兜一层。
 */
@Injectable()
export class MemoryService {
  private readonly logger = new Logger(MemoryService.name);

  constructor(
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    // 审计旁路：standalone 单测/裁剪装配没有 AuditModule 时为 null；
    // 生产由 @Global() 的 AuditModule 提供。绝不能为了审计阻断记忆读写。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 写一条私人记忆；employee 不存在 → RELATED_RESOURCE_NOT_FOUND（422）。 */
  async rememberPrivate(
    input: {
      employeeId: string;
      ownerUserId: number;
      content: string;
      sensitivity?: MemorySensitivity;
      tags?: string;
    },
    actor?: { id?: number; username?: string } | null,
  ): Promise<PrivateMemoryRow> {
    const content =
      typeof input.content === "string" ? input.content.trim() : "";
    if (!content) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "content 不能为空",
      });
    }
    if (content.length > MEMORY_CONTENT_MAX_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `content 长度不能超过 ${MEMORY_CONTENT_MAX_LENGTH}`,
      });
    }
    if (!Number.isInteger(input.ownerUserId) || input.ownerUserId <= 0) {
      // ownerUserId 只能来自服务端解析出的 JWT 用户；缺失/非法必须 fail-closed，
      // 绝不能落一条无主 private 记忆（DB CHECK 也会拒绝，但这里给稳定 400）。
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "ownerUserId 必须来自当前登录用户",
      });
    }
    const sensitivity = input.sensitivity ?? "internal";
    if (!isMemorySensitivity(sensitivity)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "sensitivity 仅接受 public/internal/sensitive",
      });
    }
    const tags = normalizeTags(input.tags);

    // 写入前校验 employee 存在（repository/DataSource 均可；这里用 repo.manager.query）。
    const employees = (await this.repo.manager.query(
      `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [input.employeeId],
    )) as { id: string }[];
    if (employees.length === 0) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        employeeId: input.employeeId,
      });
    }

    const rows = (await this.repo.manager.query(MEMORY_INSERT_SQL, [
      input.employeeId,
      input.ownerUserId,
      content,
      sensitivity,
      tags,
    ])) as PrivateMemoryRow[];
    const row = rows[0];
    // 审计只记元数据：正文 content / 关键词 / ownerUserId 一律不进 detail。
    await this.writeMemoryAudit({
      action: "employee.memory.create",
      resource: "employee",
      resourceId: row.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: row.employeeId,
        memoryId: row.id,
        sensitivity: row.sensitivity,
        contentLength: content.length,
        tags,
      },
    });
    return row;
  }

  /** 当前用户在某员工下的私人记忆分页列表。 */
  async listPrivate(
    employeeId: string,
    ownerUserId: number,
    page = 1,
    pageSize = 20,
  ): Promise<PrivateMemoryPage> {
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const rows = (await this.repo.manager.query(MEMORY_LIST_SQL, [
      employeeId,
      ownerUserId,
      safePageSize,
      (safePage - 1) * safePageSize,
    ])) as PrivateMemoryRow[];
    const counts = (await this.repo.manager.query(MEMORY_LIST_COUNT_SQL, [
      employeeId,
      ownerUserId,
    ])) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /** 当前用户在某员工下的私人记忆关键词搜索（先过滤后召回，SQL 层过滤）。 */
  async searchPrivate(
    employeeId: string,
    ownerUserId: number,
    keyword: string,
    page = 1,
    pageSize = 20,
  ): Promise<PrivateMemoryPage> {
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const escaped = escapeLikePattern(keyword.trim());
    const rows = (await this.repo.manager.query(MEMORY_SEARCH_SQL, [
      employeeId,
      ownerUserId,
      escaped,
      safePageSize,
      (safePage - 1) * safePageSize,
    ])) as PrivateMemoryRow[];
    const counts = (await this.repo.manager.query(MEMORY_SEARCH_COUNT_SQL, [
      employeeId,
      ownerUserId,
      escaped,
    ])) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /**
   * 团队读面（R355 §2.1 A-2）：ADMIN 或有该员工 active 未过期 grant 的用户，
   * 只返回 `scope='team' AND employee_id=:id`，按 created_at DESC 分页。
   * private 行无论归属谁都不进入本读面（谓词在 SQL 层，非内存过滤）。
   */
  async listTeam(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
    page = 1,
    pageSize = 20,
  ): Promise<TeamMemoryPage> {
    if (!isAdmin) {
      const grants = (await this.repo.manager.query(ACTIVE_EMPLOYEE_GRANT_SQL, [
        employeeId,
        userId,
      ])) as unknown[];
      if (grants.length === 0) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
      }
    }
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const rows = (await this.repo.manager.query(TEAM_MEMORY_LIST_SQL, [
      employeeId,
      safePageSize,
      (safePage - 1) * safePageSize,
    ])) as TeamMemoryRow[];
    const counts = (await this.repo.manager.query(TEAM_MEMORY_COUNT_SQL, [
      employeeId,
    ])) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /* ───────────────────── role / task 两域（Phase 2）───────────────────── */

  /** 非 ADMIN 必须持有该员工 active 未过期 grant（与 team 读面同口径）。 */
  private async requireActiveGrant(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
  ): Promise<void> {
    if (isAdmin) return;
    const grants = (await this.repo.manager.query(ACTIVE_EMPLOYEE_GRANT_SQL, [
      employeeId,
      userId,
    ])) as unknown[];
    if (grants.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }
  }

  private async requireEmployee(employeeId: string): Promise<void> {
    const employees = (await this.repo.manager.query(
      `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [employeeId],
    )) as { id: string }[];
    if (employees.length === 0) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { employeeId });
    }
  }

  /** role 列表（授权在 SQL 之前校验，读 SQL 只认 employee + scope）。 */
  async listRole(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
    page = 1,
    pageSize = 20,
  ): Promise<RoleMemoryPage> {
    return this.queryRole(employeeId, userId, isAdmin, "", page, pageSize);
  }

  /** role 关键词搜索：q 转义后进 SQL WHERE，不先召回再内存过滤。 */
  async searchRole(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
    keyword: string,
    page = 1,
    pageSize = 20,
  ): Promise<RoleMemoryPage> {
    return this.queryRole(employeeId, userId, isAdmin, keyword, page, pageSize);
  }

  private async queryRole(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
    keyword: string,
    page: number,
    pageSize: number,
  ): Promise<RoleMemoryPage> {
    await this.requireActiveGrant(employeeId, userId, isAdmin);
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const terms = keyword.trim();
    const escaped = terms ? escapeLikePattern(terms) : "";
    const rows = (await this.repo.manager.query(
      escaped ? ROLE_MEMORY_SEARCH_SQL : ROLE_MEMORY_LIST_SQL,
      escaped
        ? [employeeId, escaped, safePageSize, (safePage - 1) * safePageSize]
        : [employeeId, safePageSize, (safePage - 1) * safePageSize],
    )) as RoleMemoryRow[];
    const counts = (await this.repo.manager.query(
      escaped ? ROLE_MEMORY_SEARCH_COUNT_SQL : ROLE_MEMORY_LIST_COUNT_SQL,
      escaped ? [employeeId, escaped] : [employeeId],
    )) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /** ADMIN 写岗位共享记忆；sensitive 在 service 再兜一层（DTO 已拦截）。 */
  async createRole(
    input: {
      employeeId: string;
      content: string;
      sensitivity?: MemorySensitivity;
    },
    actor?: { id?: number; username?: string } | null,
  ): Promise<RoleMemoryRow> {
    const content = normalizeRoleTaskContent(input.content);
    const sensitivity = input.sensitivity ?? "internal";
    if (
      !(ROLE_MEMORY_SENSITIVITIES as readonly string[]).includes(sensitivity)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "role 域 sensitivity 仅接受 public/internal",
      });
    }
    await this.requireEmployee(input.employeeId);
    const rows = (await this.repo.manager.query(ROLE_MEMORY_INSERT_SQL, [
      input.employeeId,
      content,
      sensitivity,
    ])) as RoleMemoryRow[];
    const row = rows[0];
    await this.writeMemoryAudit({
      action: "employee.memory.create",
      resource: "employee",
      resourceId: row.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: row.employeeId,
        memoryId: row.id,
        sensitivity: row.sensitivity,
        contentLength: content.length,
        scope: "role",
      },
    });
    return row;
  }

  /** task 列表：只返回本人线程且未过期的行；threadId 可选收窄。 */
  async listTasks(
    employeeId: string,
    userId: number,
    page = 1,
    pageSize = 20,
    threadId?: string,
  ): Promise<TaskMemoryPage> {
    return this.queryTasks(employeeId, userId, "", page, pageSize, threadId);
  }

  /** task 关键词搜索：q 转义后与归属/TTL 谓词一起进 SQL WHERE。 */
  async searchTasks(
    employeeId: string,
    userId: number,
    keyword: string,
    page = 1,
    pageSize = 20,
    threadId?: string,
  ): Promise<TaskMemoryPage> {
    return this.queryTasks(
      employeeId,
      userId,
      keyword,
      page,
      pageSize,
      threadId,
    );
  }

  private async queryTasks(
    employeeId: string,
    userId: number,
    keyword: string,
    page: number,
    pageSize: number,
    threadId?: string,
  ): Promise<TaskMemoryPage> {
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const terms = keyword.trim();
    const escaped = terms ? escapeLikePattern(terms) : "";
    const plan = buildTaskQuery(
      employeeId,
      userId,
      threadId,
      escaped,
      safePageSize,
      (safePage - 1) * safePageSize,
    );
    const rows = (await this.repo.manager.query(
      plan.listSql,
      plan.params,
    )) as TaskMemoryRow[];
    const counts = (await this.repo.manager.query(
      plan.countSql,
      plan.countParams,
    )) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /**
   * task 写：active grant + 线程归属双重校验后才 INSERT。
   * 线程不存在 / 跨员工 / 跨用户 / 系统主体一律 404，不泄露归属差异。
   */
  async createTask(
    input: {
      employeeId: string;
      userId: number;
      isAdmin: boolean;
      threadId: string;
      content: string;
      sensitivity?: MemorySensitivity;
      ttlSeconds?: number;
    },
    actor?: { id?: number; username?: string } | null,
  ): Promise<TaskMemoryRow> {
    const content = normalizeRoleTaskContent(input.content);
    const sensitivity = input.sensitivity ?? "internal";
    if (!isMemorySensitivity(sensitivity)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "sensitivity 仅接受 public/internal/sensitive",
      });
    }
    const ttlSeconds = input.ttlSeconds ?? TASK_MEMORY_TTL_DEFAULT_SECONDS;
    if (
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > TASK_MEMORY_TTL_MAX_SECONDS
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `ttlSeconds 必须是 1..${TASK_MEMORY_TTL_MAX_SECONDS} 的整数`,
      });
    }

    await this.requireActiveGrant(
      input.employeeId,
      input.userId,
      input.isAdmin,
    );
    const threads = (await this.repo.manager.query(TASK_THREAD_OWNERSHIP_SQL, [
      input.threadId,
      input.employeeId,
      input.userId,
    ])) as unknown[];
    if (threads.length === 0) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id: input.threadId });
    }

    const ttlAt = new Date(Date.now() + ttlSeconds * 1000);
    const rows = (await this.repo.manager.query(TASK_MEMORY_INSERT_SQL, [
      input.employeeId,
      input.threadId,
      content,
      sensitivity,
      ttlAt,
    ])) as TaskMemoryRow[];
    const row = rows[0];
    await this.writeMemoryAudit({
      action: "employee.memory.create",
      resource: "employee",
      resourceId: row.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: row.employeeId,
        memoryId: row.id,
        sensitivity: row.sensitivity,
        contentLength: content.length,
        scope: "task",
        threadId: input.threadId,
      },
    });
    return row;
  }

  /**
   * 删除仅属于当前用户的私人记忆。
   *
   * 0 行（不存在 / 别人的 / 非 private）统一 404 `MEMORY_NOT_FOUND`，不区分
   * 三种原因——否则「404 vs 403」会变成存在性预言机。成功删除后落一条
   * ownership 断言证据（`@WriteGuard(scope='ownership')` 的运行时强制点）。
   */
  async deletePrivate(
    id: string,
    ownerUserId: number,
    actor?: { id?: number; username?: string } | null,
  ): Promise<void> {
    // ⚠️ TypeORM/PG 对 DELETE 的 `query()` 返回 `[rows, rowCount]` 二元组
    // （PostgresQueryRunner 对 DELETE/UPDATE 的 structured result 特例），
    // 不是裸 rows——用 `rows.length === 0` 判断会把「0 行」误判为成功。
    const result = (await this.repo.manager.query(MEMORY_DELETE_SQL, [
      id,
      ownerUserId,
    ])) as [
      { id: string; employeeId: string; sensitivity: MemorySensitivity }[],
      number,
    ];
    const affected = Array.isArray(result[0]) ? result[1] : 0;
    if (!affected) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id });
    }
    recordOwnershipAssertion("memory", "write");
    const deleted = result[0][0];
    // DELETE ... RETURNING 只带 id/employeeId/sensitivity，正文永不回传。
    await this.writeMemoryAudit({
      action: "employee.memory.delete",
      resource: "employee",
      resourceId: deleted.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: deleted.employeeId,
        memoryId: deleted.id,
        sensitivity: deleted.sensitivity,
      },
    });
  }

  /**
   * 修改本人 private 记忆（R40-S3）。
   *
   * 条件 UPDATE 谓词固定 `id + owner_user_id + scope='private'`；0 行（不存在 / 别人的 /
   * 非 private）统一 404 `MEMORY_EPISODE_NOT_FOUND`，不区分三种原因。team / role 域
   * 不开放普通用户旁路 PATCH（团队记忆的变更仍走既有升格审批端点）。
   */
  async updatePrivate(
    id: string,
    ownerUserId: number,
    patch: {
      content?: string;
      sensitivity?: MemorySensitivity;
      tags?: string;
    },
    actor?: { id?: number; username?: string } | null,
  ): Promise<PrivateMemoryUpdateRow> {
    const content =
      patch.content !== undefined ? patch.content.trim() : undefined;
    if (content !== undefined && !content) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "content 不能为空",
      });
    }
    if (content !== undefined && content.length > MEMORY_CONTENT_MAX_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `content 长度不能超过 ${MEMORY_CONTENT_MAX_LENGTH}`,
      });
    }
    const tags = normalizeTags(patch.tags);
    if (
      patch.sensitivity !== undefined &&
      !isMemorySensitivity(patch.sensitivity)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "sensitivity 仅接受 public/internal/sensitive",
      });
    }

    const setParts: string[] = [];
    const params: unknown[] = [id, ownerUserId];
    let idx = 3;
    if (content !== undefined) {
      setParts.push(`"content" = $${idx++}`);
      params.push(content);
    }
    if (patch.sensitivity !== undefined) {
      setParts.push(`"sensitivity" = $${idx++}`);
      params.push(patch.sensitivity);
    }
    if (tags !== undefined) {
      setParts.push(`"tags" = $${idx++}`);
      params.push(tags);
    }
    if (setParts.length === 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "至少提供一个可更新字段",
      });
    }
    setParts.push(`"updated_at" = now()`);

    const sql = `UPDATE "memory" SET ${setParts.join(", ")}
       WHERE "id" = $1 AND "owner_user_id" = $2 AND "scope" = 'private'
       ${MEMORY_UPDATE_RETURNING}`;
    // PG 对 UPDATE/DELETE 返回 `[rows, rowCount]` 二元组（与 deletePrivate 同特例），
    // 这里兼容裸 rows 形态，避免把 tuple 当数组判空。
    const result = (await this.repo.manager.query(sql, params)) as
      PrivateMemoryUpdateRow[] | [PrivateMemoryUpdateRow[], number];
    const rows = Array.isArray(result[0]) ? result[0] : result;
    if (rows.length === 0) {
      throw new AppError(ErrorCode.MEMORY_EPISODE_NOT_FOUND, { id });
    }
    recordOwnershipAssertion("memory", "write");
    const row = rows[0] as PrivateMemoryUpdateRow;
    await this.writeMemoryAudit({
      action: "employee.memory.update",
      resource: "employee",
      resourceId: row.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: row.employeeId,
        memoryId: row.id,
        sensitivity: row.sensitivity,
        contentLength: row.content.length,
        tags: row.tags,
      },
    });
    return row;
  }

  /**
   * 记忆审计旁路：只记元数据，失败只 warn，绝不影响已成功的业务写/删。
   * `audit` 缺席（standalone 单测/裁剪装配）时静默跳过。
   */
  private async writeMemoryAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `memory audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
