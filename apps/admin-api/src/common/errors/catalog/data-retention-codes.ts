import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-1 可配置数据保留期 + 法律保留（`data-retention`）域错误码分片。
 *
 * 归属：`modules/data-retention/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const DATA_RETENTION_CODES = {
  /** 法律保留单不存在或不可见。 */
  DATA_RETENTION_NOT_FOUND: {
    status: 404,
    zh: "法律保留单不存在或不可见",
    en: "Legal hold not found or not visible",
  },
  /** 法律保留单当前状态不允许该操作（如已解除再次解除）。 */
  DATA_RETENTION_INVALID_STATE: {
    status: 409,
    zh: "当前法律保留状态（{{status}}）不允许该操作",
    en: "The current legal hold status ({{status}}) does not allow this operation",
  },
  /** 保留策略或法律保留请求参数不合法。 */
  DATA_RETENTION_INVALID_POLICY: {
    status: 400,
    zh: "数据保留策略或主体参数不合法：{{reason}}",
    en: "Invalid data retention policy or subject parameter: {{reason}}",
  },
  /** 非管理员执行保留策略 / 法律保留 / 扫描操作。 */
  DATA_RETENTION_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以管理数据保留与法律保留",
    en: "Only administrators can manage data retention and legal holds",
  },
} as const satisfies Record<string, ErrorCodeDef>;
