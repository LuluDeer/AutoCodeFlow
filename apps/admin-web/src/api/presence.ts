/**
 * 工作台实时在场态势只读 API（对接后端 `/api/presence`）。
 *
 * - `GET /api/presence/overview`：执行器池在线/繁忙计数、个人节点状态、数字员工在场分布与活跃/待审批会话摘要；
 * - `GET /api/presence/employees/:id`：单个数字员工在场详情（运行中会话、待裁决、值守巡检、绑定节点与活跃会话）。
 *
 * 支持透传 `AbortSignal` 与静默轮询标记（`skipGlobalToast` / `skipRetry`），避免后台 30s 轮询触发重复弹窗或放大重试。
 */
import { client } from './client';

/** 数字员工实时在场状态枚举（读面派生，不落库）。 */
export const EMPLOYEE_PRESENCE_STATES = [
  'busy',
  'waiting_approval',
  'on_duty',
  'idle',
  'offline',
] as const;

export type EmployeePresenceState = (typeof EMPLOYEE_PRESENCE_STATES)[number];

/** 个人 / 绑定节点数据来源。 */
export const PRESENCE_NODE_SOURCES = ['node', 'executor_binding'] as const;
export type PresenceNodeSource = (typeof PRESENCE_NODE_SOURCES)[number];

/** 节点能力形态。 */
export type PresenceNodeCapabilityProfile = 'personal' | 'shared';

/** 员工生命周期状态。 */
export type PresenceEmployeeLifecycleStatus = 'draft' | 'published' | 'archived';

/** 会话状态（活跃列表通常为 pending / running / waiting_input）。 */
export type PresenceSessionStatus =
  | 'pending'
  | 'running'
  | 'waiting_input'
  | 'succeeded'
  | 'failed'
  | 'aborted'
  | 'budget_exceeded';

/** waiting_input 时的等待分类。 */
export type PresenceWaitingKind = 'approval' | 'auto_resume' | 'other';

/** 个人 / 绑定节点实时状态摘要。 */
export interface PresencePersonalNode {
  id: string;
  source: PresenceNodeSource;
  name: string | null;
  deviceFingerprint: string;
  ownerUserId: number | null;
  executorId: string | null;
  capabilityProfile: PresenceNodeCapabilityProfile;
  status: string;
  online: boolean;
  busy: boolean;
  runningTaskCount: number;
  clientVersion: string | null;
  lastHeartbeatAt: string | null;
}

/** 执行器池与个人节点在场概览。 */
export interface PresenceExecutorSummary {
  online: number;
  offline: number;
  busy: number;
  total: number;
  heartbeatThresholdSeconds: number;
  personalNodes: PresencePersonalNode[];
}

/** 单个数字员工在场状态列表项。 */
export interface PresenceEmployeeItem {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  employeeStatus: PresenceEmployeeLifecycleStatus;
  state: EmployeePresenceState;
  activeSessionCount: number;
  waitingApprovalCount: number;
  lastActivityAt: string | null;
  boundNodeOnline: boolean | null;
}

/** 运行中或等待审批的会话摘要（最多 20 条）。 */
export interface PresenceActiveSession {
  sessionId: string;
  title: string | null;
  kind: string;
  status: PresenceSessionStatus;
  waitingKind: PresenceWaitingKind | null;
  waitingFor: string | null;
  pendingApprovalCount: number;
  employeeId: string | null;
  employeeName: string | null;
  startedAt: string | null;
  updatedAt: string;
}

/** GET /api/presence/overview 统一工作台在场概览响应。 */
export interface PresenceOverview {
  executors: PresenceExecutorSummary;
  employees: PresenceEmployeeItem[];
  activeSessions: PresenceActiveSession[];
  checkedAt: string;
  degraded: boolean;
  degradedSections: string[];
}

/** 数字员工值守职责实时摘要。 */
export interface PresenceEmployeeDutySummary {
  enabledCharterCount: number;
  runningDutyCount: number;
  lastDutyRunAt: string | null;
}

/** GET /api/presence/employees/:id 单个数字员工实时在场与繁忙度详情响应。 */
export interface PresenceEmployeeDetail extends PresenceEmployeeItem {
  runningSessionCount: number;
  pendingDecisionCount: number;
  duty: PresenceEmployeeDutySummary;
  boundNodes: PresencePersonalNode[];
  activeSessions: PresenceActiveSession[];
  checkedAt: string;
  degraded: boolean;
  degradedSections: string[];
}

/** 按员工实时在场状态聚合后的计数摘要。 */
export interface EmployeePresenceCounts {
  waitingApproval: number;
  busy: number;
  onDuty: number;
  idle: number;
  offline: number;
  total: number;
}

/** 请求级可选项（支持后台轮询静默模式与取消信号）。 */
export interface PresenceRequestOptions {
  signal?: AbortSignal;
  /** 静默模式：跳过全局错误 toast 与传输层重试（适用于后台轮询）。 */
  silent?: boolean;
  skipGlobalToast?: boolean;
  skipRetry?: boolean;
}

function buildRequestConfig(options?: PresenceRequestOptions) {
  if (!options) return undefined;
  const silent = options.silent === true;
  return {
    signal: options.signal,
    skipGlobalToast: options.skipGlobalToast ?? silent,
    skipRetry: options.skipRetry ?? silent,
  };
}

/**
 * 获取统一工作台在场概览（`GET /api/presence/overview`）。
 */
export function fetchPresenceOverview(
  options?: PresenceRequestOptions,
): Promise<PresenceOverview> {
  return client.get<PresenceOverview>('/presence/overview', buildRequestConfig(options));
}

/**
 * 获取单个数字员工实时在场详情（`GET /api/presence/employees/:id`）。
 */
export function fetchPresenceEmployeeDetail(
  employeeId: string,
  options?: PresenceRequestOptions,
): Promise<PresenceEmployeeDetail> {
  const id = encodeURIComponent(employeeId);
  return client.get<PresenceEmployeeDetail>(
    `/presence/employees/${id}`,
    buildRequestConfig(options),
  );
}

/** 按在场状态统计员工数量，用于工作台顶部态势胶囊与抽屉总览。 */
export function summarizeEmployeePresenceCounts(
  employees: readonly PresenceEmployeeItem[],
): EmployeePresenceCounts {
  const counts: EmployeePresenceCounts = {
    waitingApproval: 0,
    busy: 0,
    onDuty: 0,
    idle: 0,
    offline: 0,
    total: employees.length,
  };
  for (const emp of employees) {
    switch (emp.state) {
      case 'waiting_approval':
        counts.waitingApproval += 1;
        break;
      case 'busy':
        counts.busy += 1;
        break;
      case 'on_duty':
        counts.onDuty += 1;
        break;
      case 'idle':
        counts.idle += 1;
        break;
      case 'offline':
        counts.offline += 1;
        break;
    }
  }
  return counts;
}

export const presenceApi = {
  getOverview: fetchPresenceOverview,
  getEmployeeDetail: fetchPresenceEmployeeDetail,
};
