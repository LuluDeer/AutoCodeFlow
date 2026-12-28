import { AppError } from "../../../common/errors/app-error";
import { WORKSPACE_INSTRUCTIONS_CODES } from "../../../common/errors/catalog/workspace-instructions-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type WorkspaceInstructionErrorCode =
  keyof typeof WORKSPACE_INSTRUCTIONS_CODES;

/**
 * Wave 21（w21-workspace-instructions）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/workspace-instructions-codes.ts`，
 * lead 合并进 `error-codes.ts` 后直接走 AppError。合并前若先加载本切片，
 * 则临时把分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined
 * （与 session-worktree / mind-map 同款）。
 */
export function workspaceInstructionError(
  code: WorkspaceInstructionErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, WORKSPACE_INSTRUCTIONS_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
