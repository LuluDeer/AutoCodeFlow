/** Wave 20（w20-session-query）跨会话消息全文检索的边界常量。 */

/** `GET /agent/session-query/search` 的缺省条数与硬上限。 */
export const SESSION_QUERY_DEFAULT_LIMIT = 20;
export const SESSION_QUERY_MAX_LIMIT = 100;

/** 关键词上限（超出截断，不报错）。 */
export const SESSION_QUERY_MAX_QUERY_CHARS = 200;

/** 命中片段前后各取的字符数（约 120 字）。 */
export const SESSION_QUERY_SNIPPET_RADIUS = 120;

/** 命中词在片段里的纯文本标记（不是 HTML，不可当标签渲染）。 */
export const SESSION_QUERY_SNIPPET_OPEN = "[[";
export const SESSION_QUERY_SNIPPET_CLOSE = "]]";

/** 每篇检索文档的正文上限（trim 后截断）。 */
export const SESSION_QUERY_MAX_DOC_TEXT_CHARS = 8000;

/** 工具名/角色列宽上限（对齐表定义）。 */
export const SESSION_QUERY_MAX_TOOL_NAME_CHARS = 64;
export const SESSION_QUERY_MAX_ROLE_CHARS = 32;
