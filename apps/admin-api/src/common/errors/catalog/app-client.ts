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

  // ── 授权码 / 同意面（P0-2，`modules/app-authorizations/`）───────────────────
  //
  // 口径：这组码全部 fail-closed，且**不回跳**。OAuth 面上「校验失败就 302 回
  // redirect_uri」是开放重定向的经典入口——地址一旦没通过逐字节比对，回跳就是
  // 「把错误细节送到攻击者控制的地址」，故一律只回 JSON 错误体。

  /**
   * scope 词表外的词、空集、非数组 ⇒ 整请求拒。
   *
   * 不做「认识的收下、不认识的忽略」：那会让用户点同意的范围与服务端实际授予的
   * 范围**静默不一致**，而两者都以同一份 scope 字面量为凭据，事后无法复盘。
   */
  OAUTH_SCOPE_DENIED: {
    status: 400,
    zh: "授权范围不合法（{{reason}}）；只接受已登记的 scope 词，且范围不能为空",
    en: "Invalid authorization scope ({{reason}}); only registered scope words are accepted and the set must not be empty",
  },
  /**
   * PKCE 缺失或不合法。`plain`、`s256` 这类变体一律拒（见 token.util 头注），
   * 因为「宽容接受」会让两侧对同一次变换的理解不同，表现为偶发的 invalid_grant。
   */
  OAUTH_PKCE_REQUIRED: {
    status: 400,
    zh: "PKCE 校验不通过（{{reason}}）；授权请求必须携带 43~128 位 code_challenge 且 code_challenge_method=S256",
    en: "PKCE validation failed ({{reason}}); the authorize request must carry a 43-128 char code_challenge with code_challenge_method=S256",
  },
  /**
   * 回跳地址与登记白名单**逐字节**不等（或形态本身不合法）。
   *
   * 与 `APP_CLIENT_REDIRECT_URI_INVALID`（登记侧校验）分开：那个讲「这个地址不能登记」，
   * 这个讲「这次请求用的地址不是登记过的那个」，运维看码就能分清改配置还是查调用方。
   */
  OAUTH_REDIRECT_URI_MISMATCH: {
    status: 400,
    zh: "回调地址与登记记录不逐字节相等（{{reason}}）；只接受精确登记的那一个地址",
    en: "Redirect URI does not match the registered value byte-for-byte ({{reason}}); only the exactly registered URI is accepted",
  },
  /** `response_type` 只支持授权码模式（本切片不实现 implicit / hybrid）。 */
  OAUTH_UNSUPPORTED_RESPONSE_TYPE: {
    status: 400,
    zh: "不支持的 response_type「{{value}}」；只支持 code（授权码模式 + PKCE）",
    en: "Unsupported response_type '{{value}}'; only code (authorization code + PKCE) is supported",
  },
  /**
   * 客户端凭据面（`/oauth/token`、`/oauth/revoke`）的 client_id / client_secret 校验失败。
   *
   * 401 且文案不分「client_id 不存在」与「secret 不对」：分开写等于给攻击者一个
   * 合法 client_id 的存在性探针（同 `INVALID_CREDENTIALS` 的既有口径）。
   */
  OAUTH_CLIENT_UNAUTHORIZED: {
    status: 401,
    zh: "接入客户端凭据无效（client_id 或 client_secret 不匹配）",
    en: "Invalid app client credentials (client_id or client_secret mismatch)",
  },
  /**
   * 兑换失败：码不存在 / 已消费 / 已过期 / PKCE 不匹配 / 与客户端不匹配。
   *
   * 四种原因**共用**一个码：区分它们等于告诉攻击者「你的码是真的、只是过期了」，
   * 那正好是重放窗口的探测手段。细节只进服务端日志。
   */
  OAUTH_INVALID_GRANT: {
    status: 400,
    zh: "授权码无效（不存在、已使用、已过期或校验不匹配）",
    en: "Invalid authorization code (unknown, already used, expired, or failed verification)",
  },
  /**
   * 授权行已撤销（终态）：撤销后不再签发新令牌。
   *
   * 与 `OAUTH_INVALID_GRANT` 分开是因为处理动作不同——前者要用户重新同意，
   * 后者只说明这次请求有问题，不该让用户去改授权状态。
   */
  OAUTH_AUTHORIZATION_REVOKED: {
    status: 409,
    zh: "该应用的授权已撤销（终态）；如需继续使用请重新发起授权并同意",
    en: "This app authorization is revoked (terminal); re-authorize and consent again to continue",
  },
  /** 「我的授权」按 id 寻址不到，或存在但不属于当前用户（统一 404，不暴露存在性）。 */
  OAUTH_AUTHORIZATION_NOT_FOUND: {
    status: 404,
    zh: "授权记录 #{{id}} 不存在",
    en: "App authorization #{{id}} not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;
