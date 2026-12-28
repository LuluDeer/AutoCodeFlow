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

/** OAuth 2.1 令牌与元数据在 system_configs 里的键后缀：`mcp.client.<serverId>.oauth`。 */
export const MCP_OAUTH_CONFIG_KEY_SUFFIX = ".oauth";

/** OAuth 2.1 交互式 PKCE 授权 state TTL（10 分钟）。 */
export const MCP_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** 内存回退 TTL Map 最大 pending state 条目数（防未完成授权耗尽内存）。 */
export const MCP_OAUTH_STATE_MAX_ENTRIES = 1_000;

/** OAuth 2.1 令牌兑换 / 刷新 / 撤销出站 HTTP 超时（ms）。 */
export const MCP_OAUTH_HTTP_TIMEOUT_MS = 10_000;

/** 分布式 OAuth 刷新互斥租约时长（ms），防并发调用竞态打废轮换 refresh_token。 */
export const MCP_OAUTH_REFRESH_LEASE_TTL_MS = 20_000;

/** 同辈实例持刷新租约时的有界等待超时（ms）。 */
export const MCP_OAUTH_REFRESH_WAIT_TIMEOUT_MS = 6_000;

/** 访问令牌距到期不足该安全余量时自动触发刷新（ms）。 */
export const MCP_OAUTH_REFRESH_SAFETY_MARGIN_MS = 60_000;

/** 远端 `expires_in` 上限钳制（30 天，秒）。 */
export const MCP_OAUTH_MAX_EXPIRES_IN_SECONDS = 30 * 24 * 3_600;
