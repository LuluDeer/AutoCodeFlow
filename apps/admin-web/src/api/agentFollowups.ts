/**
 * Wave 51 跨会话跟进待办（Follow-Up Todos）与有界会话自唤醒（Self-Wakes）API 客户端。
 *
 * 后端路由前缀 `/api/agent-followups`（`client` 的 baseURL 已含 `/api`，此处传相对路径）。
 * 全部写端点在服务端受 `@WriteGuard(..., { scope: "ownership" })` 属主保护，
 * 路径参数统一经 `encodeURIComponent` 编码。
 */
import { client } from './client';

export const AGENT_FOLLOWUP_ASSIGNEE_KINDS = ['user', 'employee'] as const;
export type AgentFollowupAssigneeKind = (typeof AGENT_FOLLOWUP_ASSIGNEE_KINDS)[number];

export const AGENT_FOLLOWUP_TODO_STATUSES = [
  'open',
  'done',
  'handed_over',
  'dismissed',
] as const;
export type AgentFollowupTodoStatus = (typeof AGENT_FOLLOWUP_TODO_STATUSES)[number];

export const AGENT_FOLLOWUP_SKIP_REASONS = [
  'already_open',
  'suppressed_handed_over',
  'suppressed_dismissed',
  'suppressed_completed',
] as const;
export type AgentFollowupSkipReason = (typeof AGENT_FOLLOWUP_SKIP_REASONS)[number];

export const AGENT_SESSION_WAKE_STATUSES = [
  'scheduled',
  'fired',
  'cancelled',
  'blocked_cap',
  'failed',
] as const;
export type AgentSessionWakeStatus = (typeof AGENT_SESSION_WAKE_STATUSES)[number];

// ── Follow-Up Todos DTOs ─────────────────────────────────────────────────────

export interface ListAgentFollowupTodosQuery {
  status?: AgentFollowupTodoStatus;
  employeeId?: string;
  assigneeKind?: AgentFollowupAssigneeKind;
  grouped?: boolean;
  limit?: number;
  ownerUserId?: number;
}

export interface CreateAgentFollowupTodoPayload {
  title: string;
  groupTitle?: string;
  assigneeKind?: AgentFollowupAssigneeKind;
  employeeId?: string;
  sessionId?: string;
  triggerId?: string;
  detail?: string;
  dedupeKey?: string;
  handoverPrompt?: string;
  linkUrl?: string;
  ownerUserId?: number;
}

export interface UpdateAgentFollowupTodoStatusPayload {
  status: AgentFollowupTodoStatus;
}

export interface HandoverAgentFollowupTodoPayload {
  employeeId?: string;
  customPrompt?: string;
}

