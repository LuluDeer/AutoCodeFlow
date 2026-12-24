import { HttpException } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { PRIVACY_CODES } from "../../common/errors/catalog/privacy-codes";
import { renderTemplate } from "../../common/errors/error-code-def";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";

/** 本模块可抛的错误码（与 catalog 分片键集合同源）。 */
export type PrivacyErrorCode = keyof typeof PRIVACY_CODES;

/**
 * 分片尚未并入 `ERROR_CATALOG` 时的等价异常。
 *
 * 为什么需要它：错误码分片由 Lead 在合并点（`error-codes.ts`）统一接入，本切片
 * 不允许改合并点；而 `AppError` 构造时要查 `ERROR_CATALOG`，码不在表里会抛
 * `TypeError`（而不是给出稳定 4xx）。故这里按**分片自身的定义**渲染同一份
 * `{ errorCode, message, params }` 载荷——响应体与 `AppError` 逐字段一致，
 * 前端按码翻译的链路今天就能用。
 *
 * 合并点接入后 `privacyError` 自动改走 `AppError`（见下），调用点零改动。
 */
class PrivacyHttpError extends HttpException {
  readonly errorCode: PrivacyErrorCode;

  readonly params: Record<string, unknown> | null;

  constructor(code: PrivacyErrorCode, params: Record<string, unknown> | null) {
    const def = PRIVACY_CODES[code];
    super(
      {
        errorCode: code,
        message: renderTemplate(def.zh, params),
        params,
      },
      def.status,
    );
    this.errorCode = code;
    this.params = params;
    this.message = renderTemplate(def.zh, params);
  }
}

/** 码是否已被合并点收录（决定 AppError 是否可用）。 */
function isCatalogued(code: PrivacyErrorCode): boolean {
  return Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code);
}

/**
 * 构造隐私域异常：已并入码表时用 `AppError`（`instanceof` 语义与全仓一致），
 * 否则用等价的 `PrivacyHttpError`。返回 Error 而非直接抛，便于
 * `throw privacyError(…)` 保持调用点形态统一。
 */
export function privacyError(
  code: PrivacyErrorCode,
  params?: Record<string, unknown> | null,
): Error {
  const normalized = params ?? null;
  if (isCatalogued(code)) {
    return new AppError(code as ErrorCode, normalized);
  }
  return new PrivacyHttpError(code, normalized);
}
