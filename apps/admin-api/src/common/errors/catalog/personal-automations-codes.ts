import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：个人自动化规则（`personal-automations`）错误码。
 *
 * 归属：`modules/personal-automations/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const PERSONAL_AUTOMATION_CODES = {
  /** 规则不存在，或当前用户不是规则所有者（与不存在同形，不泄露存在性）。 */
  PERSONAL_AUTOMATION_NOT_FOUND: {
    status: 404,
    zh: "个人自动化规则不存在或无权访问",
    en: "Personal automation rule does not exist or is not accessible",
  },
  /** 规则存在但当前用户无权操作（预留：当前读 / 写面均按本人 404 隔离）。 */
  PERSONAL_AUTOMATION_FORBIDDEN: {
    status: 403,
    zh: "无权操作该个人自动化规则",
    en: "You do not have permission to operate this personal automation rule",
  },
  /** 触发类型不在白名单，或触发配置不合法（如 schedule 缺少 5/6 段 cron）。 */
  PERSONAL_AUTOMATION_INVALID_TRIGGER: {
    status: 400,
    zh: "触发类型或触发配置不合法",
    en: "Invalid trigger type or trigger configuration",
  },
  /** 动作类型不在白名单，或动作配置不合法。 */
  PERSONAL_AUTOMATION_INVALID_ACTION: {
    status: 400,
    zh: "动作类型或动作配置不合法",
    en: "Invalid action type or action configuration",
  },
  /** 每用户规则数量达到上限。 */
  PERSONAL_AUTOMATION_LIMIT_EXCEEDED: {
    status: 409,
    zh: "个人自动化规则数量已达上限（{{limit}} 条）",
    en: "Personal automation rule limit reached ({{limit}} rules)",
  },
  /** 规则状态在并发写中已变更（如启停条件写未命中）。 */
  PERSONAL_AUTOMATION_INVALID_STATE: {
    status: 409,
    zh: "个人自动化规则状态已变更，请刷新后重试",
    en: "The personal automation rule state changed; refresh and try again",
  },
} as const satisfies Record<string, ErrorCodeDef>;
