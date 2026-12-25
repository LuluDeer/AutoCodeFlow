import { AppError } from "../../../common/errors/app-error";
import { WORK_SCHEDULE_CODES } from "../../../common/errors/catalog/work-schedule-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type WorkScheduleErrorCode = keyof typeof WORK_SCHEDULE_CODES;

/**
 * Wave 21（w21-work-schedule）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/work-schedule-codes.ts`；lead 把分片
 * 并入 `error-codes.ts` 后直接走 AppError。合并前若先加载本切片，则临时
 * 把分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与
 * session-worktree 同款）。
 */
export function workScheduleError(
  code: WorkScheduleErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, WORK_SCHEDULE_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
