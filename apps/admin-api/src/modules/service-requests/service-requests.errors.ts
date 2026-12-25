import { HttpException } from "@nestjs/common";

import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { SERVICE_REQUEST_CODES } from "../../common/errors/catalog/service-requests-codes";
import { SERVICE_REQUEST_SLA_CODES } from "../../common/errors/catalog/service-request-sla-codes";

/**
 * W7-8：服务台申请单域业务异常。
 *
 * 与全局 `AppError` 同形（响应体 `errorCode` / `message` / `params` 由
 * `http-exception.filter.ts` 原样透出），文案表取本域分片常量；分片尚未并入
 * `error-codes.ts` 合并点时也能独立编译运行，lead 完成合并后自然同源。
 *
 * 不继承 AppError：避免对未注册码做 `ERROR_CATALOG[code]` 空指针解引用。
 */
const DEFS: Record<string, ErrorCodeDef> = {
  ...SERVICE_REQUEST_CODES,
  ...SERVICE_REQUEST_SLA_CODES,
};

/** 本域稳定错误码联合（码名即值，便于单测按 errorCode 断言）。 */
export type ServiceRequestErrorCode =
  | keyof typeof SERVICE_REQUEST_CODES
  | "SERVICE_REQUEST_SLA_FORBIDDEN"
  | "SERVICE_REQUEST_SLA_INVALID_STATE";

export class ServiceRequestError extends HttpException {
  readonly errorCode: ServiceRequestErrorCode;

  readonly params: Record<string, unknown> | null;

  constructor(
    code: ServiceRequestErrorCode,
    params?: Record<string, unknown> | null,
  ) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
    this.message = message;
  }
}
