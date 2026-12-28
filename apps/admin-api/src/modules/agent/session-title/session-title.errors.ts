import { AppError } from "../../../common/errors/app-error";
import { SESSION_TITLE_CODES } from "../../../common/errors/catalog/session-title-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type SessionTitleErrorCode = keyof typeof SESSION_TITLE_CODES;

/**
 * Wave 20（w20-session-title）会话标题域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/session-title-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若先加载本切片，则临时把
 * 分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined。
 */
export function sessionTitleError(
  code: SessionTitleErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SESSION_TITLE_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
