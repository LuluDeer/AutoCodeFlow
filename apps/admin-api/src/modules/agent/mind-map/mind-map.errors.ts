import { AppError } from "../../../common/errors/app-error";
import { MIND_MAP_CODES } from "../../../common/errors/catalog/mind-map-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type MindMapErrorCode = keyof typeof MIND_MAP_CODES;

/**
 * Wave 20（w20-mind-map）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/mind-map-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若先加载本切片，则临时把
 * 分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与 team-task /
 * session-worktree 同款自注册，接线后该分支恒不触发）。
 */
export function mindMapError(
  code: MindMapErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, MIND_MAP_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
