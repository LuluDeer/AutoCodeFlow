import type { ErrorCodeDef } from "../error-code-def";

/**
 * OAuth 刷新令牌域错误码分片（app-authorizations，R40-S10）。
 *
 * 归属：`modules/app-authorizations/`。新增码请改本分片，不要往合并点
 * `error-codes.ts` 塞条目。
 *
 * ## 对外口径：单一 invalid_grant，不泄露失效原因
 *
 * 刷新令牌的失效原因（伪造 / 已消费 / 已过期 / 已撤销 / 同意行已撤销 / 客户端
 * 不匹配）**共用同一个 400 码**：区分它们等于给攻击者一台「试出手里这把
 * 令牌状态」的探针（与 `OAUTH_INVALID_GRANT` 既有口径一致）。细分原因只进
 * 服务端日志（`logger.warn` + 8 位 fingerprint），不进响应体与审计 detail。
 *
 * ⚠️ 文案不含任何凭据片段：刷新令牌明文、哈希全值都不进错误文案与审计 detail。
 */
export const OAUTH_REFRESH_CODES = {
  /**
   * 刷新兑换失败：令牌不存在 / 已被消费（重放）/ 已过期 / 家族已超绝对上限 /
   * 已撤销 / 所属客户端不匹配 / 同意行已撤销。全部归一为同一个 invalid_grant。
   *
   * 400 对齐 RFC 6749 §6.1 `invalid_grant`，也与本仓既有 `OAUTH_INVALID_GRANT`
   * 的状态码保持一致（客户端不必为刷新分支单独处理一类状态码）。
   */
  OAUTH_REFRESH_INVALID_GRANT: {
    status: 400,
    zh: "刷新令牌无效（不存在、已使用、已过期、已撤销或授权已失效）；请重新走授权码流程",
    en: "Invalid refresh token (unknown, already used, expired, revoked, or authorization deactivated); restart the authorization-code flow",
  },
} as const satisfies Record<string, ErrorCodeDef>;
