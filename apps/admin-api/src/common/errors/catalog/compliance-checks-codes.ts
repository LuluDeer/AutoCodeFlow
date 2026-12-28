import type { ErrorCodeDef } from "../error-code-def";

/**
 * W7-9 合规巡检（`compliance-checks`）域错误码分片。
 *
 * 归属：`modules/compliance-checks/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const COMPLIANCE_CHECK_CODES = {
  /** 巡检模板不存在，或非管理员读取已停用模板（不可见与不存在同形）。 */
  COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND: {
    status: 404,
    zh: "合规巡检模板不存在或不可见",
    en: "Compliance check template not found or not visible",
  },
  /** 模板已停用，不能用于发起巡检。 */
  COMPLIANCE_CHECK_TEMPLATE_DISABLED: {
    status: 409,
    zh: "合规巡检模板已停用，不能用于发起巡检",
    en: "The compliance check template is disabled and cannot start a run",
  },
  /** 模板名称与既有模板重复。 */
  COMPLIANCE_CHECK_DUPLICATE_TEMPLATE: {
    status: 409,
    zh: "已存在同名的合规巡检模板",
    en: "A compliance check template with the same name already exists",
  },
  /** 巡检运行不存在，或当前用户既非发起人也非管理员。 */
  COMPLIANCE_CHECK_RUN_NOT_FOUND: {
    status: 404,
    zh: "合规巡检运行不存在或无权查看",
    en: "Compliance check run not found or not accessible",
  },
  /** 结果项不存在或不属于指定巡检运行。 */
  COMPLIANCE_CHECK_RESULT_NOT_FOUND: {
    status: 404,
    zh: "巡检结果项不存在或不属于该巡检运行",
    en: "Compliance check result not found in this run",
  },
  /** 非巡检发起人 / 非管理员执行写操作。 */
  COMPLIANCE_CHECK_FORBIDDEN: {
    status: 403,
    zh: "只有巡检发起人或管理员可以执行该操作",
    en: "Only the run starter or an administrator can perform this operation",
  },
  /** 状态不允许该操作：已完成运行不能填写 / 重复完成，未全部填写不能完成。 */
  COMPLIANCE_CHECK_INVALID_STATE: {
    status: 409,
    zh: "当前巡检状态（{{status}}）不允许该操作",
    en: "The current run status ({{status}}) does not allow this operation",
  },
  /** 模板内容不合法：items 为空、超上限、key 重复或 severity 不在白名单。 */
  COMPLIANCE_CHECK_INVALID_TEMPLATE: {
    status: 400,
    zh: "合规巡检模板不合法：检查项不能为空、key 不能重复，且 severity 只能是 low / medium / high",
    en: "Invalid compliance check template: items must be non-empty with unique keys and severity in low / medium / high",
  },
} as const satisfies Record<string, ErrorCodeDef>;
