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
import type { InterventionPayload, NodeAction, NodeInterventionPayload } from './intervention';
import type { GateApprovalPayload, GateEventPayload } from './gates';
import { httpStatus } from './view';

type Schemas = components['schemas'];

export type GraphDto = Schemas['OrchestrationGraphDto'];
export type GraphNode = Schemas['OrchestrationNodeDto'];
export type GraphEdge = Schemas['OrchestrationEdgeDto'];
export type RunDto = Schemas['OrchestrationRunDto'];
export type NodeRun = Schemas['OrchestrationNodeRunDto'];
export type TraceSpan = Schemas['OrchestrationTraceSpanDto'];
export type CreateGraphPayload = Schemas['CreateOrchestrationGraphDto'];
export type CreateNodeRunPayload = Schemas['CreateOrchestrationNodeRunDto'];
/** 图作者流三张写面：请求体一律取生成 schema，不在前端重写 DTO。 */
export type CreateNodePayload = Schemas['CreateOrchestrationNodeDto'];
export type CreateEdgePayload = Schemas['CreateOrchestrationEdgeDto'];
export type StartRunPayload = Schemas['StartOrchestrationRunDto'];

/** 列表行：后端列表端点承诺的字段子集，仍然从生成 DTO 里 Pick。 */
export type GraphRow = Pick<
  GraphDto,
  'id' | 'name' | 'version' | 'status' | 'dedupeKey' | 'createdAt' | 'updatedAt'
>;
export type RunRow = Pick<RunDto, 'id' | 'graphId' | 'traceId' | 'createdAt'> & {
  status: RunDto['state'];
};

/**
 * P1-4 · run 读面「在等谁、等多久」（`waitingOn` / `waitingNodes`）。
 *
 * ## 现在是合同派生，不再手写
 * 这两个字段已进 openapi（`OrchestrationRunDto.waitingOn` / `waitingNodes`，
 * 元素类型 `OrchestrationRunWaitingOnDto` / `OrchestrationWaitingNodeDto`），
 * 本模块只给生成类型起短名，字段名与可选性以后端契约为准；手写镜像一并退场，
 * 免得同一份形状出现两个定义（一处 `string | null`、一处 `string | null |
 * undefined`）。调用方签名不变。
 *
 * ## 与会话侧 `waitingKind` 不是同一个枚举（硬约束）
 * 这里是**编排侧精化词表** `waitingOnKind`（5 值）；会话侧读面的是
 * `waitingKind: 'approval' | 'auto_resume' | 'other'`。两者名字相近、值域不同，
 * 后端 `toSessionWaitingKind` 负责把这边收敛回去。前端**不得**把同一份联合类型
 * 同时用在两个字段上，也不得把会话侧三值喂进等待面板。
 *
 * ## 空值与未知
 * 两个字段整体可选：滚动升级窗口里老后端不返回它们，「缺省」必须读作「没有等待
 * 信息」，不能读成「没有人在等」。`since` / `slaAt` 后端明确「未知 ⇒ null
 * （不编造）」，且在合同里是可选键，渲染层因此必须同时兜住 null 与 undefined
 * （见 `components/WaitingOnPanel.tsx` 的空值分支）。
 */
export type WaitingOnKind = Schemas['OrchestrationWaitingNodeDto']['waitingOnKind'];

/** `waitingNodes[]` 元素：单个正在等待的节点实例（只读派生，不落库）。 */
export type WaitingNode = Schemas['OrchestrationWaitingNodeDto'];

/**
 * run 级等待摘要：等于 `waitingNodes` 里最该被看到的那个节点。
 * 比 `WaitingNode` 多 `waitingNodeCount`（含主等待节点），所以「共 N 个在等」
 * 直接取它，不靠 `waitingNodes.length` 猜。
 */
export type RunWaitingOn = Schemas['OrchestrationRunWaitingOnDto'];

/**
 * run 详情读模型。
 *
 * 合同里没有单独的 detail DTO：`OrchestrationRunDto` 已带两个等待字段，所以
 * `RunDetail` 现在与 `RunDto` 等价。保留这个名字是因为调用方语义上是「详情」
 * （`getRun` 的返回、`RunTracePanel` 的 prop），将来后端若拆出 detail DTO 只需
 * 改这一行；所有把详情当 `RunDto` 用的既有调用方无需改动。
 */
export type RunDetail = RunDto;

// ── W43-D · run overview 聚合概览（各段独立降级）─────────────────────────────

/** 单段降级信封：`status=ok` 取数成功；`degraded` 时 `data` 为 null，`reason` 为受控短码。 */
export interface OverviewSegment<T> {
  status: 'ok' | 'degraded';
  reason: string | null;
  data: T | null;
}

/** agent_run 本体投影。 */
export interface RunOverviewRunSummary {
  id: string;
  nodeRunId: string | null;
  workItemId: string | null;
  employeeId: string | null;
  cloneId: string | null;
  sessionId: string | null;
  threadId: string | null;
  attempt: number;
  state: string;
  errorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string | null;
}

export interface RunOverviewSessionSummary {
  id: string;
  title: string | null;
  status: string;
  kind: string;
  createdAt: string | null;
  finishedAt: string | null;
}

export interface RunOverviewToolCallSummary {
  total: number;
  byStatus: Record<string, number>;
  byTier: Record<string, number>;
}

