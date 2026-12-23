/**
 * R40-S6：个人凭据保管库的前端窄契约（与后端 `user-credentials` 模块逐字段对齐）。
 *
 * 读面纪律（后端 P0-3 安全边界）：任何响应都**只**含掩码与元数据，明文/密文
 * 永不出现在响应里；本类型因此不包含任何 secret 值字段。
 *
 * 后端端点（基址 `/api/me/credentials`）：
 * - `POST   /me/credentials`            新建凭据（body: CreateCredentialBody）
 * - `GET    /me/credentials`               分页列表（query: page, pageSize）
 * - `POST   /me/credentials/:id/rotate`     轮换（body: RotateCredentialBody）
 * - `POST   /me/credentials/:id/revoke`     撤销（body: RevokeCredentialBody，204）
 * - `POST   /me/credentials/:id/grants`    签发授权（body: CreateGrantBody）
 * - `DELETE /me/credentials/:id/grants/:grantId` 撤销授权（204）
 *
 * 注意：后端当前**没有**授权列表端点（R39 交付面仅签发/撤销），见 GrantsDrawer 说明。
 */

/** 凭据形态（后端 `CREDENTIAL_KINDS` 封闭枚举）。 */
export type CredentialKind = 'oauth2' | 'api_key' | 'basic';

/** 刷新状态（后端 `CredentialRefreshState`）。 */
export type CredentialRefreshState = 'none' | 'ok' | 'failed';

/** 授权主体类型（后端 `GRANT_SUBJECT_KINDS` 封闭枚举）。 */
export type GrantSubjectKind = 'user' | 'employee' | 'agent_session';

/** 凭据行状态过滤值（后端 status 查询参数封闭枚举）。 */
export type CredentialStatusFilter = 'active' | 'revoked' | 'expired';

/** 凭据行的掩码读面（对齐后端 `UserCredentialViewDto`，时间字段前端按 ISO 字符串处理）。 */
export interface UserCredential {
  id: string;
  /** 提供方键（小写标识，如 jira / smtp / openai）。 */
  providerKey: string;
  /** 用户自取的标签。 */
  label: string;
  kind: CredentialKind;
  /** 逐叶子掩码：键名保留、值恒为掩码串（永不回显明文）。 */
  payloadMasked: Record<string, unknown>;
  /** 提供方侧范围元数据（仅元数据，不参与本服务判定）；可为空。 */
  scopes: string[] | null;
  expiresAt: string | null;
  /** 服务端判定的「已过期」结论（前端不自行比时钟）。 */
  expired: boolean;
  refreshState: CredentialRefreshState;
  /** 版本号：轮换 / 撤销各 +1。 */
  version: number;
  revokedAt: string | null;
  revokeReason: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页信封（与全仓 `paginate` 同形：`list` / `items` 双键并存）。 */
export interface CredentialPage {
  list: UserCredential[];
  items: UserCredential[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 授权记录分页信封（与全仓 `paginate` 同形：`list` / `items` 双键并存）。 */
export interface CredentialGrantPage {
  list: CredentialGrant[];
  items: CredentialGrant[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 授权行的读面（对齐后端 `CredentialGrantViewDto`）。 */
export interface CredentialGrant {
  id: string;
  credentialId: string;
  subjectKind: GrantSubjectKind;
  subjectId: string;
  /** 规范化后的主机白名单（host[:port]）。 */
  allow: string[];
  expiresAt: string | null;
  expired: boolean;
  revokedAt: string | null;
  createdAt: string;
}

/** `POST /me/credentials` 请求体（对齐 `CreateUserCredentialDto`）。 */
export interface CreateCredentialBody {
  providerKey: string;
  label: string;
  kind: CredentialKind;
  /** 明文字段表：扁平对象，值全部是字符串；只在请求体里出现一次。 */
  payload: Record<string, string>;
  scopes?: string[];
  expiresAt?: string;
}

/** `POST /me/credentials/:id/rotate` 请求体（对齐 `RotateUserCredentialDto`）。 */
export interface RotateCredentialBody {
  /** 整份替换，不做逐键合并。 */
  payload: Record<string, string>;
  /** 省略 = 沿用原有效期。 */
  expiresAt?: string;
}

/** `POST /me/credentials/:id/revoke` 请求体（对齐 `RevokeUserCredentialDto`）。 */
export interface RevokeCredentialBody {
  reason?: string;
}

/** `POST /me/credentials/:id/grants` 请求体（对齐 `CreateCredentialGrantDto`）。 */
export interface CreateGrantBody {
  subjectKind: GrantSubjectKind;
  subjectId: string;
  /** 主机白名单：1..20 项，后端逐项校验形态。 */
  allow: string[];
  expiresAt?: string;
}
