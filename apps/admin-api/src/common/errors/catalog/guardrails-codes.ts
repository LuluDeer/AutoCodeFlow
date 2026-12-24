import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：内容安全护栏（`guardrails`）错误码。
 *
 * 归属：`modules/guardrails/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const GUARDRAIL_CODES = {
  /** 护栏策略不存在。 */
  GUARDRAIL_NOT_FOUND: {
    status: 404,
    zh: "护栏策略不存在",
    en: "Guardrail policy does not exist",
  },
  /** 无权执行该护栏操作（如非管理员写策略）。 */
  GUARDRAIL_FORBIDDEN: {
    status: 403,
    zh: "无权执行该护栏操作",
    en: "Not allowed to perform this guardrail operation",
  },
  /** 策略名称已被占用（唯一索引冲突）。 */
  GUARDRAIL_DUPLICATE_NAME: {
    status: 409,
    zh: "护栏策略名称「{{name}}」已存在",
    en: 'A guardrail policy named "{{name}}" already exists',
  },
  /** 规则数组为空、类型不支持、缺少 pattern 或字段超限。 */
  GUARDRAIL_INVALID_RULE: {
    status: 400,
    zh: "护栏规则不合法：{{reason}}",
    en: "Invalid guardrail rule: {{reason}}",
  },
  /** regex 规则无法编译为合法正则表达式。 */
  GUARDRAIL_INVALID_PATTERN: {
    status: 400,
    zh: "护栏规则正则表达式不合法（第 {{index}} 条规则）",
    en: "Invalid regular expression in guardrail rule (rule #{{index}})",
  },
  /** 内置策略不可删除，且仅允许修改启用状态与优先级。 */
  GUARDRAIL_INVALID_STATE: {
    status: 409,
    zh: "当前护栏策略状态不允许该操作：{{reason}}",
    en: "The guardrail policy state does not allow this action: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
