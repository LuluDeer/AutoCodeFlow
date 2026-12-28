import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 10 (R47) 分片：个人自动化 cron 调度计划
 * （`modules/personal-automations/personal-automation-schedule.*`）错误码。
 *
 * 归属：`modules/personal-automations/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const PERSONAL_AUTOMATION_SCHEDULE_CODES = {
  /** 调度计划不存在，或不属于当前用户（与不存在同形，不泄露存在性）。 */
  PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "个人自动化调度计划不存在或无权访问",
    en: "Personal automation schedule does not exist or is not accessible",
  },
  /** 主体无权操作该调度计划（本人隔离端点当前按 404 同形处理，预留 403）。 */
  PERSONAL_AUTOMATION_SCHEDULE_FORBIDDEN: {
    status: 403,
    zh: "无权操作该个人自动化调度计划",
    en: "You do not have permission to operate this personal automation schedule",
  },
  /** cron 不是合法的 5 字段表达式（字段数 / 取值范围 / 步进 / 不可能日期）。 */
  PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON: {
    status: 400,
    zh: "个人自动化 cron 表达式不合法，需为 5 字段标准 cron",
    en: "Invalid personal automation cron expression; expected a 5-field cron",
  },
  /** 调度计划或关联规则状态在并发写中已变更（如手动运行命中已停用计划）。 */
  PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE: {
    status: 409,
    zh: "个人自动化调度计划状态已变更，请刷新后重试",
    en: "The personal automation schedule state changed; refresh and try again",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（拼错即编译期报错）。 */
export type PersonalAutomationScheduleErrorCode =
  keyof typeof PERSONAL_AUTOMATION_SCHEDULE_CODES;
