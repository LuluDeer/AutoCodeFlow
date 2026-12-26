/**
 * 个人节点两阶段配对审批与命令面零漂移治理 API 客户端。
 *
 * 后端路由契约（`apps/admin-api/src/modules/node/node-pairing.controller.ts`，
 * `client` 的 baseURL 已含 `/api`，响应拦截器已拆信封）：
 * - `GET  /api/nodes/pairing-requests`
 * - `POST /api/nodes/pairing-requests`
 * - `POST /api/nodes/pairing-requests/:id/approve`
 * - `POST /api/nodes/pairing-requests/:id/reject`
 * - `GET  /api/nodes/:id/surface`
 * - `POST /api/nodes/:id/declare-surface`
 * - `POST /api/nodes/:id/approve-surface`
 *
 * 类型策略：遵循 `check-web-type-drift` 守卫，所有契约类型定义在
 * `pages/node/nodePairingTypes.ts`，本文件仅做 `export type` 重导出。
 */
import type { AxiosRequestConfig } from 'axios';
import { client } from './client';
import type {
  ApproveNodePairingPayload,
  ApproveNodePairingResponse,
  ApproveNodeSurfacePayload,
  CreateNodePairingRequestPayload,
  DeclareNodeSurfacePayload,
  ListNodePairingRequestsQuery,
  ListNodePairingStatusFilter,
  NodeCommandSurfaceFields,
  NodeCommandSurfaceView,
  NodePairingRequestView,
  NodePairingStatus,
  NodePairingSubmitResponse,
  RejectNodePairingPayload,
} from '../pages/node/nodePairingTypes';

export type {
  ApproveNodePairingPayload,
  ApproveNodePairingResponse,
  ApproveNodeSurfacePayload,
  CreateNodePairingRequestPayload,
  DeclareNodeSurfacePayload,
  ListNodePairingRequestsQuery,
  ListNodePairingStatusFilter,
  NodeCommandSurfaceFields,
  NodeCommandSurfaceView,
  NodePairingRequestView,
  NodePairingStatus,
  NodePairingSubmitResponse,
  RejectNodePairingPayload,
};

