import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-9 分片：服务台申请单 SLA（`service-requests`）错误码。
 *
 * 归属：`modules/service-requests/`。新增码只改本分片；由 lead 并入
 * `error-codes.ts` 合并点与 `scripts/error-status-registry.json`。
 *
 * 使用普通显式类型注解（非 `as const` 对象），避免被枚举漂移守卫当作持久化
 * 值域枚举扫描；码名即值，与既有 `SERVICE_REQUEST_CODES` 同口径。
 */
export const SERVICE_REQUEST_SLA_CODES: Record<string, ErrorCodeDef> = {
  /** 非管理员尝试触发 SLA 扫描（ADMIN-only）。 */
  SERVICE_REQUEST_SLA_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可执行服务台 SLA 扫描",
    en: "Only administrators may run the service request SLA sweep",
  },
  /** SLA 扫描或升级要求申请单处于非终态，而当前状态不允许。 */
  SERVICE_REQUEST_SLA_INVALID_STATE: {
    status: 409,
    zh: "当前状态（{{status}}）不允许执行 SLA 升级",
    en: "The current status ({{status}}) does not allow SLA escalation",
  },
};
