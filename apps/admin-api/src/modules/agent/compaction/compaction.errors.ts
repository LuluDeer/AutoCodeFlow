import { AppError } from "../../../common/errors/app-error";
import { COMPACTION_CODES } from "../../../common/errors/catalog/compaction-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type CompactionErrorCode = keyof typeof COMPACTION_CODES;

/**
 * w19-compaction 域业务异常的唯一构造出口（同 loop-guard.errors.ts 口径）。
 *
 * 码表分片在 `common/errors/catalog/compaction-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若进程先加载了本切片，
 * 则临时把分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined。
 */
export function compactionError(
  code: CompactionErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, COMPACTION_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
