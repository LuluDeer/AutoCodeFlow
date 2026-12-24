import type { ErrorCodeDef } from "../error-code-def";

/**
 * W5-3：变更账本域错误码分片（change-ledger）。
 *
 * 归属：`modules/change-ledger/`（账本记录、时间线查询、漂移保护、敏感键白名单、
 * 并发防二次回滚）。新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 */
export const CHANGE_LEDGER_CODES = {
  /** 按 id 寻址不到账本条目。 */
  CHANGE_LEDGER_NOT_FOUND: {
    status: 404,
    zh: "变更记录 {{id}} 不存在",
    en: "Change ledger entry {{id}} not found",
  },
  /** 原条目已被回滚，重复回滚被拒。 */
  CHANGE_LEDGER_ALREADY_ROLLED_BACK: {
    status: 409,
    zh: "该变更已被回滚，不能重复回滚",
    en: "This change has already been rolled back and cannot be rolled back again",
  },
  /** 资产已有后续修改，未显式允许覆盖漂移时拒绝回滚。 */
  CHANGE_LEDGER_STATE_DIVERGED: {
    status: 409,
    zh: "资产已有后续修改，回滚将覆盖后续改动；如确认仍要回滚，请显式允许",
    en: "The asset has later modifications; rolling back would overwrite them. Confirm explicitly to proceed",
  },
  /** 回滚类型的条目不允许再次回滚（不做反向恢复）。 */
  CHANGE_LEDGER_ROLLBACK_NOT_ALLOWED: {
    status: 409,
    zh: "回滚事件本身不允许再次回滚",
    en: "A rollback entry cannot be rolled back again",
  },
  /** 配置键名 / 标记属于敏感凭据，禁止经账本回滚。 */
  CHANGE_LEDGER_SECRET_KEY_FORBIDDEN: {
    status: 400,
    zh: "该配置项属于敏感凭据，禁止通过账本回滚",
    en: "This configuration item holds sensitive credentials and cannot be rolled back via the ledger",
  },
  /** 回滚执行过程中业务回写失败。 */
  CHANGE_LEDGER_ROLLBACK_FAILED: {
    status: 500,
    zh: "回滚执行失败，请稍后重试",
    en: "Rollback failed; please try again later",
  },
  /** 非管理员无权查看系统配置类变更记录。 */
  CHANGE_LEDGER_FORBIDDEN: {
    status: 403,
    zh: "无权查看该类变更记录",
    en: "Not authorized to view this change record",
  },
  /** 账本不支持该资产类型的回滚。 */
  CHANGE_LEDGER_UNSUPPORTED_ASSET: {
    status: 400,
    zh: "不支持回滚的资产类型",
    en: "Unsupported asset type for rollback",
  },
} satisfies Record<string, ErrorCodeDef>;
