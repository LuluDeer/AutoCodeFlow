/**
 * W16-3 SCIM 2.0 目录同步前端契约类型（对齐后端 `modules/scim`）。
 *
 * 类型放在页面目录而非 `src/api`，避免 `check-web-type-drift` 把 `src/api`
 * 下的手写类型计为新欠账。
 */

/** 令牌管理视图（不含 tokenHash 与明文）。 */
export interface ScimTokenView {
  id: string;
  name: string;
  prefix: string;
  enabled: boolean;
  lastUsedAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 创建响应：明文 token 仅返回一次。 */
export interface ScimTokenCreated extends ScimTokenView {
  token: string;
}

export interface CreateScimTokenPayload {
  name: string;
}

/** 同步状态概览（对齐 `ScimService.getSyncStatus`）。 */
export interface ScimSyncStatus {
  users: {
    total: number;
    active: number;
    externalBound: number;
  };
  groups: {
    total: number;
  };
  tokens: {
    total: number;
    enabled: number;
    lastUsedAt: string | null;
  };
  basePath: string;
  authenticationScheme: string;
}
