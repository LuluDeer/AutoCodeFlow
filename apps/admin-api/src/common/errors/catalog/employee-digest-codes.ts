import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-W2 · 员工周期汇总（日报 / 周报）与订阅域错误码分片。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费）；`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致。
 */
export const EMPLOYEE_DIGEST_CODES = {
  /** 按 id 寻址不到汇总（或不在当前可见范围，二者同形，避免存在性枚举）。 */
  EMPLOYEE_DIGEST_NOT_FOUND: {
    status: 404,
    zh: "员工周期汇总 {{digestId}} 不存在",
    en: "Employee digest {{digestId}} not found",
  },
  /** 无权查看 / 生成该员工的周期汇总（无有效 grant 且非 ADMIN）。 */
  EMPLOYEE_DIGEST_FORBIDDEN: {
    status: 403,
    zh: "无权操作该员工的周期汇总",
    en: "Not permitted to operate on this employee's digest",
  },
  /** 周期类型 / 期次标签非法（如 periodType 非 daily|weekly、label 格式不匹配）。 */
  EMPLOYEE_DIGEST_INVALID_PERIOD: {
    status: 400,
    zh: "周期类型或期次标签（{{periodType}} / {{periodLabel}}）不合法",
    en: "Invalid period type or label ({{periodType}} / {{periodLabel}})",
  },
  /** 生成汇总缺少员工 ID。 */
  EMPLOYEE_DIGEST_EMPLOYEE_REQUIRED: {
    status: 400,
    zh: "生成周期汇总必须指定员工",
    en: "Employee is required to generate a digest",
  },
  /** 按 id 寻址不到订阅计划（或不属于当前用户，二者同形）。 */
  EMPLOYEE_SUBSCRIPTION_NOT_FOUND: {
    status: 404,
    zh: "汇总订阅计划 {{subscriptionId}} 不存在",
    en: "Digest subscription {{subscriptionId}} not found",
  },
  /** 无权管理该订阅计划（非创建者且非 ADMIN）。 */
  EMPLOYEE_SUBSCRIPTION_FORBIDDEN: {
    status: 403,
    zh: "无权管理该汇总订阅计划",
    en: "Not permitted to manage this digest subscription",
  },
} as const satisfies Record<string, ErrorCodeDef>;
