import { AppError } from "../../common/errors/app-error";
import { APPROVAL_COSIGN_CODES } from "../../common/errors/catalog/approval-cosign-codes";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";

export type ApprovalCosignErrorCode = keyof typeof APPROVAL_COSIGN_CODES;

/**
 * W16-4 会签域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/approval-cosign-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`（状态码、中文兜底、instanceof 映射
 * 统一由它处理）。合并前若进程先加载了本切片，则临时把分片并入目录对象，
 * 避免 `ERROR_CATALOG[code]` 为 undefined；合并完成后该分支恒不触发。
 */
export function cosignError(
  code: ApprovalCosignErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, APPROVAL_COSIGN_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
