/**
 * W6-5 全局搜索：类型白名单、分组标签与前端路由映射。
 *
 * 白名单是**封闭**的：调用方传入集合外的类型直接 400（SEARCH_INVALID_TYPE），
 * 不做"忽略未知类型"的宽容处理——静默忽略会让前端筛选器与后端能力悄悄分叉。
 */

/** 可搜索的资源类型（顺序即缺省返回顺序）。 */
export const SEARCH_TYPES = [
  "tasks",
  "sops",
  "employees",
  "kbDocs",
  "sessions",
  "skills",
  "projects",
] as const;

export type SearchType = (typeof SEARCH_TYPES)[number];

/** 轻量建议只覆盖"标题可读"的四类，避免一次按键触发七组查询。 */
export const SUGGEST_SEARCH_TYPES: readonly SearchType[] = [
  "tasks",
  "sops",
  "employees",
  "kbDocs",
];

/**
 * 分组标签（服务端中文兜底，供裸 API / CLI 消费）。
 *
 * 前端不直接渲染本字段：它按 `type` 走自己的 i18n 词条，故本字段随用户语言
 * 变化不是需求（与错误码 zh 兜底同口径）。
 */
export const SEARCH_GROUP_LABELS: Record<SearchType, string> = {
  tasks: "任务",
  sops: "SOP",
  employees: "数字员工",
  kbDocs: "知识库",
  sessions: "会话",
  skills: "技能",
  projects: "项目",
};

/** 关键词最短长度（trim 后）。 */
export const MIN_QUERY_LENGTH = 2;

/**
 * 关键词最长长度：超出部分截断。
 *
 * 不抛错：长文本粘贴（>100 字符）是正常操作，报错只会让用户困惑；ILIKE 的
 * 成本由长度上限兜住。
 */
export const MAX_QUERY_LENGTH = 100;

/** `GET /search` 每组缺省条数与硬上限。 */
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;

/** `GET /search/suggest` 缺省条数与硬上限。 */
export const DEFAULT_SUGGEST_LIMIT = 5;
export const MAX_SUGGEST_LIMIT = 20;

/**
 * 目标页路径：全部使用**已存在**的前端路由，不发明新地址。
 *
 * - 知识库 / 技能市场没有按 id 的详情路由（页面只认列表态），故回落到列表页；
 * - SOP 的深链形如 `/sops?sop=<id>`（SopsPage 既有实现）；
 * - 会话的深链形如 `/agent-sessions?session=<id>`（useAgentListUrlState 既有实现）。
 */
export function searchHref(type: SearchType, id: string): string {
  switch (type) {
    case "tasks":
      return `/tasks/${id}`;
    case "sops":
      return `/sops?sop=${id}`;
    case "employees":
      return `/employees/${id}`;
    case "kbDocs":
      return "/knowledge-base";
    case "sessions":
      return `/agent-sessions?session=${id}`;
    case "skills":
      return "/skill-hub";
    case "projects":
      return `/projects/${id}`;
  }
}
