/**
 * R40-S4 KB Docs 前端 API 客户端（页面私有）。
 *
 * 后端来源：admin-api/src/modules/knowledge-base（/kb-docs）。
 * client 的 baseURL 已含 `/api`，这里只写相对路径；响应拦截器已拆信封，
 * 返回值就是 data 本体。
 */
import { client } from '../../api/client';
import type {
  CreateKbDocInput,
  KbDoc,
  KbDocListQuery,
  KbDocPage,
  KbDocVersion,
  UpdateKbDocInput,
} from './types';

export const kbDocsApi = {
  /** 分页列表（关键词 / 目录 / 标签 / 可见范围过滤）。 */
  list: (params: KbDocListQuery) =>
    client.get<KbDocPage>('/kb-docs', { params }),

  /** 单篇详情（不可见与不存在统一 404）。 */
  get: (id: string) => client.get<KbDoc>(`/kb-docs/${id}`),

  /** 新建文档。 */
  create: (input: CreateKbDocInput) => client.post<KbDoc>('/kb-docs', input),

  /** 编辑文档（乐观锁 version 冲突返回 409）。 */
  update: (id: string, input: UpdateKbDocInput) =>
    client.patch<KbDoc>(`/kb-docs/${id}`, input),

  /** 软归档（owner 或 ADMIN）。 */
  archive: (id: string) => client.post<KbDoc>(`/kb-docs/${id}/archive`),

  /** 历史版本列表（版本号倒序）。 */
  listVersions: (id: string) =>
    client.get<KbDocVersion[]>(`/kb-docs/${id}/versions`),

  /** 历史版本详情。 */
  getVersion: (id: string, version: number) =>
    client.get<KbDocVersion>(`/kb-docs/${id}/versions/${version}`),

  /** 恢复到指定历史版本（生成新快照，不改写历史）。 */
  restore: (id: string, version: number) =>
    client.post<KbDoc>(`/kb-docs/${id}/restore/${version}`),
};
