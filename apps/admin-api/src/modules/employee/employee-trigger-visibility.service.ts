import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { Employee } from "./entities/employee.entity";
import {
  EmployeeRunListResponseDto,
  EmployeeTriggerDto,
} from "./dto/employee-trigger-visibility.dto";

interface TriggerRow {
  id: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
}

interface RunRow {
  sessionId: string;
  threadId: string;
  status: string;
  title: string | null;
  triggerSource: string;
  createdAt: Date;
  lastActiveAt: Date | null;
}

/**
 * R351 切片 A：员工定时运行可见性读面。
 *
 * 两个 ADMIN-only 只读端点共用本服务：
 *  - `GET /api/employees/:id/triggers`：当前生效（`enabled=true`）的定时计划。
 *    发布新版本会把旧版本触发器置 `enabled=false` 且保留审计痕迹；面板只展示
 *    当前计划，故按 `enabled=true` 过滤（契约 §2.3 C1：发布 v2 后 GET 恰好返回
 *    v2 的 2 条，旧 v1 行由 DB 直读断言）。
 *  - `GET /api/employees/:id/runs`：只查 `agent_thread.employee_id=:id` 且
 *    `agent_sessions.kind='employee_run'` 的会话，不串其它员工、不串
 *    `employee_chat`；count + list 两条 SQL，无 N+1。
 *
 * 全部走 raw SQL：列名（`employee_trigger` snake_case / `agent_sessions.createdAt`
 * camelCase）在 SQL 层一次说清，避免 TypeORM 属性路径与物理列名漂移。
 */
@Injectable()
export class EmployeeTriggerVisibilityService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    private readonly dataSource: DataSource,
  ) {}

  /** 当前生效的定时计划，按 nextRunAt ASC NULLS LAST, createdAt ASC。 */
  async listTriggers(employeeId: string): Promise<EmployeeTriggerDto[]> {
    await this.requireEmployee(employeeId);

    const rows = (await this.dataSource.query(
      `SELECT t."id" AS "id",
              t."kind" AS "kind",
              t."cron_expression" AS "cronExpression",
              t."timezone" AS "timezone",
              t."enabled" AS "enabled",
              t."next_run_at" AS "nextRunAt",
              t."last_run_at" AS "lastRunAt"
         FROM "employee_trigger" t
        WHERE t."employee_id" = $1
          AND t."enabled" = true
        ORDER BY t."next_run_at" ASC NULLS LAST, t."created_at" ASC`,
      [employeeId],
    )) as TriggerRow[];

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      cronExpression: row.cronExpression,
      timezone: row.timezone,
      enabled: row.enabled !== false,
      nextRunAt: row.nextRunAt ?? null,
      lastRunAt: row.lastRunAt ?? null,
    }));
  }

  /** 员工最近运行（`employee_run`）分页，按 session createdAt DESC。 */
  async listRuns(
    employeeId: string,
    opts: { page?: unknown; pageSize?: unknown } = {},
  ): Promise<EmployeeRunListResponseDto> {
    await this.requireEmployee(employeeId);

    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize);
    const offset = (page - 1) * pageSize;

    const [countRows, rows] = await Promise.all([
      this.dataSource.query(
        `SELECT count(*)::int AS "total"
           FROM "agent_thread" t
           JOIN "agent_sessions" s ON s."id" = t."session_id"
          WHERE t."employee_id" = $1
            AND s."kind" = 'employee_run'`,
        [employeeId],
      ) as Promise<Array<{ total: number | string }>>,
      this.dataSource.query(
        `SELECT s."id" AS "sessionId",
                t."id" AS "threadId",
                s."status" AS "status",
                s."title" AS "title",
                s."triggerSource" AS "triggerSource",
                s."createdAt" AS "createdAt",
                t."last_active_at" AS "lastActiveAt"
           FROM "agent_thread" t
           JOIN "agent_sessions" s ON s."id" = t."session_id"
          WHERE t."employee_id" = $1
            AND s."kind" = 'employee_run'
          ORDER BY s."createdAt" DESC, s."id" DESC
          LIMIT $2 OFFSET $3`,
        [employeeId, pageSize, offset],
      ) as Promise<RunRow[]>,
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    return {
      data: rows.map((row) => ({
        sessionId: row.sessionId,
        threadId: row.threadId,
        status: row.status,
        title: row.title ?? null,
        triggerSource: row.triggerSource,
        createdAt: row.createdAt,
        lastActiveAt: row.lastActiveAt ?? null,
      })),
      total,
      page,
      pageSize,
    };
  }

  /** 员工不存在统一 404 `EMPLOYEE_NOT_FOUND`；存在性检查先于一切读 SQL。 */
  private async requireEmployee(employeeId: string): Promise<void> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
  }
}
