/**
 * W7-9 合规巡检 API 客户端（后端前缀 `/api/compliance-checks`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/compliance-checks/types`——`src/api` 下的手写顶层类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  ComplianceCheckRunDetail,
  ComplianceCheckRunListResponse,
  ComplianceCheckTemplate,
  ComplianceCheckTemplateListResponse,
  ComplianceCheckTemplateStats,
  ComplianceWaiver,
  ComplianceWaiverListResponse,
  CreateComplianceCheckRunRequest,
  CreateComplianceCheckTemplateRequest,
  CreateComplianceWaiverRequest,
  DecideComplianceWaiverRequest,
  ListComplianceCheckRunsParams,
  ListComplianceCheckTemplatesParams,
  ListComplianceWaiversParams,
  PatchComplianceCheckResultRequest,
  UpdateComplianceCheckTemplateRequest,
} from '../pages/compliance-checks/types';

/** GET /compliance-checks/templates 模板列表（非管理员只看启用模板）。 */
export function listComplianceCheckTemplates(
  params?: ListComplianceCheckTemplatesParams,
  signal?: AbortSignal,
): Promise<ComplianceCheckTemplateListResponse> {
  return client.get<ComplianceCheckTemplateListResponse>('/compliance-checks/templates', {
    params,
    signal,
  });
}

/** POST /compliance-checks/templates 新建模板（ADMIN）。 */
export function createComplianceCheckTemplate(
  body: CreateComplianceCheckTemplateRequest,
  signal?: AbortSignal,
): Promise<ComplianceCheckTemplate> {
  return client.post<ComplianceCheckTemplate>('/compliance-checks/templates', body, { signal });
}

/** GET /compliance-checks/templates/:id 读取模板详情。 */
export function getComplianceCheckTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<ComplianceCheckTemplate> {
  return client.get<ComplianceCheckTemplate>(
    '/compliance-checks/templates/' + encodeURIComponent(id),
    { signal },
  );
}

/** PATCH /compliance-checks/templates/:id 更新模板（ADMIN；传 items 即整组替换）。 */
export function updateComplianceCheckTemplate(
  id: string,
  body: UpdateComplianceCheckTemplateRequest,
  signal?: AbortSignal,
): Promise<ComplianceCheckTemplate> {
  return client.patch<ComplianceCheckTemplate>(
    '/compliance-checks/templates/' + encodeURIComponent(id),
    body,
    { signal },
  );
}

/** DELETE /compliance-checks/templates/:id 删除模板（ADMIN；历史运行保留快照）。 */
export function deleteComplianceCheckTemplate(id: string, signal?: AbortSignal): Promise<void> {
  return client.delete<void>('/compliance-checks/templates/' + encodeURIComponent(id), { signal });
}

/** GET /compliance-checks/templates/:id/stats 模板巡检统计。 */
export function getComplianceCheckTemplateStats(
  id: string,
  signal?: AbortSignal,
): Promise<ComplianceCheckTemplateStats> {
  return client.get<ComplianceCheckTemplateStats>(
    '/compliance-checks/templates/' + encodeURIComponent(id) + '/stats',
    { signal },
  );
}

/** GET /compliance-checks/runs 运行列表（分页；普通用户只看自己发起的）。 */
export function listComplianceCheckRuns(
  params?: ListComplianceCheckRunsParams,
  signal?: AbortSignal,
): Promise<ComplianceCheckRunListResponse> {
  return client.get<ComplianceCheckRunListResponse>('/compliance-checks/runs', { params, signal });
}

/** POST /compliance-checks/runs 按模板发起一次巡检。 */
export function startComplianceCheckRun(
  body: CreateComplianceCheckRunRequest,
  signal?: AbortSignal,
): Promise<ComplianceCheckRunDetail> {
  return client.post<ComplianceCheckRunDetail>('/compliance-checks/runs', body, { signal });
}

/** GET /compliance-checks/runs/:id 运行详情（含结果项列表）。 */
export function getComplianceCheckRun(
  id: string,
  signal?: AbortSignal,
): Promise<ComplianceCheckRunDetail> {
  return client.get<ComplianceCheckRunDetail>(
    '/compliance-checks/runs/' + encodeURIComponent(id),
    { signal },
  );
}

/** PATCH /compliance-checks/runs/:runId/results/:resultId 提交单项结果。 */
export function patchComplianceCheckResult(
  runId: string,
  resultId: string,
  body: PatchComplianceCheckResultRequest,
  signal?: AbortSignal,
): Promise<ComplianceCheckRunDetail> {
  return client.patch<ComplianceCheckRunDetail>(
    '/compliance-checks/runs/' +
      encodeURIComponent(runId) +
      '/results/' +
      encodeURIComponent(resultId),
    body,
    { signal },
  );
}

/** POST /compliance-checks/runs/:id/complete 手动完成巡检。 */
export function completeComplianceCheckRun(
  id: string,
  signal?: AbortSignal,
): Promise<ComplianceCheckRunDetail> {
  return client.post<ComplianceCheckRunDetail>(
    '/compliance-checks/runs/' + encodeURIComponent(id) + '/complete',
    undefined,
    { signal },
  );
}

/** GET /compliance-checks/waivers 风险接受单列表（分页；按可见性过滤）。 */
export function listComplianceWaivers(
  params?: ListComplianceWaiversParams,
  signal?: AbortSignal,
): Promise<ComplianceWaiverListResponse> {
  return client.get<ComplianceWaiverListResponse>('/compliance-checks/waivers', {
    params,
    signal,
  });
}

/** POST /compliance-checks/waivers 对未通过的巡检结果申请风险接受。 */
export function createComplianceWaiver(
  body: CreateComplianceWaiverRequest,
  signal?: AbortSignal,
): Promise<ComplianceWaiver> {
  return client.post<ComplianceWaiver>('/compliance-checks/waivers', body, { signal });
}

/** POST /compliance-checks/waivers/:id/approve 批准风险接受单（ADMIN）。 */
export function approveComplianceWaiver(
  id: string,
  body?: DecideComplianceWaiverRequest,
  signal?: AbortSignal,
): Promise<ComplianceWaiver> {
  return client.post<ComplianceWaiver>(
    '/compliance-checks/waivers/' + encodeURIComponent(id) + '/approve',
    body ?? {},
    { signal },
  );
}

/** POST /compliance-checks/waivers/:id/reject 驳回风险接受单（ADMIN）。 */
export function rejectComplianceWaiver(
  id: string,
  body?: DecideComplianceWaiverRequest,
  signal?: AbortSignal,
): Promise<ComplianceWaiver> {
  return client.post<ComplianceWaiver>(
    '/compliance-checks/waivers/' + encodeURIComponent(id) + '/reject',
    body ?? {},
    { signal },
  );
}

/** POST /compliance-checks/waivers/:id/cancel 取消风险接受申请（申请人或 ADMIN）。 */
export function cancelComplianceWaiver(
  id: string,
  signal?: AbortSignal,
): Promise<ComplianceWaiver> {
  return client.post<ComplianceWaiver>(
    '/compliance-checks/waivers/' + encodeURIComponent(id) + '/cancel',
    undefined,
    { signal },
  );
}
