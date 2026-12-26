import { client } from './client';

/**
 * W44-13：企业受控 Web 检索管理面 API 客户端。
 *
 * 对接后端 `WebSearchController`（`/api/agent/web-search/config`、`/api/agent/web-search/test`），
 * 读面返回的 `apiKey` 始终为后端脱敏掩码值，不回传明文凭据。
 */

export const WEB_SEARCH_PROVIDERS = [
  'searxng',
  'tavily',
  'brave',
  'bing',
  'custom_json',
] as const;
export type WebSearchProvider = (typeof WEB_SEARCH_PROVIDERS)[number];

export const WEB_SEARCH_DEFAULT_PROVIDER: WebSearchProvider = 'searxng';
export const WEB_SEARCH_DEFAULT_MAX_RESULTS = 5;
export const WEB_SEARCH_MAX_RESULTS_CAP = 10;
export const WEB_SEARCH_DEFAULT_TIMEOUT_MS = 10_000;
export const WEB_SEARCH_MIN_TIMEOUT_MS = 1_000;
export const WEB_SEARCH_MAX_TIMEOUT_MS = 30_000;
export const WEB_SEARCH_MAX_DOMAINS = 200;
export const WEB_SEARCH_MAX_QUERY_CHARS = 300;

export interface WebSearchConfigView {
  enabled: boolean;
  provider: WebSearchProvider;
  endpointUrl: string;
  /** 掩码后的 API Key（未配置为空串）。 */
  apiKey: string;
  /** 是否已保存非空 API Key。 */
  hasApiKey: boolean;
  maxResults: number;
  timeoutMs: number;
  allowedDomains: string[];
  blockedDomains: string[];
}

export interface UpdateWebSearchConfigPayload {
  enabled?: boolean;
  provider?: WebSearchProvider;
  endpointUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  maxResults?: number;
  timeoutMs?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
}

export interface TestWebSearchPayload {
  query: string;
  maxResults?: number;
  domains?: string[];
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  publishedAt?: string;
}

export interface WebSearchTestResponse {
  ok: boolean;
  latencyMs: number;
  enabled: boolean;
  query: string;
  provider: WebSearchProvider;
  results: WebSearchResultItem[];
  truncated: boolean;
  degradedReason?: string;
}

export const webSearchApi = {
  getConfig: (signal?: AbortSignal) =>
    signal
      ? client.get<WebSearchConfigView>('/agent/web-search/config', { signal })
      : client.get<WebSearchConfigView>('/agent/web-search/config'),

  updateConfig: (data: UpdateWebSearchConfigPayload) =>
    client.put<WebSearchConfigView>('/agent/web-search/config', data),

  testSearch: (data: TestWebSearchPayload) =>
    client.post<WebSearchTestResponse>('/agent/web-search/test', data),
};
