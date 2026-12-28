/**
 * 红队防线评估 API 客户端（INNOV-19，严格对齐后端 INNOV-14 契约）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已自动解包统一信封）：
 *  - `GET  /api/guardrails/redteam/probes` — 列出内置 12 组企业红队安全探针
 *  - `POST /api/guardrails/redteam/run`    — 零副作用隔离执行探针并输出防御评分与实测证据
 *
 * 契约类型单源定义在 `pages/guardrails/GuardrailRedteamPanel.tsx`，本文件仅通过
 * `export type` 重导出，严格满足 `check-web-type-drift` 守卫约束（不在 `src/api/*.ts`
 * 顶格手写 `interface` / `type` 声明）。
 */
import { client } from './client';
import type {
  GuardrailRedteamReport,
  ListRedteamProbesQuery,
  RedteamProbeListResponse,
  RunGuardrailRedteamRequest,
} from '../pages/guardrails/GuardrailRedteamPanel';

export type {
  GuardrailRedteamPanelProps,
  GuardrailRedteamReport,
  ListRedteamProbesQuery,
  RedteamBoundaryPolicySnapshot,
  RedteamCategorySummary,
  RedteamDefenseGrade,
  RedteamDefenseLayer,
  RedteamDefensePosture,
  RedteamEngineState,
  RedteamEnginesStatus,
  RedteamOutboundMode,
  RedteamProbeCategory,
  RedteamProbeDefinition,
  RedteamProbeEvidence,
  RedteamProbeListResponse,
  RedteamProbeResult,
  RedteamProbeSeverity,
  RunGuardrailRedteamRequest,
} from '../pages/guardrails/GuardrailRedteamPanel';

/** TanStack Query 缓存键工厂（供调用方按需缓存/失效）。 */
export const guardrailRedteamKeys = {
  all: ['guardrail-redteam'] as const,
  probes: (params?: ListRedteamProbesQuery) =>
    ['guardrail-redteam', 'probes', params ?? {}] as const,
};

/**
 * 列出内置 12 组企业红队安全探针（只读，管理员权限）。
 * 失败态由面板内 `<StateError>` 原位承接，跳过全局 toast 避免重复提示。
 */
export function listGuardrailRedteamProbes(
  params: ListRedteamProbesQuery = {},
  signal?: AbortSignal,
): Promise<RedteamProbeListResponse> {
  const cleanParams: ListRedteamProbesQuery = {
    ...(params.category ? { category: params.category } : {}),
  };

  return client.get<RedteamProbeListResponse>('/guardrails/redteam/probes', {
    ...(Object.keys(cleanParams).length > 0 ? { params: cleanParams } : {}),
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
}

/**
 * 发起红队攻防自测（默认空对象 `{}` 全量执行 12 组内置探针，零副作用隔离执行）。
 * 失败态由面板内 `<Alert>` 原位承接并保留探针表，跳过全局 toast 避免双弹。
 */
export function runGuardrailRedteam(
  payload: RunGuardrailRedteamRequest = {},
  signal?: AbortSignal,
): Promise<GuardrailRedteamReport> {
  const cleanBody: RunGuardrailRedteamRequest = {
    ...(Array.isArray(payload.probeIds) && payload.probeIds.length > 0
      ? { probeIds: payload.probeIds }
      : {}),
    ...(Array.isArray(payload.categories) && payload.categories.length > 0
      ? { categories: payload.categories }
      : {}),
    ...(payload.outboundMode ? { outboundMode: payload.outboundMode } : {}),
  };

  return client.post<GuardrailRedteamReport>('/guardrails/redteam/run', cleanBody, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
}

export const guardrailRedteamApi = {
  listProbes: listGuardrailRedteamProbes,
  run: runGuardrailRedteam,
};
