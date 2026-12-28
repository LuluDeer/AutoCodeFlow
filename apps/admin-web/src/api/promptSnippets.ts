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
export type PromptSnippetVariableType =
  | 'text'
  | 'textarea'
  | 'select'
  | 'number'
  | 'date'
  | 'boolean';

export interface PromptSnippetVariable {
  name: string;
  label?: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
  type?: PromptSnippetVariableType;
  options?: string[];
  min?: number;
  max?: number;
  pattern?: string;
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
  commitMessage?: string | null;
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
  commitMessage?: string | null;
}

export interface RenderPromptSnippetContext {
  timezone?: string;
  activeProject?: string;
  activeEmployee?: string;
  sessionId?: string;
  clipboard?: string;
  selectedText?: string;
}

export interface RenderPromptSnippetPayload {
  values?: Record<string, string>;
  context?: RenderPromptSnippetContext;
}

export interface PromptSnippetValueValidationError {
  name: string;
  reason: string;
}

export interface RenderPromptSnippetResponse {
  rendered: string;
  missingRequired: string[];
  resolvedMacros?: Record<string, string>;
  validationErrors?: PromptSnippetValueValidationError[];
}

export interface PromptSnippetMacroCatalogItem {
  name: string;
  token: string;
  source: 'system' | 'context' | 'client';
  optional: boolean;
  description: string;
  descriptionEn: string;
  example: string;
}

export interface PromptSnippetShorthandExample {
  syntax: string;
  description: string;
  descriptionEn: string;
}

export interface PromptSnippetMacroCatalog {
  macros: PromptSnippetMacroCatalogItem[];
  shorthandExamples: PromptSnippetShorthandExample[];
  supportedVariableTypes: PromptSnippetVariableType[];
}

export interface PromptSnippetVersion {
  id: string;
  snippetId: string;
  version: number;
  title: string;
  content: string;
  variables: PromptSnippetVariable[];
  slashCommand: string | null;
  commitMessage: string | null;
  authorUserId: number | null;
  createdAt: string;
}

export interface ListPromptSnippetVersionsParams {
  page?: number;
  pageSize?: number;
}

export interface PromptSnippetVersionListResponse {
  snippetId: string;
  latestVersion: number | null;
  items: PromptSnippetVersion[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PromptSnippetDiffLine {
  kind: 'context' | 'add' | 'remove';
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface PromptSnippetVersionDiffSide {
  label: string;
  version: number | null;
  title: string;
  slashCommand: string | null;
  variables: PromptSnippetVariable[];
  createdAt: string | null;
}

export interface PromptSnippetVersionDiffStats {
  added: number;
  removed: number;
  unchanged: number;
}

export interface PromptSnippetVersionDiffResponse {
  snippetId: string;
  compareTo: string;
  hasChanges: boolean;
  from: PromptSnippetVersionDiffSide;
  to: PromptSnippetVersionDiffSide;
  titleChanged: boolean;
  slashCommandChanged: boolean;
  variablesChanged: boolean;
  stats: PromptSnippetVersionDiffStats;
  lines: PromptSnippetDiffLine[];
  unifiedDiff: string;
}

export interface RestorePromptSnippetVersionResponse {
  snippet: PromptSnippet;
  restoredFromVersion: number;
  newVersion: number;
  version: PromptSnippetVersion;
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

/** GET /api/prompt-snippets/macros：获取支持的内置动态上下文宏与简写示例目录。 */
export function getPromptSnippetMacros(
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippetMacroCatalog> {
  return client.get<PromptSnippetMacroCatalog>(
    '/prompt-snippets/macros',
    config,
  );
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

/** PATCH /api/prompt-snippets/:id：更新片段（仅属主或管理员，并写入版本快照）。 */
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

/** POST /api/prompt-snippets/:id/render：按变量值与动态上下文宏渲染提示词并自增使用计数。 */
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

/** GET /api/prompt-snippets/:id/versions：列出指令片段的不可变历史版本（按版本号倒序）。 */
export async function listPromptSnippetVersions(
  id: string,
  params?: ListPromptSnippetVersionsParams,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippetVersionListResponse> {
  const query: Record<string, number> = {};
  if (typeof params?.page === 'number' && Number.isFinite(params.page)) {
    query.page = params.page;
  }
  if (typeof params?.pageSize === 'number' && Number.isFinite(params.pageSize)) {
    query.pageSize = params.pageSize;
  }
  const res = await client.get<PromptSnippetVersionListResponse>(
    `/prompt-snippets/${encodeURIComponent(id)}/versions`,
    {
      ...config,
      params: Object.keys(query).length > 0 ? query : undefined,
    },
  );
  return {
    snippetId: res?.snippetId ?? id,
    latestVersion:
      typeof res?.latestVersion === 'number' ? res.latestVersion : null,
    items: Array.isArray(res?.items) ? res.items : [],
    total: typeof res?.total === 'number' ? res.total : 0,
    page: typeof res?.page === 'number' ? res.page : (params?.page ?? 1),
    pageSize:
      typeof res?.pageSize === 'number'
        ? res.pageSize
        : (params?.pageSize ?? 20),
  };
}

/** GET /api/prompt-snippets/:id/versions/:version/diff：获取指定版本的行级 Diff。 */
export function diffPromptSnippetVersion(
  id: string,
  version: number,
  compareTo?: string,
  config?: PromptSnippetsRequestConfig,
): Promise<PromptSnippetVersionDiffResponse> {
  const trimmedCompare = compareTo?.trim();
  return client.get<PromptSnippetVersionDiffResponse>(
    `/prompt-snippets/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}/diff`,
    {
      ...config,
      params: trimmedCompare ? { compareTo: trimmedCompare } : undefined,
    },
  );
}

/** POST /api/prompt-snippets/:id/versions/:version/restore：回滚到指定历史版本并写入新快照。 */
export function restorePromptSnippetVersion(
  id: string,
  version: number,
  commitMessage?: string | null,
  config?: PromptSnippetsRequestConfig,
): Promise<RestorePromptSnippetVersionResponse> {
  const trimmedMsg = commitMessage?.trim();
  return client.post<RestorePromptSnippetVersionResponse>(
    `/prompt-snippets/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}/restore`,
    trimmedMsg ? { commitMessage: trimmedMsg } : {},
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
  getMacros: getPromptSnippetMacros,
  create: createPromptSnippet,
  update: updatePromptSnippet,
  remove: deletePromptSnippet,
  render: renderPromptSnippet,
  listVersions: listPromptSnippetVersions,
  diffVersion: diffPromptSnippetVersion,
  restoreVersion: restorePromptSnippetVersion,
  importLocal: importLocalPromptSnippets,
};
