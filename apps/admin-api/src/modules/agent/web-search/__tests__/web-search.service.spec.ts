import { BadRequestException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { SecretsCryptoService } from "../../../../common/secrets/secrets-crypto.service";
import { isEncryptedSecret } from "../../../../common/utils/secret-crypto.util";
import type { SystemConfigService } from "../../../config/config.service";
import {
  domainMatchesRule,
  maskApiKey,
  redactSensitiveText,
  sanitizeResultUrl,
  stripHtml,
} from "../web-search-sanitizer";
import {
  WEB_SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_SPEC,
  WebSearchToolHandler,
  executeWebSearchTool,
} from "../web-search-tool.handler";
import type {
  OutboundHttpRequest,
  WebSearchHttpExecutor,
} from "../web-search.adapters";
import { WebSearchService } from "../web-search.service";
import { WEB_SEARCH_CONFIG_KEY } from "../web-search.types";

function makeInMemorySystemConfig() {
  const store = new Map<
    string,
    { key: string; value: string; valueType?: string; isSecret?: boolean }
  >();
  const service = {
    findOne: jest.fn(async (key: string) => {
      const hit = store.get(key);
      if (!hit) {
        throw new AppError(ErrorCode.CONFIG_ITEM_NOT_FOUND, { key });
      }
      return hit;
    }),
    upsert: jest.fn(
      async (dto: {
        key: string;
        value?: string;
        valueType?: string;
        isSecret?: boolean;
      }) => {
        const row = {
          key: dto.key,
          value: dto.value ?? "",
          valueType: dto.valueType,
          isSecret: dto.isSecret,
        };
        store.set(dto.key, row);
        return row;
      },
    ),
  };
  return {
    store,
    service: service as unknown as SystemConfigService,
    mocks: service,
  };
}

function makeConfigService(
  values: Record<string, unknown> = {},
): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

describe("WebSearchService & WebSearchToolHandler (W44-13)", () => {
  describe("sanitizer & domain rules", () => {
    it("matches exact and subdomain only (immune to suffix spoofing)", () => {
      expect(domainMatchesRule("gov.cn", "gov.cn")).toBe(true);
      expect(domainMatchesRule("www.gov.cn", "gov.cn")).toBe(true);
      expect(domainMatchesRule("sub.docs.gov.cn", "gov.cn")).toBe(true);
      expect(domainMatchesRule("evilgov.cn", "gov.cn")).toBe(false);
      expect(domainMatchesRule("gov.cn.evil.com", "gov.cn")).toBe(false);
    });

    it("strips HTML tags, scripts, styles, and decodes entities", () => {
      const cleaned = stripHtml(
        "<b>Hello</b> <script>alert(1)</script><style>.x{}</style> &amp; &quot;World&quot;",
      );
      expect(cleaned).toBe('Hello & "World"');
    });

    it("redacts API keys, Bearer tokens, JWTs, DSN userinfo, and active secrets", () => {
      const sample =
        "Use Authorization: Bearer abcdef1234567890 with sk-proj-1234567890abcdef1234 " +
        "and postgres://admin:s3cr3t@db.internal/app or my-active-secret-token";
      const redacted = redactSensitiveText(sample, ["my-active-secret-token"]);
      expect(redacted).not.toContain("abcdef1234567890");
      expect(redacted).not.toContain("sk-proj-1234567890abcdef1234");
      expect(redacted).not.toContain("admin:s3cr3t");
      expect(redacted).not.toContain("my-active-secret-token");
      expect(redacted).toContain("[REDACTED]");
    });

    it("rejects non-http URLs and strips userinfo & sensitive query parameters", () => {
      expect(sanitizeResultUrl("javascript:alert(1)")).toBeNull();
      expect(sanitizeResultUrl("file:///etc/passwd")).toBeNull();
      const cleaned = sanitizeResultUrl(
        "https://user:pass@docs.example.com/guide?api_key=secret123&page=2",
      );
      expect(cleaned).not.toBeNull();
      expect(cleaned!.domain).toBe("docs.example.com");
      expect(cleaned!.url).not.toContain("user:pass");
      expect(cleaned!.url).not.toContain("secret123");
      expect(cleaned!.url).toContain("page=2");
    });

    it("masks API keys safely", () => {
      expect(maskApiKey("")).toBe("");
      expect(maskApiKey("shortkey")).toBe("******");
      expect(maskApiKey("tvly-1234567890abcd")).toBe("tvl***abcd");
    });
  });

  describe("configuration management", () => {
    it("returns disabled defaults when unconfigured", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const svc = new WebSearchService(
        sysCfg.service,
        null,
        makeConfigService(),
      );

      const cfg = await svc.getConfig();
      expect(cfg).toEqual({
        enabled: false,
        provider: "searxng",
        endpointUrl: "",
        apiKey: "",
        hasApiKey: false,
        maxResults: 5,
        timeoutMs: 10_000,
        allowedDomains: [],
        blockedDomains: [],
      });
    });

    it("encrypts API key at rest, masks on read, preserves on empty/masked update, and clears explicitly", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const cryptoCfg = makeConfigService({
        "secrets.key":
          "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      });
      const secretsCrypto = new SecretsCryptoService(cryptoCfg);
      const svc = new WebSearchService(
        sysCfg.service,
        secretsCrypto,
        cryptoCfg,
      );

      const saved = await svc.updateConfig(
        {
          enabled: true,
          provider: "tavily",
          apiKey: "tvly-prod-secret-9988",
          maxResults: 8,
          timeoutMs: 12_000,
          allowedDomains: ["*.Gov.CN", "docs.nestjs.com"],
          blockedDomains: ["spam.example.com"],
        },
        { userId: 1, username: "admin" },
      );

      expect(saved.enabled).toBe(true);
      expect(saved.provider).toBe("tavily");
      expect(saved.apiKey).toBe("tvl***9988");
      expect(saved.hasApiKey).toBe(true);
      expect(saved.allowedDomains).toEqual(["gov.cn", "docs.nestjs.com"]);
      expect(saved.blockedDomains).toEqual(["spam.example.com"]);

      // 落库 JSON 标记 isSecret=true 且 apiKey 为 enc:v1: 密文
      const rawRow = sysCfg.store.get(WEB_SEARCH_CONFIG_KEY);
      expect(rawRow?.isSecret).toBe(true);
      const persisted = JSON.parse(rawRow!.value) as { apiKey: string };
      expect(isEncryptedSecret(persisted.apiKey)).toBe(true);
      expect(rawRow!.value).not.toContain("tvly-prod-secret-9988");

      // 更新时传空 apiKey 或回传掩码应保留原密钥
      const keptOnEmpty = await svc.updateConfig({
        apiKey: "",
        maxResults: 6,
      });
      expect(keptOnEmpty.apiKey).toBe("tvl***9988");
      expect(keptOnEmpty.hasApiKey).toBe(true);
      expect(keptOnEmpty.maxResults).toBe(6);

      const keptOnMask = await svc.updateConfig({
        apiKey: "tvl***9988",
      });
      expect(keptOnMask.apiKey).toBe("tvl***9988");

      // 显式清空（需同时关闭或改用不强制密钥的 provider）
      const cleared = await svc.updateConfig({
        enabled: false,
        clearApiKey: true,
      });
      expect(cleared.apiKey).toBe("");
      expect(cleared.hasApiKey).toBe(false);
    });

    it("rejects SSRF / loopback / metadata endpointUrl on save", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const svc = new WebSearchService(
        sysCfg.service,
        null,
        makeConfigService(),
      );

      await expect(
        svc.updateConfig({
          enabled: true,
          provider: "searxng",
          endpointUrl: "http://169.254.169.254/latest/meta-data",
        }),
      ).rejects.toThrow();

      await expect(
        svc.updateConfig({
          enabled: true,
          provider: "searxng",
          endpointUrl: "http://127.0.0.1:8080",
        }),
      ).rejects.toThrow();

      await expect(
        svc.updateConfig({
          enabled: true,
          provider: "searxng",
          endpointUrl: "",
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("search execution, domain governance, sanitization & graceful degradation", () => {
    it("gracefully degrades when disabled without calling upstream", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const svc = new WebSearchService(
        sysCfg.service,
        null,
        makeConfigService(),
      );
      const httpSpy = jest.fn();
      svc.setHttpExecutorForTesting(httpSpy);

      const res = await svc.search("latest security advisory");
      expect(httpSpy).not.toHaveBeenCalled();
      expect(res.results).toEqual([]);
      expect(res.truncated).toBe(false);
      expect(res.degradedReason).toContain("web_search_disabled");
    });

    it("executes SearXNG search, enforces allowlist/blocklist, strips HTML & redacts secrets", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const envCfg = makeConfigService({
        WEB_SEARCH_ALLOW_PRIVATE_NETWORK: "true",
      });
      const svc = new WebSearchService(sysCfg.service, null, envCfg);

      // 写入一条合法私网 IP 配置（绕开外部 DNS 依赖，直接测试真实校验链）
      await svc.updateConfig({
        enabled: true,
        provider: "searxng",
        endpointUrl: "http://10.20.30.40:8080",
        apiKey: "searx-internal-key-9999",
        maxResults: 5,
        allowedDomains: ["gov.cn", "nestjs.com"],
        blockedDomains: ["blocked.gov.cn"],
      });

      const captured: OutboundHttpRequest[] = [];
      const mockHttp: WebSearchHttpExecutor = async (req) => {
        captured.push(req);
        return {
          status: 200,
          data: {
            results: [
              {
                title: "<b>Policy Update</b> <script>bad()</script>",
                url: "https://www.gov.cn/policy?token=leak123&id=42",
                content:
                  "<p>Effective 2026; key sk-live-1234567890abcdef1234 and searx-internal-key-9999</p>",
                publishedDate: "2026-12-01",
              },
              {
                title: "Blocked Subdomain",
                url: "https://blocked.gov.cn/secret",
                content: "Should be dropped by blocklist",
              },
              {
                title: "Spoofed Domain",
                url: "https://evilgov.cn/phish",
                content: "Must not match gov.cn allowlist",
              },
              {
                title: "Outside Allowlist",
                url: "https://random.example.org/post",
                content: "Should be dropped by allowlist",
              },
              {
                title: "XSS URL",
                url: "javascript:alert(1)",
                content: "Invalid scheme",
              },
            ],
          },
        };
      };
      svc.setHttpExecutorForTesting(mockHttp);

      const res = await svc.search("compliance update");
      expect(res.degradedReason).toBeUndefined();
      expect(res.provider).toBe("searxng");
      expect(captured[0]?.url).toBe("http://10.20.30.40:8080/search");
      expect(captured[0]?.headers?.Authorization).toBe(
        "Bearer searx-internal-key-9999",
      );
      expect(res.results).toHaveLength(1);
      expect(res.results[0]).toEqual({
        title: "Policy Update",
        url: "https://www.gov.cn/policy?token=%5BREDACTED%5D&id=42",
        snippet: "Effective 2026; key [REDACTED] and [REDACTED]",
        domain: "www.gov.cn",
        publishedAt: "2026-12-01",
      });
    });

    it("supports Tavily, Brave, Bing, and Custom JSON adapters", async () => {
      const cases: Array<{
        provider: "tavily" | "brave" | "bing" | "custom_json";
        endpointUrl?: string;
        payload: unknown;
        expectedTitle: string;
        expectedDomain: string;
      }> = [
        {
          provider: "tavily",
          payload: {
            results: [
              {
                title: "Tavily Doc",
                url: "https://docs.tavily.com/api",
                content: "Tavily snippet",
                published_date: "2026-11-10",
              },
            ],
          },
          expectedTitle: "Tavily Doc",
          expectedDomain: "docs.tavily.com",
        },
        {
          provider: "brave",
          payload: {
            web: {
              results: [
                {
                  title: "Brave Result",
                  url: "https://search.brave.com/docs",
                  description: "Brave snippet",
                  page_age: "2026-11-11",
                },
              ],
            },
          },
          expectedTitle: "Brave Result",
          expectedDomain: "search.brave.com",
        },
        {
          provider: "bing",
          payload: {
            webPages: {
              value: [
                {
                  name: "Bing Result",
                  url: "https://learn.microsoft.com/bing",
                  snippet: "Bing snippet",
                  datePublished: "2026-11-12",
                },
              ],
            },
          },
          expectedTitle: "Bing Result",
          expectedDomain: "learn.microsoft.com",
        },
        {
          provider: "custom_json",
          endpointUrl: "http://10.0.0.5:9000/search",
          payload: {
            items: [
              {
                name: "Enterprise Gateway Result",
                link: "https://vendor.example.com/status",
                summary: "All systems operational",
              },
            ],
          },
          expectedTitle: "Enterprise Gateway Result",
          expectedDomain: "vendor.example.com",
        },
      ];

      for (const tc of cases) {
        const sysCfg = makeInMemorySystemConfig();
        const svc = new WebSearchService(
          sysCfg.service,
          null,
          makeConfigService({ WEB_SEARCH_ALLOW_PRIVATE_NETWORK: "true" }),
        );
        await svc.updateConfig({
          enabled: true,
          provider: tc.provider,
          endpointUrl: tc.endpointUrl ?? "",
          apiKey: "test-provider-key-123456",
        });
        svc.setHttpExecutorForTesting(async () => ({
          status: 200,
          data: tc.payload,
        }));

        const res = await svc.search("status check");
        expect(res.degradedReason).toBeUndefined();
        expect(res.provider).toBe(tc.provider);
        expect(res.results).toHaveLength(1);
        expect(res.results[0].title).toBe(tc.expectedTitle);
        expect(res.results[0].domain).toBe(tc.expectedDomain);
      }
    });

    it("gracefully degrades on upstream timeout, HTTP 429, and never leaks apiKey", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const svc = new WebSearchService(
        sysCfg.service,
        null,
        makeConfigService(),
      );
      await svc.updateConfig({
        enabled: true,
        provider: "tavily",
        apiKey: "tvly-super-secret-0001",
        timeoutMs: 3000,
      });

      svc.setHttpExecutorForTesting(async () => {
        const err = new Error(
          "timeout of 3000ms exceeded with tvly-super-secret-0001",
        ) as Error & { code?: string };
        err.code = "ECONNABORTED";
        throw err;
      });
      const timeoutRes = await svc.search("slow query");
      expect(timeoutRes.results).toEqual([]);
      expect(timeoutRes.degradedReason).toContain("upstream_timeout");
      expect(timeoutRes.degradedReason).not.toContain("tvly-super-secret-0001");

      svc.setHttpExecutorForTesting(async () => {
        const err = new Error("Too Many Requests") as Error & {
          response?: { status: number };
        };
        err.response = { status: 429 };
        throw err;
      });
      const rateRes = await svc.search("burst query");
      expect(rateRes.degradedReason).toContain("upstream_rate_limited");
    });

    it("supports admin testSearch even while globally disabled and returns latencyMs", async () => {
      const sysCfg = makeInMemorySystemConfig();
      const svc = new WebSearchService(
        sysCfg.service,
        null,
        makeConfigService(),
      );
      await svc.updateConfig({
        enabled: false,
        provider: "tavily",
        apiKey: "tvly-verify-key-1234",
      });
      svc.setHttpExecutorForTesting(async () => ({
        status: 200,
        data: {
          results: [
            {
              title: "Connectivity OK",
              url: "https://status.example.com",
              content: "Verified",
            },
          ],
        },
      }));

      const testRes = await svc.testSearch({ query: "connectivity" });
      expect(testRes.ok).toBe(true);
      expect(testRes.enabled).toBe(false);
      expect(typeof testRes.latencyMs).toBe("number");
      expect(testRes.latencyMs).toBeGreaterThanOrEqual(0);
      expect(testRes.results).toHaveLength(1);
    });
  });

  describe("WebSearchToolHandler & WEB_SEARCH_TOOL_SPEC", () => {
    it("exposes read-tier tool spec with resourceKind=none and effectBound=call", () => {
      expect(WEB_SEARCH_TOOL_SPEC.name).toBe(WEB_SEARCH_TOOL_NAME);
      expect(WEB_SEARCH_TOOL_SPEC.tier).toBe("read");
      expect(WEB_SEARCH_TOOL_SPEC.effectBound).toBe("call");
      expect(WEB_SEARCH_TOOL_SPEC.resourceKind).toBe("none");
    });

    it("validates tool arguments gracefully and delegates to WebSearchService", async () => {
      const searchMock = jest.fn(async (query: string) => ({
        query,
        provider: "tavily" as const,
        results: [
          {
            title: "Docs",
            url: "https://docs.nestjs.com/",
            snippet: "NestJS framework",
            domain: "docs.nestjs.com",
          },
        ],
        truncated: false,
      }));
      const port = { search: searchMock };

      const badRes = await executeWebSearchTool(port, { query: "   " });
      expect(badRes.results).toEqual([]);
      expect(badRes.degradedReason).toContain("invalid_params");
      expect(searchMock).not.toHaveBeenCalled();

      const handler = new WebSearchToolHandler(
        port as unknown as WebSearchService,
      );
      const okRes = await handler.handle({
        query: "nestjs",
        maxResults: 3,
        domains: ["docs.nestjs.com"],
      });
      expect(okRes.results).toHaveLength(1);
      expect(searchMock).toHaveBeenCalledWith("nestjs", {
        maxResults: 3,
        domains: ["docs.nestjs.com"],
        signal: undefined,
      });
    });
  });
});
