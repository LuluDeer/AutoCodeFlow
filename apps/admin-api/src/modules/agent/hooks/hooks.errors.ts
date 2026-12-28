import { AppError } from "../../../common/errors/app-error";
import { HOOKS_CODES } from "../../../common/errors/catalog/hooks-codes";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

/**
 * Wave 21（w21-hooks）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/hooks-codes.ts`；lead 把分片并入
 * `ERROR_CATALOG` 前，本模块独立加载时先做一次幂等自注册，避免
 * `ERROR_CATALOG[code]` 为 undefined；接线后该循环是 no-op。
 */
const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(HOOKS_CODES)) {
  if (!catalog[code]) catalog[code] = def;
}

export type HooksErrorCode = keyof typeof HOOKS_CODES;

export function hooksError(
  code: HooksErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}
