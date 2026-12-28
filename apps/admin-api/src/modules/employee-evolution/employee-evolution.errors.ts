import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";

/**
 * 数字员工自进化提案域错误码分片。
 *
 * 运行时幂等自注册进 `ERROR_CATALOG`，使本模块在未改动共享 `error-codes.ts`
 * 时即可输出稳定错误码、HTTP 状态码与中英文双语文案；主控接线后自动成为 no-op。
 */
export const EMPLOYEE_EVOLUTION_CODES = {
  EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND: {
    status: 404,
    zh: "目标数字员工不存在",
    en: "Target digital employee not found",
  },
  EMPLOYEE_EVOLUTION_EMPLOYEE_ARCHIVED: {
    status: 400,
    zh: "数字员工已归档，无法通过进化提案暂存新草稿资产",
    en: "Archived digital employee cannot stage new draft assets from evolution proposals",
  },
  EMPLOYEE_EVOLUTION_PROPOSAL_NOT_FOUND: {
    status: 404,
    zh: "自进化提案不存在",
    en: "Evolution proposal not found",
  },
  EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT: {
    status: 409,
    zh: "提案当前状态为 {{status}}，仅 draft 状态的提案允许审批或拒绝",
    en: "Proposal status is {{status}}; only draft proposals can be approved or rejected",
  },
  EMPLOYEE_EVOLUTION_REFLECTION_COOLDOWN: {
    status: 429,
    zh: "反思正处于冷却期（至 {{cooldownUntil}}），如需立即执行请显式传入 force=true",
    en: "Reflection is in cooldown until {{cooldownUntil}}; pass force=true to override",
  },
  EMPLOYEE_EVOLUTION_INVALID_PATCH: {
    status: 400,
    zh: "提案补丁内容无效：{{detail}}",
    en: "Invalid proposal patch payload: {{detail}}",
  },
  EMPLOYEE_EVOLUTION_SOP_STAGING_FAILED: {
    status: 400,
    zh: "暂存 SOP 草稿失败：{{detail}}",
    en: "Failed to stage SOP draft: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(EMPLOYEE_EVOLUTION_CODES)) {
  if (!catalog[code]) {
    catalog[code] = def;
  }
}

export type EmployeeEvolutionErrorCode = keyof typeof EMPLOYEE_EVOLUTION_CODES;

function fail(
  code: EmployeeEvolutionErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const EmployeeEvolutionErrors = {
  employeeNotFound: (): AppError =>
    fail("EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND"),
  employeeArchived: (): AppError =>
    fail("EMPLOYEE_EVOLUTION_EMPLOYEE_ARCHIVED"),
  proposalNotFound: (): AppError =>
    fail("EMPLOYEE_EVOLUTION_PROPOSAL_NOT_FOUND"),
  proposalNotDraft: (status: string): AppError =>
    fail("EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT", { status }),
  reflectionCooldown: (cooldownUntil: string): AppError =>
    fail("EMPLOYEE_EVOLUTION_REFLECTION_COOLDOWN", { cooldownUntil }),
  invalidPatch: (detail: string): AppError =>
    fail("EMPLOYEE_EVOLUTION_INVALID_PATCH", { detail }),
  sopStagingFailed: (detail: string): AppError =>
    fail("EMPLOYEE_EVOLUTION_SOP_STAGING_FAILED", { detail }),
};
