import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { amountRuToNumber } from "./budget/budget.util";
import { EmployeeBudgetService } from "./budget/employee-budget.service";
import {
  SELF_USAGE_UNIT,
  type EmployeeSelfUsageResponseDto,
  type EmployeeSelfUsageRowDto,
} from "./dto/employee-self-usage.dto";
import { Employee } from "./entities/employee.entity";
import { EmployeeGrantService } from "./employee-grant.service";

/**
 * 员工层成本归因的 scope 值（迁移 1790000000371 的四值之一：`scope_id` 是该节点
 * 承接的员工 id）。只有节点结算那条腿带这一层归因；没有节点归属的写面照旧记在
 * run / work_item，因此这里读到 0 是合法状态，不是「读错了表」。
 */
const ASSIGNED_EMPLOYEE_SCOPE = "assigned_employee";

/** `amount_ru numeric(18,4)` 的固定小数位（与 budget.util 的 AMOUNT_UNIT_SCALE 同值）。 */
const AMOUNT_UNIT_SCALE = 10_000n;

/**
 * 今日 / 本月两次求和一条 SQL（同一张表只扫一次，`FILTER` 分桶）。
 *
 * 窗口边界由应用层按 **UTC 日历**算好再传参：成本读面的按天分桶就是
 * `("created_at" AT TIME ZONE 'UTC')::date`，用 [UTC 当日 00:00, now] 与之等价，
 * 而边界落在参数上能吃到 `created_at` 索引，不必在 SQL 里对列做表达式。
 */
const SELF_USAGE_SUM_SQL = `
  SELECT
    COALESCE(SUM("amount_ru") FILTER (WHERE "created_at" >= $2::timestamptz), 0)::text
      AS "todayRu",
    COALESCE(SUM("amount_ru"), 0)::text AS "monthRu"
    FROM "employee_cost_event"
   WHERE "scope" = '${ASSIGNED_EMPLOYEE_SCOPE}'
     AND "scope_id" = $1::uuid
     AND "created_at" >= $3::timestamptz
     AND "created_at" <= $4::timestamptz
`;

/**
 * 十进制字符串 → 1e-4 RU 的整数单位（bigint）。
 *
 * 与成本读面 `employee-cost-event.service.ts` 的 `numericTextToUnits()`
 * **同口径**：不设 1e12 上限（聚合值可能越过单行上限，按上限截成 0 会静默少报），
 * 超过 4 位小数按第 5 位四舍五入。那份是模块私有函数，这里重复这十几行好过把它
 * 改成公共导出（会改动成本读面的文件边界）；改任意一份都必须同步核对另一份。
 */
function numericTextToUnits(raw: unknown): bigint {
  const text = typeof raw === "string" ? raw.trim() : String(raw ?? "");
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return 0n;
  const fraction = match[3] ?? "";
  const padded = fraction.slice(0, 4).padEnd(4, "0");
  const roundUp = fraction.length > 4 && Number(fraction[4]) >= 5;
  const units =
    BigInt(match[2] || "0") * AMOUNT_UNIT_SCALE +
    BigInt(padded || "0") +
    (roundUp ? 1n : 0n);
  return match[1] === "-" ? -units : units;
}

/** bigint 单位 → JSON number（复用预算侧的展示口径 `amountRuToNumber`）。 */
function sumTextToNumber(raw: unknown): number {
  return amountRuToNumber(numericTextToUnits(raw));
}

/**
 * 「我的用量」读面服务：`GET /api/employees/:id/usage/self`。
 *
 * 三个数字 = 今日已用 / 本月已用 / 剩余额度，全部只读、零写路径、零新表：
 *   · 今日 / 本月：`employee_cost_event` 上 `scope='assigned_employee'` 的
 *     `SUM(amount_ru)`，窗口见 {@link SELF_USAGE_SUM_SQL}；
 *   · 剩余额度：`budget_allocation` 员工层生效分配的 `availableRu`——
 *     **直接取** `EmployeeBudgetService.list()` 算好的值，不在本文件重写
 *     `amount - reserved - settled - children_amount` 那套公式（预算分配算法
 *     只该有一份实现，本切片也不改它）。
 *
 * 可见性判据复用员工工位的唯一谓词 `EmployeeGrantService.findActiveForUser()`
 * （employee_id + user_id + principal_kind='user' + status='active' 且未过期），
 * 不另造第二套；ADMIN 不受该谓词约束，可读任意员工。
 */
@Injectable()
export class EmployeeSelfUsageService {
  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly grants: EmployeeGrantService,
    private readonly budget: EmployeeBudgetService,
    private readonly dataSource: DataSource,
  ) {}

  async getSelfUsage(
    employeeId: string,
    user: AuthUser,
  ): Promise<EmployeeSelfUsageResponseDto> {
    const employee = await this.employees.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    // 403 同码不区分「无授权 / 已撤销 / 已过期」——与工位读面一致，不泄露差异。
    if (user.role !== UserRole.ADMIN) {
      const grant = await this.grants.findActiveForUser(employeeId, user.id);
      if (!grant) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
      }
    }

    const now = new Date();
    const todayFrom = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const monthFrom = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );

    const sumRows = (await this.dataSource.query(SELF_USAGE_SUM_SQL, [
      employeeId,
      todayFrom,
      monthFrom,
      now,
    ])) as { todayRu?: string; monthRu?: string }[] | undefined;
    const sum = sumRows?.[0];

    const allocation = await this.budget.list({
      scope: "employee",
      scopeId: employeeId,
      active: true,
      pageSize: 1,
    });

    const rows: EmployeeSelfUsageRowDto[] = [
      { key: "usedToday", amountRu: sumTextToNumber(sum?.todayRu) },
      { key: "usedThisMonth", amountRu: sumTextToNumber(sum?.monthRu) },
      {
        key: "remainingQuota",
        amountRu: allocation.data[0]?.availableRu ?? null,
      },
    ];

    return {
      employeeId,
      unit: SELF_USAGE_UNIT,
      rows,
      todayFrom: todayFrom.toISOString(),
      monthFrom: monthFrom.toISOString(),
      asOf: now.toISOString(),
    };
  }
}
