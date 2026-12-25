import { AppError } from "../../../common/errors/app-error";
import { SESSION_QUERY_CODES } from "../../../common/errors/catalog/session-query-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type SessionQueryErrorCode = keyof typeof SESSION_QUERY_CODES;

/**
 * Wave 20（w20-session-query）会话检索域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/session-query-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若先加载本切片，则临时把
 * 分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined；合并完成后该
 * 分支恒不触发（与 team-task / 既有分片同款做法）。
 */
export function sessionQueryError(
  code: SessionQueryErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SESSION_QUERY_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
