import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-memory-provenance）：记忆来源血缘与按源遗忘错误码分片。
 *
 * 归属：`modules/memory/provenance/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线（本切片不改该文件）。
 */
export const MEMORY_PROVENANCE_CODES = {
  MEMORY_PROVENANCE_INVALID_INPUT: {
    status: 400,
    zh: "记忆来源参数无效：{{reason}}",
    en: "Invalid memory provenance input: {{reason}}",
  },
  MEMORY_PROVENANCE_MEMORY_NOT_FOUND: {
    status: 404,
    zh: "记忆 {{id}} 不存在",
    en: "Memory {{id}} was not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;
