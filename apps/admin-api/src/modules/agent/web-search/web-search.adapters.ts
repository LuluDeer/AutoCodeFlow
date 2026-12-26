import axios, { type AxiosRequestConfig } from "axios";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../../common/utils/safe-http.util";
import {
  WEB_SEARCH_MAX_RESPONSE_BYTES,
  type WebSearchProvider,
  type WebSearchRawItem,
} from "./web-search.types";

/**
 * W44-13：Web 检索 Provider Adapter 层。
 *
 * 所有适配器共享同一套 SSRF 出站守卫（`assertAndPinHttpUrl` + DNS Pinning +
 * `maxRedirects: 0` + 响应体积上限 + `timeout` / `AbortSignal`），适配器只负责
 * 构造上游协议请求与抽取原始候选条目；域名白/黑名单与 HTML/凭据净化统一由
 * `WebSearchService` 收口，确保不同检索源之间零策略漂移。
 */

export const TAVILY_DEFAULT_ENDPOINT = "https://api.tavily.com/search";
export const BRAVE_DEFAULT_ENDPOINT =
  "https://api.search.brave.com/res/v1/web/search";
export const BING_DEFAULT_ENDPOINT =
  "https://api.bing.microsoft.com/v7.0/search";

const USER_AGENT = "AutoCodeFlow-WebSearch/1.0";

export interface OutboundHttpRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  params?: Record<string, string | number | boolean | undefined>;
  data?: unknown;
  timeoutMs: number;
  allowPrivateNetwork: boolean;
  signal?: AbortSignal;
}

export interface OutboundHttpResponse {
  status: number;
  data: unknown;
}

export type WebSearchHttpExecutor = (
  req: OutboundHttpRequest,
) => Promise<OutboundHttpResponse>;

/** 默认出站执行器：强制经 `assertAndPinHttpUrl` + `pinnedAxiosConfig` + 禁重定向。 */
export async function defaultPinnedHttpExecutor(
  req: OutboundHttpRequest,
): Promise<OutboundHttpResponse> {
  const pinned = await assertAndPinHttpUrl(req.url, {
    allowPrivateNetwork: req.allowPrivateNetwork,
  });
  const pinCfg = pinnedAxiosConfig(pinned);

  const axiosCfg: AxiosRequestConfig = {
    method: req.method,
    url: req.url,
    headers: {
      "User-Agent": USER_AGENT,
      ...(req.headers ?? {}),
    },
    params: req.params,
    data: req.data,
    timeout: req.timeoutMs,
    // 禁止 3xx 重定向绕过首跳 SSRF 校验
    maxRedirects: 0,
    maxContentLength: WEB_SEARCH_MAX_RESPONSE_BYTES,
    maxBodyLength: WEB_SEARCH_MAX_RESPONSE_BYTES,
    signal: req.signal,
    ...pinCfg,
  };

  const response = await axios.request(axiosCfg);
  return {
    status: response.status,
    data: response.data,
  };
}

export interface ProviderSearchInput {
  query: string;
  endpointUrl: string;
  apiKey: string;
  fetchCount: number;
  timeoutMs: number;
  allowPrivateNetwork: boolean;
  includeDomains: readonly string[];
  excludeDomains: readonly string[];
  signal?: AbortSignal;
  http: WebSearchHttpExecutor;
}

export interface ProviderSearchOutcome {
  items: WebSearchRawItem[];
  hasMoreHint?: boolean;
}

export interface WebSearchProviderAdapter {
  readonly provider: WebSearchProvider;
  readonly defaultEndpointUrl?: string;
  readonly requiresEndpointUrl: boolean;
  readonly requiresApiKeyForDefaultEndpoint: boolean;
  search(input: ProviderSearchInput): Promise<ProviderSearchOutcome>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(
  rec: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val;
    }
  }
  return "";
}

function optionalString(
  rec: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  const found = firstString(rec, keys);
  return found || undefined;
}

/** 为 SearXNG 自动补齐 `/search` 路径（保留管理员已写的自定义子路径）。 */
export function resolveSearxngSearchUrl(rawEndpoint: string): string {
  const url = new URL(rawEndpoint);
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (!normalizedPath.endsWith("/search")) {
    url.pathname = `${normalizedPath}/search`;
  }
  return url.toString();
}

