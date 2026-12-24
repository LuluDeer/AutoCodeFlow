import type { ErrorCodeDef } from "../error-code-def";

/**
 * W9-8 合规巡检策略指纹与证据链（`compliance-evidence`）域错误码分片。
 *
 * 归属：`modules/compliance-checks/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源；不回显用户输入原值。
 */
export const COMPLIANCE_EVIDENCE_CODES = {
  /** 证据行不存在，或当前用户既非运行发起人亦非管理员。 */
  COMPLIANCE_EVIDENCE_NOT_FOUND: {
    status: 404,
    zh: "合规巡检证据不存在或不可见",
    en: "Compliance check evidence not found or not visible",
  },
  /** 证据链写操作越权（非运行发起人 / 非管理员）。 */
  COMPLIANCE_EVIDENCE_FORBIDDEN: {
    status: 403,
    zh: "只有巡检发起人或管理员可以追加证据",
    en: "Only the run starter or an administrator can append evidence",
  },
  /** 指定的巡检运行不存在，或当前用户无权查看。 */
  COMPLIANCE_EVIDENCE_RUN_NOT_FOUND: {
    status: 404,
    zh: "合规巡检运行不存在或无权查看",
    en: "Compliance check run not found or not accessible",
  },
  /** 指纹哈希形状不合法（须为 64 位小写十六进制 sha256）。 */
  COMPLIANCE_EVIDENCE_INVALID_HASH: {
    status: 400,
    zh: "策略指纹哈希格式不合法",
    en: "Invalid template version hash format",
  },
} as const satisfies Record<string, ErrorCodeDef>;
