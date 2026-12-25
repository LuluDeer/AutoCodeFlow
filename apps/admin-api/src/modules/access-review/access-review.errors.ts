import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * W15-1：授权复核（access-review）域业务异常的**唯一构造出口**。
 *
 * 码表分片在 `common/errors/catalog/access-review-codes.ts`，lead 已把分片
 * 合并进 `error-codes.ts` 的 `ERROR_CATALOG`，故这里直接用 `AppError`（状态码、
 * 中文兜底、`instanceof` 映射都由它统一处理），不再自建异常类。
 *
 * 不在本文件新增码：确需新语义时先与 lead 对齐分片。
 */
export const AccessReviewErrors = {
  campaignNotFound: (): AppError =>
    new AppError(ErrorCode.ACCESS_REVIEW_NOT_FOUND),

  itemNotFound: (): AppError =>
    new AppError(ErrorCode.ACCESS_REVIEW_ITEM_NOT_FOUND),

  /** `status` 是当前阻塞操作的业务状态（活动状态或已落定的裁决）。 */
  invalidState: (status: string): AppError =>
    new AppError(ErrorCode.ACCESS_REVIEW_INVALID_STATE, { status }),

  emptyScope: (): AppError => new AppError(ErrorCode.ACCESS_REVIEW_EMPTY_SCOPE),

  grantNotActive: (grantId: string): AppError =>
    new AppError(ErrorCode.ACCESS_REVIEW_GRANT_NOT_ACTIVE, { grantId }),

  forbidden: (): AppError => new AppError(ErrorCode.ACCESS_REVIEW_FORBIDDEN),
};
