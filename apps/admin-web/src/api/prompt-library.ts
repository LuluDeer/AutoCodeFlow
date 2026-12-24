/**
 * W6-6：团队提示词库前端 API 客户端（对齐 admin-api /prompt-templates）。
 *
 * baseURL 由 api/client.ts 的 axios 实例统一注入（含 /api），这里路径不带 /api 前缀。
 */
import { client } from './client';
import type {
  CreatePromptTemplatePayload,
  PromptTemplateFavoriteResult,
  PromptTemplateListQuery,
  PromptTemplateListResponse,
  PromptTemplateRenderResult,
  PromptTemplateUseResult,
  PromptTemplateView,
  UpdatePromptTemplatePayload,
} from '../pages/prompt-library/types';

/** 检索当前用户可见的模板（分页）。 */
export function listPromptTemplates(
  query: PromptTemplateListQuery = {},
  signal?: AbortSignal,
): Promise<PromptTemplateListResponse> {
  return client.get<PromptTemplateListResponse>('/prompt-templates', {
    params: query,
    signal,
  });
}

/** 读取模板详情（已归档后端返回 409 PROMPT_LIBRARY_ARCHIVED）。 */
export function getPromptTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<PromptTemplateView> {
  return client.get<PromptTemplateView>(
    '/prompt-templates/' + encodeURIComponent(id),
    { signal },
  );
}

/** 新建模板（variables 由后端从正文提取，请求体不传）。 */
export function createPromptTemplate(
  payload: CreatePromptTemplatePayload,
  signal?: AbortSignal,
): Promise<PromptTemplateView> {
  return client.post<PromptTemplateView>('/prompt-templates', payload, {
    signal,
  });
}

/** 更新模板（仅属主或管理员；正文改动后后端重算 variables）。 */
export function updatePromptTemplate(
  id: string,
  payload: UpdatePromptTemplatePayload,
  signal?: AbortSignal,
): Promise<PromptTemplateView> {
  return client.patch<PromptTemplateView>(
    '/prompt-templates/' + encodeURIComponent(id),
    payload,
    { signal },
  );
}

/** 归档模板（软删除，仅属主或管理员）。 */
export function archivePromptTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  return client.delete<void>('/prompt-templates/' + encodeURIComponent(id), {
    signal,
  });
}

/** 渲染占位符：缺变量后端 400 并在 params.missing 列出。 */
export function renderPromptTemplate(
  id: string,
  variables: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<PromptTemplateRenderResult> {
  return client.post<PromptTemplateRenderResult>(
    '/prompt-templates/' + encodeURIComponent(id) + '/render',
    { variables },
    { signal },
  );
}

/**
 * 使用计数 +1（后端原子 UPDATE）。
 *
 * 命名刻意不用 `use*` 前缀：那是 React Hook 的命名约定，在普通回调里调用会被
 * `react-hooks/rules-of-hooks` 判成「Hook 用在非组件函数里」。
 */
export function incrementPromptTemplateUsage(
  id: string,
  signal?: AbortSignal,
): Promise<PromptTemplateUseResult> {
  return client.post<PromptTemplateUseResult>(
    '/prompt-templates/' + encodeURIComponent(id) + '/use',
    undefined,
    { signal },
  );
}

/** 克隆为当前用户的私有副本。 */
export function clonePromptTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<PromptTemplateView> {
  return client.post<PromptTemplateView>(
    '/prompt-templates/' + encodeURIComponent(id) + '/clone',
    undefined,
    { signal },
  );
}

/** 收藏（幂等）。 */
export function favoritePromptTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<PromptTemplateFavoriteResult> {
  return client.post<PromptTemplateFavoriteResult>(
    '/prompt-templates/' + encodeURIComponent(id) + '/favorite',
    undefined,
    { signal },
  );
}

/** 取消收藏（幂等）。 */
export function unfavoritePromptTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<PromptTemplateFavoriteResult> {
  return client.delete<PromptTemplateFavoriteResult>(
    '/prompt-templates/' + encodeURIComponent(id) + '/favorite',
    { signal },
  );
}