export interface AgentFollowupTodoView {
  id: string;
  ownerUserId: number;
  employeeId: string | null;
  sessionId: string | null;
  triggerId: string | null;
  assigneeKind: AgentFollowupAssigneeKind;
  groupTitle: string;
  title: string;
  detail: string | null;
  dedupeKey: string | null;
  handoverPrompt: string | null;
  linkUrl: string | null;
  status: AgentFollowupTodoStatus;
  handedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentFollowupTodoGroup {
  groupTitle: string;
  count: number;
  items: AgentFollowupTodoView[];
}

export interface AgentFollowupTodoCounts {
  open: number;
  done: number;
  handed_over: number;
  dismissed: number;
}

export interface AgentFollowupTodoListResponse {
  grouped: boolean;
  items: AgentFollowupTodoView[];
  groups: AgentFollowupTodoGroup[];
  total: number;
  counts: AgentFollowupTodoCounts;
}

export interface CreateAgentFollowupTodoResponse {
  created: boolean;
  skippedReason?: AgentFollowupSkipReason;
  suppressUntil?: string;
  item?: AgentFollowupTodoView;
}

export interface HandoverAgentFollowupTodoResponse {
  employeeId: string | null;
  sessionId: string | null;
  prefillPrompt: string;
  suppressUntil: string | null;
  item: AgentFollowupTodoView;
}

export interface DeleteAgentFollowupTodoResponse {
  deleted: boolean;
  id: string;
  status: AgentFollowupTodoStatus;
  suppressUntil: string | null;
  item: AgentFollowupTodoView;
}

// ── Bounded Session Self-Wakes DTOs ──────────────────────────────────────────

export interface ListAgentSessionWakesQuery {
  sessionId?: string;
  status?: AgentSessionWakeStatus;
  limit?: number;
  ownerUserId?: number;
}

export interface ScheduleAgentSessionWakePayload {
  sessionId: string;
  employeeId?: string;
  wakeAt?: string;
  delaySeconds?: number;
  delayMinutes?: number;
  note: string;
  ownerUserId?: number;
}

export interface AgentSessionWakeView {
  id: string;
  sessionId: string;
  ownerUserId: number;
  employeeId: string | null;
  wakeAt: string;
  note: string;
  relayCount: number;
  status: AgentSessionWakeStatus;
  firedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionWakeListResponse {
  items: AgentSessionWakeView[];
  total: number;
  maxOpenPerSession: number;
  maxWakeRelays: number;
}

export interface CancelAgentSessionWakeResponse {
  cancelled: boolean;
  id: string;
  item: AgentSessionWakeView;
}

export interface ResetAgentSessionWakeRelayResponse {
  sessionId: string;
  reset: boolean;
  affectedRows: number;
  currentRelayCount: number;
}

// ── HTTP Endpoints (9 total) ─────────────────────────────────────────────────

/** 1. 列出当前用户的跨会话跟进待办（支持按状态/员工/负责方/分组视图过滤）。 */
export function listFollowupTodos(
  params: ListAgentFollowupTodosQuery = {},
  signal?: AbortSignal,
): Promise<AgentFollowupTodoListResponse> {
  return client.get<AgentFollowupTodoListResponse>('/agent-followups/todos', {
    params,
    signal,
  });
}

/** 2. 创建跟进待办（提供 dedupeKey 时服务端执行打开态去重与 14d/30d 抑制检查）。 */
export function createFollowupTodo(
  body: CreateAgentFollowupTodoPayload,
): Promise<CreateAgentFollowupTodoResponse> {
  return client.post<CreateAgentFollowupTodoResponse>('/agent-followups/todos', body);
}

/** 3. 更新跟进待办状态（open / done / handed_over / dismissed）。 */
export function updateFollowupTodoStatus(
  id: string,
  body: UpdateAgentFollowupTodoStatusPayload,
): Promise<AgentFollowupTodoView> {
  return client.patch<AgentFollowupTodoView>(
    `/agent-followups/todos/${encodeURIComponent(id)}/status`,
    body,
  );
}

/** 4. 一键交接给数字员工（写 14 天去重窗口并返回工作台预填载荷，绝不自动发送）。 */
export function handoverFollowupTodo(
  id: string,
  body: HandoverAgentFollowupTodoPayload = {},
): Promise<HandoverAgentFollowupTodoResponse> {
  return client.post<HandoverAgentFollowupTodoResponse>(
    `/agent-followups/todos/${encodeURIComponent(id)}/handover`,
    body,
  );
}

/** 5. 软忽略跟进待办（置为 dismissed 并写入 30 天去重抑制窗口）。 */
export function dismissFollowupTodo(
  id: string,
): Promise<DeleteAgentFollowupTodoResponse> {
  return client.delete<DeleteAgentFollowupTodoResponse>(
    `/agent-followups/todos/${encodeURIComponent(id)}`,
  );
}

/** 6. 列出会话自唤醒计划（支持按 sessionId / status 过滤）。 */
export function listSessionWakes(
  params: ListAgentSessionWakesQuery = {},
  signal?: AbortSignal,
): Promise<AgentSessionWakeListResponse> {
  return client.get<AgentSessionWakeListResponse>('/agent-followups/wakes', {
    params,
    signal,
  });
}

/** 7. 调度有界会话自唤醒（强制 1 分钟..30 天、单会话最多 5 条、连续接力上限 24 次）。 */
export function scheduleSessionWake(
  body: ScheduleAgentSessionWakePayload,
): Promise<AgentSessionWakeView> {
  return client.post<AgentSessionWakeView>('/agent-followups/wakes', body);
}

/** 8. 取消尚处于 scheduled 状态的会话自唤醒计划。 */
export function cancelSessionWake(
  id: string,
): Promise<CancelAgentSessionWakeResponse> {
  return client.delete<CancelAgentSessionWakeResponse>(
    `/agent-followups/wakes/${encodeURIComponent(id)}`,
  );
}

/** 9. 人工介入后复位指定会话的连续自唤醒接力计数。 */
export function resetSessionWakeRelay(
  sessionId: string,
): Promise<ResetAgentSessionWakeRelayResponse> {
  return client.post<ResetAgentSessionWakeRelayResponse>(
    `/agent-followups/wakes/reset-relay/${encodeURIComponent(sessionId)}`,
  );
}

export const agentFollowupsApi = {
  listTodos: listFollowupTodos,
  createTodo: createFollowupTodo,
  updateTodoStatus: updateFollowupTodoStatus,
  handoverTodo: handoverFollowupTodo,
  dismissTodo: dismissFollowupTodo,
  listWakes: listSessionWakes,
  scheduleWake: scheduleSessionWake,
  cancelWake: cancelSessionWake,
  resetWakeRelay: resetSessionWakeRelay,
};
