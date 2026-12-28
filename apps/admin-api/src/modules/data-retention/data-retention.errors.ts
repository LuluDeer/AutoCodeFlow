import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { DATA_RETENTION_CODES } from "../../common/errors/catalog/data-retention-codes";

/**
 * W16-1：数据保留域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/data-retention-codes.ts`；合并点
 * `error-codes.ts` 由 lead 统一接线。为了让并行切片在接线前也能通过 tsc，
 * 这里把分片键收窄为 `DataRetentionErrorCode` 并在唯一出口断言为 `ErrorCode`。
 */
export type DataRetentionErrorCode = keyof typeof DATA_RETENTION_CODES;

function fail(
  code: DataRetentionErrorCode,
  params?: Record<string, unknown> | null,
): never {
  throw new AppError(code as ErrorCode, params);
}

export const DataRetentionErrors = {
  notFound: (): never => fail("DATA_RETENTION_NOT_FOUND"),
  invalidState: (status: string): never =>
    fail("DATA_RETENTION_INVALID_STATE", { status }),
  invalidPolicy: (reason: string): never =>
    fail("DATA_RETENTION_INVALID_POLICY", { reason }),
  forbidden: (): never => fail("DATA_RETENTION_FORBIDDEN"),
};
