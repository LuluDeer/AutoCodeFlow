import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * W16-10 成本分摊错误构造：统一走 AppError + 分片错误码，
 * 由全局 HttpExceptionFilter 输出 { errorCode, message, params }。
 */
export function invalidGroupBy(groupBy: unknown): never {
  throw new AppError(ErrorCode.COST_ATTRIBUTION_INVALID_GROUP_BY, {
    groupBy: String(groupBy ?? ""),
  });
}

export function invalidRange(detail: string): never {
  throw new AppError(ErrorCode.COST_ATTRIBUTION_INVALID_RANGE, { detail });
}

export function forbiddenCostAttribution(): never {
  throw new AppError(ErrorCode.COST_ATTRIBUTION_FORBIDDEN);
}
