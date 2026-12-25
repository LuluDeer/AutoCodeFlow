import { AppError } from "../../../common/errors/app-error";
import { SESSION_WORKTREE_CODES } from "../../../common/errors/catalog/session-worktree-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type SessionWorktreeErrorCode = keyof typeof SESSION_WORKTREE_CODES;

/**
 * Wave 20（w20-session-worktree）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/session-worktree-codes.ts`，lead 合并进
 * `error-codes.ts` 后直接走 `AppError`。合并前若先加载本切片，则临时把分片
 * 并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与 team-task 同款）。
 */
export function sessionWorktreeError(
  code: SessionWorktreeErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SESSION_WORKTREE_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
