/**
 * W6-1 审批外出委托前端契约类型（对齐后端 `modules/approval-delegation`）。
 *
 * 放在 pages 目录而非 `src/api`：`check-web-type-drift` 把 `api/*.ts` 顶层
 * interface / type 声明算作手写契约欠账（棘轮只减不增）。
 */

/** 委托来源范围（与后端 CHECK / 白名单同口径）。 */
export type ApprovalDelegationSource = 'all' | 'agent_approval' | 'employee_grant_request';

/** 按判定时刻派生的状态（后端计算，不落库）。 */
export type ApprovalDelegationStatus = 'active' | 'scheduled' | 'expired' | 'disabled';

/** 单条委托视图（字段与后端 `ApprovalDelegationViewDto` 精确一致）。 */
export interface ApprovalDelegationView {
  id: string;
  delegatorUserId: string;
  delegateUserId: string;
  /** 委托人用户名；解析失败时为 null（前端回落展示 id）。 */
  delegatorUsername: string | null;
  delegateUsername: string | null;
  sourceScope: ApprovalDelegationSource;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  enabled: boolean;
  lastNotifiedAt: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  status: ApprovalDelegationStatus;
}

/** GET /approval-delegations/mine 响应：我给出的 / 我收到的。 */
export interface ApprovalDelegationMineResponse {
  given: ApprovalDelegationView[];
  received: ApprovalDelegationView[];
  now: string;
}

/** GET /approval-delegations/effective 响应。 */
export interface EffectiveApprovalDelegationResponse {
  /** 命中的最新一条；无命中为 null。 */
  delegation: ApprovalDelegationView | null;
  /** 命中条数（>1 表示存在历史重叠数据，已按 startsAt 最新选取）。 */
  matchedCount: number;
}

/** POST /approval-delegations 请求体。 */
export interface CreateApprovalDelegationRequest {
  /** 委托人；普通用户只能省略（= 自己），ADMIN 可代建。 */
  delegatorUserId?: string;
  delegateUserId: string;
  sourceScope?: ApprovalDelegationSource;
  /** ISO 8601。 */
  startsAt: string;
  /** ISO 8601，必须晚于 startsAt。 */
  endsAt: string;
  reason?: string;
  enabled?: boolean;
}

/** PATCH /approval-delegations/:id 请求体（全部字段可选）。 */
export interface UpdateApprovalDelegationRequest {
  delegateUserId?: string;
  sourceScope?: ApprovalDelegationSource;
  startsAt?: string;
  endsAt?: string;
  reason?: string;
  enabled?: boolean;
}

/** POST /approval-delegations/:id/notify 响应。 */
export interface NotifyApprovalDelegationResponse {
  delegation: ApprovalDelegationView;
  /** 站内通知是否写入成功。 */
  delivered: boolean;
  /** 未送达原因；delivered=true 时为 null。 */
  reason: string | null;
}
