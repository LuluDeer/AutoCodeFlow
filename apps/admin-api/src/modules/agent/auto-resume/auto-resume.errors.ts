import { AppError } from "../../../common/errors/app-error";
import { AUTO_RESUME_CODES } from "../../../common/errors/catalog/auto-resume-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type AutoResumeErrorCode = keyof typeof AUTO_RESUME_CODES;

/**
 * Wave 19（w19-auto-resume）错误码分片的唯一构造出口（同 loop-guard 口径）。
 *
 * 分片在 `common/errors/catalog/auto-resume-codes.ts`，lead 合并进
 * error-codes.ts 后这里直接走 AppError。合并前若本切片先被加载，临时把
 * 分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined。
 */
export function autoResumeError(
  code: AutoResumeErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, AUTO_RESUME_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
