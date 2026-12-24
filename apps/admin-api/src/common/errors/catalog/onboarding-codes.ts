import type { ErrorCodeDef } from "../error-code-def";

/**
 * W6-3：入职清单（`onboarding`）域错误码分片。
 *
 * 归属：`modules/onboarding/`（模板 CRUD、实例创建、清单项勾选 / 备注、完成 /
 * 取消、进度统计）。新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`，zh/en 占位符逐字一致。文案只回显 key /
 * 计数 / 状态等字段值，不回显用户输入原文，不含任何密钥。
 *
 * 越权语义：读端点（实例详情 / 进度）对非参与者与不存在同形 404，不暴露存在性；
 * 写端点（清单项勾选 / 备注、完成、取消）对非参与者返回 403（显式拒绝，便于
 * 前端提示「你不是这项入职的负责人」）。
 */
export const ONBOARDING_CODES = {
  /** 模板不存在（含非管理员读取已停用模板的形态：不可见与不存在同形）。 */
  ONBOARDING_TEMPLATE_NOT_FOUND: {
    status: 404,
    zh: "入职模板不存在或不可见",
    en: "Onboarding template not found or not visible",
  },
  /** 实例不存在，或当前用户既非员工、也非主管、也非管理员。 */
  ONBOARDING_RUN_NOT_FOUND: {
    status: 404,
    zh: "入职清单不存在或无权查看",
    en: "Onboarding run not found or not accessible",
  },
  /** 清单项 key 在该实例中不存在（按 key 定位，key 已被其他项占用的情况见重复项码）。 */
  ONBOARDING_ITEM_NOT_FOUND: {
    status: 404,
    zh: "清单项 {{key}} 不存在",
    en: "Checklist item {{key}} does not exist",
  },
  /** 状态不允许该操作：已取消的实例不能再勾选 / 完成，已完成实例不能取消。 */
  ONBOARDING_INVALID_STATE: {
    status: 409,
    zh: "当前状态（{{status}}）不允许该操作",
    en: "The current status ({{status}}) does not allow this operation",
  },
  /** 非员工本人 / 非主管 / 非管理员执行写操作。 */
  ONBOARDING_FORBIDDEN: {
    status: 403,
    zh: "只有入职员工本人、主管或管理员可以执行该操作",
    en: "Only the onboarding employee, their manager, or an administrator can perform this operation",
  },
  /** 同一模板内清单项 key 重复（模板创建 / 更新时校验）。 */
  ONBOARDING_DUPLICATE_ITEM_KEY: {
    status: 400,
    zh: "清单项 key 重复：{{key}}",
    en: "Duplicate checklist item key: {{key}}",
  },
  /** 清单项集合不合法：为空或超过上限。 */
  ONBOARDING_ITEMS_INVALID: {
    status: 400,
    zh: "清单项不合法：至少 1 项，且最多 {{max}} 项",
    en: "Invalid checklist items: at least 1 and at most {{max}} items are allowed",
  },
  /** 员工 / 主管账号不存在或已停用。 */
  ONBOARDING_USER_INVALID: {
    status: 400,
    zh: "员工或主管账号不存在或已停用",
    en: "The employee or manager account does not exist or is disabled",
  },
  /** 模板已停用，不能用于创建新实例（模板维护口径：停用 = 不再签发）。 */
  ONBOARDING_TEMPLATE_DISABLED: {
    status: 409,
    zh: "模板已停用，不能用于创建入职清单",
    en: "The template is disabled and cannot be used to create onboarding runs",
  },
  /** 模板已有实例，禁止删除（保留历史清单可追溯）。 */
  ONBOARDING_TEMPLATE_IN_USE: {
    status: 409,
    zh: "模板已有 {{count}} 个入职清单实例，不能删除",
    en: "The template already has {{count}} onboarding run(s) and cannot be deleted",
  },
} as const satisfies Record<string, ErrorCodeDef>;
