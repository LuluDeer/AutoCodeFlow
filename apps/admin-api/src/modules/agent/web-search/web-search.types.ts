/**
 * W44-13（r78 G9）：企业受控 Web 检索领域契约与常量。
 *
 * 配置持久化于 `system_configs` 键 `agent.web_search.config`（零迁移，
 * `isSecret: true`，其中 `apiKey` 若配置了 SEC_SECRETS_KEY 则走 AES-256-GCM
 * 静态加密），所有出站检索请求经由既有 `assertAndPinHttpUrl` + DNS Pinning
 * 与域名白/黑名单双重受控。
 */

export const WEB_SEARCH_CONFIG_KEY = "agent.web_search.config";

export const WEB_SEARCH_PROVIDERS = [
  "searxng",
  "tavily",
  "brave",
  "bing",
  "custom_json",
] as const;

export type WebSearchProvider = (typeof WEB_SEARCH_PROVIDERS)[number];

export const WEB_SEARCH_DEFAULT_PROVIDER: WebSearchProvider = "searxng";
export const WEB_SEARCH_DEFAULT_MAX_RESULTS = 5;
export const WEB_SEARCH_MAX_RESULTS_CAP = 10;
export const WEB_SEARCH_DEFAULT_TIMEOUT_MS = 10_000;
export const WEB_SEARCH_MIN_TIMEOUT_MS = 1_000;
export const WEB_SEARCH_MAX_TIMEOUT_MS = 30_000;
export const WEB_SEARCH_MAX_QUERY_CHARS = 300;
export const WEB_SEARCH_MAX_DOMAINS = 200;
export const WEB_SEARCH_MAX_REQUEST_DOMAINS = 10;
export const WEB_SEARCH_MAX_TITLE_CHARS = 200;
export const WEB_SEARCH_MAX_SNIPPET_CHARS = 500;
export const WEB_SEARCH_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const WEB_SEARCH_MAX_CONFIG_JSON_BYTES = 9_500;

/**
 * 出站私网豁免环境变量键（默认 false；true 时仅放行 RFC1918/ULA 私网段以支持
 * 内网 SearXNG / 企业检索网关，云元数据 / loopback / link-local / CGNAT 恒拒）。
 */
export const WEB_SEARCH_ALLOW_PRIVATE_NETWORK_ENV =
  "WEB_SEARCH_ALLOW_PRIVATE_NETWORK";

/** 持久化在 `system_configs` 的 JSON 配置形态（`apiKey` 可能为 `enc:v1:...` 信封）。 */
export interface WebSearchStoredConfig {
  enabled: boolean;
  provider: WebSearchProvider;
  endpointUrl: string;
  apiKey: string;
  maxResults: number;
  timeoutMs: number;
  allowedDomains: string[];
  blockedDomains: string[];
}

/** 运行期解密后的配置（仅限服务端内存使用，绝不回传给调用方）。 */
export interface WebSearchRuntimeConfig extends WebSearchStoredConfig {
  /** 已解密的明文 API Key（未配置为空字符串）。 */
  apiKey: string;
}

/** 面向管理面的脱敏配置视图。 */
export interface WebSearchConfigView {
  enabled: boolean;
  provider: WebSearchProvider;
  endpointUrl: string;
  /** 掩码后的 API Key（未配置时为空字符串）。 */
  apiKey: string;
  /** 是否已配置非空 API Key（供表单提示"留空保持原密钥"）。 */
  hasApiKey: boolean;
  maxResults: number;
  timeoutMs: number;
  allowedDomains: string[];
  blockedDomains: string[];
}

/** 检索调用选项。 */
export interface WebSearchOptions {
  maxResults?: number;
  /** 本次检索进一步收窄的域名列表（不能绕过管理员配置的白/黑名单）。 */
  domains?: string[];
  /** 调用方取消信号（透传自 ToolInvokeContext.signal）。 */
  signal?: AbortSignal;
  /**
   * 仅限管理面连通性测试使用：允许在 `enabled=false` 时验证配置连通性。
   * Agent 工具面禁止传 true。
   */
  bypassEnabledCheck?: boolean;
}

/** Provider Adapter 解析出的原始条目（待统一 URL/域名/HTML/凭据清洗）。 */
export interface WebSearchRawItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

/** 标准化、已清洗、带可点击来源引用的单条检索结果。 */
export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  publishedAt?: string;
}

/** 标准化检索返回（优雅降级，不抛未捕获异常）。 */
export interface WebSearchResponse {
  query: string;
  provider: WebSearchProvider;
  results: WebSearchResultItem[];
  truncated: boolean;
  degradedReason?: string;
}

/** 管理面连通性试跑返回（附带 ok / latencyMs / enabled 状态）。 */
export interface WebSearchTestResponse extends WebSearchResponse {
  ok: boolean;
  latencyMs: number;
  enabled: boolean;
}

/** 写入配置时的操作者审计元信息。 */
export interface WebSearchConfigActor {
  userId?: number;
  username?: string;
  ipAddress?: string;
}

export const DEFAULT_WEB_SEARCH_CONFIG: Readonly<WebSearchStoredConfig> =
  Object.freeze({
    enabled: false,
    provider: WEB_SEARCH_DEFAULT_PROVIDER,
    endpointUrl: "",
    apiKey: "",
    maxResults: WEB_SEARCH_DEFAULT_MAX_RESULTS,
    timeoutMs: WEB_SEARCH_DEFAULT_TIMEOUT_MS,
    allowedDomains: [],
    blockedDomains: [],
  });
