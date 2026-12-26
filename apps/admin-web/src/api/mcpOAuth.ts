import { client } from './client';

/**
 * 入站 MCP 客户端交互式 OAuth 2.1 + PKCE 授权治理 API 客户端。
 *
 * 对接后端 `McpOAuthController`（`/api/mcp-clients/:id/oauth/*`，全部 ADMIN）：
 * - `GET  /mcp-clients/:id/oauth/status`    查看非密授权姿态（不含任何令牌明文）
 * - `POST /mcp-clients/:id/oauth/start`     发起 OAuth 2.1 + PKCE (S256) 授权并获取跳转 URL
 * - `POST /mcp-clients/:id/oauth/exchange`  提交 code + state 完成 PKCE 令牌兑换
 * - `POST /mcp-clients/:id/oauth/refresh`   经租约单飞刷新访问令牌
 * - `POST /mcp-clients/:id/oauth/revoke`    撤销授权（清理本地加密令牌并置 authRequired=true）
 *
 * 安全纪律：前端不接收、不持久化、不打印任何 `accessToken` / `refreshToken` / `codeVerifier`。
 */

/** 令牌剩余有效期低于该阈值（10 分钟）时界面标为「即将过期」。 */
export const MCP_OAUTH_EXPIRING_WINDOW_MS = 10 * 60 * 1000;

/** 非密 OAuth 2.1 发现元数据（对应 `mcp_client_servers.oauthConfigJson`）。 */
export interface McpOAuthConfigSummary {
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  clientId?: string;
  redirectUri?: string;
  scopes?: string[];
}

export interface McpOAuthStartRequest {
  redirectUri?: string;
  scopes?: string[];
  resource?: string;
}

export interface McpOAuthStartResponse {
  authorizationUrl: string;
  state: string;
  expiresAt: string;
  redirectUri: string;
}

export interface McpOAuthExchangeRequest {
  code: string;
  state: string;
  redirectUri?: string;
}

export interface McpOAuthExchangeResult {
  ok: boolean;
  serverId: string;
  serverName: string;
  authorized: boolean;
  authRequired: boolean;
  tokenExpiresAt: string | null;
  scopes: string[];
  hasRefreshToken: boolean;
  fingerprintValid: boolean;
}

export interface McpOAuthRefreshResult {
  ok: boolean;
  serverId: string;
  refreshed: boolean;
  coalesced: boolean;
  authRequired: boolean;
  tokenExpiresAt: string | null;
  scopes: string[];
  hasRefreshToken: boolean;
  rotatedRefreshToken: boolean;
  fingerprintValid: boolean;
  lastRefreshedAt: string | null;
}

export interface McpOAuthRevokeResult {
  ok: boolean;
  serverId: string;
  revoked: boolean;
  remoteRevoked: boolean;
  authRequired: boolean;
}

export interface McpOAuthStatus {
  serverId: string;
  serverName: string;
  configured: boolean;
  authorized: boolean;
  authRequired: boolean;
  tokenExpiresAt: string | null;
  tokenExpired: boolean;
  scopes: string[];
  fingerprintValid: boolean;
  hasRefreshToken: boolean;
  lastRefreshedAt: string | null;
  revocationSupported: boolean;
}

export type McpOAuthPosture =
  | 'authorized'
  | 'expiring'
  | 'auth_required'
  | 'unconfigured';

/** 判断 MCP 服务器是否配置了非空 OAuth 2.1 发现元数据。 */
export function hasOAuthEndpointConfig(
  cfg: McpOAuthConfigSummary | null | undefined,
): boolean {
  if (!cfg || typeof cfg !== 'object') return false;
  return Boolean(
    cfg.authorizationEndpoint?.trim() ||
      cfg.tokenEndpoint?.trim() ||
      cfg.clientId?.trim(),
  );
}

/** 根据后端非密姿态推导 UI 徽标状态：已授权 / 即将过期 / 需授权 / 未完整配置。 */
export function deriveMcpOAuthPosture(
  status: McpOAuthStatus | null,
  fallbackAuthRequired?: boolean,
  nowMs: number = Date.now(),
): McpOAuthPosture {
  if (!status) {
    return fallbackAuthRequired ? 'auth_required' : 'unconfigured';
  }
  if (!status.configured) {
    return status.authRequired ? 'auth_required' : 'unconfigured';
  }
  if (
    !status.authorized ||
    status.authRequired ||
    !status.fingerprintValid ||
    (status.tokenExpired && !status.hasRefreshToken)
  ) {
    return 'auth_required';
  }
  if (status.tokenExpired) {
    return 'expiring';
  }
  if (status.tokenExpiresAt) {
    const expMs = Date.parse(status.tokenExpiresAt);
    if (Number.isFinite(expMs) && expMs - nowMs <= MCP_OAUTH_EXPIRING_WINDOW_MS) {
      return 'expiring';
    }
  }
  return 'authorized';
}

/**
 * 兼容管理员直接粘贴裸授权码或完整回调 URL（`...?code=xxx&state=yyy`）。
 */
export function parseOAuthCodeInput(raw: string): {
  code: string;
  state?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { code: '' };
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('code=')) {
    try {
      const normalized = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://callback.local/?${trimmed.replace(/^\?/, '')}`;
      const parsed = new URL(normalized);
      const code = parsed.searchParams.get('code')?.trim() ?? '';
      const state = parsed.searchParams.get('state')?.trim() || undefined;
      if (code) return { code, state };
    } catch {
      /* 非常规 URL，回落为裸 code */
    }
  }
  return { code: trimmed };
}

function oauthBasePath(serverId: string): string {
  return `/mcp-clients/${encodeURIComponent(serverId)}/oauth`;
}

export const mcpOAuthApi = {
  getStatus(serverId: string, signal?: AbortSignal): Promise<McpOAuthStatus> {
    return client.get<McpOAuthStatus>(`${oauthBasePath(serverId)}/status`, {
      signal,
      skipGlobalToast: true,
    });
  },

  start(
    serverId: string,
    body?: McpOAuthStartRequest,
  ): Promise<McpOAuthStartResponse> {
    return client.post<McpOAuthStartResponse>(
      `${oauthBasePath(serverId)}/start`,
      body ?? {},
    );
  },

  exchange(
    serverId: string,
    body: McpOAuthExchangeRequest,
  ): Promise<McpOAuthExchangeResult> {
    return client.post<McpOAuthExchangeResult>(
      `${oauthBasePath(serverId)}/exchange`,
      body,
    );
  },

  refresh(serverId: string): Promise<McpOAuthRefreshResult> {
    return client.post<McpOAuthRefreshResult>(
      `${oauthBasePath(serverId)}/refresh`,
    );
  },

  revoke(serverId: string): Promise<McpOAuthRevokeResult> {
    return client.post<McpOAuthRevokeResult>(
      `${oauthBasePath(serverId)}/revoke`,
    );
  },
};
