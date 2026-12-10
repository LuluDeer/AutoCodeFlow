import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { clampPageSize } from "../../common/utils/pagination-bounds.util";
import { Employee } from "./entities/employee.entity";
import {
  parseUsageWindow,
  type UsageWindow,
} from "./employee-usage-window.util";
import {
  buildUsageExportCsvWithMeta,
  type UsageExportCsvBuildResult,
  type UsageExportRow,
} from "./employee-usage-export.csv";
import type {
  EmployeeUsageDecisionCountsDto,
  EmployeeUsageResponseDto,
  EmployeeUsageSessionItemDto,
} from "./dto/employee-usage.dto";

/** 使用情况列表默认条数 / 上限（契约 §2.5-5：默认 20、上限 50）。 */
const USAGE_DEFAULT_LIMIT = 20;
const USAGE_MAX_LIMIT = 50;
/** CSV 导出默认条数 / 上限（契约 §2.3-C2：默认与上限 10000）。 */
const EXPORT_DEFAULT_LIMIT = 10_000;
const EXPORT_MAX_LIMIT = 10_000;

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
 * 切片 E（§2.5）+ 切片 C（§2.3）：员工使用情况读面。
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
 * 6. 员工不存在 → 404 `EMPLOYEE_NOT_FOUND`；
 * 7. 切片 C：KPI / 决策分布 / 会话列表全部受时间窗 `[from, to]` 过滤；窗口非法
 *    （不可解析 / `from>to` / 跨度 >366 天）→ 400 `VALIDATION_FAILED`。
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
    opts: { limit?: unknown; from?: string; to?: string } = {},
  ): Promise<EmployeeUsageResponseDto> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const window = parseUsageWindow(opts.from, opts.to);

    // clampPageSize 内部上限 100；本端点收口到 50（§2.5-5）。
    const limit = Math.min(
      USAGE_MAX_LIMIT,
      clampPageSize(opts.limit, USAGE_DEFAULT_LIMIT),
    );

    const [agg, decisionRows, threads] = await Promise.all([
      this.loadAggregate(employeeId, window),
      this.loadDecisions(employeeId, window),
      this.loadThreads(employeeId, window, limit),
    ]);
    const sessions = await this.fillUsernames(threads);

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

    return {
      employeeId,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      sessionCount: Number(agg.sessionCount ?? 0),
      userCount: Number(agg.userCount ?? 0),
      lastActiveAt: agg.lastActiveAt ?? null,
      decisionCounts,
      limit,
      sessions,
    };
  }

  /**
   * 切片 C2：导出当前时间窗下的会话 CSV。
   *
   * 拉 `limit + 1` 行用于截断判定（与授权盘点导出同一口径）；超出上限只回前
   * `limit` 行并在 CSV 末尾追加有痕截断标记。审计由控制器 best-effort 写入。
   */
  async exportUsageCsv(
    employeeId: string,
    opts: { limit?: unknown; from?: string; to?: string } = {},
  ): Promise<UsageExportCsvBuildResult & { from: string; to: string }> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const window = parseUsageWindow(opts.from, opts.to);
    const limit = Math.min(
      EXPORT_MAX_LIMIT,
      Math.max(1, Math.trunc(Number(opts.limit)) || EXPORT_DEFAULT_LIMIT),
    );

    // 多拉一行判断是否截断；limit 内不做 session_id 以外的过滤（与列表同谓词）。
    const threads = await this.loadThreads(employeeId, window, limit + 1);
    const sessions = await this.fillUsernames(threads);
    const rows: UsageExportRow[] = sessions.map((row) => ({
      sessionId: row.sessionId,
      threadId: row.threadId,
      userId: row.userId,
      username: row.username,
      title: row.title,
      status: row.status,
      createdAt: row.createdAt,
      lastActiveAt: row.lastActiveAt,
    }));

    const built = buildUsageExportCsvWithMeta(rows, limit);
    return {
      ...built,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
    };
  }

  // ── 内部查询：三条 SQL 谓词共用同一时间窗参数 ──────────────────────────────

  private async loadAggregate(
    employeeId: string,
    window: UsageWindow,
  ): Promise<UsageAggRow> {
    const rows = (await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE t."session_id" IS NOT NULL)::int AS "sessionCount",
              count(DISTINCT t."user_id") FILTER (
                WHERE t."principal_kind" = 'user'
                  AND t."user_id" IS NOT NULL
                  AND t."session_id" IS NOT NULL
              )::int AS "userCount",
              max(t."last_active_at") FILTER (WHERE t."session_id" IS NOT NULL)
                AS "lastActiveAt"
         FROM "agent_thread" t
        WHERE t."employee_id" = $1
          AND t."last_active_at" >= $2
          AND t."last_active_at" <= $3`,
      [employeeId, window.from, window.to],
    )) as UsageAggRow[];
    return (
      rows[0] ?? {
        sessionCount: 0,
        userCount: 0,
        lastActiveAt: null as Date | null,
      }
    );
  }

  private async loadDecisions(
    employeeId: string,
    window: UsageWindow,
  ): Promise<UsageDecisionRow[]> {
    return (await this.dataSource.query(
      `SELECT t."decision" AS "decision", count(*)::int AS n
         FROM "audit_action" t
        WHERE t."employee_id" = $1
          AND t."created_at" >= $2
          AND t."created_at" <= $3
          AND t."decision" IN ('allow', 'ask', 'deny')
        GROUP BY t."decision"`,
      [employeeId, window.from, window.to],
    )) as UsageDecisionRow[];
  }

  private async loadThreads(
    employeeId: string,
    window: UsageWindow,
    limit: number,
  ): Promise<UsageThreadRow[]> {
    return (await this.dataSource.query(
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
          AND t."last_active_at" >= $2
          AND t."last_active_at" <= $3
        ORDER BY t."last_active_at" DESC NULLS LAST
        LIMIT $4`,
      [employeeId, window.from, window.to, limit],
    )) as UsageThreadRow[];
  }

  /** username 批量回填：一条 IN 查询，无 N+1；缺行回落 NULL。 */
  private async fillUsernames(
    threads: UsageThreadRow[],
  ): Promise<EmployeeUsageSessionItemDto[]> {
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

    return threads.map((row) => ({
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
  }
}
