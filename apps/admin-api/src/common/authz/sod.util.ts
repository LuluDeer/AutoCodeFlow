import { AppError } from "../errors/app-error";
import { SOD_CODES, type SodErrorCode } from "../errors/catalog/sod-codes";
import { ERROR_CATALOG, type ErrorCode } from "../errors/error-codes";

/**
 * W17-1：统一职责分离（SoD）与自批拦截的纯判定工具。
 *
 * - `assertDistinctApprover` 是纯函数：不读写数据库、不写审计，便于单测。
 * - `resolveSodSelfApprovalPolicy` 从 ConfigService 读 `sod.selfApproval`
 *   （enforce|warn，缺省 enforce）；取值非法抛 SOD_MISCONFIGURED（500）
 *   fail-closed，绝不默默放行。
 * - `guardDistinctApprover` 是唯一编排口：enforce 命中自批时写
 *   `sod.self_approval_denied` 审计并抛 403；warn 时写
 *   `sod.self_approval_warned` 审计后放行。审计 detail 只含
 *   resource / resourceId / actorUserId，不记正文。
 *
 * 身份口径：actorRole 不构成豁免——ADMIN 也不得批准自己发起的单据；
 * requesterUserId 为空视为无权判断（无法确认二者不同），按 fail-closed 拒绝。
 */

export const SOD_SELF_APPROVAL_CONFIG_KEY = "sod.selfApproval";
export const SOD_SELF_APPROVAL_ENV_KEY = "SOD_SELF_APPROVAL";
export const SOD_AUDIT_SELF_APPROVAL_WARNED = "sod.self_approval_warned";
export const SOD_AUDIT_SELF_APPROVAL_DENIED = "sod.self_approval_denied";

export type SodSelfApprovalMode = "enforce" | "warn";

export interface SodSelfApprovalPolicy {
  selfApproval: SodSelfApprovalMode;
  /** 错误参数与审计 detail.resource 的取值，如 employee_grant_request。 */
  resource?: string;
}

/** 题面四字段调用可直接传字符串；内部调用传带 resource 的对象。 */
export type SodSelfApprovalPolicyInput =
  SodSelfApprovalPolicy | SodSelfApprovalMode | null | undefined;

/** ConfigService 的最小读面（只依赖 get，不绑定 Nest 注入类型）。 */
export interface SodConfigReader {
  get<T = unknown>(key: string): T | undefined;
}

export interface AssertDistinctApproverInput {
  actorUserId: string | number | null | undefined;
  requesterUserId: string | number | null | undefined;
  /** 仅为口径显式化：角色不豁免，ADMIN 同样受 SoD 约束。 */
  actorRole: string | null | undefined;
  policy: SodSelfApprovalPolicyInput;
  /** policy 对象未带 resource 时的兜底。 */
  resource?: string;
}

export interface DistinctApproverResult {
  ok: true;
  /** warn 模式下命中自批（已放行，调用方须补写 sod.self_approval_warned 审计）。 */
  warned?: true;
}

export type SodAuditDetail = {
  resource: string;
  resourceId: string;
  actorUserId: string;
};

export type SodAuditWriter = (
  action: string,
  detail: SodAuditDetail,
) => Promise<void> | void;

function normalizeUserId(
  value: string | number | null | undefined,
): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(Math.trunc(value)) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function normalizeApproverPolicy(input: AssertDistinctApproverInput): {
  mode: SodSelfApprovalMode;
  resource: string;
} {
  const raw = input.policy;
  const candidate =
    typeof raw === "string"
      ? raw
      : raw && typeof raw === "object"
        ? ((raw as { selfApproval?: unknown; mode?: unknown }).selfApproval ??
          (raw as { mode?: unknown }).mode)
        : undefined;
  if (candidate !== "enforce" && candidate !== "warn") {
    throw sodError("SOD_MISCONFIGURED", { key: SOD_SELF_APPROVAL_CONFIG_KEY });
  }
  const policyResource =
    raw && typeof raw === "object" && typeof raw.resource === "string"
      ? raw.resource
      : undefined;
  return {
    mode: candidate,
    resource: policyResource ?? input.resource ?? "unknown",
  };
}

/**
 * 构造 SoD 域异常（与 AppError 同形）。
 *
 * 错误码分片由 lead 在 `error-codes.ts` 合并点统一接线；合并前
 * `ERROR_CATALOG[code]` 尚无定义，先临时并入分片避免 AppError 构造时
 * 读不到 def.status（与既有分片域错误的做法同款）。合并后该分支恒不触发。
 */
