/**
 * W6-3 入职清单 API 客户端。
 *
 * 后端路由前缀 /api/onboarding（client baseURL 已含 /api，这里不重复加）。
 * 视图类型定义在 pages/onboarding/types.ts，本文件**不新增顶格类型声明**
 * （scripts/check-web-type-drift.mjs 把 src/api/*.ts 的手写类型冻结在基线里，
 * 新增即红；本切片未获准扩充该基线）。
 */
import { client } from './client';
import type {
  CreateOnboardingRunRequest,
  CreateOnboardingTemplateRequest,
  ListOnboardingRunsParams,
  ListOnboardingTemplatesParams,
  OnboardingRunListResponse,
  OnboardingRunProgress,
  OnboardingRunView,
  OnboardingTemplateListResponse,
  OnboardingTemplateView,
  PatchOnboardingRunItemRequest,
  UpdateOnboardingTemplateRequest,
} from '../pages/onboarding/types';

/** GET /onboarding/templates 模板列表（非管理员只看启用模板）。 */
export function listOnboardingTemplates(
  params?: ListOnboardingTemplatesParams,
  signal?: AbortSignal,
): Promise<OnboardingTemplateListResponse> {
  return client.get<OnboardingTemplateListResponse>('/onboarding/templates', { params, signal });
}

/** POST /onboarding/templates 新建模板（ADMIN）。 */
export function createOnboardingTemplate(
  body: CreateOnboardingTemplateRequest,
  signal?: AbortSignal,
): Promise<OnboardingTemplateView> {
  return client.post<OnboardingTemplateView>('/onboarding/templates', body, { signal });
}

/** PATCH /onboarding/templates/:id 更新模板（ADMIN；传 items 即整组替换）。 */
export function updateOnboardingTemplate(
  id: string,
  body: UpdateOnboardingTemplateRequest,
  signal?: AbortSignal,
): Promise<OnboardingTemplateView> {
  return client.patch<OnboardingTemplateView>(
    '/onboarding/templates/' + encodeURIComponent(id),
    body,
    { signal },
  );
}

/** DELETE /onboarding/templates/:id 删除模板（ADMIN；已有实例时 409）。 */
export function deleteOnboardingTemplate(id: string, signal?: AbortSignal): Promise<void> {
  return client.delete<void>('/onboarding/templates/' + encodeURIComponent(id), { signal });
}

/** GET /onboarding/runs 实例列表（我的 / 我管理的；ADMIN 缺省看全量）。 */
export function listOnboardingRuns(
  params?: ListOnboardingRunsParams,
  signal?: AbortSignal,
): Promise<OnboardingRunListResponse> {
  return client.get<OnboardingRunListResponse>('/onboarding/runs', { params, signal });
}

/** POST /onboarding/runs 给新员工实例化清单。 */
export function createOnboardingRun(
  body: CreateOnboardingRunRequest,
  signal?: AbortSignal,
): Promise<OnboardingRunView> {
  return client.post<OnboardingRunView>('/onboarding/runs', body, { signal });
}

/** GET /onboarding/runs/:id 实例详情。 */
export function getOnboardingRun(id: string, signal?: AbortSignal): Promise<OnboardingRunView> {
  return client.get<OnboardingRunView>('/onboarding/runs/' + encodeURIComponent(id), { signal });
}

/** GET /onboarding/runs/:id/progress 进度（total / done / overdue / percent）。 */
export function getOnboardingRunProgress(
  id: string,
  signal?: AbortSignal,
): Promise<OnboardingRunProgress> {
  return client.get<OnboardingRunProgress>(
    '/onboarding/runs/' + encodeURIComponent(id) + '/progress',
    { signal },
  );
}

/** PATCH /onboarding/runs/:id/items/:key 勾选 / 取消勾选与备注。 */
export function patchOnboardingRunItem(
  id: string,
  key: string,
  body: PatchOnboardingRunItemRequest,
  signal?: AbortSignal,
): Promise<OnboardingRunView> {
  return client.patch<OnboardingRunView>(
    '/onboarding/runs/' + encodeURIComponent(id) + '/items/' + encodeURIComponent(key),
    body,
    { signal },
  );
}

/** POST /onboarding/runs/:id/complete 完成清单（重复提交幂等）。 */
export function completeOnboardingRun(id: string, signal?: AbortSignal): Promise<OnboardingRunView> {
  return client.post<OnboardingRunView>(
    '/onboarding/runs/' + encodeURIComponent(id) + '/complete',
    undefined,
    { signal },
  );
}

/** POST /onboarding/runs/:id/cancel 取消清单（重复提交幂等）。 */
export function cancelOnboardingRun(id: string, signal?: AbortSignal): Promise<OnboardingRunView> {
  return client.post<OnboardingRunView>(
    '/onboarding/runs/' + encodeURIComponent(id) + '/cancel',
    undefined,
    { signal },
  );
}
