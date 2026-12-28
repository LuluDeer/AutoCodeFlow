import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 17 切片 W17-1：统一职责分离（SoD）与自批拦截错误码分片。
 *
 * 归属：`common/authz/sod.util.ts` 及 employee-grant-request / privacy /
 * approval-center 的审批入口。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 采用普通 Record 显式类型注解（非 as const），避免被枚举漂移守卫当作
 * 持久化值域枚举扫描。
 */
export const SOD_CODES: Record<string, ErrorCodeDef> = {
  /** 命中自批（审批人 == 申请人），enforce 模式下阻断；或 requester 为空无法判断时 fail-closed。 */
  SOD_SELF_APPROVAL_DENIED: {
    status: 403,
    zh: "申请人不可自批：{{resource}} 的申请人不能审批自己发起的申请",
    en: "Self-approval is not allowed: the requester cannot approve their own {{resource}} request",
  },
  /** `sod.selfApproval` 配置值非法：按 fail-closed 拒绝，绝不默默放行。 */
  SOD_MISCONFIGURED: {
    status: 500,
    zh: "自批拦截策略配置非法（{{key}}），已按 fail-closed 拒绝",
    en: "Self-approval policy is misconfigured ({{key}}); rejected fail-closed",
  },
};

/** 本分片的错误码联合（拼错即编译期报错）。 */
export type SodErrorCode = "SOD_SELF_APPROVAL_DENIED" | "SOD_MISCONFIGURED";
