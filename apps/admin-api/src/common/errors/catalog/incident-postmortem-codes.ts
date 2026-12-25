import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-11 事故复盘（`incident-postmortems`）域错误码分片。
 *
 * 归属：`modules/incident-postmortems/`。新增码只改本分片；合并点
 * `common/errors/error-codes.ts` 的 `ERROR_CATALOG` 由 lead 统一接线。
 */
export const INCIDENT_POSTMORTEM_CODES = {
  /** 复盘不存在，或当前用户无权看到该可见性（非 ADMIN 仅见 published）。 */
  INCIDENT_POSTMORTEM_NOT_FOUND: {
    status: 404,
    zh: "事故复盘不存在或不可见",
    en: "Incident postmortem not found or not visible",
  },
  /** 既非 ADMIN 也非当前值班人员执行写操作。 */
  INCIDENT_POSTMORTEM_FORBIDDEN: {
    status: 403,
    zh: "只有管理员或当前值班人员可以维护事故复盘",
    en: "Only administrators or current on-call staff can maintain incident postmortems",
  },
  /** 当前状态不允许该操作（如已发布复盘再次发布或改正文，或发布终态）。 */
  INCIDENT_POSTMORTEM_INVALID_STATE: {
    status: 409,
    zh: "当前事故复盘状态（{{status}}）不允许该操作",
    en: "The current incident postmortem status ({{status}}) does not allow this operation",
  },
  /** 行动项载荷非法（字段缺失、状态不在值域、itemId 不存在等）。 */
  INCIDENT_POSTMORTEM_INVALID_ACTION_ITEM: {
    status: 400,
    zh: "行动项不合法：{{reason}}",
    en: "Invalid action item: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
