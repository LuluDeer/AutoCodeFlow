import type { ErrorCodeDef } from "../error-code-def";

export const BULK_OPS_CODES: Record<string, ErrorCodeDef> = {
  BULK_OPS_ITEM_NOT_FOUND: {
    status: 404,
    zh: "目标条目不存在或无权查看",
    en: "Target item not found or not accessible",
  },
  BULK_OPS_ITEM_FORBIDDEN: {
    status: 403,
    zh: "无权操作该条目",
    en: "Not authorized to operate on this item",
  },
  BULK_OPS_INVALID_STATE_TRANSITION: {
    status: 409,
    zh: "当前状态不允许该批量操作，或并发变更已改变条目状态",
    en: "The bulk action is not allowed in the current state, or the item changed concurrently",
  },
  BULK_OPS_SLA_REQUIRED: {
    status: 400,
    zh: "目标状态需要服务时限时间，请先配置 SLA",
    en: "Target status requires an SLA deadline; configure SLA first",
  },
  BULK_OPS_MISSING_PARAM: {
    status: 400,
    zh: "批量操作缺少必填参数",
    en: "Bulk action is missing a required parameter",
  },
  BULK_OPS_DELEGATION_INVALID_STATE: {
    status: 409,
    zh: "委派单当前状态不可取消，或取消执行失败",
    en: "Delegation cannot be cancelled in its current state, or cancellation failed",
  },
};
