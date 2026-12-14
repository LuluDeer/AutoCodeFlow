/**
 * P4-C 编排图只读 API 面。类型全部从生成契约 `components['schemas']` 派生，
 * 不在本模块重写后端 DTO；列表分页信封与 lead 对齐的 `{data,total,page,pageSize}` 一致。
 *
 * 所有方法只发 GET/POST 定义面；人工接管属于后续切片，本模块**没有**任何写端点。
 */
import { client } from '../../api/client';
import i18n from '../../i18n';
import type { components } from '../../types/generated/api-types';

type Schemas = components['schemas'];

export type GraphDto = Schemas['OrchestrationGraphDto'];
export type GraphNode = Schemas['OrchestrationNodeDto'];
export type GraphEdge = Schemas['OrchestrationEdgeDto'];
export type RunDto = Schemas['OrchestrationRunDto'];
export type NodeRun = Schemas['OrchestrationNodeRunDto'];
export type TraceSpan = Schemas['OrchestrationTraceSpanDto'];
export type CreateGraphPayload = Schemas['CreateOrchestrationGraphDto'];

/** 列表行：后端列表端点承诺的字段子集，仍然从生成 DTO 里 Pick。 */
export type GraphRow = Pick<
  GraphDto,
  'id' | 'name' | 'version' | 'status' | 'dedupeKey' | 'createdAt' | 'updatedAt'
>;
export type RunRow = Pick<RunDto, 'id' | 'graphId' | 'traceId' | 'createdAt'> & {
  status: RunDto['state'];
};

export interface PageResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListParams {
  page?: number;
  pageSize?: number;
  graphId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 形状不对就如实报错，不把 undefined 当空数组（错误态 ≠ 空态）。 */
function asPage<T>(raw: unknown): PageResult<T> {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw['data']) ||
    typeof raw['total'] !== 'number' ||
    typeof raw['page'] !== 'number' ||
    typeof raw['pageSize'] !== 'number'
  ) {
    throw new Error(i18n.t('orch.error.badShape'));
  }
  return raw as unknown as PageResult<T>;
}

/** 状态判据与错误文案同属纯视图判据，统一收在 view.ts（无 client 静态依赖）。 */
export { httpStatus, isForbidden, isNotFound } from './view';

async function fetchPage<T>(
  url: string,
  params: ListParams,
  signal?: AbortSignal,
): Promise<PageResult<T>> {
  const raw: unknown = await client.get(url, {
    params,
    ...(signal ? { signal } : {}),
  });
  return asPage<T>(raw);
}

export const orchestrationApi = {
  listGraphs: (params: ListParams = {}, signal?: AbortSignal) =>
    fetchPage<GraphRow>('/orchestration-graphs', params, signal),
  createGraph: (payload: CreateGraphPayload) =>
    client.post('/orchestration-graphs', payload) as Promise<GraphDto>,
  getGraph: (id: string, signal?: AbortSignal) =>
    client.get(`/orchestration-graphs/${encodeURIComponent(id)}`, {
      ...(signal ? { signal } : {}),
    }) as Promise<GraphDto>,
  listRuns: (params: ListParams, signal?: AbortSignal) =>
    fetchPage<RunRow>('/orchestration-runs', params, signal),
  getRun: (id: string, signal?: AbortSignal) =>
    client.get(`/orchestration-runs/${encodeURIComponent(id)}`, {
      ...(signal ? { signal } : {}),
    }) as Promise<RunDto>,
  getTrace: (id: string, signal?: AbortSignal) =>
    client.get(`/orchestration-runs/${encodeURIComponent(id)}/trace`, {
      ...(signal ? { signal } : {}),
    }) as Promise<TraceSpan[]>,
};