function compactPairingQuery(
  query?: ListNodePairingRequestsQuery,
): Record<string, string | number> | undefined {
  if (!query) return undefined;
  const out: Record<string, string | number> = {};
  if (query.status) out.status = query.status;
  const fp = query.deviceFingerprint?.trim();
  if (fp) out.deviceFingerprint = fp;
  if (typeof query.ownerUserId === 'number' && Number.isFinite(query.ownerUserId) && query.ownerUserId >= 1) {
    out.ownerUserId = Math.trunc(query.ownerUserId);
  }
  if (typeof query.limit === 'number' && Number.isFinite(query.limit)) {
    out.limit = Math.min(200, Math.max(1, Math.trunc(query.limit)));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizePairingRequestList(raw: unknown): NodePairingRequestView[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [];
  return list
    .filter(
      (item): item is Record<string, unknown> =>
        item !== null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string',
    )
    .map((item) => ({
      id: String(item.id),
      ownerUserId: typeof item.ownerUserId === 'number' ? item.ownerUserId : 0,
      deviceFingerprint: typeof item.deviceFingerprint === 'string' ? item.deviceFingerprint : '',
      deviceName: typeof item.deviceName === 'string' ? item.deviceName : '',
      platform: typeof item.platform === 'string' ? item.platform : '',
      publicKeySha256: typeof item.publicKeySha256 === 'string' ? item.publicKeySha256 : null,
      requestedCommands: Array.isArray(item.requestedCommands)
        ? item.requestedCommands.filter((c): c is string => typeof c === 'string')
        : [],
      status: (typeof item.status === 'string' ? item.status : 'pending') as NodePairingStatus,
      expiresAt: typeof item.expiresAt === 'string' ? item.expiresAt : '',
      reviewedByUserId: typeof item.reviewedByUserId === 'number' ? item.reviewedByUserId : null,
      reviewedAt: typeof item.reviewedAt === 'string' ? item.reviewedAt : null,
      reviewNote: typeof item.reviewNote === 'string' ? item.reviewNote : null,
      nodeId: typeof item.nodeId === 'string' ? item.nodeId : null,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    }));
}

/** GET /api/nodes/pairing-requests — 查询配对请求列表。 */
export async function listNodePairingRequests(
  query?: ListNodePairingRequestsQuery,
  signal?: AbortSignal,
  feedback?: Pick<AxiosRequestConfig, 'skipGlobalToast'>,
): Promise<NodePairingRequestView[]> {
  const raw = await client.get<unknown>('/nodes/pairing-requests', {
    params: compactPairingQuery(query),
    ...(signal ? { signal } : {}),
    ...feedback,
  });
  return normalizePairingRequestList(raw);
}

/** POST /api/nodes/pairing-requests — 提交或滑动续期设备配对请求。 */
export function createNodePairingRequest(
  payload: CreateNodePairingRequestPayload,
  signal?: AbortSignal,
): Promise<NodePairingSubmitResponse> {
  const body: CreateNodePairingRequestPayload = {
    deviceFingerprint: payload.deviceFingerprint.trim(),
    deviceName: payload.deviceName.trim(),
    platform: payload.platform.trim(),
  };
  const sha = payload.publicKeySha256?.trim();
  if (sha) body.publicKeySha256 = sha;
  if (Array.isArray(payload.requestedCommands)) {
    body.requestedCommands = payload.requestedCommands;
  }
  return client.post<NodePairingSubmitResponse>(
    '/nodes/pairing-requests',
    body,
    signal ? { signal } : undefined,
  );
}

/** POST /api/nodes/pairing-requests/:id/approve — 批准配对并固化初始命令子集。 */
export function approveNodePairingRequest(
  id: string,
  payload?: ApproveNodePairingPayload,
): Promise<ApproveNodePairingResponse> {
  const body: ApproveNodePairingPayload = {};
  if (Array.isArray(payload?.approvedCommands)) {
    body.approvedCommands = payload.approvedCommands;
  }
  const note = payload?.reviewNote?.trim();
  if (note) body.reviewNote = note;
  return client.post<ApproveNodePairingResponse>(
    `/nodes/pairing-requests/${encodeURIComponent(id.trim())}/approve`,
    body,
  );
}

/** POST /api/nodes/pairing-requests/:id/reject — 拒绝设备配对申请。 */
export function rejectNodePairingRequest(
  id: string,
  payload?: RejectNodePairingPayload,
): Promise<NodePairingRequestView> {
  const body: RejectNodePairingPayload = {};
  const note = payload?.reviewNote?.trim();
  if (note) body.reviewNote = note;
  return client.post<NodePairingRequestView>(
    `/nodes/pairing-requests/${encodeURIComponent(id.trim())}/reject`,
    body,
  );
}

/** GET /api/nodes/:id/surface — 读取节点命令面与三方交集生效集合。 */
export function getNodeCommandSurface(
  nodeId: string,
  signal?: AbortSignal,
  feedback?: Pick<AxiosRequestConfig, 'skipGlobalToast'>,
): Promise<NodeCommandSurfaceView> {
  return client.get<NodeCommandSurfaceView>(
    `/nodes/${encodeURIComponent(nodeId.trim())}/surface`,
    {
      ...(signal ? { signal } : {}),
      ...feedback,
    },
  );
}

/** POST /api/nodes/:id/declare-surface — 上报节点升级后的完整命令面声明。 */
export function declareNodeSurface(
  nodeId: string,
  payload: DeclareNodeSurfacePayload,
): Promise<NodeCommandSurfaceView> {
  return client.post<NodeCommandSurfaceView>(
    `/nodes/${encodeURIComponent(nodeId.trim())}/declare-surface`,
    { declaredCommands: payload.declaredCommands },
  );
}

/** POST /api/nodes/:id/approve-surface — 批准/拒绝待决命令面或回收已批命令。 */
export function approveNodeSurface(
  nodeId: string,
  payload: ApproveNodeSurfacePayload,
): Promise<NodeCommandSurfaceView> {
  const body: ApproveNodeSurfacePayload = {};
  if (Array.isArray(payload.approveCommands)) {
    body.approveCommands = payload.approveCommands;
  }
  if (Array.isArray(payload.rejectCommands)) {
    body.rejectCommands = payload.rejectCommands;
  }
  if (Array.isArray(payload.revokeCommands)) {
    body.revokeCommands = payload.revokeCommands;
  }
  if (typeof payload.approveAll === 'boolean') {
    body.approveAll = payload.approveAll;
  }
  const note = payload.reviewNote?.trim();
  if (note) body.reviewNote = note;
  return client.post<NodeCommandSurfaceView>(
    `/nodes/${encodeURIComponent(nodeId.trim())}/approve-surface`,
    body,
  );
}

export const nodePairingApi = {
  listRequests: listNodePairingRequests,
  createRequest: createNodePairingRequest,
  approveRequest: approveNodePairingRequest,
  rejectRequest: rejectNodePairingRequest,
  getSurface: getNodeCommandSurface,
  declareSurface: declareNodeSurface,
  approveSurface: approveNodeSurface,
};
