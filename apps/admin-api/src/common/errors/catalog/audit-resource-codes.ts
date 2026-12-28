import type { ErrorCodeDef } from "../error-code-def";

/**
 * 审计单资源受控读（`GET /audit/resource/:resource/:resourceId`）错误码分片。
 *
 * 无权与不存在同形（统一 403 固定文案），不泄露资源存在性。
 */
export const AUDIT_RESOURCE_CODES = {
  AUDIT_RESOURCE_FORBIDDEN: {
    status: 403,
    zh: "审计资源不存在或无权访问",
    en: "Audit resource not found or access denied",
  },
} as const satisfies Record<string, ErrorCodeDef>;
