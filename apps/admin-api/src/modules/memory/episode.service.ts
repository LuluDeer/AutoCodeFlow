import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH } from "./dto/memory.dto";
import { Memory } from "./entities/memory.entity";
import {
  ACTIVE_EMPLOYEE_GRANT_SQL,
  escapeLikePattern,
  normalizeTags,
} from "./memory.service";

/** 工作项终态 → 记忆 outcome（与 MemoryOutcome 值域一致）。 */
const TERMINAL_OUTCOME: Record<string, "succeeded" | "failed" | "cancelled"> = {
  done: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
};

/** episode 正文截断长度（与 role/task 域同口径）。 */
const EPISODE_CONTENT_MAX_LENGTH = MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH;

/** 工作项终态事件载荷（与 domain-events 中同名事件对齐；全原始类型）。 */
export interface WorkItemTerminalEpisodePayload {
  workItemId: string;
  employeeId: string;
  state: string;
  occurredAt: string;
}

/** 经验条目返回行。 */
export interface ExperienceRow {
  id: string;
  employeeId: string;
  content: string;
  outcome: string | null;
  tags: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExperiencePage {
  data: ExperienceRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** episode 去重谓词：同一 work_item 只落一条情景记忆。 */
const EPISODE_DEDUP_SQL = `
  SELECT 1 FROM "memory"
   WHERE "kind" = 'episode' AND "source_type" = 'work_item' AND "source_id" = $1
   LIMIT 1
`;

const EPISODE_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "kind", "outcome", "source_type", "source_id", "tags")
  VALUES ($1, 'task', NULL, NULL, NULL, $2, 'internal', 'episode', $3, 'work_item', $4, NULL)
  RETURNING "id", "employee_id" AS "employeeId", "content", "outcome",
            "tags", "created_at" AS "createdAt", "updated_at" AS "updatedAt"
`;

const EXPERIENCE_PREDICATE = `"employee_id" = $1 AND "kind" = 'experience'`;

const EXPERIENCE_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "kind", "outcome", "source_type", "source_id", "tags")
  VALUES ($1, 'role', NULL, NULL, NULL, $2, 'internal', 'experience', $3, 'manual', NULL, $4)
  RETURNING "id", "employee_id" AS "employeeId", "content", "outcome", "tags",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
`;

/**
 * R40-S3 · 情景记忆 / 经验条目服务。
 *
 * - `recordWorkItemEpisode`：工作项进入终态后落一条 episode；幂等（同 source 只一条），
 *   fail-open——记忆沉淀失败只 warn，绝不回灌工作项状态流转主链。
 * - 经验条目：人工沉淀的可复用教训，`scope='role'`（员工级共享），读面授权同员工
 *   记忆可见范围（ADMIN 或 active grant）。
 */
@Injectable()
export class MemoryEpisodeService {
  private readonly logger = new Logger(MemoryEpisodeService.name);

