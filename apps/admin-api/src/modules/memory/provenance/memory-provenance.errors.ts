import { AppError } from "../../../common/errors/app-error";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import { MEMORY_PROVENANCE_CODES } from "../../../common/errors/catalog/memory-provenance-codes";

/**
 * 运行时幂等自注册：lead 把 `MEMORY_PROVENANCE_CODES` 合并进 `ERROR_CATALOG`
 * 之前，本模块独立加载也能让 `AppError` 解析到本域的 status / zh / en。
 * 接线后本循环为 no-op，码表仍以 `error-codes.ts` 为唯一真值源。
 */
const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(MEMORY_PROVENANCE_CODES)) {
  if (!catalog[code]) catalog[code] = def;
}

export type MemoryProvenanceErrorCode = keyof typeof MEMORY_PROVENANCE_CODES;

function fail(
  code: MemoryProvenanceErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const MemoryProvenanceErrors = {
  /** 400：sessionId / sourceType 等入参不合法。 */
  invalidInput: (reason: string): AppError =>
    fail("MEMORY_PROVENANCE_INVALID_INPUT", { reason }),
  /** 404：记忆不存在。 */
  memoryNotFound: (id: string): AppError =>
    fail("MEMORY_PROVENANCE_MEMORY_NOT_FOUND", { id }),
};
