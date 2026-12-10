import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
import { randomUUID } from "node:crypto";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { MemorySensitivity } from "./entities/memory.entity";
import {
  MemoryPromotionStatus,
  MemoryPromotionRequest,
} from "./entities/memory-promotion-request.entity";
import { DEFAULT_PROJECT_ID } from "../project/project.entity";
import {
  MEMORY_PROMOTION_REASON_MAX_LENGTH,
  MEMORY_PROMOTION_STATUSES,
} from "./dto/memory-promotion.dto";

/** 申请行（SELECT 列与 DTO 一一对应，别名即响应字段名）。 */
export const PROMOTION_SELECT_COLUMNS = `
  "id", "memory_id" AS "memoryId", "employee_id" AS "employeeId",
  "requester_user_id" AS "requesterUserId", "team_id" AS "teamId",
  "status", "reason", "decision_note" AS "decisionNote",
  "decided_at" AS "decidedAt", "decided_by" AS "decidedBy",
  "promoted_memory_id" AS "promotedMemoryId",
  "created_at" AS "createdAt", "updated_at" AS "updatedAt"
`;

export const PROMOTION_SELECT_SQL = `
  SELECT ${PROMOTION_SELECT_COLUMNS} FROM "memory_promotion_request"
`;

/** 源私人记忆：id + 员工 + 归属用户 + private 四谓词，缺一即 404（不泄露存在性）。 */
export const PROMOTION_SOURCE_SQL = `
  SELECT "id", "employee_id" AS "employeeId",
         "owner_user_id" AS "ownerUserId", "scope", "content", "sensitivity"
    FROM "memory"
   WHERE "id" = $1 AND "employee_id" = $2
     AND "owner_user_id" = $3 AND "scope" = 'private'
   LIMIT 1
`;

/** 审批通过写入的团队行：scope/owner 为 SQL 字面量，调用方无法传参改写。 */
export const PROMOTION_TEAM_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "promoted_from")
  VALUES ($1, 'team', NULL, $2, NULL, $3, $4, $5)
  RETURNING "id"
