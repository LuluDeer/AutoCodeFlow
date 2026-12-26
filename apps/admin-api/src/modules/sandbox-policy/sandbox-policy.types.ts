/**
 * W45-9（r78 K3）：沙箱姿态策略化与审计回传域类型常量。
 */

export const SANDBOX_SCOPE_TYPES = [
  "global",
  "project",
  "employee",
  "capability",
] as const;
export type SandboxScopeType = (typeof SANDBOX_SCOPE_TYPES)[number];

export const SANDBOX_MODES = [
  "strict_confined",
  "workspace_only",
  "standard",
  "disabled",
] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];

export const SANDBOX_NETWORK_MODES = [
  "none",
  "allowlist",
  "unrestricted",
] as const;
export type SandboxNetworkMode = (typeof SANDBOX_NETWORK_MODES)[number];

export const SANDBOX_AUDIT_EVENT_KINDS = [
  "fs_denied",
  "cmd_denied",
  "net_denied",
  "sandbox_unavailable",
  "policy_applied",
] as const;
export type SandboxAuditEventKind = (typeof SANDBOX_AUDIT_EVENT_KINDS)[number];

export const SANDBOX_AUDIT_ACTIONS = ["blocked", "warned", "allowed"] as const;
export type SandboxAuditAction = (typeof SANDBOX_AUDIT_ACTIONS)[number];

/** 作用域优先级权重（数值越大优先级越高：capability > employee > project > global）。 */
export const SANDBOX_SCOPE_PRIORITY: Readonly<
  Record<SandboxScopeType, number>
> = {
  global: 1,
  project: 2,
  employee: 3,
  capability: 4,
};

/** 沙箱隔离级别严格度权重（数值越大越严格：strict_confined > workspace_only > standard > disabled）。 */
export const SANDBOX_MODE_STRICTNESS: Readonly<Record<SandboxMode, number>> = {
  disabled: 0,
  standard: 1,
  workspace_only: 2,
  strict_confined: 3,
};

/** 出站网络模式严格度权重（数值越大越严格：none > allowlist > unrestricted）。 */
export const SANDBOX_NETWORK_STRICTNESS: Readonly<
  Record<SandboxNetworkMode, number>
> = {
  unrestricted: 0,
  allowlist: 1,
  none: 2,
};

export interface ResolveSandboxPolicyInput {
  projectId?: string | null;
  employeeId?: string | null;
  capabilityId?: string | null;
}

export interface AppliedSandboxPolicyRef {
  id: string;
  name: string;
  scopeType: SandboxScopeType;
  scopeId: string | null;
  mode: SandboxMode;
  networkMode: SandboxNetworkMode;
  failClosedWhenUnavailable: boolean;
}

export interface EffectiveSandboxPolicySnapshot {
  mode: SandboxMode;
  failClosedWhenUnavailable: boolean;
  allowedReadPaths: string[];
  allowedWritePaths: string[];
  deniedCommands: string[];
  networkMode: SandboxNetworkMode;
  allowedHosts: string[];
  maxMemoryMb: number | null;
  maxCpuSeconds: number | null;
  hasMatchedPolicy: boolean;
  primaryPolicyId: string | null;
  matchedScopes: SandboxScopeType[];
  appliedPolicies: AppliedSandboxPolicyRef[];
  scopeContext: {
    projectId: string | null;
    employeeId: string | null;
    capabilityId: string | null;
  };
  snapshotHash: string;
  resolvedAt: string;
}

export interface SandboxAuditSummary {
  total: number;
  byAction: Record<SandboxAuditAction, number>;
  byEventKind: Record<SandboxAuditEventKind, number>;
}
