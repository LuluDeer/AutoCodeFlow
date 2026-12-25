import type { ErrorCodeDef } from "../error-code-def";

/**
 * R10 / W16 SCIM 2.0 目录同步（`scim`）域错误码分片。
 *
 * 归属：`modules/scim/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线（同时同步 `error-status-registry.json` 与前端错误词条生成物）。
 */
export const SCIM_CODES = {
  /** Bearer SCIM 令牌缺失、格式错误、已禁用或摘要不匹配。 */
  SCIM_INVALID_TOKEN: {
    status: 401,
    zh: "SCIM 令牌无效或已吊销",
    en: "SCIM token is invalid or revoked",
  },
  /** 当前主体无权执行该 SCIM 管理操作。 */
  SCIM_FORBIDDEN: {
    status: 403,
    zh: "无权执行该 SCIM 操作",
    en: "Not allowed to perform this SCIM operation",
  },
  /** 用户、组或令牌不存在。 */
  SCIM_NOT_FOUND: {
    status: 404,
    zh: "SCIM 资源不存在",
    en: "SCIM resource not found",
  },
  /** 外部身份或用户名已被其他资源占用。 */
  SCIM_CONFLICT: {
    status: 409,
    zh: "SCIM 资源冲突（{{detail}}）",
    en: "SCIM resource conflict ({{detail}})",
  },
  /** PATCH Operations 缺失、操作类型不支持或字段不合法。 */
  SCIM_INVALID_PATCH: {
    status: 400,
    zh: "SCIM PATCH 操作无效（{{detail}}）",
    en: "Invalid SCIM PATCH operation ({{detail}})",
  },
} as const satisfies Record<string, ErrorCodeDef>;
