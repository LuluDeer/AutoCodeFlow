/**
 * R40-S4 内部委派前端契约类型。
 *
 * 后端来源：admin-api/src/modules/employee-delegation/（`/api/employee-delegations`）。
 * 生成物 api-types 尚未包含本切片 DTO，故本文件手写镜像；后端字段 camelCase，
 * 新增字段时以 service 层 DTO 为准。
 */

/** 委派状态（与后端 DELEGATION_STATUSES 同值）。 */
export type DelegationStatus =
  'pending' | 'accepted' | 'completed' | 'rejected' | 'cancelled';

/** 编排派发状态（与后端 DELEGATION_DISPATCH_STATUSES 同值）。 */
export type DelegationDispatchStatus =
  'pending_dispatch' | 'dispatching' | 'dispatched' | 'dispatch_failed';

/** 列表视角：sent=我发起的，received=交给我有 grant 的员工，all=并集。 */
export type DelegationBox = 'sent' | 'received' | 'all';

/** 时间线事件动作。 */
export type DelegationEventAction =
  'propose' | 'accept' | 'reject' | 'complete' | 'cancel';

/** 事件时间线条目。 */
export interface DelegationEvent {
  id: string;
  action: DelegationEventAction;
  actorUserId: number | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: string;
}

/** 子单 / 列表汇总（与后端 DelegationSummaryDto 同构）。 */
export interface DelegationSummary {
  total: number;
  statusCounts: Record<DelegationStatus, number>;
  lastCompletedAt: string | null;
}

/** 委派单行（列表行）。 */
export interface Delegation {
  id: string;
  fromEmployeeId: string;
  fromEmployeeName: string | null;
  toEmployeeId: string;
  toEmployeeName: string | null;
  fromUserId: number;
  fromUsername: string | null;
  title: string;
  handoffNote: string;
  expectedOutcome: string | null;
  status: DelegationStatus;
  workItemId: string | null;
  decidedByUserId: number | null;
  decidedAt: string | null;
  rejectReason: string | null;
  returnReason: string | null;
  dueAt: string | null;
  /** 链根委派单 id（链根行等于自身 id）；旧记录可能缺字段。 */
  rootId?: string | null;
  /** 链内层级，含链根从 1 起；旧记录可能缺字段。 */
  depth?: number;
  /** 父委派单 id；链根为 null。 */
  parentDelegationId?: string | null;
  /** 圆桌来源（W59）：来源圆桌所属项目 id。 */
  roundtableProjectId?: string | null;
  /** 圆桌来源（W59）：来源圆桌房间 id；普通委派为 null。 */
  roundtableRoomId?: string | null;
  /** 圆桌来源（W59）：行动项来源发言 id。 */
  roundtableTurnId?: string | null;
  /** 圆桌来源（W59）：Decision Minutes 行动项 id。 */
  roundtableActionItemId?: string | null;
  /** 直接子单汇总；无子单为 null（仅列表读面返回）。 */
  childSummary?: DelegationSummary | null;
  createdAt: string;
  updatedAt: string;
  /** 编排派发状态；旧记录缺字段时为 null。 */
  dispatchStatus: DelegationDispatchStatus | null;
  /** 派发落库的编排 run ID（派发成功后回填）。 */
  orchestrationRunId: string | null;
  /** 派发落库的根 node_run ID（派发成功后回填）。 */
  nodeRunId: string | null;
  /** 派发成功时间。 */
  dispatchedAt: string | null;
  /** 最近一次派发失败的脱敏摘要（截断 500 字）。 */
  dispatchLastError: string | null;
}

/** 详情：委派单 + 事件时间线。 */
export interface DelegationDetail extends Delegation {
  events: DelegationEvent[];
}

/** GET /api/employee-delegations 分页信封。 */
export interface DelegationListResponse {
  data: Delegation[];
  total: number;
  page: number;
  pageSize: number;
  /** 顶层汇总：覆盖过滤 + 可见性范围内的全量条目。 */
  summary: DelegationSummary;
}

/** 列表查询参数。 */
export interface DelegationListParams {
  box?: DelegationBox;
  fromEmployeeId?: string;
  toEmployeeId?: string;
  status?: DelegationStatus;
  /** 按父委派单 id 过滤：只返回该父单的直接子委派。 */
  parentDelegationId?: string;
  page?: number;
  pageSize?: number;
}

/** POST /api/employee-delegations 请求体。 */
export interface CreateDelegationPayload {
  fromEmployeeId: string;
  toEmployeeId: string;
  title: string;
  handoffNote: string;
  expectedOutcome?: string | null;
  dueAt?: string | null;
}

/** 员工下拉选项（来自员工列表的轻量投影）。 */
export interface EmployeeOption {
  id: string;
  name: string;
}
