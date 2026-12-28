import { AppError } from "../../../common/errors/app-error";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import { SESSION_REFERENCE_CODES } from "../../../common/errors/catalog/session-reference-codes";

/**
 * 运行时幂等自注册：lead 把 `SESSION_REFERENCE_CODES` 合并进 `ERROR_CATALOG`
 * 之前，本模块独立加载也能让 `AppError` 解析到本域的 status / zh / en。
 * 接线后本循环为 no-op，码表仍以 `error-codes.ts` 为唯一真值源。
 */
const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(SESSION_REFERENCE_CODES)) {
  if (!catalog[code]) catalog[code] = def;
}

export type SessionReferenceErrorCode = keyof typeof SESSION_REFERENCE_CODES;

function fail(
  code: SessionReferenceErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const SessionReferenceErrors = {
  /** 400：seq 非正整数 / seq 不在源会话里 / 自引用 / 没有可引用正文。 */
  invalidInput: (reason: string): AppError =>
    fail("SESSION_REFERENCE_INVALID", { reason }),
  /** 404：引用不存在或调用方对承载它的会话不可见（同形，不泄露存在性）。 */
  notFound: (): AppError => fail("SESSION_REFERENCE_NOT_FOUND"),
};
