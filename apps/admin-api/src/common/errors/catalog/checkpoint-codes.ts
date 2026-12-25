import type { ErrorCodeDef } from "../error-code-def";

/**
 * W19 checkpoint slice（`modules/agent/checkpoints/`）错误码分片。
 *
 * 新增码只改本分片；合并点 `common/errors/error-codes.ts` 的 `ERROR_CATALOG`
 * 由 lead 统一接线（本切片不改 error-codes.ts）。
 */
export const CHECKPOINT_CODES = {
  /** 检查点不存在，或不属于该会话（与不存在同形，避免泄露跨会话存在性）。 */
  AGENT_CHECKPOINT_NOT_FOUND: {
    status: 404,
    zh: "会话检查点不存在或不可见",
    en: "Agent session checkpoint not found or not visible",
  },
  /** label 超过 varchar(200) 的列宽上限。 */
  AGENT_CHECKPOINT_INVALID_LABEL: {
    status: 400,
    zh: "检查点标签最长 {{max}} 个字符",
    en: "Checkpoint label must be at most {{max}} characters",
  },
  /** 落库快照结构不可读（缺 steps 数组）。 */
  AGENT_CHECKPOINT_SNAPSHOT_INVALID: {
    status: 500,
    zh: "会话检查点快照损坏（{{checkpointId}}）",
    en: "Agent session checkpoint snapshot is invalid ({{checkpointId}})",
  },
  /** 请求缺少 checkpointId 等必要字段。 */
  AGENT_CHECKPOINT_INVALID_INPUT: {
    status: 400,
    zh: "会话检查点请求不合法：{{reason}}",
    en: "Invalid agent session checkpoint request: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
