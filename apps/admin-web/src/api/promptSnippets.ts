import { client } from './client';

export type PromptSnippetsRequestConfig = Parameters<typeof client.get>[1];

/**
 * 服务端持久化指令片段 / 参数化 Playbook 库前端 API 封装。
 *
 * 后端来源：admin-api/src/modules/prompt-snippets。
 * client 的 baseURL 已含 /api，本模块使用相对路径。
 */

export type PromptSnippetScope = 'private' | 'team';
export type PromptSnippetQueryScope = 'all' | 'private' | 'team';

export interface PromptSnippetVariable {
  name: string;
  label?: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
}

export interface PromptSnippet {
  id: string;
  ownerUserId: number;
  scope: PromptSnippetScope;
  title: string;
  description: string | null;
  content: string;
  variables: PromptSnippetVariable[];
  category: string;
  tags: string[];
  employeeId: string | null;
  slashCommand: string | null;
  usageCount: number;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListPromptSnippetsParams {
  scope?: PromptSnippetQueryScope;
  q?: string;
  category?: string;
  employeeId?: string;
  slash?: string;
  page?: number;
  pageSize?: number;
}

export interface PromptSnippetListResponse {
  items: PromptSnippet[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreatePromptSnippetPayload {
  title: string;
  description?: string | null;
  content: string;
  variables?: PromptSnippetVariable[];
  scope?: PromptSnippetScope;
  category?: string;
  tags?: string[];
  employeeId?: string | null;
  slashCommand?: string | null;
  isPinned?: boolean;
}

export interface UpdatePromptSnippetPayload {
  title?: string;
  description?: string | null;
  content?: string;
  variables?: PromptSnippetVariable[];
  scope?: PromptSnippetScope;
  category?: string;
  tags?: string[];
  employeeId?: string | null;
  slashCommand?: string | null;
  isPinned?: boolean;
}

export interface RenderPromptSnippetPayload {
  values?: Record<string, string>;
}

export interface RenderPromptSnippetResponse {
  rendered: string;
  missingRequired: string[];
}

export interface ImportLocalPromptEntry {
  id?: string;
  title?: string;
  content: string;
  description?: string;
  category?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ImportLocalPromptSnippetsPayload {
  entries: ImportLocalPromptEntry[];
}

export interface ImportLocalPromptSnippetsResponse {
  imported: number;
  skipped: number;
  items: PromptSnippet[];
}

function buildListQueryParams(
  params?: ListPromptSnippetsParams,
): Record<string, string | number> | undefined {
  if (!params) return undefined;
  const query: Record<string, string | number> = {};
  if (params.scope) query.scope = params.scope;
  const q = params.q?.trim();
  if (q) query.q = q;
  const category = params.category?.trim();
  if (category) query.category = category;
  const employeeId = params.employeeId?.trim();
  if (employeeId) query.employeeId = employeeId;
  const slash = params.slash?.trim();
  if (slash) query.slash = slash;
  if (typeof params.page === 'number' && Number.isFinite(params.page)) {
    query.page = params.page;
  }
  if (typeof params.pageSize === 'number' && Number.isFinite(params.pageSize)) {
    query.pageSize = params.pageSize;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

/** GET /api/prompt-snippets：分页列出当前用户可见片段（私有 + 团队共享）。 */
export async function listPromptSnippets(
  params?: ListPromptSnippetsParams,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippetListResponse> {
  const query = buildListQueryParams(params);
  const res = await client.get<PromptSnippetListResponse>('/prompt-snippets', {
    ...config,
    params: query,
  });
  return {
    items: Array.isArray(res?.items) ? res.items : [],
    total: typeof res?.total === 'number' ? res.total : 0,
    page: typeof res?.page === 'number' ? res.page : (params?.page ?? 1),
    pageSize:
      typeof res?.pageSize === 'number'
        ? res.pageSize
        : (params?.pageSize ?? 20),
  };
}

/** GET /api/prompt-snippets/:id：获取单条片段详情。 */
export function getPromptSnippet(
  id: string,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippet> {
  return client.get<PromptSnippet>(
    `/prompt-snippets/${encodeURIComponent(id)}`,
    config,
  );
}

/** POST /api/prompt-snippets：创建新指令片段 / 参数化 Playbook。 */
export function createPromptSnippet(
  payload: CreatePromptSnippetPayload,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippet> {
  return client.post<PromptSnippet>('/prompt-snippets', payload, config);
}

/** PATCH /api/prompt-snippets/:id：更新片段（仅属主或管理员）。 */
export function updatePromptSnippet(
  id: string,
  payload: UpdatePromptSnippetPayload,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippet> {
  return client.patch<PromptSnippet>(
    `/prompt-snippets/${encodeURIComponent(id)}`,
    payload,
    config,
  );
}

/** DELETE /api/prompt-snippets/:id：删除片段（仅属主或管理员，204）。 */
export async function deletePromptSnippet(
  id: string,
  config?: PromptSnippetsRequestConfig,
): Promise<void> {
  await client.delete<void>(
    `/prompt-snippets/${encodeURIComponent(id)}`,
    config,
  );
}

/** POST /api/prompt-snippets/:id/render：按变量值渲染提示词并自增使用计数。 */
export function renderPromptSnippet(
  id: string,
  payload: RenderPromptSnippetPayload = {},
  config?: PromptSnippetsRequestConfig,
): Promise<RenderPromptSnippetResponse> {
  return client.post<RenderPromptSnippetResponse>(
    `/prompt-snippets/${encodeURIComponent(id)}/render`,
    payload,
    config,
  );
}

/** POST /api/prompt-snippets/import-local：将旧浏览器 localStorage 常用语批量同步到云端。 */
export function importLocalPromptSnippets(
  payload: ImportLocalPromptSnippetsPayload,
  config?: PromptSnippetsRequestConfig,
): Promise<ImportLocalPromptSnippetsResponse> {
  return client.post<ImportLocalPromptSnippetsResponse>(
    '/prompt-snippets/import-local',
    payload,
    config,
  );
}

export const promptSnippetsApi = {
  list: listPromptSnippets,
  get: getPromptSnippet,
  create: createPromptSnippet,
  update: updatePromptSnippet,
  remove: deletePromptSnippet,
  render: renderPromptSnippet,
  importLocal: importLocalPromptSnippets,
};
