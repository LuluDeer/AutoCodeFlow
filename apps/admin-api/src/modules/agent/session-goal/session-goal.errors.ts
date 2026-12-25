import { AppError } from "../../../common/errors/app-error";
import { SESSION_GOAL_CODES } from "../../../common/errors/catalog/session-goal-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type SessionGoalErrorCode = keyof typeof SESSION_GOAL_CODES;

/**
 * Wave 21（w21-session-goal）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/session-goal-codes.ts`，lead 合并进
 * `error-codes.ts` 后直接走 `AppError`。合并前若先加载本切片，则临时把分片
 * 并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与 session-worktree 同款）。
 */
export function sessionGoalError(
  code: SessionGoalErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SESSION_GOAL_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
