import type { ErrorCodeDef } from "../error-code-def";

/**
 * W4-3：SOP / 任务模板参数化表单与团队共享运行预设（run-presets）域错误码分片。
 *
 * 归属：`modules/run-presets/`（预设 CRUD、参数模式校验、一键实例化/触发）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。错误文案只回显字段名 / 展示名，不回显用户
 * 输入原值；不含任何密钥 / 请求正文片段。
 */
export const RUN_PRESETS_CODES = {
  /** 预设不存在，或当前用户不可见（他人私有预设与不存在同形 404，不泄露存在性）。 */
  RUN_PRESET_NOT_FOUND: {
    status: 404,
    zh: "运行预设不存在或不可见",
    en: "Run preset does not exist or is not visible",
  },
  /** 非属主且非管理员：改 / 删他人预设（团队共享预设同样仅属主或管理员可改删）。 */
  RUN_PRESET_FORBIDDEN: {
    status: 403,
    zh: "仅预设属主或管理员可修改或删除该预设",
    en: "Only the preset owner or an administrator can modify or delete this preset",
  },
  /** 参数模式 / 取值校验失败（字段级错误经 fieldErrors 附带）。 */
  RUN_PRESET_INVALID_PARAMS: {
    status: 400,
    zh: "参数不合法：{{detail}}",
    en: "Invalid parameters: {{detail}}",
  },
  /** 参数模式结构非法（字段标识、枚举选项、正则表达式语法等）。 */
  RUN_PRESET_SCHEMA_INVALID: {
    status: 400,
    zh: "参数模式不合法：{{detail}}",
    en: "Invalid parameter schema: {{detail}}",
  },
  /** 目标 SOP 或任务模板不存在，或当前用户不可见。 */
  RUN_PRESET_TARGET_NOT_FOUND: {
    status: 404,
    zh: "目标 SOP 或任务模板不存在或不可见",
    en: "Target SOP or task template does not exist or is not visible",
  },
  /** 目标类型取值非法（仅允许 sop / task_template）。 */
  RUN_PRESET_TARGET_KIND_INVALID: {
    status: 400,
    zh: "目标类型只能是 sop 或 task_template",
    en: "Target kind must be sop or task_template",
  },
  /** 触发执行失败：真实执行服务拒绝（执行器缺失、任务名占用等，原样透传业务错误）。 */
  RUN_PRESET_RUN_REJECTED: {
    status: 400,
    zh: "触发执行被拒绝：{{detail}}",
    en: "Run rejected: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
