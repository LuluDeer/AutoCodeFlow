import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import { LLM_BUDGET_CODES } from "../../common/errors/catalog/llm-budget-codes";
import { LlmGatewayError } from "./llm-gateway.errors";

/** 预算域错误码（与分片键集合同源）。 */
export type LlmBudgetErrorCode = keyof typeof LLM_BUDGET_CODES;

/**
 * 构造预算域异常：分片并入 `ERROR_CATALOG` 合并点后走 `AppError`，
 * 未合并时走同形的 `LlmGatewayError`（响应体均含 `errorCode` / `message` / `params`
 * 与分片定义的 HTTP 状态），管理面调用点零改动。
 *
 * 网关面熔断统一直接抛 `LlmGatewayError`，以便本地过滤器始终输出
 * OpenAI 风格 `{error:{message,type,code}}` 错误体。
 */
export function llmBudgetError(
  code: LlmBudgetErrorCode,
  params?: Record<string, unknown> | null,
): Error {
  if (Object.prototype.hasOwnProperty.call(ERROR_CATALOG, code)) {
    return new AppError(code as ErrorCode, params ?? null);
  }
  return new LlmGatewayError(code, params ?? null);
}