export const searxngAdapter: WebSearchProviderAdapter = {
  provider: "searxng",
  requiresEndpointUrl: true,
  requiresApiKeyForDefaultEndpoint: false,
  async search(input) {
    const targetUrl = resolveSearxngSearchUrl(input.endpointUrl);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (input.apiKey) {
      headers.Authorization = `Bearer ${input.apiKey}`;
    }

    const res = await input.http({
      method: "GET",
      url: targetUrl,
      headers,
      params: {
        q: input.query,
        format: "json",
        pageno: 1,
      },
      timeoutMs: input.timeoutMs,
      allowPrivateNetwork: input.allowPrivateNetwork,
      signal: input.signal,
    });

    const body = asRecord(res.data);
    const rawList = Array.isArray(body?.results) ? body.results : [];
    const items: WebSearchRawItem[] = [];
    for (const entry of rawList) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const url = firstString(rec, ["url", "link"]);
      if (!url) continue;
      items.push({
        title: firstString(rec, ["title", "name"]),
        url,
        snippet: firstString(rec, ["content", "snippet", "description"]),
        publishedAt: optionalString(rec, [
          "publishedDate",
          "pubdate",
          "published_at",
          "date",
        ]),
      });
    }
    const totalHint =
      typeof body?.number_of_results === "number"
        ? body.number_of_results > items.length
        : false;
    return { items, hasMoreHint: totalHint };
  },
};

export const tavilyAdapter: WebSearchProviderAdapter = {
  provider: "tavily",
  defaultEndpointUrl: TAVILY_DEFAULT_ENDPOINT,
  requiresEndpointUrl: false,
  requiresApiKeyForDefaultEndpoint: true,
  async search(input) {
    const targetUrl = input.endpointUrl || TAVILY_DEFAULT_ENDPOINT;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    const payload: Record<string, unknown> = {
      query: input.query,
      max_results: Math.min(20, Math.max(1, input.fetchCount)),
      search_depth: "basic",
      include_answer: false,
      include_raw_content: false,
    };
    if (input.apiKey) {
      headers.Authorization = `Bearer ${input.apiKey}`;
      payload.api_key = input.apiKey;
    }
    if (input.includeDomains.length > 0) {
      payload.include_domains = [...input.includeDomains];
    }
    if (input.excludeDomains.length > 0) {
      payload.exclude_domains = [...input.excludeDomains];
    }

    const res = await input.http({
      method: "POST",
      url: targetUrl,
      headers,
      data: payload,
      timeoutMs: input.timeoutMs,
      allowPrivateNetwork: input.allowPrivateNetwork,
      signal: input.signal,
    });

    const body = asRecord(res.data);
    const rawList = Array.isArray(body?.results) ? body.results : [];
    const items: WebSearchRawItem[] = [];
    for (const entry of rawList) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const url = firstString(rec, ["url"]);
      if (!url) continue;
      items.push({
        title: firstString(rec, ["title"]),
        url,
        snippet: firstString(rec, ["content", "snippet", "description"]),
        publishedAt: optionalString(rec, ["published_date", "publishedAt"]),
      });
    }
    return { items };
  },
};

export const braveAdapter: WebSearchProviderAdapter = {
  provider: "brave",
  defaultEndpointUrl: BRAVE_DEFAULT_ENDPOINT,
  requiresEndpointUrl: false,
  requiresApiKeyForDefaultEndpoint: true,
  async search(input) {
    const targetUrl = input.endpointUrl || BRAVE_DEFAULT_ENDPOINT;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (input.apiKey) {
      headers["X-Subscription-Token"] = input.apiKey;
    }

    const res = await input.http({
      method: "GET",
      url: targetUrl,
      headers,
      params: {
        q: input.query,
        count: Math.min(20, Math.max(1, input.fetchCount)),
      },
      timeoutMs: input.timeoutMs,
      allowPrivateNetwork: input.allowPrivateNetwork,
      signal: input.signal,
    });

    const body = asRecord(res.data);
    const web = asRecord(body?.web);
    const rawList = Array.isArray(web?.results) ? web.results : [];
    const items: WebSearchRawItem[] = [];
    for (const entry of rawList) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const url = firstString(rec, ["url"]);
      if (!url) continue;
      items.push({
        title: firstString(rec, ["title"]),
        url,
        snippet: firstString(rec, ["description", "snippet"]),
        publishedAt: optionalString(rec, ["page_age", "age", "published_at"]),
      });
    }
    const hasMoreHint = Boolean(asRecord(body?.query)?.more_results_available);
    return { items, hasMoreHint };
  },
};

