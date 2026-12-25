import { AppError } from "../../../common/errors/app-error";
import { TEAM_TASK_CODES } from "../../../common/errors/catalog/team-task-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type TeamTaskErrorCode = keyof typeof TEAM_TASK_CODES;

/**
 * Wave 19（w19-team-task）团队任务域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/team-task-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若先加载本切片，则临时把
 * 分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined；合并完成后该
 * 分支恒不触发（与 existing 分片同款做法）。
 */
export function teamTaskError(
  code: TeamTaskErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, TEAM_TASK_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
