import { Injectable } from "@nestjs/common";
import type { ToolInvokeContext } from "../tools/agent-api.client";
import type { AgentToolSpec } from "../tools/tool-registry";
import { normalizeDomainList } from "./web-search-sanitizer";
import { WebSearchService } from "./web-search.service";
import {
  WEB_SEARCH_DEFAULT_PROVIDER,
  WEB_SEARCH_MAX_QUERY_CHARS,
  WEB_SEARCH_MAX_REQUEST_DOMAINS,
  WEB_SEARCH_MAX_RESULTS_CAP,
  type WebSearchOptions,
  type WebSearchResponse,
} from "./web-search.types";

/**
 * W44-13（r78 G9）：数字员工只读联网检索工具面（`web_search`）。
 *
 * 口径：
 *  - `tier: "read"` / `effectBound: "call"` / `resourceKind: "none"`：接入
 *    `tool-registry.ts` 的 `AGENT_INTERNAL_TOOL_SPECS` 后自动进入通用只读面
 *    （`employee_run` / `employee_chat` / `ops_watch` 等），无需改动能力映射表；
 *  - 实际联网访问受管理员显式开关 `agent.web_search.config.enabled`、SSRF 出站
 *    守卫与域名白/黑名单强约束；关闭或上游异常时返回可读 `degradedReason`，不崩溃会话。
 */

export const WEB_SEARCH_TOOL_NAME = "web_search";

export const WEB_SEARCH_TOOL_SPEC: AgentToolSpec = {
  name: WEB_SEARCH_TOOL_NAME,
  description:
    "Search external or intranet web sources through the enterprise-controlled web search gateway and return sanitized, clickable source citations (title, url, snippet, domain, publishedAt). Use this for technical research, policy/regulatory updates, or vendor status checks when internal knowledge is insufficient. Subject to administrator enablement, outbound SSRF policy, and domain allowlist/blocklist. Read-only. If web search is disabled or the upstream provider fails, returns an empty result list with a clear degradedReason.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: WEB_SEARCH_MAX_QUERY_CHARS,
        description: `Search query keywords (1..${WEB_SEARCH_MAX_QUERY_CHARS} chars).`,
      },
      maxResults: {
        type: "integer",
        minimum: 1,
        maximum: WEB_SEARCH_MAX_RESULTS_CAP,
        description: `Optional max number of results to return (1..${WEB_SEARCH_MAX_RESULTS_CAP}; capped by administrator configuration).`,
      },
      domains: {
        type: "array",
        items: { type: "string" },
        maxItems: WEB_SEARCH_MAX_REQUEST_DOMAINS,
        description:
          "Optional domain filter list to narrow results (e.g. ['docs.nestjs.com', 'gov.cn']). Cannot override administrator allowlist/blocklist.",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export interface WebSearchToolServicePort {
  search(query: string, opts?: WebSearchOptions): Promise<WebSearchResponse>;
}

interface ParsedWebSearchArgs {
  query: string;
  maxResults?: number;
  domains?: string[];
}

type ParseWebSearchArgsResult =
  { ok: true; args: ParsedWebSearchArgs } | { ok: false; reason: string };

/** 校验并归一化 LLM 传入的工具参数；非法时收敛为可读原因而不抛异常。 */
export function parseWebSearchToolArgs(
  rawArgs: unknown,
): ParseWebSearchArgsResult {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, reason: "arguments must be a JSON object" };
  }
  const rec = rawArgs as Record<string, unknown>;
  if (typeof rec.query !== "string" || rec.query.trim().length === 0) {
    return { ok: false, reason: "query must be a non-empty string" };
  }
  const query = rec.query.trim();
  if (query.length > WEB_SEARCH_MAX_QUERY_CHARS) {
    return {
      ok: false,
      reason: `query exceeds maximum length of ${WEB_SEARCH_MAX_QUERY_CHARS} chars`,
    };
  }

  let maxResults: number | undefined;
  if (rec.maxResults !== undefined && rec.maxResults !== null) {
    const num = Number(rec.maxResults);
    if (!Number.isInteger(num) || num < 1 || num > WEB_SEARCH_MAX_RESULTS_CAP) {
      return {
        ok: false,
        reason: `maxResults must be an integer between 1 and ${WEB_SEARCH_MAX_RESULTS_CAP}`,
      };
    }
    maxResults = num;
  }

  let domains: string[] | undefined;
  if (rec.domains !== undefined && rec.domains !== null) {
    if (!Array.isArray(rec.domains)) {
      return {
        ok: false,
        reason: "domains must be an array of domain strings",
      };
    }
    if (rec.domains.length > WEB_SEARCH_MAX_REQUEST_DOMAINS) {
      return {
        ok: false,
        reason: `domains may contain at most ${WEB_SEARCH_MAX_REQUEST_DOMAINS} entries`,
      };
    }
    const normalized = normalizeDomainList(
      rec.domains,
      WEB_SEARCH_MAX_REQUEST_DOMAINS,
    );
    if (rec.domains.length > 0 && normalized.length === 0) {
      return {
        ok: false,
        reason: "domains contains no valid domain names",
      };
    }
    domains = normalized;
  }

  return {
    ok: true,
    args: {
      query,
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(domains !== undefined ? { domains } : {}),
    },
  };
}

/** 纯函数执行入口（便于 `ToolBinderService` 经 `ModuleRef` 惰性解析直调或单测调用）。 */
export async function executeWebSearchTool(
  service: WebSearchToolServicePort,
  rawArgs: unknown,
  ctx?: ToolInvokeContext,
): Promise<WebSearchResponse> {
  const parsed = parseWebSearchToolArgs(rawArgs);
  // 显式判断 `ok === false` 兼容本仓 tsconfig strictNullChecks=false 的收窄规则
  if (parsed.ok === false) {
    return {
      query: "",
      provider: WEB_SEARCH_DEFAULT_PROVIDER,
      results: [],
      truncated: false,
      degradedReason: `invalid_params: ${parsed.reason}`,
    };
  }

  return service.search(parsed.args.query, {
    maxResults: parsed.args.maxResults,
    domains: parsed.args.domains,
    signal: ctx?.signal,
  });
}

/** 工厂：生成符合 `AgentApiClient.register` 签名的 `ToolHandler`。 */
export function createWebSearchToolHandler(
  service: WebSearchToolServicePort,
): (
  args: Record<string, unknown>,
  ctx?: ToolInvokeContext,
) => Promise<WebSearchResponse> {
  return (args, ctx) => executeWebSearchTool(service, args, ctx);
}

/**
 * 可注入的 `web_search` 工具处理器（供 `ToolBinderService` / `AgentModule` 一行注册）。
 */
@Injectable()
export class WebSearchToolHandler {
  readonly toolName = WEB_SEARCH_TOOL_NAME;
  readonly spec: AgentToolSpec = WEB_SEARCH_TOOL_SPEC;

  constructor(private readonly webSearch: WebSearchService) {}

  handle(
    args: Record<string, unknown>,
    ctx?: ToolInvokeContext,
  ): Promise<WebSearchResponse> {
    return executeWebSearchTool(this.webSearch, args, ctx);
  }

  asToolHandler(): (
    args: Record<string, unknown>,
    ctx?: ToolInvokeContext,
  ) => Promise<WebSearchResponse> {
    return (args, ctx) => this.handle(args, ctx);
  }
}
