import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";
import { LLM_GATEWAY_CODES } from "../../common/errors/catalog/llm-gateway-codes";
import { LLM_BUDGET_CODES } from "../../common/errors/catalog/llm-budget-codes";
import { MODEL_ROUTING_CODES } from "../../common/errors/catalog/model-routing-codes";

/**
 * W4-1：网关业务异常。
 *
 * 与全局 `AppError` 同形（响应体透出 `errorCode` / `message` / `params`），但
 * 定义表取本分片常量——分片尚未合并进 `error-codes.ts` 合并点时也能独立编译
 * 与运行；lead 完成合并后两套定义自然同源。
 *
 * 网关是 OpenAI 兼容面，本地过滤器把异常同时翻译成 OpenAI 风格错误体
 * `{error:{message,type,code}}`；`openai` 字段供过滤器直出，不进全局信封。
 */
const DEFS: Record<string, ErrorCodeDef> = {
  ...LLM_GATEWAY_CODES,
  ...LLM_BUDGET_CODES,
  ...MODEL_ROUTING_CODES,
};

/** 业务码 → OpenAI 协议侧 `type` / `code`（与分片文案一一对应）。 */
const OPENAI_BODY: Record<string, { type: string; code: string }> = {
  LLM_GATEWAY_KEY_INVALID: {
    type: "invalid_request_error",
    code: "invalid_api_key",
  },
  LLM_GATEWAY_POLICY_DISABLED: {
    type: "invalid_request_error",
    code: "disabled_api_key",
  },
  LLM_GATEWAY_MODEL_DENIED: {
    type: "invalid_request_error",
    code: "model_not_allowed",
  },
  LLM_GATEWAY_RATE_LIMITED: {
    type: "rate_limit_error",
    code: "rate_limit_exceeded",
  },
  LLM_GATEWAY_ALIAS_INVALID: {
    type: "invalid_request_error",
    code: "invalid_alias",
  },
  LLM_GATEWAY_TARGET_UNKNOWN: {
    type: "invalid_request_error",
    code: "unknown_model",
  },
  LLM_GATEWAY_REQUEST_INVALID: {
    type: "invalid_request_error",
    code: "invalid_request",
  },
  LLM_GATEWAY_UPSTREAM_ERROR: {
    type: "api_error",
    code: "upstream_error",
  },
  LLM_BUDGET_EXCEEDED: {
    type: "rate_limit_error",
    code: "budget_exceeded",
  },
  LLM_BUDGET_INVALID_PRICE: {
    type: "invalid_request_error",
    code: "invalid_price",
  },
  LLM_BUDGET_FORBIDDEN: {
    type: "invalid_request_error",
    code: "budget_forbidden",
  },
  MODEL_ROUTING_INVALID_VARIANTS: {
    type: "invalid_request_error",
    code: "invalid_routing_variants",
  },
  MODEL_ROUTING_FORBIDDEN: {
    type: "permission_error",
    code: "routing_variants_forbidden",
  },
  MODEL_ROUTING_ALIAS_NOT_FOUND: {
    type: "invalid_request_error",
    code: "routing_alias_not_found",
  },
};

/** OpenAI 错误体（过滤器直出形状）。 */
export interface LlmGatewayOpenaiError {
  message: string;
  type: string;
  code: string;
}

export class LlmGatewayError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;
  readonly openai: LlmGatewayOpenaiError;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    const oa = OPENAI_BODY[code] ?? {
      type: "api_error",
      code: "gateway_error",
    };
    const openai: LlmGatewayOpenaiError = {
      message,
      type: oa.type,
      code: oa.code,
    };
    super(
      {
        errorCode: code,
        message,
        params: params ?? null,
        error: openai,
      },
      status,
    );
    this.errorCode = code;
    this.params = params ?? null;
    this.openai = openai;
    this.message = message;
  }
}
