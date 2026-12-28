import { AppError } from "../../../common/errors/app-error";
import { EXECUTOR_NETWORK_POLICY_CODES } from "../../../common/errors/catalog/executor-network-policy-codes";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";

export type ExecutorNetworkPolicyErrorCode =
  keyof typeof EXECUTOR_NETWORK_POLICY_CODES;

/**
 * W16-6 出网策略域业务异常的唯一构造出口。
 *
 * 码表分片在 `common/errors/catalog/executor-network-policy-codes.ts`，lead 合并进
 * `error-codes.ts` 后这里直接走 `AppError`（状态码、中文兜底、instanceof 映射统一
 * 由它处理）。合并前若进程先加载了本切片，则临时把分片并入目录对象，避免
 * `ERROR_CATALOG[code]` 为 undefined；合并完成后该分支恒不触发。
 */
export function executorNetworkPolicyError(
  code: ExecutorNetworkPolicyErrorCode,
  params?: Record<string, unknown>,
): AppError {
  if (!(code in ERROR_CATALOG)) {
    Object.assign(ERROR_CATALOG, EXECUTOR_NETWORK_POLICY_CODES);
  }
  return new AppError(code as ErrorCode, params);
}
