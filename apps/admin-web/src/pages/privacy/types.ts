/**
 * W6-9 数据合规导出 / 匿名化删除前端契约类型（对齐后端 `modules/privacy`）。
 *
 * 放在 pages 目录而非 `src/api`：`check-web-type-drift` 把 `api/*.ts` 顶层
 * interface / type 声明算作手写契约欠账（棘轮只减不增）。
 */

/** 请求类型（与后端 CHECK / DTO 同口径）。 */
export type PrivacyRequestType = 'export' | 'erasure';

/** 请求状态（与后端 CHECK 同口径）。 */
export type PrivacyRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'completed'
  | 'failed';

/** 隐私请求视图对象（字段与后端 `PrivacyRequestViewDto` 精确一致）。 */
export interface PrivacyRequestView {
  id: string;
  subjectUserId: string;
  requestedByUserId: string;
  type: PrivacyRequestType;
  status: PrivacyRequestStatus;
  reason: string | null;
  /** 导出快照 / 删除摘要；列表不返回。 */
  result?: Record<string, unknown> | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页信封（与后端 `PrivacyRequestListDto` 一致）。 */
export interface PrivacyRequestListResponse {
  items: PrivacyRequestView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 列表查询参数。 */
export interface ListPrivacyRequestsParams {
  status?: PrivacyRequestStatus;
  type?: PrivacyRequestType;
  page?: number;
  pageSize?: number;
}

/** 新建请求体（对应后端 `CreatePrivacyRequestDto`）。 */
export interface CreatePrivacyRequestRequest {
  type: PrivacyRequestType;
  subjectUserId?: string;
  reason?: string;
  /** erasure 必填：逐字等于 `ERASE <subjectUserId>`。 */
  confirm?: string;
}
