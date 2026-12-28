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
  /**
   * 400：来源会话已被按源遗忘（`memory_ingest_exclusions` 命中），摄入被拒。
   *
   * 语义上更接近 403/409，但错误码分片 `common/errors/catalog/memory-provenance-codes.ts`
   * 不在本切片的文件所有权里，本轮先复用同域 `MEMORY_PROVENANCE_INVALID_INPUT`
   * （文案把「禁入」说清楚）；新增 `MEMORY_PROVENANCE_INGEST_EXCLUDED` 由 lead 接线。
   */
  ingestExcluded: (sessionId: string): AppError =>
    fail("MEMORY_PROVENANCE_INVALID_INPUT", {
      reason:
        `来源会话 ${sessionId} 已被按源遗忘，禁入后续摄入` +
        "（本次未写记忆、未写血缘）",
    }),
};
