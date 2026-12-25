import { AppError } from "../../../common/errors/app-error";
import { KILL_SWITCH_CODES } from "../../../common/errors/catalog/kill-switch-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type KillSwitchErrorCode = keyof typeof KILL_SWITCH_CODES;

/**
 * Wave 19 停机闸域业务异常的唯一构造出口（同 loop-guard.errors.ts 口径）。
 *
 * 码表分片在 `common/errors/catalog/kill-switch-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`。合并前若进程先加载了本切片，
 * 则临时把分片并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined；
 * 合并完成后该分支恒不触发。
 */
export function killSwitchError(
  code: KillSwitchErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, KILL_SWITCH_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