  constructor(
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 记录一条工作项终态情景记忆。
   *
   * 全程 try/catch：DB 异常、工作项已被级联清理等都只记 warn，不向上抛——主链已经
   * 把工作项迁到终态，不能因为记忆写不进去而卡死业务。
   */
  async recordWorkItemEpisode(
    payload: WorkItemTerminalEpisodePayload,
  ): Promise<void> {
    try {
      const outcome = TERMINAL_OUTCOME[payload.state];
      if (!outcome) return; // 非终态不沉淀。

      const existing = (await this.repo.manager.query(EPISODE_DEDUP_SQL, [
        payload.workItemId,
      ])) as unknown[];
      if (existing.length > 0) return; // 幂等：已有 episode 跳过。

      const item = (await this.repo.manager.query(
        `SELECT wi."id", wi."employee_id" AS "employeeId", bo."name" AS "name"
           FROM "work_item" wi
           LEFT JOIN "business_object" bo ON bo."id" = wi."business_object_id"
          WHERE wi."id" = $1 LIMIT 1`,
        [payload.workItemId],
      )) as { id: string; employeeId: string; name: string | null }[];
      const row = item[0];
      if (!row) return; // 工作项已清理，不补记。

      const title = row.name?.trim() || payload.workItemId;
      const content = `【工作项】${title}（${payload.state}）`.slice(
        0,
        EPISODE_CONTENT_MAX_LENGTH,
      );

      const inserted = (await this.repo.manager.query(EPISODE_INSERT_SQL, [
        row.employeeId,
        content,
        outcome,
        payload.workItemId,
      ])) as ExperienceRow[];
      if (inserted[0]) {
        await this.writeAudit({
          action: "employee.memory.episode",
          resource: "employee",
          resourceId: row.employeeId,
          detail: {
            employeeId: row.employeeId,
            workItemId: payload.workItemId,
            memoryId: inserted[0].id,
            outcome,
          },
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `recordWorkItemEpisode failed (fail-open): workItemId=${payload.workItemId} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 经验条目分页列表：ADMIN 跳过 grant；其余必须持有该员工 active 未过期授权。 */
  async listExperiences(
    employeeId: string,
    userId: number,
    isAdmin: boolean,
    filters: { q?: string; outcome?: string; tags?: string },
    page = 1,
    pageSize = 20,
  ): Promise<ExperiencePage> {
    await this.requireGrant(employeeId, userId, isAdmin);
    const safePage = clampPage(page);
    const safePageSize = clampPageSize(pageSize);

    const terms = filters.q?.trim() ?? "";
    const escaped = terms ? escapeLikePattern(terms) : "";
    const outcome = filters.outcome || undefined;
    const tag = filters.tags?.trim() || "";
    const escapedTag = tag ? escapeLikePattern(tag) : "";

    const where: string[] = [EXPERIENCE_PREDICATE];
    const params: unknown[] = [employeeId];
    let idx = 2;
    if (escaped) {
      where.push(`"content" ILIKE '%' || $${idx++} || '%' ESCAPE '\\'`);
      params.push(escaped);
    }
    if (outcome) {
      where.push(`"outcome" = $${idx++}`);
      params.push(outcome);
    }
    if (escapedTag) {
      where.push(`"tags" ILIKE '%' || $${idx++} || '%' ESCAPE '\\'`);
      params.push(escapedTag);
    }

    const listSql = `
      SELECT "id", "employee_id" AS "employeeId", "content", "outcome", "tags",
             "created_at" AS "createdAt", "updated_at" AS "updatedAt"
        FROM "memory"
       WHERE ${where.join(" AND ")}
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT $${idx++} OFFSET $${idx++}
    `;
    params.push(safePageSize, (safePage - 1) * safePageSize);

    const countSql = `SELECT count(*)::int AS "total" FROM "memory" WHERE ${where.join(" AND ")}`;
    const rows = (await this.repo.manager.query(
      listSql,
      params,
    )) as ExperienceRow[];
    const counts = (await this.repo.manager.query(
      countSql,
      params.slice(0, params.length - 2),
    )) as { total: number }[];
    return {
      data: rows,
      total: counts[0]?.total ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  /**
   * 手动沉淀一条经验条目。
   * 写权限：ADMIN 或持有该员工 active 未过期 grant；否则 403
   * `MEMORY_EXPERIENCE_FORBIDDEN`。
   */
  async createExperience(
    input: {
      employeeId: string;
      content: string;
      tags?: string;
      outcome?: string;
    },
    actor?: { id?: number; username?: string; role?: string } | null,
  ): Promise<ExperienceRow> {
    const content = input.content.trim();
    if (!content) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "content 不能为空",
      });
    }
    if (content.length > MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `content 长度不能超过 ${MEMORY_ROLE_TASK_CONTENT_MAX_LENGTH}`,
      });
    }
    await this.requireEmployee(input.employeeId);
    await this.requireGrant(
      input.employeeId,
      actor?.id ?? 0,
      actor?.role === "admin",
    );

    const tags = normalizeTags(input.tags);
    const outcome = input.outcome || null;

    const rows = (await this.repo.manager.query(EXPERIENCE_INSERT_SQL, [
      input.employeeId,
      content,
      outcome,
      tags,
    ])) as ExperienceRow[];
    const row = rows[0];
    await this.writeAudit({
      action: "employee.memory.experience",
      resource: "employee",
      resourceId: row.employeeId,
      userId: actor?.id,
      username: actor?.username,
      detail: {
        employeeId: row.employeeId,
        memoryId: row.id,
        outcome,
        tags,
        contentLength: content.length,
      },
    });
    return row;
  }

  private async requireGrant(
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
      throw new AppError(ErrorCode.MEMORY_EXPERIENCE_FORBIDDEN, { employeeId });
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

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `episode audit write failed (fail-open): action=${payload.action} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
