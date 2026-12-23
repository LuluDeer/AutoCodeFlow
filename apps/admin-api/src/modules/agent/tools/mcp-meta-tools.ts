import type { AgentToolSpec } from "./tool-registry";

/**
 * R40-W2：入站 MCP 客户端桥的两个静态元工具规格。
 *
 * 单独成文件的原因：`tool-registry.ts` 已在体量基线内（只减不增），把 40 行
 * 内联字面量收在专属文件，既保持静态工具表零动态注入，又不推高基线文件行数。
 * 执行 handler 在 `tool-binder.service.ts`（ModuleRef 惰性取 McpClientService）。
 */
export const MCP_META_TOOL_SPECS: readonly AgentToolSpec[] = [
  {
    // 只读：列出已登记且启用的外部 MCP 服务器及其缓存工具清单。
    name: "list_mcp_tools",
    description:
      "List registered external MCP servers that are enabled, together with their cached tools (name, description, inputSchema). Optionally filter to one server by serverId. Read-only; results are byte-capped and truncated if too large.",
    parameters: {
      type: "object",
      properties: {
        serverId: {
          type: "string",
          description:
            "MCP server id (optional; omit to list every enabled server)",
        },
      },
      additionalProperties: false,
    },
    tier: "read",
    effectBound: "call",
    resourceKind: "none",
  },
  {
    // 外部不可控写副作用：write + call + 逐工具审批，不随全局写策略放宽。
    name: "call_mcp_tool",
    description:
      "Call a tool on a registered external MCP server. The server must be enabled and the tool must be present in its cached list (the cache refreshes once if missing). Requires human approval. Arguments are size-capped; the returned text is truncated. Unknown server or tool returns a clear error.",
    parameters: {
      type: "object",
      properties: {
        serverId: {
          type: "string",
          format: "uuid",
          description: "MCP server id",
        },
        toolName: {
          type: "string",
          description: "Tool name on that server",
        },
        arguments: {
          type: "object",
          description:
            "Tool arguments (JSON object; shape follows the tool's inputSchema)",
        },
      },
      required: ["serverId", "toolName"],
      additionalProperties: false,
    },
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
    approvalRequired: true,
  },
];