export const bingAdapter: WebSearchProviderAdapter = {
  provider: "bing",
  defaultEndpointUrl: BING_DEFAULT_ENDPOINT,
  requiresEndpointUrl: false,
  requiresApiKeyForDefaultEndpoint: true,
  async search(input) {
    const targetUrl = input.endpointUrl || BING_DEFAULT_ENDPOINT;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (input.apiKey) {
      headers["Ocp-Apim-Subscription-Key"] = input.apiKey;
    }

    const res = await input.http({
      method: "GET",
      url: targetUrl,
      headers,
      params: {
        q: input.query,
        count: Math.min(20, Math.max(1, input.fetchCount)),
        textFormat: "Raw",
      },
      timeoutMs: input.timeoutMs,
      allowPrivateNetwork: input.allowPrivateNetwork,
      signal: input.signal,
    });

    const body = asRecord(res.data);
    const webPages = asRecord(body?.webPages);
    const rawList = Array.isArray(webPages?.value) ? webPages.value : [];
    const items: WebSearchRawItem[] = [];
    for (const entry of rawList) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const url = firstString(rec, ["url"]);
      if (!url) continue;
      items.push({
        title: firstString(rec, ["name", "title"]),
        url,
        snippet: firstString(rec, ["snippet", "description"]),
        publishedAt: optionalString(rec, [
          "datePublished",
          "dateLastCrawled",
          "publishedAt",
        ]),
      });
    }
    const estimated =
      typeof webPages?.totalEstimatedMatches === "number"
        ? webPages.totalEstimatedMatches > items.length
        : false;
    return { items, hasMoreHint: estimated };
  },
};

export const customJsonAdapter: WebSearchProviderAdapter = {
  provider: "custom_json",
  requiresEndpointUrl: true,
  requiresApiKeyForDefaultEndpoint: false,
  async search(input) {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (input.apiKey) {
      headers.Authorization = `Bearer ${input.apiKey}`;
    }

    const payload: Record<string, unknown> = {
      query: input.query,
      maxResults: input.fetchCount,
    };
    if (input.includeDomains.length > 0) {
      payload.domains = [...input.includeDomains];
    }
    if (input.excludeDomains.length > 0) {
      payload.blockedDomains = [...input.excludeDomains];
    }

    const res = await input.http({
      method: "POST",
      url: input.endpointUrl,
      headers,
      data: payload,
      timeoutMs: input.timeoutMs,
      allowPrivateNetwork: input.allowPrivateNetwork,
      signal: input.signal,
    });

    const body = asRecord(res.data);
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(body?.results)
        ? body.results
        : Array.isArray(body?.items)
          ? body.items
          : Array.isArray(body?.data)
            ? body.data
            : [];

    const items: WebSearchRawItem[] = [];
    for (const entry of rawList) {
      const rec = asRecord(entry);
      if (!rec) continue;
      const url = firstString(rec, ["url", "link", "href"]);
      if (!url) continue;
      items.push({
        title: firstString(rec, ["title", "name"]),
        url,
        snippet: firstString(rec, [
          "snippet",
          "content",
          "description",
          "summary",
        ]),
        publishedAt: optionalString(rec, [
          "publishedAt",
          "publishedDate",
          "published_date",
          "date",
        ]),
      });
    }
    return {
      items,
      hasMoreHint: body?.truncated === true,
    };
  },
};

export const WEB_SEARCH_ADAPTERS: Readonly<
  Record<WebSearchProvider, WebSearchProviderAdapter>
> = Object.freeze({
  searxng: searxngAdapter,
  tavily: tavilyAdapter,
  brave: braveAdapter,
  bing: bingAdapter,
  custom_json: customJsonAdapter,
});