export function sodError(
  code: SodErrorCode,
  params?: Record<string, unknown> | null,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SOD_CODES);
  }
  return new AppError(code as ErrorCode, params ?? null);
}

/** 读取并校验 `sod.selfApproval`：缺省 enforce；非法值 fail-closed 500。 */
export function resolveSodSelfApprovalPolicy(
  config: SodConfigReader | null | undefined,
  resource: string,
): SodSelfApprovalPolicy {
  const raw =
    config?.get<unknown>(SOD_SELF_APPROVAL_CONFIG_KEY) ??
    config?.get<unknown>(SOD_SELF_APPROVAL_ENV_KEY);
  if (raw === undefined || raw === null) {
    return { selfApproval: "enforce", resource };
  }
  if (raw === "enforce" || raw === "warn") {
    return { selfApproval: raw, resource };
  }
  throw sodError("SOD_MISCONFIGURED", { key: SOD_SELF_APPROVAL_CONFIG_KEY });
}

/** 该异常是否为自批拒绝（跨原型链按 errorCode 判定，不依赖 instanceof）。 */
export function isSodSelfApprovalDenied(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { errorCode?: unknown }).errorCode === "SOD_SELF_APPROVAL_DENIED"
  );
}

/**
 * 纯判定：审批人必须与申请人不同。
 *
 * 返回 `{ ok: true }`（warn 模式命中自批时额外带 `warned: true`，调用方须写
 * 审计后放行）；其余情况抛 AppError(SOD_SELF_APPROVAL_DENIED, { resource })。
 * requester 为空 = 无法确认二者不同 → 同样 fail-closed 抛 403。
 */
export function assertDistinctApprover(
  input: AssertDistinctApproverInput,
): DistinctApproverResult {
  const { mode, resource } = normalizeApproverPolicy(input);
  const actorUserId = normalizeUserId(input.actorUserId);
  const requesterUserId = normalizeUserId(input.requesterUserId);

  if (actorUserId === null || requesterUserId === null) {
    throw sodError("SOD_SELF_APPROVAL_DENIED", { resource });
  }
  if (actorUserId !== requesterUserId) {
    return { ok: true };
  }
  if (mode === "warn") {
    return { ok: true, warned: true };
  }
  throw sodError("SOD_SELF_APPROVAL_DENIED", { resource });
}

/** 审计 detail 的唯一构造口：只允许 resource / resourceId / actorUserId 三键。 */
export function sodAuditDetail(
  resource: string,
  resourceId: string,
  actorUserId: string | number | null | undefined,
): SodAuditDetail {
  return {
    resource,
    resourceId,
    actorUserId: String(actorUserId ?? ""),
  };
}

/**
 * 编排口：调用纯判定，并在命中时按 policy 写审计（warn → warned，enforce → denied）。
 * 审计写失败不改变判定（best-effort）；enforce 仍抛原 AppError。
 */
export async function guardDistinctApprover(
  input: AssertDistinctApproverInput & {
    resourceId: string;
    /**
     * 审计写入口——**必填**（R126 optional-dep 守卫）：可选 + 可选调用会让漏接线
     * 静默退化成 no-op，SoD 命中/放行的审计就永远不写。调用方若确实无审计上下文，
     * 也须显式传一个函数，由它决定如何处理。
     */
    writeAudit: SodAuditWriter;
  },
): Promise<DistinctApproverResult> {
  const normalized = normalizeApproverPolicy(input);
  let result: DistinctApproverResult;
  try {
    result = assertDistinctApprover(input);
  } catch (err: unknown) {
    if (isSodSelfApprovalDenied(err)) {
      try {
        await input.writeAudit(
          SOD_AUDIT_SELF_APPROVAL_DENIED,
          sodAuditDetail(
            normalized.resource,
            input.resourceId,
            input.actorUserId,
          ),
        );
      } catch {
        /* 审计写失败不得掩盖原 403 */
      }
    }
    throw err;
  }
  if (result.warned) {
    try {
      await input.writeAudit(
        SOD_AUDIT_SELF_APPROVAL_WARNED,
        sodAuditDetail(
          normalized.resource,
          input.resourceId,
          input.actorUserId,
        ),
      );
    } catch {
      /* warn 审计 best-effort：失败也放行（不阻断） */
    }
  }
  return result;
}