export interface RunOverviewWorkItemSummary {
  id: string;
  state: string;
  source: string;
  priority: number;
  employeeId: string | null;
  cloneId: string | null;
  primary: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface RunOverviewArtifactSummary {
  id: string;
  path: string;
  display: string | null;
  source: string;
  added: number;
  deleted: number;
  binary: boolean;
  turnSeq: number;
  createdAt: string | null;
}

export interface RunOverviewCostSummary {
  stepCount: number;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: string | null;
  pricedStepCount: number;
  unpricedStepCount: number;
}

/** GET /runs/:runId/overview 响应：run 本体 + 五个独立降级分段。 */
export interface RunOverviewResponse {
  run: RunOverviewRunSummary;
  session: OverviewSegment<RunOverviewSessionSummary>;
  toolCalls: OverviewSegment<RunOverviewToolCallSummary>;
  workItems: OverviewSegment<RunOverviewWorkItemSummary[]>;
  artifacts: OverviewSegment<RunOverviewArtifactSummary[]>;
  cost: OverviewSegment<RunOverviewCostSummary>;
}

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

/** nextCursor 缺省为页码模式，null 为游标模式的末页。 */
export type EscalationPendingPage = Schemas['EscalationPendingPageDto'];
export type EscalationPendingItem = EscalationPendingPage['data'][number];

/**
 * 闸门处置的两个响应体（P4-D）。
 *
 * 最小字段集由后端控制器返回值和组件测试共同验证。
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
    typeof raw['pageSize'] !== 'number' ||
    (raw['nextCursor'] != null && typeof raw['nextCursor'] !== 'string')
  ) {
    throw new Error(i18n.t('orch.error.badShape'));
  }
  return raw as unknown as PageResult<T>;
}

/** 状态判据与错误文案同属纯视图判据，统一收在 view.ts（无 client 静态依赖）。 */
export { httpStatus };
export { isForbidden, isNotFound } from './view';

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
  /** 向图追加节点（201；nodeKey 单图唯一，重复 ⇒ 409）。成功判据 = 2xx + 重拉图。 */
  addGraphNode: (graphId: string, payload: CreateNodePayload): Promise<GraphNode> =>
    client.post(
      `/orchestration-graphs/${encodeURIComponent(graphId)}/nodes`,
      payload,
    ) as Promise<GraphNode>,
  /** 向图追加边（201；同事务环检测，重复边/成环 ⇒ 409）。 */
  addGraphEdge: (graphId: string, payload: CreateEdgePayload): Promise<GraphEdge> =>
    client.post(
      `/orchestration-graphs/${encodeURIComponent(graphId)}/edges`,
      payload,
    ) as Promise<GraphEdge>,
  /** 按图启动一次 run（201；幂等键命中返回既有 run，版本不符 ⇒ 409）。 */
  startGraphRun: (graphId: string, payload: StartRunPayload): Promise<RunDto> =>
    client.post(
      `/orchestration-graphs/${encodeURIComponent(graphId)}/runs`,
      payload,
    ) as Promise<RunDto>,
  listRuns: (params: ListParams, signal?: AbortSignal) =>
    fetchPage<RunRow>('/orchestration-runs', params, signal),
  /**
   * run 详情。响应含 Wave 35 新增的 `waitingOn` / `waitingNodes`（老后端缺省
   * 这两键，见 `RunDetail` 注释）；`RunDetail` 仍是 `RunDto` 的子类型。
   */
  getRun: (id: string, signal?: AbortSignal) =>
    client.get(`/orchestration-runs/${encodeURIComponent(id)}`, {
      ...(signal ? { signal } : {}),
    }) as Promise<RunDetail>,
  getTrace: (id: string, signal?: AbortSignal) =>
    client.get(`/orchestration-runs/${encodeURIComponent(id)}/trace`, {
      ...(signal ? { signal } : {}),
    }) as Promise<TraceSpan[]>,
  /** W43-D · 一次 run 一张图：聚合会话 / 工具调用计数 / 工作项 / 产物 / 成本，各段独立降级。 */
  getRunOverview: (runId: string, signal?: AbortSignal) =>
    client.get(`/runs/${encodeURIComponent(runId)}/overview`, {
      ...(signal ? { signal } : {}),
    }) as Promise<RunOverviewResponse>,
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
    action: Schemas['EscalationDispositionBodyDto']['action'],
    payload: NodeInterventionPayload,
  ): Promise<unknown> =>
    client.post(
      `/orchestration/nodes/${encodeURIComponent(nodeRunId)}/escalation-disposition`,
      { ...payload, action },
      { skipGlobalToast: true },
    ),
  /**
   * 待处置列表（只读）：escalated 节点 + 计数 + 已升级时长，可按 run 过滤。
   *
   * 滚动升级窗口里后端可能还没这条路由（前端先发），调用方必须容忍失败——
   * 它只是「被看见」的辅助视图，不能把主列表一起拖红。
   */
  listEscalationPending: async (
    params: ListParams & { runId?: string; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<EscalationPendingPage> => {
    const url = '/orchestration/escalations/pending';
    const read = async (query: typeof params) => asPage<EscalationPendingItem>(
      await client.get(url, { params: query, signal, skipGlobalToast: true }),
    );
    try {
      return await read(params);
    } catch (error) {
      // 升级期间旧服务会拒绝未声明的 cursor 字段。仅起点可兼容回退；
      // 非空游标失败不能偷偷跳回首页，更不能吞掉被取消的请求。
      const { cursor, ...legacy } = params;
      if (cursor !== '' || signal?.aborted || httpStatus(error) !== 400) throw error;
      return read(legacy);
    }
  },
  /** 节点级动作；path 段与动作同名（pause|resume|retry|reassign|takeover|cancel）。 */
  nodeAction: (
    nodeRunId: string,
    action: NodeAction,
    payload: NodeInterventionPayload,
  ): Promise<unknown> =>
    client.post(`/orchestration/nodes/${encodeURIComponent(nodeRunId)}/${action}`, payload, {
      skipGlobalToast: true,
    }),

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
