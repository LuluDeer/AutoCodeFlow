import { AppError } from "../../../common/errors/app-error";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";
import { CHECKPOINT_CODES } from "../../../common/errors/catalog/checkpoint-codes";

/**
 * 运行时幂等自注册：lead 把 `CHECKPOINT_CODES` 合并进 `ERROR_CATALOG` 之前，
 * 本模块独立加载也能让 `AppError` 解析到本域的 status / zh / en。
 * 接线后本循环为 no-op，码表仍以 `error-codes.ts` 为唯一真值源。
 */
const catalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(CHECKPOINT_CODES)) {
  if (!catalog[code]) catalog[code] = def;
}

export type CheckpointErrorCode = keyof typeof CHECKPOINT_CODES;

function fail(
  code: CheckpointErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const CheckpointErrors = {
  checkpointNotFound: (checkpointId: string): AppError =>
    fail("AGENT_CHECKPOINT_NOT_FOUND", { checkpointId }),
  invalidLabel: (max: number): AppError =>
    fail("AGENT_CHECKPOINT_INVALID_LABEL", { max }),
  snapshotInvalid: (checkpointId: string): AppError =>
    fail("AGENT_CHECKPOINT_SNAPSHOT_INVALID", { checkpointId }),
  invalidInput: (reason: string): AppError =>
    fail("AGENT_CHECKPOINT_INVALID_INPUT", { reason }),
};
