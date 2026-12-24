/**
 * W7-10 个人自动化规则 API 客户端（后端前缀 `/api/personal-automations`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/personal-automations/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreatePersonalAutomationPayload,
  ListPersonalAutomationRunsQuery,
  PersonalAutomation,
  PersonalAutomationListResponse,
  PersonalAutomationRun,
  PersonalAutomationRunListResponse,
  TogglePersonalAutomationPayload,
  UpdatePersonalAutomationPayload,
} from '../pages/personal-automations/types';

/** 列出当前用户的规则（创建时间倒序）。 */
export function listPersonalAutomations(
  signal?: AbortSignal,
): Promise<PersonalAutomationListResponse> {
  return client.get<PersonalAutomationListResponse>('/personal-automations', { signal });
}

/** 读取规则详情；非本人与不存在同为 404。 */
export function getPersonalAutomation(
  id: string,
  signal?: AbortSignal,
): Promise<PersonalAutomation> {
  return client.get<PersonalAutomation>(`/personal-automations/${encodeURIComponent(id)}`, {
    signal,
  });
}

/** 新建规则（每用户最多 50 条）。 */
export function createPersonalAutomation(
  body: CreatePersonalAutomationPayload,
): Promise<PersonalAutomation> {
  return client.post<PersonalAutomation>('/personal-automations', body);
}

/** 更新规则（仅本人）。 */
export function updatePersonalAutomation(
  id: string,
  body: UpdatePersonalAutomationPayload,
): Promise<PersonalAutomation> {
  return client.patch<PersonalAutomation>(
    `/personal-automations/${encodeURIComponent(id)}`,
    body,
  );
}

/** 启用 / 停用规则（仅本人）。 */
export function togglePersonalAutomation(
  id: string,
  body: TogglePersonalAutomationPayload,
): Promise<PersonalAutomation> {
  return client.post<PersonalAutomation>(
    `/personal-automations/${encodeURIComponent(id)}/toggle`,
    body,
  );
}

/** 删除规则及其运行记录（仅本人）。 */
export function deletePersonalAutomation(id: string): Promise<void> {
  return client.delete<void>(`/personal-automations/${encodeURIComponent(id)}`);
}

/** 手动执行一次规则（仅本人）。 */
export function runPersonalAutomation(id: string): Promise<PersonalAutomationRun> {
  return client.post<PersonalAutomationRun>(
    `/personal-automations/${encodeURIComponent(id)}/run`,
  );
}

/** 当前用户全部规则的运行记录分页。 */
export function listPersonalAutomationRuns(
  params: ListPersonalAutomationRunsQuery = {},
  signal?: AbortSignal,
): Promise<PersonalAutomationRunListResponse> {
  return client.get<PersonalAutomationRunListResponse>('/personal-automations/runs', {
    params,
    signal,
  });
}

/** 某条本人规则的运行记录分页。 */
export function listRunsForAutomation(
  id: string,
  params: ListPersonalAutomationRunsQuery = {},
  signal?: AbortSignal,
): Promise<PersonalAutomationRunListResponse> {
  return client.get<PersonalAutomationRunListResponse>(
    `/personal-automations/${encodeURIComponent(id)}/runs`,
    { params, signal },
  );
}