`;

export type PromotionRow = Omit<
  MemoryPromotionRequest,
  "decidedAt" | "createdAt" | "updatedAt"
> & {
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PromotionListRow = PromotionRow & {
  requesterUsername: string | null;
  memoryContent: string;
  memorySensitivity: MemorySensitivity;
};

export interface PromotionPage<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** TypeORM/PG 对 INSERT/UPDATE/DELETE 可能返回 `[rows, rowCount]` 二元组。 */
function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { driverError?: { code?: unknown } } | null)?.driverError
    ?.code;
  return code === "23505";
}

/**
 * 团队记忆升格服务（R355 §2.1 A-2）。
 *
 * 所有 SQL 走 DataSource（不注入新实体 repository）：既让真栈用到迁移后的表，
 * 又不破坏既有三套 standalone memory e2e（它们只注册 `Memory` 实体）。
 * 审批在事务内 `SELECT ... FOR UPDATE` 锁申请行，重复审批由锁 + 条件 UPDATE
 * 双重收口；审计 best-effort，失败只 warn，绝不让已成功的业务写回滚。
 */
@Injectable()
export class MemoryPromotionService {
  private readonly logger = new Logger(MemoryPromotionService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly audit: AuditService | null = null,
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
  ) {}

  /**
   * 用户本人在自己的 private 记忆上申请升格。
   * 404 统一收口（不存在 / 别人的 / 非 private），sensitive 与重复 pending 分别 409。
   */
  async requestPromotion(
    employeeId: string,
    memoryId: string,
    user: AuthUser,
    reason?: string,
  ): Promise<PromotionRow> {
    this.assertReason(reason);

    const employees = (await this.dataSource.query(
      `SELECT "id", "project_id" AS "projectId" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [employeeId],
    )) as { id: string; projectId: string | null }[];
    if (employees.length === 0) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id: memoryId });
    }

    const sources = (await this.dataSource.query(PROMOTION_SOURCE_SQL, [
      memoryId,
      employeeId,
      user.id,
    ])) as Array<{
      id: string;
      employeeId: string;
      ownerUserId: number;
      scope: string;
      content: string;
      sensitivity: MemorySensitivity;
    }>;
    const source = sources[0];
    if (!source) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id: memoryId });
    }
    if (source.sensitivity === "sensitive") {
      throw new AppError(ErrorCode.MEMORY_TEAM_SENSITIVE_FORBIDDEN, {
        memoryId,
      });
    }

    const pending = (await this.dataSource.query(
      `SELECT "id" FROM "memory_promotion_request"
        WHERE "memory_id" = $1 AND "status" = 'pending' LIMIT 1`,
      [memoryId],
    )) as { id: string }[];
    if (pending.length > 0) {
      throw new AppError(ErrorCode.MEMORY_PROMOTION_PENDING, { memoryId });
    }

    const teamId = employees[0].projectId ?? DEFAULT_PROJECT_ID;
    const id = randomUUID();
    try {
      await this.dataSource.query(
        `INSERT INTO "memory_promotion_request"
          ("id", "memory_id", "employee_id", "requester_user_id", "team_id",
           "status", "reason", "decision_note", "decided_at", "decided_by",
           "promoted_memory_id")
         VALUES ($1, $2, $3, $4, $5, 'pending', $6, NULL, NULL, NULL, NULL)`,
        [id, memoryId, employeeId, user.id, teamId, reason ?? null],
      );
    } catch (err: unknown) {
      // 并发同键：部分唯一索引兜底，对外仍是稳定 409。
      if (isUniqueViolation(err)) {
        throw new AppError(ErrorCode.MEMORY_PROMOTION_PENDING, { memoryId });
      }
      throw err;
    }

    await this.writeAudit({
      action: "employee.memory.promote_request",
      resource: "employee",
      resourceId: employeeId,
      userId: user.id,
      username: user.username,
      detail: {
        memoryId,
        employeeId,
        requesterUserId: user.id,
        teamId,
        reason: reason ?? null,
      },
    });

    return this.requireRow(id);
  }

  /** ADMIN 升格队列：可选 status 过滤，按 created_at DESC + id DESC 稳定翻页。 */
  async listPromotions(
    employeeId: string,
    status: MemoryPromotionStatus | undefined,
    page = 1,
    pageSize = 20,
  ): Promise<PromotionPage<PromotionListRow>> {
    if (
      status !== undefined &&
      !(MEMORY_PROMOTION_STATUSES as readonly string[]).includes(status)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "status 仅接受 pending/approved/rejected",
      });
    }
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);
    const where = status
      ? `r."employee_id" = $1 AND r."status" = $2`
      : `r."employee_id" = $1`;
    const params = status ? [employeeId, status] : [employeeId];

    const rows = (await this.dataSource.query(
      `SELECT r."id", r."memory_id" AS "memoryId",
              r."employee_id" AS "employeeId",
              r."requester_user_id" AS "requesterUserId",
              r."team_id" AS "teamId", r."status", r."reason",
              r."decision_note" AS "decisionNote",
              r."decided_at" AS "decidedAt", r."decided_by" AS "decidedBy",
              r."promoted_memory_id" AS "promotedMemoryId",
              r."created_at" AS "createdAt", r."updated_at" AS "updatedAt",
              u."username" AS "requesterUsername",
              m."content" AS "memoryContent",
              m."sensitivity" AS "memorySensitivity"
         FROM "memory_promotion_request" r
         JOIN "memory" m ON m."id" = r."memory_id"
         LEFT JOIN "users" u ON u."id" = r."requester_user_id"
        WHERE ${where}
        ORDER BY r."created_at" DESC, r."id" DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, safePageSize, (safePage - 1) * safePageSize],
    )) as PromotionListRow[];
    const counts = (await this.dataSource.query(
      `SELECT count(*)::int AS "total"
         FROM "memory_promotion_request" r
        WHERE ${where}`,
      params,
    )) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /** ADMIN 批准：锁申请行 → 校验源仍可升格 → 同事务插团队行并回填申请。 */
  async approve(
    employeeId: string,
    requestId: string,
    actor: AuthUser,
    decisionNote?: string,
  ): Promise<{
    requestId: string;
    status: "approved";
    promotedMemoryId: string;
  }> {
    this.assertReason(decisionNote);
    const decidedBy = actor.username || String(actor.id);

    const result = await this.dataSource.transaction(async (manager) => {
      const req = await this.lockPending(manager, requestId, employeeId);
      const sources = (await manager.query(
        `SELECT "id", "content", "sensitivity"
           FROM "memory"
          WHERE "id" = $1 AND "employee_id" = $2 AND "scope" = 'private'
          LIMIT 1`,
        [req.memoryId, employeeId],
      )) as Array<{
        id: string;
        content: string;
        sensitivity: MemorySensitivity;
      }>;
      const source = sources[0];
      if (!source || source.sensitivity === "sensitive") {
        throw new AppError(ErrorCode.MEMORY_PROMOTION_SOURCE_INVALID, {
          memoryId: req.memoryId,
        });
      }

      const inserted = returningRows<{ id: string }>(
        await manager.query(PROMOTION_TEAM_INSERT_SQL, [
          employeeId,
          req.teamId,
          source.content,
          source.sensitivity,
          source.id,
        ]),
      );
      const promotedMemoryId = inserted[0]?.id;
      if (!promotedMemoryId) {
        throw new AppError(ErrorCode.MEMORY_PROMOTION_SOURCE_INVALID, {
          memoryId: req.memoryId,
        });
      }

      const updated = returningRows<{ id: string }>(
        await manager.query(
          `UPDATE "memory_promotion_request"
              SET "status" = 'approved', "decided_at" = now(),
                  "decided_by" = $1, "decision_note" = $2,
                  "promoted_memory_id" = $3, "updated_at" = now()
            WHERE "id" = $4 AND "status" = 'pending'
            RETURNING "id"`,
          [decidedBy, decisionNote ?? null, promotedMemoryId, requestId],
        ),
      );
      if (updated.length === 0) {
        throw new AppError(ErrorCode.MEMORY_PROMOTION_NOT_PENDING, {
          requestId,
        });
      }
      return {
        requestId,
        employeeId,
        memoryId: req.memoryId,
        requesterUserId: req.requesterUserId,
        teamId: req.teamId,
        promotedMemoryId,
      };
    });

    await this.writeAudit({
      action: "employee.memory.promote",
      resource: "employee",
      resourceId: employeeId,
      userId: actor.id,
      username: actor.username,
      detail: {
        memoryId: result.memoryId,
        promotedMemoryId: result.promotedMemoryId,
        employeeId,
        teamId: result.teamId,
        note: decisionNote ?? null,
      },
    });
    await this.writeNotification({
      userId: result.requesterUserId,
      kind: "employee.memory.promotion.approved",
      payload: {
        requestId,
        employeeId,
        memoryId: result.memoryId,
        promotedMemoryId: result.promotedMemoryId,
        ...(decisionNote ? { note: decisionNote } : {}),
        decidedBy,
      },
    });
    return {
      requestId,
      status: "approved",
      promotedMemoryId: result.promotedMemoryId,
    };
  }

  /** ADMIN 拒绝：锁申请行，只写决定列，绝不生成团队记忆。 */
  async reject(
    employeeId: string,
    requestId: string,
    actor: AuthUser,
    decisionNote?: string,
  ): Promise<{ requestId: string; status: "rejected" }> {
    this.assertReason(decisionNote);
    const decidedBy = actor.username || String(actor.id);

    const result = await this.dataSource.transaction(async (manager) => {
      const req = await this.lockPending(manager, requestId, employeeId);
      const updated = returningRows<{ id: string }>(
        await manager.query(
          `UPDATE "memory_promotion_request"
              SET "status" = 'rejected', "decided_at" = now(),
                  "decided_by" = $1, "decision_note" = $2,
                  "promoted_memory_id" = NULL, "updated_at" = now()
            WHERE "id" = $3 AND "status" = 'pending'
            RETURNING "id"`,
          [decidedBy, decisionNote ?? null, requestId],
        ),
      );
      if (updated.length === 0) {
        throw new AppError(ErrorCode.MEMORY_PROMOTION_NOT_PENDING, {
          requestId,
        });
      }
      return {
        employeeId,
        memoryId: req.memoryId,
        requesterUserId: req.requesterUserId,
        teamId: req.teamId,
      };
    });

    await this.writeAudit({
      action: "employee.memory.promote_reject",
      resource: "employee",
      resourceId: employeeId,
      userId: actor.id,
      username: actor.username,
      detail: {
        requestId,
        memoryId: result.memoryId,
        employeeId,
        teamId: result.teamId,
        note: decisionNote ?? null,
      },
    });
    await this.writeNotification({
      userId: result.requesterUserId,
      kind: "employee.memory.promotion.rejected",
      payload: {
        requestId,
        employeeId,
        memoryId: result.memoryId,
        ...(decisionNote ? { note: decisionNote } : {}),
        decidedBy,
      },
    });
    return { requestId, status: "rejected" };
  }

  /** 事务内锁申请行；不存在与已被决定分别对应 404 / 409。 */
  private async lockPending(
    manager: EntityManager,
    requestId: string,
    employeeId: string,
  ): Promise<PromotionRow> {
    const rows = (await manager.query(
      `${PROMOTION_SELECT_SQL}
        WHERE "id" = $1 AND "employee_id" = $2
        FOR UPDATE OF "memory_promotion_request"`,
      [requestId, employeeId],
    )) as PromotionRow[];
    const req = rows[0];
    if (!req) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id: requestId });
    }
    if (req.status !== "pending") {
      throw new AppError(ErrorCode.MEMORY_PROMOTION_NOT_PENDING, {
        requestId,
        status: req.status,
      });
    }
    return req;
  }

  private async requireRow(id: string): Promise<PromotionRow> {
    const rows = (await this.dataSource.query(
      `${PROMOTION_SELECT_SQL} WHERE "id" = $1 LIMIT 1`,
      [id],
    )) as PromotionRow[];
    const row = rows[0];
    if (!row) {
      throw new AppError(ErrorCode.MEMORY_NOT_FOUND, { id });
    }
    return row;
  }

  private assertReason(reason: string | undefined): void {
    if (
      reason !== undefined &&
      (typeof reason !== "string" ||
        reason.length > MEMORY_PROMOTION_REASON_MAX_LENGTH)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `reason/decisionNote 长度不能超过 ${MEMORY_PROMOTION_REASON_MAX_LENGTH}`,
      });
    }
  }

  /** 审计旁路：失败只 warn，绝不影响已成功的业务写。 */
  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `memory promotion audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  /**
   * 审批结果通知旁路（R360）：事务提交 + 审计之后的 best-effort 送达副本。
   *
   * 通知失败只 warn，**绝不回滚已成功的审批/团队记忆行/审计**（通知不是
   * 审批事实源）。`UserNotificationService` 为 @Optional 注入（由全局模块
   * 提供）——未装配通知模块的 standalone 路径保持零破坏。
   */
  private async writeNotification(payload: {
    userId: number;
    kind: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.create({
        userId: payload.userId,
        kind: payload.kind,
        payload: payload.payload,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `memory promotion notification write failed (fail-open): kind=${payload.kind} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
