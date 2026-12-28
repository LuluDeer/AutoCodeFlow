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
  toEmployeeTriggerDto,
} from "./dto/employee-trigger-visibility.dto";

/** 触发器读面 SQL：两条静态语句，不拼接任何调用方输入（无注入面）。 */
const TRIGGERS_SQL_ENABLED_ONLY = `SELECT t."id" AS "id",
              t."kind" AS "kind",
              t."cron_expression" AS "cronExpression",
              t."timezone" AS "timezone",
              t."enabled" AS "enabled",
              t."next_run_at" AS "nextRunAt",
              t."last_run_at" AS "lastRunAt",
              t."consecutiveFailures" AS "consecutiveFailures",
              t."lastFailureAt" AS "lastFailureAt",
              t."autoPausedReason" AS "autoPausedReason"
         FROM "employee_trigger" t
        WHERE t."employee_id" = $1
          AND t."enabled" = true
        ORDER BY t."next_run_at" ASC NULLS LAST, t."created_at" ASC`;

/**
 * R352 §2.1（lead 裁决 B）：`includeDisabled=true` 时返回该员工全部触发器。
 * 停用行必须保留可见（前端据此显示「已停用」并再启用）；`enabled DESC` 把当前
 * 生效行排在前面，同组内仍按最近落点/创建顺序。
 */
const TRIGGERS_SQL_INCLUDE_DISABLED = `SELECT t."id" AS "id",
              t."kind" AS "kind",
              t."cron_expression" AS "cronExpression",
              t."timezone" AS "timezone",
              t."enabled" AS "enabled",
              t."next_run_at" AS "nextRunAt",
              t."last_run_at" AS "lastRunAt",
              t."consecutiveFailures" AS "consecutiveFailures",
              t."lastFailureAt" AS "lastFailureAt",
              t."autoPausedReason" AS "autoPausedReason"
         FROM "employee_trigger" t
        WHERE t."employee_id" = $1
        ORDER BY t."enabled" DESC, t."next_run_at" ASC NULLS LAST, t."created_at" ASC`;

interface TriggerRow {
  id: string;
  kind: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  consecutiveFailures: number;
  lastFailureAt: Date | null;
  autoPausedReason: string | null;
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
 *  - `GET /api/employees/:id/triggers`：定时计划。默认按 `enabled=true` 过滤
 *    （R351 契约：发布新版本会把旧版本触发器置 `enabled=false` 且保留审计痕迹；
 *    §2.3 C1：发布 v2 后 GET 恰好返回 v2 的 2 条，旧 v1 行由 DB 直读断言）。
 *    R352 §2.1 起可选 `includeDisabled=true` 返回全部行（含停用行），供面板
 *    显示「已停用」并再启用；默认行为逐字节不变。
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

  /**
   * 定时计划列表。
   *
   * 默认（`includeDisabled` 缺省/false）保持 R351 契约：只返回 `enabled=true`，
   * 按 `nextRunAt ASC NULLS LAST, createdAt ASC`。R352 §2.1 起支持
   * `includeDisabled=true`：返回该员工全部触发器（含停用行，供面板显示「已停用」
   * 并再启用），按 `enabled DESC, nextRunAt ASC NULLS LAST, createdAt ASC`。
   */
  async listTriggers(
    employeeId: string,
    opts: { includeDisabled?: boolean } = {},
  ): Promise<EmployeeTriggerDto[]> {
    await this.requireEmployee(employeeId);

    const includeDisabled = opts.includeDisabled === true;
    const rows = (await this.dataSource.query(
      includeDisabled
        ? TRIGGERS_SQL_INCLUDE_DISABLED
        : TRIGGERS_SQL_ENABLED_ONLY,
      [employeeId],
    )) as TriggerRow[];

    return rows.map(toEmployeeTriggerDto);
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
