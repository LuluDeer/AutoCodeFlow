import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";

import { SCIM_CODES } from "../../common/errors/catalog/scim-codes";

export type ScimErrorCode = keyof typeof SCIM_CODES;

/**
 * 本地带稳定码异常——与 `AppError` 的响应体逐字同构
 * （`{errorCode, message, params}`），由全局 `HttpExceptionFilter` 直接透出
 * `errorCode`，使 SCIM 错误码分片在未并入 `ERROR_CATALOG` 前也能独立编译运行。
 * lead 接线 `SCIM_CODES` 后可平滑迁回 `AppError`。
 */
const STATUS_TO_EXCEPTION: Record<
  number,
  new (...args: never[]) => HttpException
> = {
  400: BadRequestException,
  401: UnauthorizedException,
  403: ForbiddenException,
  404: NotFoundException,
  409: ConflictException,
};

export function renderScimMessage(
  code: ScimErrorCode,
  params?: Record<string, unknown> | null,
): string {
  return SCIM_CODES[code].zh.replace(/\{\{(\w+)\}\}/g, (_m, key: string) =>
    params && Object.prototype.hasOwnProperty.call(params, key)
      ? String(params[key])
      : "",
  );
}

export class ScimError extends HttpException {
  readonly errorCode: ScimErrorCode;
  readonly params: Record<string, unknown> | null;

  constructor(code: ScimErrorCode, params?: Record<string, unknown> | null) {
    const def = SCIM_CODES[code];
    const message = renderScimMessage(code, params);
    super({ errorCode: code, message, params: params ?? null }, def.status);
    this.errorCode = code;
    this.params = params ?? null;
    this.message = message;
    const Ctor = STATUS_TO_EXCEPTION[def.status];
    if (Ctor) {
      Object.setPrototypeOf(this, Ctor.prototype);
      this.name = Ctor.name;
    }
  }
}

export const ScimErrors = {
  invalidToken: () => new ScimError("SCIM_INVALID_TOKEN"),
  forbidden: () => new ScimError("SCIM_FORBIDDEN"),
  notFound: () => new ScimError("SCIM_NOT_FOUND"),
  conflict: (detail: string) => new ScimError("SCIM_CONFLICT", { detail }),
  invalidPatch: (detail: string) =>
    new ScimError("SCIM_INVALID_PATCH", { detail }),
};
