/**
 * R40-S4 KB Docs 前端契约类型（页面本地镜像）。
 *
 * 后端来源：admin-api/src/modules/knowledge-base。生成 api-types 暂未包含本切片
 * DTO（lead 统一重生成），这里先按后端 DTO 逐字段手写镜像；契约变更时两边同步。
 */

/** 可见范围三档（与后端 KbDocVisibility 同值域）。 */
export type KbDocVisibility = 'private' | 'project' | 'authenticated';

/** 知识文档响应行。 */
export interface KbDoc {
  id: string;
  title: string;
  content: string;
  folder: string;
  tags: string[];
  visibility: KbDocVisibility;
  projectId: string | null;
  aclUserIds: number[];
  ownerUserId: number;
  version: number;
  updatedByUserId: number | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

/** 分页信封。 */
export interface KbDocPage {
  data: KbDoc[];
  total: number;
  page: number;
  pageSize: number;
}

/** 历史版本快照。 */
export interface KbDocVersion {
  id: string;
  docId: string;
  version: number;
  title: string;
  content: string;
  folder: string;
  tags: string[];
  savedByUserId: number;
  createdAt: string;
}

/** GET /kb-docs 查询参数。 */
export interface KbDocListQuery {
  keyword?: string;
  folder?: string;
  tag?: string;
  visibility?: KbDocVisibility;
  page?: number;
  pageSize?: number;
}

/** 创建请求体（ownerUserId / updatedByUserId 只来自 JWT，不入 body）。 */
export interface CreateKbDocInput {
  title: string;
  content: string;
  folder?: string;
  tags?: string[];
  visibility: KbDocVisibility;
  projectId?: string;
  aclUserIds?: number[];
}

/** 编辑请求体：version 必填做乐观锁。 */
export interface UpdateKbDocInput extends CreateKbDocInput {
  version: number;
}

/** 项目选择行（复用 projectsApi.list 的 ProjectViewRow 子集）。 */
export interface ProjectOption {
  id: string;
  name: string;
}
