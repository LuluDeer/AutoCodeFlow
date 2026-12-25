import { AppError } from "../../common/errors/app-error";
import type { ErrorCode } from "../../common/errors/error-codes";

/**
 * W16-7：知识库分享域业务异常的唯一构造出口（口径同 access-review）。
 *
 * 码表分片 `common/errors/catalog/kb-share-codes.ts` 由 lead 合并进
 * `error-codes.ts` 的 `ERROR_CATALOG`；合并前以类型断言保持独立编译通过。
 */
export const KbShareErrors = {
  unavailable: (): AppError =>
    new AppError("KB_SHARE_UNAVAILABLE" as ErrorCode),

  notFound: (): AppError => new AppError("KB_SHARE_NOT_FOUND" as ErrorCode),

  forbidden: (): AppError => new AppError("KB_SHARE_FORBIDDEN" as ErrorCode),

  invalidTtl: (): AppError => new AppError("KB_SHARE_INVALID_TTL" as ErrorCode),
};
