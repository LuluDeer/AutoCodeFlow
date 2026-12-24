import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 11 (R48) 分片：审批策略指纹与漂移复查
 * （`modules/approval-center/approval-policy-snapshot.*`）错误码。
 *
 * 归属：`modules/approval-center/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const APPROVAL_POLICY_SNAPSHOT_CODES = {
  /** 证据链不存在，或当前用户既非 ADMIN 亦非该审批 session 的创建者。 */
  APPROVAL_POLICY_SNAPSHOT_NOT_FOUND: {
    status: 404,
    zh: "审批策略指纹证据不存在或不可见",
    en: "Approval policy fingerprint evidence not found or not visible",
  },
  /** 写操作越权（非 ADMIN 且非该审批 session 的创建者）。 */
  APPROVAL_POLICY_SNAPSHOT_FORBIDDEN: {
    status: 403,
    zh: "只有审批发起人所属用户或管理员可以记录策略指纹",
    en: "Only the approval session creator or an administrator can record a policy fingerprint",
  },
  /** 指纹哈希形状不合法（须为 64 位小写十六进制 sha256）。 */
  APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT: {
    status: 400,
    zh: "策略指纹哈希格式不合法",
    en: "Invalid approval policy fingerprint format",
  },
  /** 指定的审批单不存在或无权访问。 */
  APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND: {
    status: 404,
    zh: "审批单不存在或无权访问",
    en: "Approval not found or not accessible",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（拼错即编译期报错）。 */
export type ApprovalPolicySnapshotErrorCode =
  keyof typeof APPROVAL_POLICY_SNAPSHOT_CODES;
