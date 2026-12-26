/**
 * 认知角色与辅助任务模型路由配置 API 客户端（`/api/ai/cognitive-profiles`）。
 *
 * `client` 的 baseURL 已含 `/api`，此处统一使用相对路径。
 * 所有对象契约类型单源定义在 `pages/settings/ai-ops/CognitiveProfilesPanel.tsx`，
 * 本文件仅保留 `as const` 元组镜像与 `export type` 重导出，遵守 `check-web-type-drift` 守卫。
 */
import { client } from './client';
import type {
  CognitiveProfilesView,
  ResolveCognitiveSlotPayload,
  ResolvedCognitiveSlot,
  UpdateCognitiveProfilesInput,
} from '../pages/settings/ai-ops/CognitiveProfilesPanel';

export type {
  CognitiveAliasTargetView,
  CognitiveProfilesConfig,
  CognitiveProfilesSafetyDefaults,
  CognitiveProfilesView,
  CognitiveSlotCategory,
  CognitiveSlotDescriptor,
  CognitiveSlotPolicy,
  CognitiveSlotPolicyMap,
  CognitiveSlotSafetyFloor,
  DefaultAuxiliaryTarget,
  PartialCognitiveSlotPolicyMap,
  ResolveCognitiveSlotPayload,
  ResolvedCognitiveSlot,
  ResolvedCognitiveSlotSource,
  ResolvedCognitiveTargetKind,
  UpdateCognitiveProfilesInput,
} from '../pages/settings/ai-ops/CognitiveProfilesPanel';

/** 9 个标准认知角色 / 辅助任务模型槽位封闭集合。 */
export const COGNITIVE_MODEL_SLOTS = [
  'planner',
  'executor',
  'reasoning_coding',
  'multimodal',
  'verifier',
  'compaction',
  'session_title',
  'timeline_summary',
  'auto_review',
] as const;
export type CognitiveModelSlot = (typeof COGNITIVE_MODEL_SLOTS)[number];

/** 单槽位路由策略枚举元组。 */
export const COGNITIVE_SLOT_STRATEGIES = [
  'primary',
  'default_auxiliary',
  'alias',
  'explicit',
] as const;
export type CognitiveSlotStrategy = (typeof COGNITIVE_SLOT_STRATEGIES)[number];

/** 全局默认辅助模型（`default_auxiliary`）的落点策略枚举元组。 */
export const DEFAULT_AUXILIARY_STRATEGIES = [
  'alias',
  'explicit',
  'primary',
] as const;
export type DefaultAuxiliaryStrategy =
  (typeof DEFAULT_AUXILIARY_STRATEGIES)[number];

/** 推理强度档位枚举元组。 */
export const COGNITIVE_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type CognitiveReasoningEffort =
  (typeof COGNITIVE_REASONING_EFFORTS)[number];

const BASE_PATH = '/ai/cognitive-profiles';

/** 读取当前 9 槽位认知路由配置、槽位说明、安全默认与网关别名视图。 */
export function getCognitiveProfiles(
  signal?: AbortSignal,
): Promise<CognitiveProfilesView> {
  return client.get<CognitiveProfilesView>(
    BASE_PATH,
    signal ? { signal } : undefined,
  );
}

/** 更新 9 槽位认知路由配置或恢复安全默认基线。 */
export function updateCognitiveProfiles(
  payload: UpdateCognitiveProfilesInput,
): Promise<CognitiveProfilesView> {
  return client.put<CognitiveProfilesView>(BASE_PATH, payload);
}

/** Dry-Run 试跑单槽位路由解析（不落库、不调用上游模型）。 */
export function resolveCognitiveSlot(
  payload: ResolveCognitiveSlotPayload,
  signal?: AbortSignal,
): Promise<ResolvedCognitiveSlot> {
  return client.post<ResolvedCognitiveSlot>(
    `${BASE_PATH}/resolve`,
    payload,
    signal ? { signal } : undefined,
  );
}

export const cognitiveProfilesApi = {
  get: getCognitiveProfiles,
  update: updateCognitiveProfiles,
  resolve: resolveCognitiveSlot,
};
