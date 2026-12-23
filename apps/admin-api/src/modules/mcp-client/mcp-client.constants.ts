/**
 * R40-W2：入站 MCP 客户端的大小 / 超时 / 协议上限。
 *
 * 所有阈值集中在本文件，便于审计与后续收紧；单测按这些常量断言截断生效。
 */

/** 单次 JSON-RPC 调用默认超时（ms）。 */
export const MCP_DEFAULT_TIMEOUT_MS = 15_000;

/** 单次调用超时上限（ms）；配置值超出此值按上限钳制。 */
export const MCP_MAX_TIMEOUT_MS = 60_000;

/** 连接超时（ms）；axios 只暴露整体 timeout，连接阶段失败映射到不可达错误。 */
export const MCP_CONNECT_TIMEOUT_MS = 10_000;

/** `tools/list` 分页最多拉取页数（防 nextCursor 无限循环）。 */
export const MCP_MAX_LIST_PAGES = 5;

/** Agent 侧 `list_mcp_tools` 返回给模型的描述总字节上限（超出截断并提示）。 */
export const MCP_LISTING_MAX_BYTES = 30_000;

/** `call_mcp_tool` 入参 JSON.stringify 后的字节上限。 */
export const MCP_CALL_INPUT_MAX_BYTES = 65_536;

/** `call_mcp_tool` 返回给模型的文本上限（字节）。 */
export const MCP_CALL_RESULT_MAX_BYTES = 32_768;

/** 落库 `lastError` 的截断长度（字符）。 */
export const MCP_LAST_ERROR_MAX_CHARS = 500;

/** MCP 协议版本（握手 `initialize` 的 `protocolVersion`）。 */
export const MCP_PROTOCOL_VERSION = "2025-03-26";

/** Bearer Token 在 system_configs 里的键前缀：`mcp.client.<serverId>.token`。 */
export const MCP_TOKEN_CONFIG_KEY_PREFIX = "mcp.client.";
