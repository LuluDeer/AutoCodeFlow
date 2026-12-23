import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-W2 · 统一审批中心（跨源待办聚合 + 批量处置 + SLA 催办升级）错误码分片。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费），`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致（`check-error-i18n.mjs` 判据 D）。
 * 占位符统一双花括号 `{{name}}`。
 */
export const APPROVAL_CENTER_CODES = {
  /** 待办来源不在本中心聚合白名单内（`agent_approval` / `employee_grant_request`）。 */
  APPROVAL_CENTER_INVALID_SOURCE: {
    status: 400,
    zh: "待办来源 {{source}} 不在审批中心支持范围内",
    en: "Approval source {{source}} is not supported by the approval center",
  },
  /**
   * 该来源当前未接入可安全复用的底层审批 service（装配缺失 / 未导出 / 缺处置端口），
   * 仅在统一读列表展示并跳转原页面处理，不支持批量处置。
   */
  APPROVAL_CENTER_UNSUPPORTED_SOURCE: {
    status: 400,
    zh: "来源 {{source}} 当前仅支持查看，批量处置请前往原页面处理",
    en: "Source {{source}} is view-only for now; handle batch decisions on the original page",
  },
  /** 批量处置请求体 `items` 为空。 */
  APPROVAL_CENTER_BATCH_EMPTY: {
    status: 400,
    zh: "批量处置列表不能为空",
    en: "Batch decision list cannot be empty",
  },
  /** 单批超过 50 条上限。 */
  APPROVAL_CENTER_BATCH_TOO_MANY: {
    status: 400,
    zh: "单批最多处置 {{max}} 条，当前 {{count}} 条",
    en: "A batch can hold at most {{max}} items (got {{count}})",
  },
  /** 批量决策动作非法（只允许 approve / deny）。 */
  APPROVAL_CENTER_INVALID_DECISION: {
    status: 400,
    zh: "决策动作只能是 approve 或 deny",
    en: "Decision must be approve or deny",
  },
  /** SLA 催办规则不存在或已被删除。 */
  APPROVAL_CENTER_RULE_NOT_FOUND: {
    status: 404,
    zh: "SLA 催办规则 {{ruleId}} 不存在或已删除",
    en: "SLA escalation rule {{ruleId}} does not exist or was removed",
  },
} as const satisfies Record<string, ErrorCodeDef>;
