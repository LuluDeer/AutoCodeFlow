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
      "List registered external MCP servers that are enabled, together with their cached tools (name, description, inputSchema). Optionally filter to one server by serverId. Read-only; results are byte-capped and truncated if too large. When this session carries MCP tool grants, the listing is narrowed to the granted subset and a note says what was hidden.",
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
      "Call a tool on a registered external MCP server. The server must be enabled and the tool must be present in its cached list (the cache refreshes once if missing). Requires human approval. Arguments are size-capped; the returned text is truncated. Unknown server or tool returns a clear error. When this session carries MCP tool grants, a tool outside the granted subset is rejected with mcp_tool_not_granted before anything is sent to the server.",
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

/**
 * C02：本桥的**授权执法面**从 `mcp-tool-grant.ts` 再导出。
 *
 * 目的：`tool-binder.service.ts` 是执行 handler 的所在地，接执法时只 import 本模块
 * 即可（`enforceMcpToolCallGrant` / `filterMcpToolListingByGrants` /
 * `McpToolGrantPort`），不必同时认识策略文件与桥规格文件；规格与执法语义也就
 * 永远读的是同一处文档。
 *
 * 语义（详见 `mcp-tool-grant.ts` 头注释）：`call_mcp_tool` 执行前判 grant，
 * 未装配端口 = 该会话没有 grant ⇒ 行为与本切片之前完全一致（放行）；
 * `list_mcp_tools` 结果按同一批 grant 过滤，过滤理由落在结果的 `note`。
 */
export {
  decideMcpToolCall,
  enforceMcpToolCallGrant,
  filterMcpToolListing,
  filterMcpToolListingByGrants,
  isMcpToolGranted,
  MCP_TOOL_NOT_GRANTED,
  McpToolGrantPort,
  NoMcpToolGrantPort,
  parseMcpToolGrants,
} from "./mcp-tool-grant";
export type {
  McpToolCallDecision,
  McpToolCallGrantInput,
  McpToolGrant,
  McpToolGrantContext,
  McpToolGrantInvalid,
  McpToolGrantInvalidReason,
  McpToolListingGrantInput,
} from "./mcp-tool-grant";
