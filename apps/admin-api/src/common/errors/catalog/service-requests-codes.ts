import type { ErrorCodeDef } from "../error-code-def";

/**
 * W7-8 分片：服务台申请单（`service-requests`）错误码。
 *
 * 归属：`modules/service-requests/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`，zh/en 占位符逐字一致。文案只回显
 * 字段 key / 名称 / 状态等机器值，不回显用户输入原文。
 */
export const SERVICE_REQUEST_CODES = {
  /** 模板不存在，或当前用户非管理员读取已停用模板（不可见与不存在同形）。 */
  SERVICE_REQUEST_TEMPLATE_NOT_FOUND: {
    status: 404,
    zh: "服务台申请模板不存在或不可见",
    en: "Service request template not found or not visible",
  },
  /** 模板已停用，不能用于提交新申请。 */
  SERVICE_REQUEST_TEMPLATE_DISABLED: {
    status: 409,
    zh: "模板已停用，不能用于提交申请",
    en: "The template is disabled and cannot be used to submit requests",
  },
  /** 模板名称唯一：已有同名模板。 */
  SERVICE_REQUEST_DUPLICATE_TEMPLATE: {
    status: 409,
    zh: "已存在同名模板：{{name}}",
    en: "A template with the same name already exists: {{name}}",
  },
  /** 申请不存在，或当前用户不是申请人 / 审批人 / 处理人 / 管理员。 */
  SERVICE_REQUEST_NOT_FOUND: {
    status: 404,
    zh: "服务台申请不存在或无权访问",
    en: "Service request does not exist or is not accessible",
  },
  /** 当前用户无权执行该操作（如非管理员审批、非处理人完成）。 */
  SERVICE_REQUEST_FORBIDDEN: {
    status: 403,
    zh: "当前用户无权执行该服务台申请操作",
    en: "The current user is not allowed to perform this action on the service request",
  },
  /** 当前状态不允许该状态迁移。 */
  SERVICE_REQUEST_INVALID_STATE: {
    status: 409,
    zh: "当前状态（{{status}}）不允许该操作",
    en: "The current status ({{status}}) does not allow this operation",
  },
  /** 提交表单不符合模板字段定义：缺少必填字段、选项非法、类型不符等。 */
  SERVICE_REQUEST_INVALID_FORM: {
    status: 400,
    zh: "申请表单校验失败：字段 {{field}}（{{reason}}）",
    en: "Service request form validation failed: field {{field}} ({{reason}})",
  },
  /** 模板 fields 结构非法：key 缺失 / 重复、type 不在白名单、select 缺少选项等。 */
  SERVICE_REQUEST_INVALID_TEMPLATE: {
    status: 400,
    zh: "模板字段定义不合法：字段 {{field}}（{{reason}}）",
    en: "Invalid template field definition: field {{field}} ({{reason}})",
  },
} as const satisfies Record<string, ErrorCodeDef>;
