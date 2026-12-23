import type { ErrorCodeDef } from "../error-code-def";

/**
 * 接入客户端域错误码分片（app-client）。
 *
 * 归属：`modules/app-clients/`（P0-1 应用注册表 + 精确回调白名单）。
 * 新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。
 *
 * ⚠️ 这些码**不含任何凭据片段**：`client_secret` 明文与哈希都不进错误文案，
 * 也不进审计 detail（对照 `apikey.*` 只记 `keyPrefix` 的既有纪律）。
 */
export const APP_CLIENT_CODES = {
  /** 按 id 寻址不到（含非法 uuid 由 ParseUUIDPipe 另行 400）。 */
  APP_CLIENT_NOT_FOUND: {
    status: 404,
    zh: "接入客户端 #{{id}} 不存在",
    en: "App client #{{id}} not found",
  },
  /** 名称全局限唯一（`uq_app_clients_name`）——注册前预查 + 撞库兜底共用此码。 */
  APP_CLIENT_NAME_CONFLICT: {
    status: 409,
    zh: "接入客户端名称「{{name}}」已被占用",
    en: "App client name '{{name}}' is already taken",
  },
  /**
   * 已撤销（终态）的客户端不接受任何变更——这是「撤销后一切入口立刻拒绝」在
   * 管理面上的落点。恢复不提供：要重新接入就再注册一个。
   */
  APP_CLIENT_REVOKED: {
    status: 409,
    zh: "接入客户端「{{name}}」已撤销（终态），不能再修改；请重新注册",
    en: "App client '{{name}}' is revoked (terminal); register a new one instead",
  },
  /** 回调白名单校验失败——`{{reason}}` 是稳定枚举（not_https / not_canonical / …）。 */
  APP_CLIENT_REDIRECT_URI_INVALID: {
    status: 400,
    zh: "回调地址不合法（第 {{index}} 条：{{reason}}）；只接受精确登记的 https 绝对地址",
    en: "Invalid redirect URI (item {{index}}: {{reason}}); only exact https absolute URIs are accepted",
  },
} as const satisfies Record<string, ErrorCodeDef>;
