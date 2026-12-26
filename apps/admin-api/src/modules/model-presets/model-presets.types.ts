/**
 * 受治理虚拟模型预设（Model Presets）与细粒度访问控制领域类型定义。
 *
 * 约定：所有值域常量使用 `as const` 元组（而非 TS `enum` 或 `as const` 对象），
 * 与 PostgreSQL `varchar` + `CHECK` 列和静态枚举漂移守卫保持一致。
 */

export const MODEL_PRESET_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
] as const;
export type ModelPresetReasoningEffort =
  (typeof MODEL_PRESET_REASONING_EFFORTS)[number];

export const MODEL_PRESET_LOCKABLE_PARAMS = [
  "temperature",
  "maxTokens",
  "reasoningEffort",
] as const;
export type ModelPresetLockableParam =
  (typeof MODEL_PRESET_LOCKABLE_PARAMS)[number];

export const MODEL_PRESET_ACCESS_REASON_CODES = [
  "preset_disabled",
  "admin_bypass",
  "denied_by_user",
  "denied_by_role",
  "allowed_by_user",
  "allowed_by_project",
  "allowed_by_group",
  "allowed_by_role",
  "allowed_by_public_to_org",
  "default_deny",
] as const;
export type ModelPresetAccessReasonCode =
  (typeof MODEL_PRESET_ACCESS_REASON_CODES)[number];

export const MODEL_PRESET_SYSTEM_PROMPT_MAX_LENGTH = 4000;
export const MODEL_PRESET_MAX_BOUND_KB_DOCS = 100;
export const MODEL_PRESET_MAX_TOKENS_CAP = 2_000_000;

export interface ModelPresetParams {
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ModelPresetReasoningEffort;
  lockedParams?: ModelPresetLockableParam[];
}

export interface ModelPresetAccessGrants {
  publicToOrg?: boolean;
  allowRoles?: string[];
  allowProjectIds?: string[];
  allowGroupIds?: string[];
  allowUserIds?: string[];
  denyUserIds?: string[];
  denyRoles?: string[];
}

export interface ModelPresetSnapshot {
  slug: string;
  displayName: string;
  description: string | null;
  baseModelRef: string;
  params: ModelPresetParams;
  systemPromptPrefix: string | null;
  boundKbDocIds: string[];
  guardrailProfileId: string | null;
  accessGrants: ModelPresetAccessGrants;
  enabled: boolean;
}

export interface AccessSubjectContext {
  userId?: string | number | null;
  role?: string | null;
  projectIds?: readonly string[];
  scimGroupIds?: readonly string[];
}

export interface NormalizedAccessSubject {
  userId: string | null;
  role: string | null;
  projectIds: string[];
  scimGroupIds: string[];
}

export interface ModelPresetAccessDecision {
  allowed: boolean;
  reasonCode: ModelPresetAccessReasonCode;
  reason: string;
  matchedRules: string[];
  evaluatedSubject: NormalizedAccessSubject;
}
