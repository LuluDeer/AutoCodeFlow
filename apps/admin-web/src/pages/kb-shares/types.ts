/** W16-7 知识库外部分享前端类型（集中在页面目录，避免 src/api 手写类型漂移）。 */

export type KbShareStatus = 'active' | 'expired' | 'revoked';

export interface KbShareItem {
  id: string;
  docId: string;
  titleSnapshot: string;
  ttlDays: number;
  expiresAt: string;
  revokedAt: string | null;
  status: KbShareStatus;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbShareListResponse {
  items: KbShareItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface KbShareCreateResponse {
  link: KbShareItem;
  token: string;
  url: string;
}

export interface KbSharePublicSnapshot {
  title: string;
  content: string;
  expiresAt: string;
}

export interface CreateKbSharePayload {
  docId: string;
  ttlDays?: number;
}

export interface ListKbSharesQuery {
  page?: number;
  pageSize?: number;
  docId?: string;
}
