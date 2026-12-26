/**
 * 受治理虚拟模型预设（Model Presets）前端契约类型定义。
 *
 * 与后端 `apps/admin-api/src/modules/model-presets/dto/model-presets.dto.ts`
 * 及 `model-presets.types.ts` 保持字段级 100% 对齐。
 */
import type {
  ModelPresetAccessReasonCode,
  ModelPresetLockableParam,
  ModelPresetReasoningEffort,
} from '../../api/modelPresets';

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

export interface ModelPresetView extends ModelPresetSnapshot {
  id: string;
  version: number;
  createdByUserId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ModelPresetListResponse {
  items: ModelPresetView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AvailableModelPresetView {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  baseModelRef: string;
  params: ModelPresetParams;
  systemPromptPrefix: string | null;
  boundKbDocIds: string[];
  guardrailProfileId: string | null;
  version: number;
  accessReasonCode: ModelPresetAccessReasonCode;
  accessMatchedRules: string[];
  updatedAt: string;
}

export interface AvailableModelPresetListResponse {
  items: AvailableModelPresetView[];
  total: number;
}

export interface ModelPresetVersionView {
  id: string;
  presetId: string;
  version: number;
  snapshot: ModelPresetSnapshot;
  commitMessage: string | null;
  authorUserId: number | null;
  createdAt: string;
}

export interface ModelPresetVersionListResponse {
  presetId: string;
  currentVersion: number;
  items: ModelPresetVersionView[];
  total: number;
}

export interface EvaluatedAccessSubject {
  userId: string | null;
  role: string | null;
  projectIds: string[];
  scimGroupIds: string[];
}

export interface CheckModelPresetAccessPayload {
  userId?: string;
  role?: string;
  projectIds?: string[];
  scimGroupIds?: string[];
  resolveUserMemberships?: boolean;
}

export interface CheckModelPresetAccessResponse {
  presetId: string;
  slug: string;
  presetEnabled: boolean;
  allowed: boolean;
  reasonCode: ModelPresetAccessReasonCode;
  reason: string;
  matchedRules: string[];
  wouldBeAllowedIfEnabled: boolean;
  resolvedFromDirectory: boolean;
  evaluatedSubject: EvaluatedAccessSubject;
}

export interface DeleteModelPresetResponse {
  deleted: boolean;
  id: string;
  slug: string;
}

export interface ListModelPresetsQuery {
  search?: string;
  enabled?: boolean;
  page?: number;
  pageSize?: number;
}

export interface AvailableModelPresetsQuery {
  search?: string;
}

export interface CreateModelPresetPayload {
  slug: string;
  displayName: string;
  description?: string | null;
  baseModelRef: string;
  params?: ModelPresetParams;
  systemPromptPrefix?: string | null;
  boundKbDocIds?: string[];
  guardrailProfileId?: string | null;
  accessGrants?: ModelPresetAccessGrants;
  enabled?: boolean;
  commitMessage?: string | null;
}

export interface UpdateModelPresetPayload {
  slug?: string;
  displayName?: string;
  description?: string | null;
  baseModelRef?: string;
  params?: ModelPresetParams;
  systemPromptPrefix?: string | null;
  boundKbDocIds?: string[];
  guardrailProfileId?: string | null;
  accessGrants?: ModelPresetAccessGrants;
  enabled?: boolean;
  commitMessage?: string | null;
}

export interface RestoreModelPresetVersionPayload {
  commitMessage?: string;
}
