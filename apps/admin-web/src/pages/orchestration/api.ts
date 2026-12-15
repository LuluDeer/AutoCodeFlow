/**
 * P4-C 编排图 API 面。读模型类型全部从生成契约 `components['schemas']` 派生，
 * 不在本模块重写后端 DTO；列表分页信封与 lead 对齐的 `{data,total,page,pageSize}` 一致。
 *
 * 写面：人工干预（ADR-053；请求体形状见 ./intervention，后端
 * InterventionBodyDto 的字段名，forbidNonWhitelisted ⇒ 写错即 400）与非根
 * node_run 建行（POST /orchestration-runs/:id/node-runs，请求体直接取生成
 * schema CreateOrchestrationNodeRunDto）。响应体不在前端建模——写入的成功判据
 * 是「服务端 2xx + 随后重拉的读模型」，任何乐观成功都会与 fencing/幂等语义打架。
 */
import { client } from '../../api/client';
import i18n from '../../i18n';
import type { components } from '../../types/generated/api-types';
import type { InterventionPayload, NodeAction } from './intervention';

type Schemas = components['schemas'];

export type GraphDto = Schemas['OrchestrationGraphDto'];
export type GraphNode = Schemas['OrchestrationNodeDto'];
export type GraphEdge = Schemas['OrchestrationEdgeDto'];
export type RunDto = Schemas['OrchestrationRunDto'];
export type NodeRun = Schemas['OrchestrationNodeRunDto'];
export type TraceSpan = Schemas['OrchestrationTraceSpanDto'];
export type CreateGraphPayload = Schemas['CreateOrchestrationGraphDto'];
export type CreateNodeRunPayload = Schemas['CreateOrchestrationNodeRunDto'];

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
  /** 非根节点实例建行（幂等；201 返回 OrchestrationNodeRunDto，不做乐观更新）。 */
  createNodeRun: (runId: string, payload: CreateNodeRunPayload): Promise<NodeRun> =>
    client.post(
      `/orchestration-runs/${encodeURIComponent(runId)}/node-runs`,
      payload,
    ) as Promise<NodeRun>,

  // ── 人工干预写面（ADR-053）───────────────────────────────────────────────
  /** run 级暂停：停派发，保留已提交结果与检查点。 */
  pauseRun: (runId: string, payload: InterventionPayload): Promise<unknown> =>
    client.post(`/orchestration/runs/${encodeURIComponent(runId)}/pause`, payload),
  /** run 级继续：服务端按 run 重开派发。 */
  resumeRun: (runId: string, payload: InterventionPayload): Promise<unknown> =>
    client.post(`/orchestration/runs/${encodeURIComponent(runId)}/resume`, payload),
  /**
   * run 级取消：全部在途节点置 cancelled、释放租约与预算切片（幂等）。
   * 与节点级 cancel（nodeAction）分开：这里回收整个 run，不分叉、不按子树。
   */
  cancelRun: (runId: string, payload: InterventionPayload): Promise<unknown> =>
    client.post(`/orchestration/runs/${encodeURIComponent(runId)}/cancel`, payload),
  /** 节点级动作；path 段与动作同名（pause|resume|retry|reassign|takeover|cancel）。 */
  nodeAction: (
    nodeRunId: string,
    action: NodeAction,
    payload: InterventionPayload,
  ): Promise<unknown> =>
    client.post(`/orchestration/nodes/${encodeURIComponent(nodeRunId)}/${action}`, payload),
};
