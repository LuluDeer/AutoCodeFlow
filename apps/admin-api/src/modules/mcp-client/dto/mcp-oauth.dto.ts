import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

/**
 * 入站 MCP 客户端交互式 OAuth 2.1 + PKCE 治理 DTO。
 *
 * 安全口径：任何响应 DTO 均**不含** `codeVerifier`、`accessToken`、`refreshToken`
 * 或其他凭据明文；仅暴露非密授权姿态与时间/指纹状态。
 */

/** POST /api/mcp-clients/:id/oauth/start 请求体（全部可选）。 */
export class McpOAuthStartDto {
  @ApiPropertyOptional({
    description:
      "覆盖本次授权的回调地址（须为 http/https 且不含内嵌凭据；省略时取 oauthConfigJson.redirectUri 或平台默认回调地址）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  redirectUri?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      "可选范围覆盖（省略时使用 oauthConfigJson.scopes；每项 ≤128 字符，最多 50 项）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  scopes?: string[];

  @ApiPropertyOptional({
    description:
      "可选 RFC 8707 resource 指示器 URI（部分 MCP OAuth 2.1 服务端要求）",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  resource?: string;
}

/** POST /api/mcp-clients/:id/oauth/start 响应体。 */
export class McpOAuthStartResponseDto {
  @ApiProperty({
    description: "拼装完成的 OAuth 2.1 + PKCE (S256) 授权页跳转 URL",
  })
  authorizationUrl: string;

  @ApiProperty({
    description: "不透明单次防 CSRF state（服务端已按 10 分钟 TTL 落存）",
  })
  state: string;

  @ApiProperty({
    description: "本次 state 失效时间（ISO 8601）",
  })
  expiresAt: string;

  @ApiProperty({
    description: "本次绑定的回调地址（后续 exchange 须与之逐字节一致）",
  })
  redirectUri: string;
}

/** POST /api/mcp-clients/:id/oauth/exchange 请求体。 */
export class McpOAuthExchangeDto {
  @ApiProperty({
    description: "授权服务器回传的 authorization code",
    maxLength: 4096,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  code: string;

  @ApiProperty({
    description: "由 /oauth/start 颁发的单次不透明 state",
    maxLength: 512,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  state: string;

  @ApiPropertyOptional({
    description:
      "可选回调地址复核；传入时须与 start 阶段记录的 redirectUri 逐字节一致",
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  redirectUri?: string;
}

/** GET /api/mcp-clients/oauth/callback 查询参数。 */
export class McpOAuthCallbackQueryDto {
  @ApiPropertyOptional({ description: "授权服务器回传的 authorization code" })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  code?: string;

  @ApiPropertyOptional({ description: "单次防 CSRF state" })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  state?: string;

  @ApiPropertyOptional({
    description: "授权服务器拒绝或失败时回传的 OAuth error",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  error?: string;

  @ApiPropertyOptional({
    description: "授权服务器回传的错误说明（脱敏入审计）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  error_description?: string;
}

/** POST /api/mcp-clients/:id/oauth/exchange 与 GET /api/mcp-clients/oauth/callback 响应体。 */
export class McpOAuthExchangeResultDto {
  @ApiProperty({ description: "兑换并落库加密令牌是否成功" })
  ok: boolean;

  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "MCP 服务器名称" })
  serverName: string;

  @ApiProperty({ description: "当前是否已持有有效 OAuth 授权" })
  authorized: boolean;

  @ApiProperty({ description: "服务器 authRequired 标记（成功后清为 false）" })
  authRequired: boolean;

  @ApiProperty({
    nullable: true,
    description:
      "访问令牌过期时间（ISO 8601；远端未返回 expires_in 时为 null）",
  })
  tokenExpiresAt: string | null;

  @ApiProperty({ type: [String], description: "本次授权授予的 scope 列表" })
  scopes: string[];

  @ApiProperty({ description: "是否已加密留存 refresh_token（不含明文）" })
  hasRefreshToken: boolean;

  @ApiProperty({ description: "当前服务器配置指纹是否与令牌绑定指纹一致" })
  fingerprintValid: boolean;
}

/** POST /api/mcp-clients/:id/oauth/refresh 响应体。 */
export class McpOAuthRefreshResultDto {
  @ApiProperty({ description: "刷新是否成功" })
  ok: boolean;

  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "令牌是否已完成刷新（含同辈已刷新复用）" })
  refreshed: boolean;

  @ApiProperty({
    description:
      "本次是否命中并发租约合并（复用同辈实例/同进程刚刚完成的刷新，避免重复打废轮换 refresh_token）",
  })
  coalesced: boolean;

  @ApiProperty({ description: "服务器 authRequired 标记" })
  authRequired: boolean;

  @ApiProperty({
    nullable: true,
    description: "刷新后的访问令牌过期时间（ISO 8601）",
  })
  tokenExpiresAt: string | null;

  @ApiProperty({ type: [String], description: "当前生效的 scope 列表" })
  scopes: string[];

  @ApiProperty({ description: "是否持有 refresh_token" })
  hasRefreshToken: boolean;

  @ApiProperty({ description: "远端本次是否轮换下发了新的 refresh_token" })
  rotatedRefreshToken: boolean;

  @ApiProperty({ description: "服务器配置指纹校验是否一致" })
  fingerprintValid: boolean;

  @ApiProperty({ nullable: true, description: "最近一次刷新时间（ISO 8601）" })
  lastRefreshedAt: string | null;
}

/** POST /api/mcp-clients/:id/oauth/revoke 响应体。 */
export class McpOAuthRevokeResultDto {
  @ApiProperty({ description: "本地令牌清理与状态重置是否完成" })
  ok: boolean;

  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "本地 OAuth 令牌是否已清除" })
  revoked: boolean;

  @ApiProperty({
    description: "如配置了 revocationEndpoint，远端尽力撤销调用是否返回 2xx",
  })
  remoteRevoked: boolean;

  @ApiProperty({ description: "服务器 authRequired 标记（撤销后置为 true）" })
  authRequired: boolean;
}

/** GET /api/mcp-clients/:id/oauth/status 非密 OAuth 姿态响应体。 */
export class McpOAuthStatusDto {
  @ApiProperty({ description: "MCP 服务器 UUID" })
  serverId: string;

  @ApiProperty({ description: "MCP 服务器名称" })
  serverName: string;

  @ApiProperty({
    description:
      "oauthConfigJson 是否已配齐 authorizationEndpoint、tokenEndpoint 与 clientId",
  })
  configured: boolean;

  @ApiProperty({
    description: "是否已持有有效（指纹匹配且未无刷新过期）的 OAuth 加密令牌",
  })
  authorized: boolean;

  @ApiProperty({ description: "服务器是否处于需重新鉴权状态（authRequired）" })
  authRequired: boolean;

  @ApiProperty({ nullable: true, description: "访问令牌过期时间（ISO 8601）" })
  tokenExpiresAt: string | null;

  @ApiProperty({ description: "访问令牌当前是否已过期" })
  tokenExpired: boolean;

  @ApiProperty({ type: [String], description: "已授予或已配置的 scope 列表" })
  scopes: string[];

  @ApiProperty({
    description:
      "已落库令牌绑定的 serverFingerprint 是否与当前服务器 URL/OAuth 配置一致",
  })
  fingerprintValid: boolean;

  @ApiProperty({ description: "是否已存储 refresh_token（不含明文）" })
  hasRefreshToken: boolean;

  @ApiProperty({
    nullable: true,
    description: "最近一次令牌刷新时间（ISO 8601）",
  })
  lastRefreshedAt: string | null;

  @ApiProperty({ description: "是否配置了远端 revocationEndpoint" })
  revocationSupported: boolean;
}
