import { AppError } from "../../../common/errors/app-error";
import { SESSION_TELEMETRY_CODES } from "../../../common/errors/catalog/session-telemetry-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type SessionTelemetryErrorCode = keyof typeof SESSION_TELEMETRY_CODES;

/**
 * Wave 20（w20-session-telemetry）错误码的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/session-telemetry-codes.ts`，lead 合并进
 * `error-codes.ts` 后直接走 `AppError`。合并前若先加载本切片，则临时把分片
 * 并入目录对象，避免 `ERROR_CATALOG[code]` 为 undefined（与 team-task 同款）。
 */
export function sessionTelemetryError(
  code: SessionTelemetryErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, SESSION_TELEMETRY_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
