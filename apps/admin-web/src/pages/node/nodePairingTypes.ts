/**
 * 个人节点两阶段配对审批与命令面零漂移治理类型契约。
 *
 * 与后端 `apps/admin-api/src/modules/node/dto/node-pairing.dto.ts` 及
 * `NodeResponseDto` 新增命令面字段一一对应；集中定义于页面目录并由
 * `src/api/nodePairing.ts` 做 `export type` 重导出，以保持 `check-web-type-drift` 零漂移。
 */
import type { NodeItem } from '../../api/nodes';

export const NODE_PAIRING_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'superseded',
  'expired',
] as const;

export type NodePairingStatus = (typeof NODE_PAIRING_STATUSES)[number];

export type ListNodePairingStatusFilter = NodePairingStatus | 'all';

export interface NodePairingRequestView {
  id: string;
  ownerUserId: number;
  deviceFingerprint: string;
  deviceName: string;
  platform: string;
  publicKeySha256: string | null;
  requestedCommands: string[];
  status: NodePairingStatus;
  expiresAt: string;
  reviewedByUserId: number | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  nodeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListNodePairingRequestsQuery {
  status?: ListNodePairingStatusFilter;
  deviceFingerprint?: string;
  ownerUserId?: number;
  limit?: number;
}

export interface CreateNodePairingRequestPayload {
  deviceFingerprint: string;
  deviceName: string;
  platform: string;
  publicKeySha256?: string;
  requestedCommands?: string[];
}

export interface NodePairingSubmitResponse {
  request: NodePairingRequestView;
  action: 'created' | 'refreshed' | 'superseded_and_created';
  supersededRequestId: string | null;
}

export interface ApproveNodePairingPayload {
  approvedCommands?: string[];
  reviewNote?: string;
}

export interface ApproveNodePairingResponse {
  request: NodePairingRequestView;
  nodeId: string;
  declaredCommands: string[];
  approvedCommands: string[];
  pendingCommands: string[];
  effectiveCommands: string[];
}

export interface RejectNodePairingPayload {
  reviewNote?: string;
}

export interface DeclareNodeSurfacePayload {
  declaredCommands: string[];
}

export interface ApproveNodeSurfacePayload {
  approveCommands?: string[];
  rejectCommands?: string[];
  revokeCommands?: string[];
  approveAll?: boolean;
  reviewNote?: string;
}

export interface NodeCommandSurfaceView {
  nodeId: string;
  deviceFingerprint: string;
  declaredCommands: string[];
  approvedCommands: string[];
  pendingCommands: string[];
  effectiveCommands: string[];
  platformAllowlist: string[];
  hasPendingDrift: boolean;
  surfaceReviewedAt: string | null;
}

/** 扩展既有生成类型 `NodeItem`：向后兼容 OpenAPI 类型重新生成前后的命令面字段。 */
export interface NodeCommandSurfaceFields {
  declaredCommands: string[];
  approvedCommands: string[];
  pendingCommands: string[];
  surfaceReviewedAt: string | null;
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/** 安全提取节点对象上的命令面治理字段（兼容未包含命令面字段的旧快照/测试 fixture）。 */
export function extractNodeSurfaceFields(node: NodeItem): NodeCommandSurfaceFields {
  const rec = node as unknown as Record<string, unknown>;
  return {
    declaredCommands: toStringArray(rec.declaredCommands),
    approvedCommands: toStringArray(rec.approvedCommands),
    pendingCommands: toStringArray(rec.pendingCommands),
    surfaceReviewedAt: typeof rec.surfaceReviewedAt === 'string' ? rec.surfaceReviewedAt : null,
  };
}
