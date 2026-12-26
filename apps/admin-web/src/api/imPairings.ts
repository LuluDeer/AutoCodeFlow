import { client } from './client';
import {
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRoutePlatform,
} from './channelRoutes';
import type { ProjectRole } from './projects';

/**
 * IM 渠道自服务配对码审批与身份绑定即时撤销前端 API 契约。
 *
 * 后端来源：
 *  - `apps/admin-api/src/modules/im-identity/im-pairing.controller.ts` (`/api/im-identity/pairings*`)
 *  - `apps/admin-api/src/modules/im-identity/im-identity.controller.ts` (`/api/im-identity`, `DELETE /api/im-identity/bindings/:id`)
 *
 * 复用 `CHANNEL_ROUTE_PLATFORMS` 保持与后端 `IM_PAIRING_PLATFORMS` 同源。
 */
export const IM_PAIRING_PLATFORMS = CHANNEL_ROUTE_PLATFORMS;
export type ImPairingPlatform = ChannelRoutePlatform;

export const IM_PAIRING_STATUSES = [
  'pending',
  'approved',
  'denied',
  'expired',
] as const;
export type ImPairingStatus = (typeof IM_PAIRING_STATUSES)[number];

export const IM_PAIRING_LIST_STATUS_FILTERS = [
  ...IM_PAIRING_STATUSES,
  'all',
] as const;
export type ImPairingListStatusFilter =
  (typeof IM_PAIRING_LIST_STATUS_FILTERS)[number];

export const IM_PAIRING_LIST_DEFAULT_LIMIT = 50;
export const IM_PAIRING_LIST_MAX_LIMIT = 200;

export interface ImPairingRequestView {
  id: string;
  code: string;
  platform: ImPairingPlatform;
  externalSenderId: string;
  senderDisplay: string | null;
  channelId: string | null;
  status: ImPairingStatus;
  expiresAt: string;
  targetUserId: number | null;
  reviewedByUserId: number | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImIdentityBindingView {
  id: string;
  platform: ImPairingPlatform;
  imSenderId: string;
  platformUserId: number | null;
  projectId: string | null;
  projectRole: ProjectRole | null;
  verified: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IssueImPairingPayload {
  platform: ImPairingPlatform;
  externalSenderId: string;
  senderDisplay?: string;
  channelId?: string;
}

export interface IssueImPairingResponse {
  pairing: ImPairingRequestView;
  reused: boolean;
  ttlSeconds: number;
  replyText: string;
}

export interface ListImPairingsQuery {
  status?: ImPairingListStatusFilter;
  platform?: ImPairingPlatform;
  limit?: number;
}

export interface ImPairingListResponse {
  items: ImPairingRequestView[];
  total: number;
  expiredMarked: number;
}

export interface ApproveImPairingPayload {
  targetUserId: number;
  projectId?: string;
  projectRole?: ProjectRole;
  note?: string;
}

export interface ApproveImPairingResponse {
  pairing: ImPairingRequestView;
  binding: ImIdentityBindingView;
}

export interface DenyImPairingPayload {
  note?: string;
}

export interface RevokeImBindingResponse {
  revoked: boolean;
  id: string;
  platform: ImPairingPlatform;
  imSenderId: string;
  platformUserId: number | null;
}

function compactQuery(
  query?: ListImPairingsQuery,
): Record<string, string | number> | undefined {
  if (!query) return undefined;
  const out: Record<string, string | number> = {};
  if (query.status) out.status = query.status;
  if (query.platform) out.platform = query.platform;
  if (typeof query.limit === 'number' && Number.isFinite(query.limit)) {
    out.limit = Math.min(
      IM_PAIRING_LIST_MAX_LIMIT,
      Math.max(1, Math.trunc(query.limit)),
    );
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function trimOptional(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** POST /api/im-identity/pairings/issue — 签发或幂等复用 10 分钟一次性配对码。 */
export function issueImPairing(
  payload: IssueImPairingPayload,
): Promise<IssueImPairingResponse> {
  const body: IssueImPairingPayload = {
    platform: payload.platform,
    externalSenderId: payload.externalSenderId.trim(),
  };
  const senderDisplay = trimOptional(payload.senderDisplay);
  if (senderDisplay) body.senderDisplay = senderDisplay;
  const channelId = trimOptional(payload.channelId);
  if (channelId) body.channelId = channelId;
  return client.post<IssueImPairingResponse>('/im-identity/pairings/issue', body);
}

/** GET /api/im-identity/pairings — 列出配对请求并自动收敛超时 pending 记录（ADMIN）。 */
export function listImPairings(
  query?: ListImPairingsQuery,
  signal?: AbortSignal,
): Promise<ImPairingListResponse> {
  return client.get<ImPairingListResponse>('/im-identity/pairings', {
    params: compactQuery(query),
    signal,
  });
}

/** POST /api/im-identity/pairings/:code/approve — 审批通过并原子绑定平台用户（ADMIN）。 */
export function approveImPairing(
  code: string,
  payload: ApproveImPairingPayload,
): Promise<ApproveImPairingResponse> {
  const body: ApproveImPairingPayload = {
    targetUserId: Math.trunc(payload.targetUserId),
  };
  const projectId = trimOptional(payload.projectId);
  if (projectId) body.projectId = projectId;
  if (payload.projectRole) body.projectRole = payload.projectRole;
  const note = trimOptional(payload.note);
  if (note) body.note = note;
  return client.post<ApproveImPairingResponse>(
    `/im-identity/pairings/${encodeURIComponent(code.trim())}/approve`,
    body,
  );
}

/** POST /api/im-identity/pairings/:code/deny — 拒绝待审批配对请求（ADMIN）。 */
export function denyImPairing(
  code: string,
  payload?: DenyImPairingPayload,
): Promise<ImPairingRequestView> {
  const body: DenyImPairingPayload = {};
  const note = trimOptional(payload?.note);
  if (note) body.note = note;
  return client.post<ImPairingRequestView>(
    `/im-identity/pairings/${encodeURIComponent(code.trim())}/deny`,
    body,
  );
}

/** GET /api/im-identity — 列出当前生效的 IM 身份绑定（ADMIN）。 */
export function listImBindings(
  signal?: AbortSignal,
): Promise<ImIdentityBindingView[]> {
  return client.get<ImIdentityBindingView[]>('/im-identity', { signal });
}

/** DELETE /api/im-identity/bindings/:id — 即时撤销已绑定的 IM 身份映射（ADMIN）。 */
export function revokeImBinding(id: string): Promise<RevokeImBindingResponse> {
  return client.delete<RevokeImBindingResponse>(
    `/im-identity/bindings/${encodeURIComponent(id.trim())}`,
  );
}
