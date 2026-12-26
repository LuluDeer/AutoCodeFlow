/**
 * W45-7（F4-b）持久化同类放行授权（Scoped Allow-Always）API 客户端。
 *
 * 后端路由前缀 `/api/agent/durable-approvals`（`client` 的 baseURL 已含 `/api`，
 * 此处统一传相对路径）。DTO 类型集中声明于面板模块并经 `export type` 重导出，
 * 保持 `src/api` 目录零新增手写类型声明（与 `check-web-type-drift` 守卫口径一致）。
 */
import { client } from './client';
import type {
  DurableApprovalListQuery,
  DurableApprovalListResponse,
  DurableApprovalScopeType,
  DurableApprovalStatus,
  DurableApprovalToolTier,
  DurableApprovalView,
  GrantDurableApprovalPayload,
  RevokeDurableApprovalPayload,
  RevokeDurableApprovalResponse,
} from '../pages/agent-grants/DurableApprovalsPanel';

export type {
  DurableApprovalListQuery,
  DurableApprovalListResponse,
  DurableApprovalScopeType,
  DurableApprovalStatus,
  DurableApprovalToolTier,
  DurableApprovalView,
  GrantDurableApprovalPayload,
  RevokeDurableApprovalPayload,
  RevokeDurableApprovalResponse,
};

/** 签发有界同类放行的默认最大可用次数（与后端 `DURABLE_APPROVAL_DEFAULT_MAX_USES` 对齐）。 */
export const DURABLE_APPROVAL_DEFAULT_MAX_USES = 20;

/** 签发有界同类放行的最大可用次数硬上限（与后端 `DURABLE_APPROVAL_MAX_USES_LIMIT` 对齐）。 */
export const DURABLE_APPROVAL_MAX_USES_LIMIT = 100;

/** 签发有界同类放行的默认有效时长（秒，1 小时）。 */
export const DURABLE_APPROVAL_DEFAULT_TTL_SECONDS = 3_600;

/** 签发有界同类放行的有效时长硬上限（秒，24 小时）。 */
export const DURABLE_APPROVAL_MAX_TTL_SECONDS = 86_400;

/** TTL 快捷预设（30 分钟 / 2 小时 / 8 小时 / 24 小时，单位：秒）。 */
export const DURABLE_APPROVAL_TTL_PRESETS = [1_800, 7_200, 28_800, 86_400] as const;

function buildListParams(
  query?: DurableApprovalListQuery,
): Record<string, string | number> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | number> = {};
  if (typeof query.page === 'number' && Number.isFinite(query.page) && query.page >= 1) {
    params.page = Math.floor(query.page);
  }
  if (
    typeof query.pageSize === 'number' &&
    Number.isFinite(query.pageSize) &&
    query.pageSize >= 1
  ) {
    params.pageSize = Math.floor(query.pageSize);
  }
  if (query.scopeType) {
    params.scopeType = query.scopeType;
  }
  const scopeId = query.scopeId?.trim();
  if (scopeId) {
    params.scopeId = scopeId;
  }
  const toolName = query.toolName?.trim();
  if (toolName) {
    params.toolName = toolName;
  }
  if (query.status) {
    params.status = query.status;
  }
  if (
    typeof query.grantedBy === 'number' &&
    Number.isFinite(query.grantedBy) &&
    query.grantedBy >= 1
  ) {
    params.grantedBy = Math.floor(query.grantedBy);
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * 分页查询持久化同类放行授权台账（ADMIN 全量，普通用户仅本人签发或有管理权的作用域）。
 * 读接口跳过全局 toast，由面板组件渲染内联错误与重试入口。
 */
export function listDurableApprovals(
  query?: DurableApprovalListQuery,
  signal?: AbortSignal,
): Promise<DurableApprovalListResponse> {
  return client.get<DurableApprovalListResponse>('/agent/durable-approvals', {
    params: buildListParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * 签发有界持久化同类放行票据（最多 100 次、最长 24 小时；拒绝 dangerous 跨会话与危险 shell 参数）。
 */
export function grantDurableApproval(
  payload: GrantDurableApprovalPayload,
): Promise<DurableApprovalView> {
  const body: GrantDurableApprovalPayload = {
    scopeType: payload.scopeType,
    scopeId: payload.scopeId.trim(),
    toolName: payload.toolName.trim(),
  };
  if (payload.args !== undefined) {
    body.args = payload.args;
  }
  if (payload.maxUses !== undefined) {
    body.maxUses = payload.maxUses;
  }
  if (payload.ttlSeconds !== undefined) {
    body.ttlSeconds = payload.ttlSeconds;
  }
  if (payload.expiresAt !== undefined) {
    body.expiresAt = payload.expiresAt;
  }
  if (payload.policyFingerprint !== undefined) {
    body.policyFingerprint = payload.policyFingerprint;
  }
  if (payload.toolTier !== undefined) {
    body.toolTier = payload.toolTier;
  }
  const trimmedReason = payload.reason?.trim();
  if (trimmedReason) {
    body.reason = trimmedReason;
  }
  return client.post<DurableApprovalView>('/agent/durable-approvals', body);
}

/**
 * 撤销指定持久化审批票据（签发人、作用域属主或 ADMIN 可操作，幂等）。
 */
export function revokeDurableApproval(
  id: string,
  body?: RevokeDurableApprovalPayload,
): Promise<RevokeDurableApprovalResponse> {
  const trimmedReason = body?.reason?.trim();
  const payload: RevokeDurableApprovalPayload = trimmedReason
    ? { reason: trimmedReason }
    : {};
  return client.post<RevokeDurableApprovalResponse>(
    `/agent/durable-approvals/${encodeURIComponent(id.trim())}/revoke`,
    payload,
  );
}

export const durableApprovalsApi = {
  list: listDurableApprovals,
  grant: grantDurableApproval,
  revoke: revokeDurableApproval,
};
