import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import { MODEL_ROUTING_CODES } from "../../common/errors/catalog/model-routing-codes";
import { LlmGatewayError } from "./llm-gateway.errors";

/** 模型路由域错误码（与分片键集合同源）。 */
export type ModelRoutingErrorCode = keyof typeof MODEL_ROUTING_CODES;

/**
 * 构造模型路由域异常：分片并入 `ERROR_CATALOG` 合并点后走 `AppError`，
 * 未合并时走同形的 `LlmGatewayError`（响应体均含 `errorCode` / `message` /
 * `params` 与分片定义的 HTTP 状态），管理面调用点零改动。
 */
export function modelRoutingError(
  code: ModelRoutingErrorCode,
  params?: Record<string, unknown> | null,
): Error {
  if (Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code)) {
    return new AppError(code as ErrorCode, params ?? null);
  }
  return new LlmGatewayError(code, params ?? null);
}
