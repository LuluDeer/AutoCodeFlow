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
import type { InterventionAction, InterventionPayload, NodeAction } from './intervention';
import type { GateApprovalPayload, GateEventPayload } from './gates';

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

/**
 * 升级待处置列表的一行（P4-E）。
 *
 * 刻意**不从生成契约派生**：`types/generated/api-types` 由 `npm run swagger:export`
 * 落盘，本切片不允许重跑那条管道（会顺带改写其它切片的产物）。这里手写字段，
 * 由后端 e2e 的 DTO 契约与本地组件测试共同钉住；等 lead 统一重生成后可以改回
 * `Schemas['EscalationPendingItemDto']`。
 */
export interface EscalationPendingItem {
  nodeRunId: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  dedupeKey: string;
  nodeKey: string | null;
  nodeType: string | null;
  runState: string;
  traceId: string | null;
  assignedEmployeeId: string | null;
  ownerUserId: number | null;
  slaAt: string | null;
  breachedAt: string | null;
  escalatedForMs: number | null;
  availableActions: InterventionAction[];
}

export type EscalationPendingPage = PageResult<EscalationPendingItem>;

/**
 * 闸门处置的两个响应体（P4-D）。
 *
 * 与上面的 `EscalationPendingItem` 同一理由：本切片不重跑 `swagger:export`
 * 生成链（那需要全仓配合），所以先手写最小字段集，由后端控制器返回值
 * （`GateApprovalDecideResult` / `WaitEventDeliverResult`）与组件测试共同钉住。
 * 等 lead 统一重生成后，这两处可以改回
 * `Schemas['GateApprovalDecideResult']` / `Schemas['WaitEventDeliverResult']` 派生。
 */
export interface GateApprovalDecideResult {
  action: 'succeeded' | 'failed' | 'idempotent_terminal';
  nodeRunId: string;
  attempt: number;
  nodeState: string;
  decisionId: string | null;
  checkpointSeq: number | null;
  budgetOp: 'settle' | 'release' | null;
  leaseReleased: boolean;
}

export interface WaitEventDeliverResult {
  action: 'succeeded' | 'idempotent_terminal';
  nodeRunId: string;
  attempt: number;
  nodeState: string;
  eventKey: string;
  checkpointSeq: number | null;
  budgetOp: 'settle' | 'release' | null;
  leaseReleased: boolean;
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
  /**
   * 升级处置（P4-E）：escalated 节点的 takeover / cancel / resume。
   *
   * 用独立端点而不是 `nodeAction`：升级场景服务端**不要求**旧 holder 的 token
   * （值班人拿不到），两者语义不同，混在一个端点上会让「谁该给 token」再次变糊。
   */
  disposeEscalation: (
    nodeRunId: string,
    action: InterventionAction,
    payload: InterventionPayload,
  ): Promise<unknown> =>
    client.post(
      `/orchestration/nodes/${encodeURIComponent(nodeRunId)}/escalation-disposition`,
      { ...payload, action },
    ),
  /**
   * 待处置列表（只读）：escalated 节点 + 计数 + 已升级时长，可按 run 过滤。
   *
   * 滚动升级窗口里后端可能还没这条路由（前端先发），调用方必须容忍失败——
   * 它只是「被看见」的辅助视图，不能把主列表一起拖红。
   */
  listEscalationPending: (
    params: ListParams & { runId?: string } = {},
    signal?: AbortSignal,
  ) => fetchPage<EscalationPendingItem>('/orchestration/escalations/pending', params, signal),
  /** 节点级动作；path 段与动作同名（pause|resume|retry|reassign|takeover|cancel）。 */
  nodeAction: (
    nodeRunId: string,
    action: NodeAction,
    payload: InterventionPayload,
  ): Promise<unknown> =>
    client.post(`/orchestration/nodes/${encodeURIComponent(nodeRunId)}/${action}`, payload),

  // ── 闸门写面（P4-D）：human_approval 处置 + wait_event 事件上报 ─────────────
  /**
   * 人工审批处置：allow ⇒ 节点 succeeded，deny ⇒ 节点 failed（重复同向处置幂等）。
   *
   * 与节点级干预分开：这条端点有自己的 DTO（decision / rationale，不是
   * reason / idempotencyKey），走 `orchestration-node-gates` 前缀；服务端按审批单
   * 状态判 409（过期单 / 旧 attempt / 旧 token / 已终态），因此调用方同样**不做
   * 乐观更新**——成功判据是 2xx + 随后重拉的读模型。
   */
  decideApproval: (
    nodeRunId: string,
    payload: GateApprovalPayload,
  ): Promise<GateApprovalDecideResult> =>
    client.post(
      `/orchestration-node-gates/${encodeURIComponent(nodeRunId)}/approval`,
      payload,
    ) as Promise<GateApprovalDecideResult>,
  /**
   * 等待事件上报：事件键命中登记键 ⇒ 节点 succeeded 且载荷落输出（重复同键幂等）。
   * 事件键不符 / 节点已 escalated ⇒ 409 零写入，前端只负责如实展示并刷新。
   */
  deliverEvent: (
    nodeRunId: string,
    payload: GateEventPayload,
  ): Promise<WaitEventDeliverResult> =>
    client.post(
      `/orchestration-node-gates/${encodeURIComponent(nodeRunId)}/event`,
      payload,
    ) as Promise<WaitEventDeliverResult>,
};
