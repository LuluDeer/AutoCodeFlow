import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-S2 · 触发值守运行记录域错误码分片。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费），`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致。
 */
export const TRIGGER_RUN_CODES = {
  TRIGGER_RUN_NOT_FOUND: {
    status: 404,
    zh: "触发运行记录 {{id}} 不存在",
    en: "Trigger run record {{id}} not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;
