import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-work-schedule）：数字员工工作时段窗错误码分片。
 *
 * 归属：`modules/employee/work-schedule/`。新增码只改本分片；
 * 合并点 `common/errors/error-codes.ts` 的 `ERROR_CATALOG` 由 lead 统一接线
 * （本切片不改 error-codes.ts），合并前由 `work-schedule.errors.ts` 做幂等自注册。
 */
export const WORK_SCHEDULE_CODES = {
  /** 请求不合法：小时越界 / 时区非法 / workDays 非法等。 */
  WORK_SCHEDULE_INVALID: {
    status: 400,
    zh: "工作时段配置不合法：{{reason}}",
    en: "Invalid work schedule configuration: {{reason}}",
  },
  /** 员工不存在（工作时段必须挂在已存在的员工上）。 */
  WORK_SCHEDULE_EMPLOYEE_NOT_FOUND: {
    status: 404,
    zh: "员工 {{employeeId}} 不存在",
    en: "Employee {{employeeId}} not found",
  },
  /** 写入后读不到回读行：数据库异常或并发被删。 */
  WORK_SCHEDULE_WRITE_FAILED: {
    status: 500,
    zh: "工作时段保存失败，请稍后重试",
    en: "Failed to save the work schedule; please try again later",
  },
} as const satisfies Record<string, ErrorCodeDef>;
