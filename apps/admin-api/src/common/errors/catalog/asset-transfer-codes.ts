import type { ErrorCodeDef } from "../error-code-def";

/**
 * W4-4：转岗 / 离职资产移交域错误码分片（asset-transfer）。
 *
 * 归属：`modules/asset-transfer/`（盘点预览、发起、接收人确认 / 拒绝、取消、查询）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 */
export const ASSET_TRANSFER_CODES = {
  /** 按 id 寻址不到移交报告。 */
  ASSET_TRANSFER_NOT_FOUND: {
    status: 404,
    zh: "移交报告 {{id}} 不存在",
    en: "Asset transfer report {{id}} not found",
  },
  /** 原持有人与接收人为同一人。 */
  ASSET_TRANSFER_SELF_TRANSFER: {
    status: 400,
    zh: "不能把资产移交给本人，请选择其他接收人",
    en: "Cannot transfer assets to yourself; choose another receiver",
  },
  /** 接收人不存在、已停用或不可被移交。 */
  ASSET_TRANSFER_TARGET_INVALID: {
    status: 400,
    zh: "接收人不存在或已停用，无法作为移交对象",
    en: "Receiver does not exist or is deactivated and cannot receive assets",
  },
  /** 发起人不是原持有人本人且不是管理员；或确认人不是接收人本人且不是管理员。 */
  ASSET_TRANSFER_FORBIDDEN: {
    status: 403,
    zh: "无权对该移交单执行此操作",
    en: "Not authorized to perform this action on this transfer",
  },
  /** 并发终态冲突：报告已被确认或取消，本操作未生效。 */
  ASSET_TRANSFER_ALREADY_PROCESSED: {
    status: 409,
    zh: "移交单已处于终态（已确认或已取消），本次操作未生效",
    en: "Transfer already reached a terminal state (confirmed or cancelled); this action had no effect",
  },
  /** 同一原持有人已存在一张待确认进行中的移交单。 */
  ASSET_TRANSFER_PENDING_EXISTS: {
    status: 409,
    zh: "该原持有人已有一张待确认的移交单，请先等待其确认或取消",
    en: "There is already a pending transfer for this holder; wait for it to be confirmed or cancelled",
  },
} as const satisfies Record<string, ErrorCodeDef>;
