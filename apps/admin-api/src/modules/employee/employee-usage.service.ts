import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { clampPageSize } from "../../common/utils/pagination-bounds.util";
import { Employee } from "./entities/employee.entity";
import type {
  EmployeeUsageDecisionCountsDto,
  EmployeeUsageResponseDto,
  EmployeeUsageSessionItemDto,
} from "./dto/employee-usage.dto";

/** 使用情况列表默认条数 / 上限（契约 §2.5-5：默认 20、上限 50）。 */
const USAGE_DEFAULT_LIMIT = 20;
const USAGE_MAX_LIMIT = 50;

type DecisionKey = "allow" | "ask" | "deny";

interface UsageAggRow {
  sessionCount: number;
  userCount: number;
  lastActiveAt: Date | null;
}

interface UsageDecisionRow {
  decision: string;
  n: number;
}

interface UsageThreadRow {
  threadId: string;
  sessionId: string | null;
  userId: number | null;
  title: string | null;
  status: string | null;
  createdAt: Date | null;
  lastActiveAt: Date | null;
}

/**
 * 切片 E（§2.5）：员工使用情况读面。
 *
 * 一条线程聚合 SQL + 一条审计分组 SQL + 一条列表 SQL + 一条用户名批量回填 SQL；
 * 逐条 `IN` / `ANY($1)` 回填，**禁止 N+1**。零新表、零迁移。
 *
 * 语义口径（逐条对齐契约）：
 * 1. `sessionCount` = `agent_thread` 中 `employee_id = :id AND session_id IS NOT NULL`
 *    的行数，user 与 system 主体都算；
 * 2. `userCount` = 同谓词下 `principal_kind='user'` 的 `user_id` 去重计数；
 * 3. `lastActiveAt` = 同谓词 `max(last_active_at)`，无则 NULL；
 * 4. `decisionCounts` = `audit_action` 按员工分组、decision ∈ allow/ask/deny 的计数，
 *    缺项补 0；
 * 5. 最近 `limit` 条线程 join `agent_sessions` 取 title/status/createdAt，
 *    `ORDER BY last_active_at DESC NULLS LAST`；username 由 `users` 批量回填，
 *    缺行回落 NULL，不隐藏；
 * 6. 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`。
 */
@Injectable()
export class EmployeeUsageService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    private readonly dataSource: DataSource,
  ) {}

  async getUsage(
    employeeId: string,
    opts: { limit?: unknown } = {},
  ): Promise<EmployeeUsageResponseDto> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    // clampPageSize 内部上限 100；本端点收口到 50（§2.5-5）。
    const limit = Math.min(
      USAGE_MAX_LIMIT,
      clampPageSize(opts.limit, USAGE_DEFAULT_LIMIT),
    );

    // ① 线程聚合：会话数（user+system）/ 去重使用人数 / 最近活跃时间。
    const aggRows = (await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE t."session_id" IS NOT NULL)::int AS "sessionCount",
              count(DISTINCT t."user_id") FILTER (
                WHERE t."principal_kind" = 'user'
                  AND t."user_id" IS NOT NULL
                  AND t."session_id" IS NOT NULL
              )::int AS "userCount",
              max(t."last_active_at") FILTER (WHERE t."session_id" IS NOT NULL)
                AS "lastActiveAt"
         FROM "agent_thread" t
        WHERE t."employee_id" = $1`,
      [employeeId],
    )) as UsageAggRow[];
    const agg = aggRows[0] ?? {
      sessionCount: 0,
      userCount: 0,
      lastActiveAt: null as Date | null,
    };

    // ② 决策分布：缺项补 0，不出现未定义的 key。
    const decisionRows = (await this.dataSource.query(
      `SELECT t."decision" AS "decision", count(*)::int AS n
         FROM "audit_action" t
        WHERE t."employee_id" = $1
          AND t."decision" IN ('allow', 'ask', 'deny')
        GROUP BY t."decision"`,
      [employeeId],
    )) as UsageDecisionRow[];
    const decisionCounts: EmployeeUsageDecisionCountsDto = {
      allow: 0,
      ask: 0,
      deny: 0,
    };
    for (const row of decisionRows) {
      if (row.decision in decisionCounts) {
        decisionCounts[row.decision as DecisionKey] = Number(row.n);
      }
    }

    // ③ 最近 N 条线程 join 会话；无会话行的线程 title/status/createdAt 回落 NULL。
    const threads = (await this.dataSource.query(
      `SELECT t."id" AS "threadId",
              t."session_id" AS "sessionId",
              t."user_id" AS "userId",
              s."title" AS "title",
              s."status" AS "status",
              s."createdAt" AS "createdAt",
              t."last_active_at" AS "lastActiveAt"
         FROM "agent_thread" t
         LEFT JOIN "agent_sessions" s ON s."id" = t."session_id"
        WHERE t."employee_id" = $1
          AND t."session_id" IS NOT NULL
        ORDER BY t."last_active_at" DESC NULLS LAST
        LIMIT $2`,
      [employeeId, limit],
    )) as UsageThreadRow[];

    // ④ username 批量回填：一条 IN 查询，无 N+1；缺行回落 NULL。
    const userIds = [
      ...new Set(
        threads.map((r) => r.userId).filter((v): v is number => v !== null),
      ),
    ];
    const usernameById = new Map<number, string>();
    if (userIds.length > 0) {
      const users = (await this.dataSource.query(
        `SELECT "id", "username" FROM "users" WHERE "id" = ANY($1::int[])`,
        [userIds],
      )) as { id: number; username: string }[];
      for (const u of users) {
        usernameById.set(Number(u.id), u.username);
      }
    }

    const sessions: EmployeeUsageSessionItemDto[] = threads.map((row) => ({
      sessionId: row.sessionId ?? "",
      threadId: row.threadId,
      userId: row.userId,
      username:
        row.userId !== null ? (usernameById.get(row.userId) ?? null) : null,
      title: row.title,
      status: row.status ?? "",
      createdAt: row.createdAt,
      lastActiveAt: row.lastActiveAt,
    }));

    return {
      employeeId,
      sessionCount: Number(agg.sessionCount ?? 0),
      userCount: Number(agg.userCount ?? 0),
      lastActiveAt: agg.lastActiveAt ?? null,
      decisionCounts,
      limit,
      sessions,
    };
  }
}
