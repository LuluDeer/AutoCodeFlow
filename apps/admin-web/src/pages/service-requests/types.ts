/**
 * W7-8 服务台申请单前端契约类型（对齐后端 `modules/service-requests`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 模板动态字段类型（与后端白名单同口径）。 */
export type ServiceRequestFieldType =
  "text" | "textarea" | "number" | "select" | "date" | "checkbox";

/** 申请状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type ServiceRequestStatus =
  | "submitted"
  | "approved"
  | "rejected"
  | "in_progress"
  | "fulfilled"
  | "cancelled";

/** 时间线事件动作。 */
export type ServiceRequestEventAction =
  "submitted" | "approved" | "rejected" | "started" | "fulfilled" | "cancelled";

/** 列表视角：mine = 我提交的；all = 全量（仅 ADMIN 生效）。 */
export type ServiceRequestScope = "mine" | "all";

/** 模板字段视图（对齐 `ServiceRequestFieldViewDto`）。 */
export interface ServiceRequestField {
  key: string;
  label: string;
  type: ServiceRequestFieldType;
  required: boolean;
  options: string[];
  placeholder: string | null;
}

/** 模板字段写入（对齐 `ServiceRequestFieldDto`）。 */
export interface ServiceRequestFieldInput {
  key: string;
  label: string;
  type: ServiceRequestFieldType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
}

/** 模板视图（对齐 `ServiceRequestTemplateViewDto`）。 */
export interface ServiceRequestTemplate {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  icon: string | null;
  fields: ServiceRequestField[];
  enabled: boolean;
  slaHours: number | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 模板列表信封。 */
export interface ServiceRequestTemplateListResponse {
  items: ServiceRequestTemplate[];
}

/** 新建模板请求体（对齐 `CreateServiceRequestTemplateDto`）。 */
export interface CreateServiceRequestTemplateRequest {
  name: string;
  description?: string | null;
  category?: string | null;
  icon?: string | null;
  fields: ServiceRequestFieldInput[];
  enabled?: boolean;
  slaHours?: number | null;
}

/** 更新模板请求体（字段级可选；传 fields 即整组替换）。 */
export type UpdateServiceRequestTemplateRequest =
  Partial<CreateServiceRequestTemplateRequest>;

/** 模板列表查询参数。 */
export interface ListServiceRequestTemplatesParams {
  includeDisabled?: boolean;
}

/** 时间线事件（对齐 `ServiceRequestEventViewDto`）。 */
export interface ServiceRequestEvent {
  id: string;
  requestId: string;
  actorUserId: string;
  action: ServiceRequestEventAction;
  note: string | null;
  createdAt: string;
}

/** 申请视图（对齐 `ServiceRequestViewDto`）。 */
export interface ServiceRequest {
  id: string;
  templateId: string;
  templateName: string;
  requesterUserId: string;
  title: string;
  formData: Record<string, unknown>;
  status: ServiceRequestStatus;
  approverUserId: string | null;
  approvedAt: string | null;
  decisionNote: string | null;
  assigneeUserId: string | null;
  fulfilledAt: string | null;
  fulfillNote: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 申请详情（对齐 `ServiceRequestDetailViewDto`）。 */
export interface ServiceRequestDetail extends ServiceRequest {
  events: ServiceRequestEvent[];
}

/** 分页列表信封（对齐 `ServiceRequestListDto`）。 */
export interface ServiceRequestListResponse {
  items: ServiceRequest[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 提交申请请求体（对齐 `CreateServiceRequestDto`）。 */
export interface CreateServiceRequestPayload {
  templateId: string;
  title: string;
  formData: Record<string, unknown>;
}

/** 申请列表查询参数。 */
export interface ListServiceRequestsParams {
  page?: number;
  pageSize?: number;
  scope?: ServiceRequestScope;
  status?: ServiceRequestStatus;
  templateId?: string;
}

/** 审批 / 驳回请求体。 */
export interface ServiceRequestDecisionPayload {
  note?: string | null;
}

/** 开始处理请求体。 */
export interface StartServiceRequestPayload {
  assigneeUserId?: string | null;
  note?: string | null;
}

/** 完成处理请求体。 */
export interface FulfillServiceRequestPayload {
  note?: string | null;
}
