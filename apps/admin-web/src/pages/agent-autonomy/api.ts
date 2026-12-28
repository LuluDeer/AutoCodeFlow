/**
 * W3-3：Agent 子代理 + 定时投递前端契约。
 *
 * 与后端 `AgentAutonomyController`（`/agent/...`）逐字段对齐：
 *  - 子代理：spawn / list / status / message / stop / result；
 *  - 定时投递：create / list / get / update / pause / resume / remove / run-now。
 *
 * baseURL 由 `client.ts` 的 axios 实例统一注入（`/api`），这里路径不再带 `/api` 前缀。
 */
import { client } from '../../api/client';

/** 子代理摘要（列表 / status 共用，对齐后端 AgentSessionSummary）。 */
export interface SubagentSummary {
  id: string;
  status: string;
  kind: string;
  title: string | null;
  parentSessionId: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  waitingFor: string | null;
  createdAt: string;
  subagentTimeoutAt: string | null;
}

/** readResult 返回形状（对齐后端 AgentSubagentResult）。 */
export interface SubagentResult {
  sessionId: string;
  status: string;
  summary: string | null;
  lastAssistant: { seq: number; content: string | null } | null;
  totalSteps: number;
}

/** 子代理并发策略（GET /agent/subagent-policy）。 */
export interface SubagentPolicy {
  maxConcurrent: number;
  timeoutMs: number;
}

/** 等待单个子代理的结果（POST /agent/subagents/:id/wait）。 */
export interface SubagentWaitResult {
  sessionId: string;
  status: string;
  done: boolean;
  timedOut: boolean;
  waitedMs: number;
  summary: string | null;
  lastAssistant: { seq: number; content: string | null } | null;
  totalSteps: number;
}

/** 等待会话下全部子代理的聚合结果（POST /agent/sessions/:id/subagents/wait）。 */
export interface SubagentWaitAllResult {
  total: number;
  done: number;
  pending: number;
  /** 超时的子代理个数（与单个 SubagentWaitResult.timedOut 的 boolean 不同）。 */
  timedOut: number;
  waitedMs: number;
  items: SubagentWaitResult[];
}

/** 派生子代理请求体（对齐 SpawnSubagentDto）。 */
export interface SpawnSubagentPayload {
  task: string;
  label?: string;
}

/** 向在管子代理追加指令（对齐 SubagentMessageDto）。 */
export interface SubagentMessagePayload {
  message: string;
}

/** 派生子代理响应。 */
export interface SpawnSubagentResult {
  childSessionId: string;
  status: string;
  kind: string;
}

/** 定时计划类型（对齐后端枚举）。 */
export type DeliveryScheduleType = 'once' | 'cron';

/** 定时任务状态（对齐后端枚举）。 */
export type DeliveryStatus = 'active' | 'paused' | 'completed' | 'disabled_error';

/** 定时投递任务行（对齐后端 AgentScheduledDelivery 实体）。 */
export interface ScheduledDelivery {
  id: string;
  sessionId: string;
  createdBy: string | null;
  prompt: string;
  scheduleType: DeliveryScheduleType;
  runAt: string | null;
  cronExpression: string | null;
  timezone: string | null;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastDeliveredAt: string | null;
  status: DeliveryStatus;
  lastError: string | null;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 创建定时投递请求体（对齐 CreateDeliveryDto）。 */
export interface CreateDeliveryPayload {
  prompt: string;
  scheduleType: DeliveryScheduleType;
  runAt?: string;
  cronExpression?: string;
  timezone?: string;
}

/** 更新定时投递请求体（对齐 UpdateDeliveryDto，全部可选）。 */
export type UpdateDeliveryPayload = Partial<CreateDeliveryPayload>;

/** 列表查询参数（对齐 ListDeliveryDto）。 */
export interface DeliveryListQuery {
  limit?: number;
  offset?: number;
}

export const agentAutonomyApi = {
  // ── 子代理 ──────────────────────────────────────────────────────────────
  /** 在指定会话下派生子代理。 */
  spawnSubagent: (parentSessionId: string, payload: SpawnSubagentPayload) =>
    client.post<SpawnSubagentResult>(
      `/agent/sessions/${parentSessionId}/subagents`,
      payload,
    ),
  /** 列出指定会话的直接子代理。 */
  listSubagents: (parentSessionId: string) =>
    client.get<SubagentSummary[]>(`/agent/sessions/${parentSessionId}/subagents`),
  /** 读取子代理状态摘要。 */
  getSubagent: (id: string) =>
    client.get<SubagentSummary>(`/agent/subagents/${id}`),
  /** 向在管子代理追加指令。 */
  sendSubagentMessage: (id: string, payload: SubagentMessagePayload) =>
    client.post<{ sessionId: string; status: string; action: string }>(
      `/agent/subagents/${id}/messages`,
      payload,
    ),
  /** 终止子代理（走既有取消路径）。 */
  stopSubagent: (id: string) =>
    client.post<{ sessionId: string; status: string; aborted: boolean }>(
      `/agent/subagents/${id}/stop`,
    ),
  /** 读取子代理最后结论。 */
  readSubagentResult: (id: string) =>
    client.get<SubagentResult>(`/agent/subagents/${id}/result`),
  /** 读取子代理并发策略（并发上限 + 默认超时）。 */
  getSubagentPolicy: () =>
    client.get<SubagentPolicy>('/agent/subagent-policy'),
  /** 等待单个子代理结束（timeoutMs 缺省用服务端默认值）。 */
  waitSubagent: (id: string, payload: { timeoutMs?: number }) =>
    client.post<SubagentWaitResult>(`/agent/subagents/${id}/wait`, payload),
  /** 等待会话下全部子代理结束并返回聚合结果。 */
  waitAllSubagents: (sessionId: string, payload: { timeoutMs?: number }) =>
    client.post<SubagentWaitAllResult>(
      `/agent/sessions/${sessionId}/subagents/wait`,
      payload,
    ),

  // ── 定时投递 ────────────────────────────────────────────────────────────
  /** 为会话创建定时投递任务。 */
  createDelivery: (sessionId: string, payload: CreateDeliveryPayload) =>
    client.post<ScheduledDelivery>(
      `/agent/sessions/${sessionId}/deliveries`,
      payload,
    ),
  /** 列出本人名下的定时投递任务。 */
  listDeliveries: (query: DeliveryListQuery = {}) =>
    client.get<ScheduledDelivery[]>('/agent/deliveries', { params: query }),
  /** 读取定时投递任务详情。 */
  getDelivery: (id: string) => client.get<ScheduledDelivery>(`/agent/deliveries/${id}`),
  /** 更新定时投递任务计划 / 正文。 */
  updateDelivery: (id: string, payload: UpdateDeliveryPayload) =>
    client.patch<ScheduledDelivery>(`/agent/deliveries/${id}`, payload),
  /** 暂停定时投递任务。 */
  pauseDelivery: (id: string) =>
    client.post<ScheduledDelivery>(`/agent/deliveries/${id}/pause`),
  /** 恢复定时投递任务。 */
  resumeDelivery: (id: string) =>
    client.post<ScheduledDelivery>(`/agent/deliveries/${id}/resume`),
  /** 删除定时投递任务。 */
  removeDelivery: (id: string) =>
    client.delete<{ ok: true }>(`/agent/deliveries/${id}`),
  /** 手动立即触发一次定时投递。 */
  runDelivery: (id: string) =>
    client.post<ScheduledDelivery>(`/agent/deliveries/${id}/run-now`),
};
