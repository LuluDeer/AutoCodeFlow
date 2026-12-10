/**
 * R285-D：`GET /audit-actions` 分页口径的**唯一真值源**。
 *
 * 为什么不复用 `common/utils/pagination-bounds.util.ts` 的 `clampPageSize`：
 * 那是全仓通用口径（默认 20 / 上限 100），而本端点按任务书是默认 50 / 上限 200
 * （审计行窄、按 employee/principal/capability 过滤后常见一次看几百行）。
 * DTO 的 `@Max` 与 service 的钳制必须引用同一组常量，避免“HTTP 入口放行 200、
 * 服务层又砍回 100”的两套口径漂移。
 */
export const AUDIT_ACTION_PAGE_SIZE_DEFAULT = 50;
export const AUDIT_ACTION_PAGE_SIZE_MAX = 200;
export const AUDIT_ACTION_PAGE_MAX = 10_000;
