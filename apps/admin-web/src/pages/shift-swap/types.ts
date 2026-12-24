/**
 * W7-5 换班申请与审批前端契约类型（对齐后端 `modules/shift-swap`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 换班申请状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type ShiftSwapStatus =
  | 'pending_peer'
  | 'pending_admin'
  | 'approved'
  | 'rejected'
  | 'cancelled';

/** 列表视角。 */
export type ShiftSwapScope = 'mine' | 'to_review' | 'all';

/** 管理员审批动作。 */
export type ShiftSwapDecision = 'approve' | 'reject';

/** 换班申请视图（对齐 `ShiftSwapViewDto`）。 */
export interface ShiftSwap {
  id: string;
  scheduleId: string;
  requesterUserId: number;
  targetUserId: number;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  status: ShiftSwapStatus;
  peerRespondedAt: string | null;
  adminDecidedByUserId: number | null;
  adminDecidedAt: string | null;
  adminNote: string | null;
  overrideId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页列表信封（对齐 `ShiftSwapListDto`）。 */
export interface ShiftSwapListResponse {
  items: ShiftSwap[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 新建请求体（对齐 `CreateShiftSwapDto`）。 */
export interface CreateShiftSwapPayload {
  scheduleId: string;
  targetUserId: number;
  startsAt: string;
  endsAt: string;
  reason?: string | null;
}

/** 管理员审批请求体（对齐 `DecideShiftSwapDto`）。 */
export interface DecideShiftSwapPayload {
  decision: ShiftSwapDecision;
  note?: string | null;
}

/** 列表查询参数。 */
export interface ListShiftSwapsQuery {
  page?: number;
  pageSize?: number;
  scope?: ShiftSwapScope;
}
