import type { ErrorCodeDef } from "../error-code-def";

/** Wave 6 分片：全局搜索（`search`）错误码。 */
export const SEARCH_CODES = {
  SEARCH_QUERY_TOO_SHORT: {
    status: 400,
    zh: "搜索关键词至少需要 {{min}} 个字符",
    en: "Search keyword must be at least {{min}} characters",
  },
  SEARCH_INVALID_TYPE: {
    status: 400,
    zh: "不支持的搜索类型：{{type}}（可选值：{{allowed}}）",
    en: "Unsupported search type: {{type}} (allowed: {{allowed}})",
  },
  SEARCH_FORBIDDEN: {
    status: 403,
    zh: "无权执行搜索",
    en: "Not allowed to perform search",
  },
} as const satisfies Record<string, ErrorCodeDef>;
