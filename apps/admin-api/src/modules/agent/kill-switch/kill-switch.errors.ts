import { AppError } from "../../../common/errors/app-error";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import { KILL_SWITCH_CODES } from "../../../common/errors/catalog/kill-switch-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

/**
 * 运行时硬熔断错误码（主控合并进 `common/errors/catalog/kill-switch-codes.ts` 前
 * 由本模块按需注册进 ERROR_CATALOG，保证 503 + ServiceUnavailableException 原型链）。
 */
export const KILL_SWITCH_RUNTIME_CODES = {
  KILL_SWITCH_ACTIVE: {
    status: 503,
    zh: "Agent 运行已被紧急停机闸拦截（{{scope}}）：{{reason}}",
    en: "Agent execution blocked by active kill switch ({{scope}}): {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

export type KillSwitchErrorCode =
  keyof typeof KILL_SWITCH_CODES | keyof typeof KILL_SWITCH_RUNTIME_CODES;

/**
 * 停机闸域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/kill-switch-codes.ts`，运行时扩展码
 * 在 `KILL_SWITCH_RUNTIME_CODES`。若 `ERROR_CATALOG` 尚未包含该码，按需并入，
 * 避免运行时 `ERROR_CATALOG[code]` 为 undefined。
 */
export function killSwitchError(
  code: KillSwitchErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, KILL_SWITCH_CODES, KILL_SWITCH_RUNTIME_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
