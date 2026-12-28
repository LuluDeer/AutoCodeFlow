/**
 * 受治理虚拟模型预设与角色/项目/SCIM 组 RBAC 访问控制 API 客户端（`/api/model-presets`）。
 *
 * `client` baseURL 已含 `/api`，此处统一使用相对路径；所有对象契约接口定义在
 * `pages/model-presets/types.ts`，避免在 `src/api/*.ts` 新增手写顶层 interface 漂移账。
 */
import { client } from './client';
import type {
  AvailableModelPresetListResponse,
  AvailableModelPresetsQuery,
  CheckModelPresetAccessPayload,
  CheckModelPresetAccessResponse,
  CreateModelPresetPayload,
  DeleteModelPresetResponse,
  ListModelPresetsQuery,
  ModelPresetListResponse,
  ModelPresetVersionListResponse,
  ModelPresetView,
  RestoreModelPresetVersionPayload,
  UpdateModelPresetPayload,
} from '../pages/model-presets/types';

export type {
  AvailableModelPresetListResponse,
  AvailableModelPresetView,
  AvailableModelPresetsQuery,
  CheckModelPresetAccessPayload,
  CheckModelPresetAccessResponse,
  CreateModelPresetPayload,
  DeleteModelPresetResponse,
  EvaluatedAccessSubject,
  ListModelPresetsQuery,
  ModelPresetAccessGrants,
  ModelPresetListResponse,
  ModelPresetParams,
  ModelPresetSnapshot,
  ModelPresetVersionListResponse,
  ModelPresetVersionView,
  ModelPresetView,
  RestoreModelPresetVersionPayload,
  UpdateModelPresetPayload,
} from '../pages/model-presets/types';

/** 推理强度档位枚举元组（与后端 `MODEL_PRESET_REASONING_EFFORTS` 一致）。 */
export const MODEL_PRESET_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ModelPresetReasoningEffort =
  (typeof MODEL_PRESET_REASONING_EFFORTS)[number];

/** 可锁定推理参数键元组（与后端 `MODEL_PRESET_LOCKABLE_PARAMS` 一致）。 */
export const MODEL_PRESET_LOCKABLE_PARAMS = [
  'temperature',
  'maxTokens',
  'reasoningEffort',
] as const;
export type ModelPresetLockableParam =
  (typeof MODEL_PRESET_LOCKABLE_PARAMS)[number];

/** 访问评估决策码元组（与后端 `MODEL_PRESET_ACCESS_REASON_CODES` 一致）。 */
export const MODEL_PRESET_ACCESS_REASON_CODES = [
  'preset_disabled',
  'admin_bypass',
  'denied_by_user',
  'denied_by_role',
  'allowed_by_user',
  'allowed_by_project',
  'allowed_by_group',
  'allowed_by_role',
  'allowed_by_public_to_org',
  'default_deny',
] as const;
export type ModelPresetAccessReasonCode =
  (typeof MODEL_PRESET_ACCESS_REASON_CODES)[number];

const PRESETS_BASE = '/model-presets';

/** 1. 管理端分页查询全部虚拟模型预设（ADMIN）。 */
export function listModelPresets(
  query: ListModelPresetsQuery = {},
  signal?: AbortSignal,
): Promise<ModelPresetListResponse> {
  return client.get<ModelPresetListResponse>(PRESETS_BASE, {
    params: query,
    signal,
  });
}

/** 2. 查询当前登录成员有权使用的已启用虚拟模型预设清单（ADMIN / USER）。 */
export function listAvailableModelPresets(
  query: AvailableModelPresetsQuery = {},
  signal?: AbortSignal,
): Promise<AvailableModelPresetListResponse> {
  return client.get<AvailableModelPresetListResponse>(
    `${PRESETS_BASE}/available`,
    { params: query, signal },
  );
}

/** 3. 创建虚拟模型预设并生成 v1 不可变快照（ADMIN）。 */
export function createModelPreset(
  payload: CreateModelPresetPayload,
): Promise<ModelPresetView> {
  return client.post<ModelPresetView>(PRESETS_BASE, payload);
}

/** 4. 查询单个虚拟模型预设详情（ADMIN）。 */
export function getModelPreset(
  id: string,
  signal?: AbortSignal,
): Promise<ModelPresetView> {
  return client.get<ModelPresetView>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** 5. 更新虚拟模型预设、递增版本号并生成不可变快照（ADMIN）。 */
export function updateModelPreset(
  id: string,
  payload: UpdateModelPresetPayload,
): Promise<ModelPresetView> {
  return client.patch<ModelPresetView>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}`,
    payload,
  );
}

/** 6. 删除虚拟模型预设及其版本历史（ADMIN）。 */
export function deleteModelPreset(
  id: string,
): Promise<DeleteModelPresetResponse> {
  return client.delete<DeleteModelPresetResponse>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}`,
  );
}

/** 7. 查询虚拟模型预设不可变版本历史（ADMIN）。 */
export function listModelPresetVersions(
  id: string,
  signal?: AbortSignal,
): Promise<ModelPresetVersionListResponse> {
  return client.get<ModelPresetVersionListResponse>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}/versions`,
    { signal },
  );
}

/** 8. 将历史版本快照恢复为新版本（ADMIN）。 */
export function restoreModelPresetVersion(
  id: string,
  version: number,
  payload: RestoreModelPresetVersionPayload = {},
): Promise<ModelPresetView> {
  return client.post<ModelPresetView>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}/restore`,
    payload,
  );
}

/** 9. 干跑评估指定用户/角色/项目/SCIM 组对预设的访问权限（ADMIN）。 */
export function checkModelPresetAccess(
  id: string,
  payload: CheckModelPresetAccessPayload,
  signal?: AbortSignal,
): Promise<CheckModelPresetAccessResponse> {
  return client.post<CheckModelPresetAccessResponse>(
    `${PRESETS_BASE}/${encodeURIComponent(id)}/check-access`,
    payload,
    { signal },
  );
}
