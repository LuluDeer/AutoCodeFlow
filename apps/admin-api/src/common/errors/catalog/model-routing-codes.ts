import type { ErrorCodeDef } from "../error-code-def";

/**
 * W17-4：LLM 网关模型路由 A/B 变体域错误码分片（model-routing）。
 *
 * 归属：`modules/llm-gateway/`（路由变体管理端点 / 权重校验 / 别名校验）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底，`en` 供前端英文词条源；占位符统一 `{{name}}`。
 */
export const MODEL_ROUTING_CODES = {
  /** 路由变体整组配置非法（权重越界 / 权重和 > 100 / model 重复 / 空 model）。 */
  MODEL_ROUTING_INVALID_VARIANTS: {
    status: 400,
    zh: "路由变体配置不合法：{{detail}}",
    en: "Invalid routing variant configuration: {{detail}}",
  },
  /** 非管理员访问路由变体管理面。 */
  MODEL_ROUTING_FORBIDDEN: {
    status: 403,
    zh: "无权管理模型路由变体：{{detail}}",
    en: "Not allowed to manage model routing variants: {{detail}}",
  },
  /** 路由变体引用的 alias 在网关别名映射里不存在。 */
  MODEL_ROUTING_ALIAS_NOT_FOUND: {
    status: 404,
    zh: "模型路由别名「{{alias}}」不存在",
    en: "Model routing alias '{{alias}}' was not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;
