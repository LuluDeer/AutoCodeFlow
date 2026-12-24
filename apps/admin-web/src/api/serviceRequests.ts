/**
 * W7-8 服务台申请单 API 客户端（后端前缀 `/api/service-requests`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/service-requests/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from "./client";
import type {
  CreateServiceRequestPayload,
  CreateServiceRequestTemplateRequest,
  FulfillServiceRequestPayload,
  ListServiceRequestsParams,
  ListServiceRequestTemplatesParams,
  ServiceRequest,
  ServiceRequestDecisionPayload,
  ServiceRequestDetail,
  ServiceRequestListResponse,
  ServiceRequestTemplate,
  ServiceRequestTemplateListResponse,
  StartServiceRequestPayload,
  UpdateServiceRequestTemplateRequest,
} from "../pages/service-requests/types";

/** GET /service-requests/templates 模板列表（非管理员只看启用模板）。 */
export function listServiceRequestTemplates(
  params: ListServiceRequestTemplatesParams = {},
  signal?: AbortSignal,
): Promise<ServiceRequestTemplateListResponse> {
  return client.get<ServiceRequestTemplateListResponse>(
    "/service-requests/templates",
    {
      params,
      signal,
    },
  );
}

/** GET /service-requests/templates/:id 模板详情。 */
export function getServiceRequestTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<ServiceRequestTemplate> {
  return client.get<ServiceRequestTemplate>(
    "/service-requests/templates/" + encodeURIComponent(id),
    { signal },
  );
}

/** POST /service-requests/templates 新建模板（ADMIN）。 */
export function createServiceRequestTemplate(
  body: CreateServiceRequestTemplateRequest,
  signal?: AbortSignal,
): Promise<ServiceRequestTemplate> {
  return client.post<ServiceRequestTemplate>(
    "/service-requests/templates",
    body,
    { signal },
  );
}

/** PATCH /service-requests/templates/:id 更新模板（ADMIN；传 fields 即整组替换）。 */
export function updateServiceRequestTemplate(
  id: string,
  body: UpdateServiceRequestTemplateRequest,
  signal?: AbortSignal,
): Promise<ServiceRequestTemplate> {
  return client.patch<ServiceRequestTemplate>(
    "/service-requests/templates/" + encodeURIComponent(id),
    body,
    { signal },
  );
}

/** DELETE /service-requests/templates/:id 删除模板（ADMIN；既有申请保留快照）。 */
export function deleteServiceRequestTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  return client.delete<void>(
    "/service-requests/templates/" + encodeURIComponent(id),
    { signal },
  );
}

/** GET /service-requests 申请分页列表（默认只看自己；ADMIN 可 scope=all）。 */
export function listServiceRequests(
  params: ListServiceRequestsParams = {},
  signal?: AbortSignal,
): Promise<ServiceRequestListResponse> {
  return client.get<ServiceRequestListResponse>("/service-requests", {
    params,
    signal,
  });
}

/** POST /service-requests 提交申请（登录用户）。 */
export function createServiceRequest(
  body: CreateServiceRequestPayload,
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>("/service-requests", body, { signal });
}

/** GET /service-requests/:id 申请详情（含时间线）。 */
export function getServiceRequest(
  id: string,
  signal?: AbortSignal,
): Promise<ServiceRequestDetail> {
  return client.get<ServiceRequestDetail>(
    "/service-requests/" + encodeURIComponent(id),
    {
      signal,
    },
  );
}

/** POST /service-requests/:id/approve 审批通过（ADMIN）。 */
export function approveServiceRequest(
  id: string,
  body: ServiceRequestDecisionPayload = {},
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>(
    "/service-requests/" + encodeURIComponent(id) + "/approve",
    body,
    { signal },
  );
}

/** POST /service-requests/:id/reject 驳回（ADMIN）。 */
export function rejectServiceRequest(
  id: string,
  body: ServiceRequestDecisionPayload = {},
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>(
    "/service-requests/" + encodeURIComponent(id) + "/reject",
    body,
    { signal },
  );
}

/** POST /service-requests/:id/start 开始处理（ADMIN）。 */
export function startServiceRequest(
  id: string,
  body: StartServiceRequestPayload = {},
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>(
    "/service-requests/" + encodeURIComponent(id) + "/start",
    body,
    { signal },
  );
}

/** POST /service-requests/:id/fulfill 完成处理（ADMIN 或当前处理人）。 */
export function fulfillServiceRequest(
  id: string,
  body: FulfillServiceRequestPayload = {},
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>(
    "/service-requests/" + encodeURIComponent(id) + "/fulfill",
    body,
    { signal },
  );
}

/** POST /service-requests/:id/cancel 取消申请（申请人本人）。 */
export function cancelServiceRequest(
  id: string,
  signal?: AbortSignal,
): Promise<ServiceRequest> {
  return client.post<ServiceRequest>(
    "/service-requests/" + encodeURIComponent(id) + "/cancel",
    undefined,
    { signal },
  );
}
