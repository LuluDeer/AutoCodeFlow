import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-W2 入站 MCP 客户端域错误码分片（mcp-client）。
 *
 * 归属：`modules/mcp-client/`（外部 MCP 服务器登记 + Agent 工具桥接）。
 * 新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。
 *
 * ⚠️ 这些码**不含任何凭据片段**：bearer token 明文永不出现在错误文案 / 审计 detail。
 */
export const MCP_CLIENT_CODES = {
  /** 按 id 寻址不到（含非法 uuid 由 ParseUUIDPipe 另行 400）。 */
  MCP_CLIENT_NOT_FOUND: {
    status: 404,
    zh: "MCP 服务器 #{{id}} 不存在",
    en: "MCP server #{{id}} not found",
  },
  /** 名称全局限唯一（`uq_mcp_client_servers_name`）——注册前预查 + 撞库兜底共用此码。 */
  MCP_CLIENT_NAME_CONFLICT: {
    status: 409,
    zh: "MCP 服务器名称「{{name}}」已被占用",
    en: "MCP server name '{{name}}' is already taken",
  },
  /** URL 不是合法绝对地址。 */
  MCP_CLIENT_URL_INVALID: {
    status: 400,
    zh: "MCP 服务器地址不合法：{{url}}",
    en: "Invalid MCP server URL: {{url}}",
  },
  /** 非 http/https 协议。 */
  MCP_CLIENT_PROTOCOL_NOT_HTTP: {
    status: 400,
    zh: "MCP 服务器协议必须是 http/https（当前：{{protocol}}）",
    en: "MCP server protocol must be http/https (got: {{protocol}})",
  },
  /** URL 缺主机名。 */
  MCP_CLIENT_HOST_MISSING: {
    status: 400,
    zh: "MCP 服务器地址缺少主机名",
    en: "MCP server URL is missing a host",
  },
  /** URL 内嵌 userinfo（凭据走 Authorization 头，不许进 URL）。 */
  MCP_CLIENT_CREDENTIALS_IN_URL: {
    status: 400,
    zh: "URL 不允许携带用户名/密码；凭据请使用 Bearer Token 字段",
    en: "URL must not embed credentials; use the Bearer Token field",
  },
  /** 目标落在 SSRF 拒绝类别（回环/私网在开关关闭时、或恒拒类别）。 */
  MCP_CLIENT_HOST_DENIED: {
    status: 400,
    zh: "MCP 服务器地址被出站安全策略拒绝（host={{host}}，risk={{risk}}）",
    en: "MCP server address denied by outbound policy (host={{host}}, risk={{risk}})",
  },
  /** 主机名无法解析。 */
  MCP_CLIENT_HOST_UNRESOLVABLE: {
    status: 400,
    zh: "MCP 服务器主机名无法解析：{{host}}",
    en: "MCP server host could not be resolved: {{host}}",
  },
  /** DNS 解析到被拒绝的地址。 */
  MCP_CLIENT_RESOLVED_TO_BLOCKED: {
    status: 400,
    zh: "MCP 服务器域名解析到被拒绝地址（host={{host}}，address={{address}}）",
    en: "MCP server resolves to a blocked address (host={{host}}, address={{address}})",
  },
  /** 服务器当前被禁用，不参与 Agent 调用 / 自动刷新。 */
  MCP_CLIENT_DISABLED: {
    status: 409,
    zh: "MCP 服务器「{{name}}」当前已禁用",
    en: "MCP server '{{name}}' is currently disabled",
  },
  /** 握手 / 网络层不可达。 */
  MCP_CLIENT_UNREACHABLE: {
    status: 502,
    zh: "无法连接 MCP 服务器：{{message}}",
    en: "Could not reach MCP server: {{message}}",
  },
  /** JSON-RPC 协议层错误（握手失败、响应解析失败、非 2xx）。 */
  MCP_CLIENT_PROTOCOL_ERROR: {
    status: 502,
    zh: "MCP 服务器协议错误：{{message}}",
    en: "MCP server protocol error: {{message}}",
  },
  /** 调用超时（默认 15s 上限 60s）。 */
  MCP_CLIENT_TIMEOUT: {
    status: 504,
    zh: "调用 MCP 服务器超时：{{message}}",
    en: "MCP server call timed out: {{message}}",
  },
  /** 目标工具不在该服务器的工具缓存里。 */
  MCP_CLIENT_TOOL_NOT_FOUND: {
    status: 404,
    zh: "MCP 服务器「{{serverId}}」上没有工具「{{toolName}}」",
    en: "Tool '{{toolName}}' not found on MCP server '{{serverId}}'",
  },
  /** 远端工具返回 isError / 执行失败。 */
  MCP_CLIENT_TOOL_ERROR: {
    status: 502,
    zh: "MCP 工具「{{toolName}}」返回错误：{{message}}",
    en: "MCP tool '{{toolName}}' returned an error: {{message}}",
  },
  /** 请求参数 / 响应超出大小上限。 */
  MCP_CLIENT_PAYLOAD_TOO_LARGE: {
    status: 400,
    zh: "MCP 调用载荷超出大小上限（{{limit}}）",
    en: "MCP call payload exceeds size limit ({{limit}})",
  },
  /** 自定义静态 Header 不合法（键名形态 / 禁用了 Authorization/Cookie/Host）。 */
  MCP_CLIENT_HEADER_INVALID: {
    status: 400,
    zh: "自定义 Header 不合法：{{reason}}",
    en: "Custom header is invalid: {{reason}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
