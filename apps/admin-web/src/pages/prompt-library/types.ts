/**
 * W6-6：团队提示词库前端契约类型（对齐 admin-api modules/prompt-library）。
 *
 * 生成 api-types 暂未包含本切片 DTO（lead 统一重生成），这里先按后端
 * PromptTemplateViewDto / DTO 逐字段手写镜像；契约变更时两边同步。
 */

/** 可见性三档（与后端 PROMPT_VISIBILITIES 同值域）。 */
export type PromptVisibility = 'private' | 'team' | 'org';

/** 模板视图（对齐后端 PromptTemplateViewDto）。 */
export interface PromptTemplateView {
  id: string;
  title: string;
  description: string | null;
  body: string;
  category: string | null;
  /** 服务端从正文提取的变量名（前端只读展示，不自行改写）。 */
  variables: string[];
  visibility: PromptVisibility;
  teamKey: string | null;
  ownerUserId: string;
  usageCount: number;
  version: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 当前用户是否已收藏。 */
  favorited: boolean;
  /** 当前用户是否为属主。 */
  isMine: boolean;
}

/** 列表信封（对齐后端 PromptTemplateListDto）。 */
export interface PromptTemplateListResponse {
  items: PromptTemplateView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 列表查询（对齐后端 ListPromptTemplatesQueryDto）。 */
export interface PromptTemplateListQuery {
  q?: string;
  category?: string;
  visibility?: PromptVisibility;
  mine?: boolean;
  favorites?: boolean;
  page?: number;
  pageSize?: number;
}

/** 新建请求体（对齐后端 CreatePromptTemplateDto）。 */
export interface CreatePromptTemplatePayload {
  title: string;
  description?: string;
  body: string;
  category?: string;
  visibility?: PromptVisibility;
  teamKey?: string;
}

/** 局部更新请求体（对齐后端 UpdatePromptTemplateDto）。 */
export type UpdatePromptTemplatePayload = Partial<CreatePromptTemplatePayload>;

/** 渲染结果（对齐后端 PromptTemplateRenderResultDto）。 */
export interface PromptTemplateRenderResult {
  text: string;
  usedVariables: string[];
}

/** 使用计数结果（对齐后端 PromptTemplateUseResultDto）。 */
export interface PromptTemplateUseResult {
  id: string;
  usageCount: number;
}

/** 收藏结果（对齐后端 PromptTemplateFavoriteResultDto）。 */
export interface PromptTemplateFavoriteResult {
  id: string;
  favorited: boolean;
}
