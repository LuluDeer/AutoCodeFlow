import { AppError } from "../../../common/errors/app-error";
import { DELIVERABLES_CODES } from "../../../common/errors/catalog/deliverables-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type DeliverablesErrorCode = keyof typeof DELIVERABLES_CODES;

/**
 * Wave 21（w21-deliverables）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/deliverables-codes.ts`，lead 合并进
 * `error-codes.ts` 后直接走 `AppError`。合并前若先加载本切片，则临时把分片
 * 并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与 session-telemetry
 * 同款）。
 */
export function deliverablesError(
  code: DeliverablesErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, DELIVERABLES_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
