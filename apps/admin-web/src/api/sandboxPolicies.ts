/**
 * W45-9 沙箱姿态策略、最严交集合成预演与拦截审计 API 客户端。
 *
 * 后端路由前缀 `/api/sandbox-policies`（`client` 的 baseURL 已含 `/api`，
 * 此处仅传相对路径）。视图与载荷接口定义在页面模块并经 `export type` 重导出，
 * 保持与 `check-web-type-drift` 守卫口径一致。
 */
import { client } from './client';
import type {
  AppliedSandboxPolicyRef,
  CreateSandboxPolicyPayload,
  EffectiveSandboxPolicy,
  ListSandboxAuditEventsQuery,
  ListSandboxPoliciesQuery,
  ResolveSandboxPolicyPayload,
  SandboxAuditActionCounts,
  SandboxAuditEventListResponse,
  SandboxAuditEventView,
  SandboxAuditKindCounts,
  SandboxAuditSummary,
  SandboxPolicyListResponse,
  SandboxPolicyView,
  SandboxScopeContext,
  UpdateSandboxPolicyPayload,
} from '../pages/sandbox-policies/SandboxPoliciesPage';

export const SANDBOX_SCOPE_TYPES = [
  'global',
  'project',
  'employee',
  'capability',
] as const;
export type SandboxScopeType = (typeof SANDBOX_SCOPE_TYPES)[number];

export const SANDBOX_MODES = [
  'strict_confined',
  'workspace_only',
  'standard',
  'disabled',
] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];

export const SANDBOX_NETWORK_MODES = [
  'none',
  'allowlist',
  'unrestricted',
] as const;
export type SandboxNetworkMode = (typeof SANDBOX_NETWORK_MODES)[number];

export const SANDBOX_AUDIT_EVENT_KINDS = [
  'fs_denied',
  'cmd_denied',
  'net_denied',
  'sandbox_unavailable',
  'policy_applied',
] as const;
export type SandboxAuditEventKind = (typeof SANDBOX_AUDIT_EVENT_KINDS)[number];

export const SANDBOX_AUDIT_ACTIONS = ['blocked', 'warned', 'allowed'] as const;
export type SandboxAuditAction = (typeof SANDBOX_AUDIT_ACTIONS)[number];

export type {
  AppliedSandboxPolicyRef,
  CreateSandboxPolicyPayload,
  EffectiveSandboxPolicy,
  ListSandboxAuditEventsQuery,
  ListSandboxPoliciesQuery,
  ResolveSandboxPolicyPayload,
  SandboxAuditActionCounts,
  SandboxAuditEventListResponse,
  SandboxAuditEventView,
  SandboxAuditKindCounts,
  SandboxAuditSummary,
  SandboxPolicyListResponse,
  SandboxPolicyView,
  SandboxScopeContext,
  UpdateSandboxPolicyPayload,
};

/** 分页查询沙箱姿态策略列表（ADMIN）。 */
export function listSandboxPolicies(
  params: ListSandboxPoliciesQuery = {},
  signal?: AbortSignal,
): Promise<SandboxPolicyListResponse> {
  return client.get<SandboxPolicyListResponse>('/sandbox-policies', {
    params,
    signal,
  });
}

/** 查询单条沙箱姿态策略详情（ADMIN）。 */
export function getSandboxPolicy(
  id: string,
  signal?: AbortSignal,
): Promise<SandboxPolicyView> {
  return client.get<SandboxPolicyView>(
    `/sandbox-policies/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** 创建沙箱姿态策略（ADMIN）。 */
export function createSandboxPolicy(
  body: CreateSandboxPolicyPayload,
): Promise<SandboxPolicyView> {
  return client.post<SandboxPolicyView>('/sandbox-policies', body);
}

/** 更新沙箱姿态策略（ADMIN）。未传字段保持原值。 */
export function updateSandboxPolicy(
  id: string,
  body: UpdateSandboxPolicyPayload,
): Promise<SandboxPolicyView> {
  return client.patch<SandboxPolicyView>(
    `/sandbox-policies/${encodeURIComponent(id)}`,
    body,
  );
}

/** 删除沙箱姿态策略（ADMIN）；不影响历史审计流水。 */
export function deleteSandboxPolicy(id: string): Promise<void> {
  return client.delete<void>(`/sandbox-policies/${encodeURIComponent(id)}`);
}

/** 预览项目 + 数字员工 + 能力组合下的最严交集合成策略（ADMIN）。 */
export function resolveSandboxPolicy(
  body: ResolveSandboxPolicyPayload,
  signal?: AbortSignal,
): Promise<EffectiveSandboxPolicy> {
  return client.post<EffectiveSandboxPolicy>('/sandbox-policies/resolve', body, {
    signal,
  });
}

/** 分页查询沙箱拦截与生效审计流水及汇总计数（ADMIN）。 */
export function listSandboxAuditEvents(
  params: ListSandboxAuditEventsQuery = {},
  signal?: AbortSignal,
): Promise<SandboxAuditEventListResponse> {
  return client.get<SandboxAuditEventListResponse>(
    '/sandbox-policies/audit-events',
    { params, signal },
  );
}

export const sandboxPoliciesApi = {
  listPolicies: listSandboxPolicies,
  getPolicy: getSandboxPolicy,
  createPolicy: createSandboxPolicy,
  updatePolicy: updateSandboxPolicy,
  deletePolicy: deleteSandboxPolicy,
  resolvePolicy: resolveSandboxPolicy,
  listAuditEvents: listSandboxAuditEvents,
};
