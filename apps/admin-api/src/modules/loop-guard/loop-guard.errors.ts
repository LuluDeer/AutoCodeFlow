import { AppError } from "../../common/errors/app-error";
import { LOOP_GUARD_CODES } from "../../common/errors/catalog/loop-guard-codes";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";

export type LoopGuardErrorCode = keyof typeof LOOP_GUARD_CODES;

/**
 * W17-3 回环防护域业务异常的唯一构造出口（同 approval-cosign.errors.ts 口径）。
 *
 * 码表分片在 `common/errors/catalog/loop-guard-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若进程先加载了本切片，
 * 则临时把分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined；
 * 合并完成后该分支恒不触发。
 */
export function loopGuardError(
  code: LoopGuardErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, LOOP_GUARD_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
