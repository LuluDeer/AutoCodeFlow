import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-deliverables）：每轮交付物错误码分片。
 *
 * 归属：`modules/agent/deliverables/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const DELIVERABLES_CODES = {
  /** turnSeq 不是非负整数。 */
  DELIVERABLES_INVALID_TURN: {
    status: 400,
    zh: "轮次序号必须是非负整数",
    en: "Turn sequence must be a non-negative integer",
  },
  /** 路径为空、超长或经规范化后逃出工作区根。 */
  DELIVERABLES_INVALID_PATH: {
    status: 400,
    zh: "交付文件路径无效或超出工作区：{{path}}",
    en: "Invalid deliverable path or path escapes the workspace: {{path}}",
  },
  /** 文件条目缺 path 或不是对象等形态错误。 */
  DELIVERABLES_INVALID_FILE: {
    status: 400,
    zh: "交付文件条目无效：{{detail}}",
    en: "Invalid deliverable file entry: {{detail}}",
  },
  /** 指定路径在该轮没有交付物记录。 */
  DELIVERABLES_NOT_FOUND: {
    status: 404,
    zh: "该轮没有这条交付物记录：{{path}}",
    en: "No deliverable record for this path in the turn: {{path}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
