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
  MEMORY_SENSITIVITIES,
} from "./dto/memory.dto";
import { Memory, MemorySensitivity } from "./entities/memory.entity";

/** 返回值/查询行：只含私人记忆允许暴露给调用方的列。 */
export interface PrivateMemoryRow {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: MemorySensitivity;
  createdAt: Date;
}

export interface PrivateMemoryPage {
  data: PrivateMemoryRow[];
  total: number;
  page: number;
  pageSize: number;
}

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
export const TEAM_MEMORY_PREDICATE = `"employee_id" = $1 AND "scope" = 'team'`;

export const TEAM_MEMORY_LIST_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt",
         "promoted_from" AS "promotedFrom"
    FROM "memory"
   WHERE ${TEAM_MEMORY_PREDICATE}
   ORDER BY "created_at" DESC, "id" DESC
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
const PRIVATE_MEMORY_PREDICATE = `"employee_id" = $1 AND "owner_user_id" = $2 AND "scope" = 'private'`;

/** 列表 SELECT（排序含 id 决胜，保证同 created_at 行稳定翻页）。 */
export const MEMORY_LIST_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "content",
         "sensitivity", "created_at" AS "createdAt"
    FROM "memory"
   WHERE ${PRIVATE_MEMORY_PREDICATE}
   ORDER BY "created_at" DESC, "id" DESC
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
   ORDER BY "created_at" DESC, "id" DESC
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
     "content", "sensitivity")
  VALUES ($1, 'private', $2, NULL, NULL, $3, $4)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "content",
            "sensitivity", "created_at" AS "createdAt"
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

/** LIKE 元字符转义（先 `\` 再 `%`/`_`，顺序不能反）。与 audit/project 同口径。 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}

function isMemorySensitivity(value: unknown): value is MemorySensitivity {
  return (
    typeof value === "string" &&
    (MEMORY_SENSITIVITIES as readonly string[]).includes(value)
  );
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
