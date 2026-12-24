/**
 * W6-7 知识库网页导入前端 API 客户端。
 *
 * 后端来源：admin-api/src/modules/knowledge-base/ingest/（挂在 /kb-docs 下）。
 * client 的 baseURL 已含 `/api`，这里只写相对路径；响应拦截器已拆信封，
 * 返回值就是 data 本体。
 *
 * 契约类型定义在 `pages/kb-ingest/types`：`check-web-type-drift` 把
 * `src/api/*.ts` 的顶层 interface / type 声明算作手写契约欠账。
 */
import { client } from './client';
import type { KbIngestResult, KbSourceList, KbSourceStatus } from '../pages/kb-ingest/types';

export type {
  KbIngestResult,
  KbSource,
  KbSourceList,
  KbSourceStatus,
} from '../pages/kb-ingest/types';

export const kbIngestApi = {
  /** 粘贴 URL 导入：创建或复用来源并立即同步抓取。 */
  ingest: (input: { url: string; title?: string }) =>
    client.post<KbIngestResult>('/kb-docs/ingest', input),

  /** 当前用户的来源列表（可按状态筛选）。 */
  listSources: (params?: { status?: KbSourceStatus }, signal?: AbortSignal) =>
    client.get<KbSourceList>('/kb-docs/sources', { params, signal }),

  /** 重同步一个来源。 */
  resync: (id: string) => client.post<KbIngestResult>(`/kb-docs/sources/${id}/resync`),

  /** 删除来源行；purgeDoc 时同时归档文档（仅 ADMIN）。 */
  remove: (id: string, purgeDoc = false) =>
    client.delete<void>(
      `/kb-docs/sources/${id}`,
      purgeDoc ? { params: { purgeDoc: true } } : undefined,
    ),
};
