import type { AgentToolSpec } from "../tools/tool-registry";
import { SPILL_DEFAULT_READ_LIMIT } from "./spill.util";

/**
 * Wave 21（w21-spill）：`read_spill` 工具的静态规格（供 lead 接入
 * tool-registry / tool-binder 的 ALL_AGENT_TOOL_SPECS）。
 *
 * 本文件只导出常量，不改工具注册表与 binder。会话身份只来自工具上下文
 * （ctx.sessionId），参数里不接受 sessionId。
 */
export const READ_SPILL_TOOL_SPEC: AgentToolSpec = {
  name: "read_spill",
  description:
    "读取当前会话中被溢写保存的大工具结果。传入 [SPILL:<id>] 定位符（或 spillId UUID），可省略 offset/limit 从开头读取；grep 支持关键词或正则行过滤（如 ERROR|FATAL 或 /timeout/i），只返回命中的行。返回 {id,locator,toolName,toolCallId,bytes,text,nextOffset,total,matchLines?}。",
  parameters: {
    type: "object",
    properties: {
      locator: {
        type: "string",
        description: "溢写定位符，形如 [SPILL:<id>]（也可直接传入溢写 UUID）",
      },
      spillId: {
        type: "string",
        description: "溢写记录 UUID（locator 的兼容别名）",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "起始字符偏移，默认 0",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description: `最多返回字符数，默认 ${SPILL_DEFAULT_READ_LIMIT}`,
      },
      grep: {
        type: "string",
        description:
          "行过滤关键词或正则表达式（如 ERROR|FATAL 或 /timeout/i）：只返回命中的行",
      },
    },
    required: ["locator"],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const READ_SPILL_TOOL_SPECS: readonly AgentToolSpec[] = [
  READ_SPILL_TOOL_SPEC,
];
