import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import { assertSafeHttpUrl } from "../../../common/utils/safe-http.util";
import { isEncryptedSecret } from "../../../common/utils/secret-crypto.util";
import { SystemConfigService } from "../../config/config.service";
import type {
  TestWebSearchDto,
  UpdateWebSearchConfigDto,
  WebSearchConfigResponseDto,
} from "./dto/web-search.dto";
import {
  defaultPinnedHttpExecutor,
  WEB_SEARCH_ADAPTERS,
  type WebSearchHttpExecutor,
} from "./web-search.adapters";
import {
  domainMatchesRule,
  isDomainAllowed,
  maskApiKey,
  normalizeDomainList,
  parseStrictDomainList,
  redactSensitiveText,
  sanitizePublishedAt,
  sanitizeResultUrl,
  sanitizeSnippet,
  sanitizeTitle,
  shouldKeepExistingApiKey,
  stripHtml,
} from "./web-search-sanitizer";
import {
  DEFAULT_WEB_SEARCH_CONFIG,
  WEB_SEARCH_ALLOW_PRIVATE_NETWORK_ENV,
  WEB_SEARCH_CONFIG_KEY,
  WEB_SEARCH_DEFAULT_MAX_RESULTS,
  WEB_SEARCH_DEFAULT_PROVIDER,
  WEB_SEARCH_DEFAULT_TIMEOUT_MS,
  WEB_SEARCH_MAX_CONFIG_JSON_BYTES,
  WEB_SEARCH_MAX_QUERY_CHARS,
  WEB_SEARCH_MAX_REQUEST_DOMAINS,
  WEB_SEARCH_MAX_RESULTS_CAP,
  WEB_SEARCH_MAX_TIMEOUT_MS,
  WEB_SEARCH_MIN_TIMEOUT_MS,
  WEB_SEARCH_PROVIDERS,
  type WebSearchConfigActor,
  type WebSearchOptions,
  type WebSearchProvider,
  type WebSearchResponse,
  type WebSearchResultItem,
  type WebSearchStoredConfig,
  type WebSearchTestResponse,
} from "./web-search.types";

const CONFIG_DESCRIPTION =
  "Enterprise controlled web search configuration for digital employees (W44-13)";

function isProvider(value: unknown): value is WebSearchProvider {
  return (
    typeof value === "string" &&
    (WEB_SEARCH_PROVIDERS as readonly string[]).includes(value)
  );
}

function clampInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}

function parseBoolEnv(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function extractErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as { errorCode?: unknown; code?: unknown };
  if (typeof rec.errorCode === "string" && rec.errorCode) {
    return rec.errorCode;
  }
  return null;
}

function isConfigNotFoundError(err: unknown): boolean {
  if (extractErrorCode(err) === ErrorCode.CONFIG_ITEM_NOT_FOUND) {
    return true;
  }
  if (err && typeof err === "object") {
    const rec = err as { status?: unknown; getStatus?: () => unknown };
    if (rec.status === 404) return true;
    if (typeof rec.getStatus === "function" && rec.getStatus() === 404) {
      return true;
    }
  }
  return false;
}

/**
 * 计算发给上游 provider 的有效域名提示集合（与本地后置过滤保持同一交集语义）。
 * 若调用方显式指定了 `requestDomains`，但全部被黑名单拦截或与管理员白名单无交集，
 * 返回 `impossibleReason` 供主流程短路，避免无意义的上游外呼。
 */
function resolveEffectiveDomainHints(policy: {
  allowedDomains: readonly string[];
  blockedDomains: readonly string[];
  requestDomains: readonly string[];
}): {
  includeDomains: string[];
  excludeDomains: string[];
  impossibleReason?: string;
} {
  const { allowedDomains, blockedDomains, requestDomains } = policy;

  if (requestDomains.length > 0) {
    const nonBlockedReq = requestDomains.filter(
      (req) => !blockedDomains.some((blk) => domainMatchesRule(req, blk)),
    );
    if (nonBlockedReq.length === 0) {
      return {
        includeDomains: [],
        excludeDomains: [...blockedDomains],
        impossibleReason:
          "domain_blocked: Requested domain(s) are blocked by administrator policy.",
      };
    }

    if (allowedDomains.length > 0) {
      // 取双向更窄者：若 req 是 allowed 的子域取 req，若 allowed 是 req 的子域取 allowed
      const intersection: string[] = [];
      for (const req of nonBlockedReq) {
        for (const allow of allowedDomains) {
          if (domainMatchesRule(req, allow)) {
            intersection.push(req);
          } else if (domainMatchesRule(allow, req)) {
            intersection.push(allow);
          }
        }
      }
      const deduped = [...new Set(intersection)].filter(
        (d) => !blockedDomains.some((blk) => domainMatchesRule(d, blk)),
      );
      if (deduped.length === 0) {
        return {
          includeDomains: [],
          excludeDomains: [...blockedDomains],
          impossibleReason:
            "domain_policy_empty_intersection: Requested domain filter does not overlap with administrator allowedDomains.",
        };
      }
      return {
        includeDomains: deduped,
        excludeDomains: [...blockedDomains],
      };
    }

    return {
      includeDomains: nonBlockedReq,
      excludeDomains: [...blockedDomains],
    };
  }

  return {
    includeDomains: [...allowedDomains],
    excludeDomains: [...blockedDomains],
  };
}

/**
 * W44-13（r78 G9）：企业受控 Web 检索服务。
 *
 * 职责：
 *  1. 持久化与脱敏读写 `system_configs` 键 `agent.web_search.config`（零迁移）；
 *  2. 写路径与运行期双阶段 SSRF 校验（`assertSafeHttpUrl` / `assertAndPinHttpUrl`）；
 *  3. 多检索源路由（SearXNG / Tavily / Brave / Bing / Custom JSON）；
 *  4. 域名白/黑名单强制治理 + HTML 标签与敏感凭据清洗；
 *  5. 任何未启用、配置错误或上游故障均优雅降级，不崩溃数字员工会话。
 */
@Injectable()
export class WebSearchService {
  private readonly logger = new Logger(WebSearchService.name);
  private httpExecutor: WebSearchHttpExecutor = defaultPinnedHttpExecutor;

  constructor(
    @Optional()
    private readonly systemConfig?: SystemConfigService | null,
    @Optional()
    private readonly secretsCrypto?: SecretsCryptoService | null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /** 仅限单测注入替身 HTTP 执行器（生产始终走 `defaultPinnedHttpExecutor`）。 */
  setHttpExecutorForTesting(executor: WebSearchHttpExecutor): void {
    this.httpExecutor = executor;
  }

  /** 是否放行 RFC1918/ULA 内网检索源（例如内网 SearXNG）；元数据/loopback 仍恒拒。 */
  allowPrivateNetwork(): boolean {
    return parseBoolEnv(
      this.config?.get<unknown>(WEB_SEARCH_ALLOW_PRIVATE_NETWORK_ENV),
    );
  }

  /** 读取当前脱敏配置（未配置时返回安全关闭态默认值）。 */
  async getConfig(): Promise<WebSearchConfigResponseDto> {
    const stored = await this.loadStoredConfigSafe();
    return this.toConfigView(stored);
  }

  /** 更新企业受控 Web 检索配置（校验域名、端点 SSRF、凭据保留与静态加密）。 */
  async updateConfig(
    dto: UpdateWebSearchConfigDto,
    actor?: WebSearchConfigActor,
  ): Promise<WebSearchConfigResponseDto> {
    if (!this.systemConfig) {
      throw new AppError("STATUS_INTERNAL_ERROR", {
        detail: "SystemConfigService is not wired for WebSearchService",
      });
    }

    const existingStored = await this.loadStoredConfigSafe();
    const existingPlainKey = this.tryDecryptApiKey(existingStored.apiKey);

    const enabled =
      dto.enabled !== undefined ? dto.enabled : existingStored.enabled;
    const provider: WebSearchProvider =
      dto.provider !== undefined ? dto.provider : existingStored.provider;
    const endpointUrl =
      dto.endpointUrl !== undefined
        ? dto.endpointUrl.trim()
        : existingStored.endpointUrl;
    const maxResults =
      dto.maxResults !== undefined
        ? clampInt(
            dto.maxResults,
            WEB_SEARCH_DEFAULT_MAX_RESULTS,
            1,
            WEB_SEARCH_MAX_RESULTS_CAP,
          )
        : existingStored.maxResults;
    const timeoutMs =
      dto.timeoutMs !== undefined
        ? clampInt(
            dto.timeoutMs,
            WEB_SEARCH_DEFAULT_TIMEOUT_MS,
            WEB_SEARCH_MIN_TIMEOUT_MS,
            WEB_SEARCH_MAX_TIMEOUT_MS,
          )
        : existingStored.timeoutMs;

    let allowedDomains = existingStored.allowedDomains;
    if (dto.allowedDomains !== undefined) {
      const parsed = parseStrictDomainList(dto.allowedDomains);
      if (parsed.invalid.length > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `allowedDomains contains invalid domain(s): ${parsed.invalid.slice(0, 5).join(", ")}`,
        });
      }
      allowedDomains = parsed.domains;
    }

    let blockedDomains = existingStored.blockedDomains;
    if (dto.blockedDomains !== undefined) {
      const parsed = parseStrictDomainList(dto.blockedDomains);
      if (parsed.invalid.length > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `blockedDomains contains invalid domain(s): ${parsed.invalid.slice(0, 5).join(", ")}`,
        });
      }
      blockedDomains = parsed.domains;
    }

    // 密钥处理：显式 clearApiKey 清空；否则空值/掩码哨兵保留原值；新密钥静态加密落库
    const existingPlain =
      existingPlainKey.ok === true ? existingPlainKey.plain : "";
    let nextStoredApiKey = existingStored.apiKey;
    let nextPlainApiKey = existingPlain;
    let hasEffectiveKey = existingStored.apiKey.trim().length > 0;

    if (dto.clearApiKey === true) {
      nextStoredApiKey = "";
      nextPlainApiKey = "";
      hasEffectiveKey = false;
    } else if (!shouldKeepExistingApiKey(dto.apiKey, existingPlain)) {
      const incomingPlain = (dto.apiKey ?? "").trim();
      nextPlainApiKey = incomingPlain;
      nextStoredApiKey = this.encryptApiKey(incomingPlain);
      hasEffectiveKey = incomingPlain.length > 0;
    }

    const adapter = WEB_SEARCH_ADAPTERS[provider];

    // 任何非空端点 URL（无论是否启用）保存前均强制做 SSRF 出站校验
    if (endpointUrl) {
      await assertSafeHttpUrl(endpointUrl, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } else if (enabled && adapter.requiresEndpointUrl) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Provider '${provider}' requires a valid endpointUrl when web search is enabled`,
      });
    }

    if (
      enabled &&
      adapter.requiresApiKeyForDefaultEndpoint &&
      !endpointUrl &&
      !hasEffectiveKey
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Provider '${provider}' requires an apiKey when enabled with the default endpoint`,
      });
    }

    const nextStored: WebSearchStoredConfig = {
      enabled,
      provider,
      endpointUrl,
      apiKey: nextStoredApiKey,
      maxResults,
      timeoutMs,
      allowedDomains,
      blockedDomains,
    };

    const serialized = JSON.stringify(nextStored);
    if (serialized.length > WEB_SEARCH_MAX_CONFIG_JSON_BYTES) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Web search configuration exceeds maximum serialized size (${WEB_SEARCH_MAX_CONFIG_JSON_BYTES} chars); reduce domain list entries`,
      });
    }

    await this.systemConfig.upsert(
      {
        key: WEB_SEARCH_CONFIG_KEY,
        value: serialized,
        valueType: "json",
        isSecret: true,
        description: CONFIG_DESCRIPTION,
      },
      actor,
    );

    return {
      enabled: nextStored.enabled,
      provider: nextStored.provider,
      endpointUrl: nextStored.endpointUrl,
      apiKey: hasEffectiveKey
        ? nextPlainApiKey
          ? maskApiKey(nextPlainApiKey)
          : "******"
        : "",
      hasApiKey: hasEffectiveKey,
      maxResults: nextStored.maxResults,
      timeoutMs: nextStored.timeoutMs,
      allowedDomains: [...nextStored.allowedDomains],
      blockedDomains: [...nextStored.blockedDomains],
    };
  }

  /**
   * 受控联网检索主入口（供 Agent `web_search` 工具与管理面测试共用）。
   *
   * 安全契约：永不向调用方抛出未捕获异常导致会话崩溃；任何禁用、配置缺失、
   * SSRF 拦截或上游超时/错误均收敛为 `degradedReason` + 空结果集。
   */
  async search(
    rawQuery: string,
    opts: WebSearchOptions = {},
  ): Promise<WebSearchResponse> {
    const query =
      typeof rawQuery === "string"
        ? rawQuery.trim().slice(0, WEB_SEARCH_MAX_QUERY_CHARS)
        : "";

    const loaded = await this.loadConfigForSearch();
    if (loaded.ok === false) {
      return {
        query,
        provider: WEB_SEARCH_DEFAULT_PROVIDER,
        results: [],
        truncated: false,
        degradedReason: loaded.reason,
      };
    }

    const stored = loaded.config;
    const provider = stored.provider;

    if (!query) {
      return {
        query: "",
        provider,
        results: [],
        truncated: false,
        degradedReason: "invalid_query: query must be a non-empty string.",
      };
    }

    if (!stored.enabled && opts.bypassEnabledCheck !== true) {
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason:
          "web_search_disabled: Enterprise web search is currently disabled by administrator.",
      };
    }

    const adapter = WEB_SEARCH_ADAPTERS[provider];
    const targetEndpoint =
      stored.endpointUrl || adapter.defaultEndpointUrl || "";

    if (!targetEndpoint) {
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason: `web_search_misconfigured: Provider '${provider}' requires an endpointUrl.`,
      };
    }

    const decrypted = this.tryDecryptApiKey(stored.apiKey);
    if (decrypted.ok === false) {
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason: `web_search_misconfigured: ${decrypted.reason}`,
      };
    }
    const apiKey = decrypted.plain;

    if (
      adapter.requiresApiKeyForDefaultEndpoint &&
      !stored.endpointUrl &&
      !apiKey
    ) {
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason: `web_search_misconfigured: Provider '${provider}' requires an API key.`,
      };
    }

    const maxCeiling = clampInt(
      stored.maxResults,
      WEB_SEARCH_DEFAULT_MAX_RESULTS,
      1,
      WEB_SEARCH_MAX_RESULTS_CAP,
    );
    const effectiveMaxResults =
      opts.maxResults !== undefined
        ? clampInt(opts.maxResults, maxCeiling, 1, maxCeiling)
        : maxCeiling;

    const requestDomains = normalizeDomainList(
      opts.domains,
      WEB_SEARCH_MAX_REQUEST_DOMAINS,
    );

    const domainHints = resolveEffectiveDomainHints({
      allowedDomains: stored.allowedDomains,
      blockedDomains: stored.blockedDomains,
      requestDomains,
    });

    if (domainHints.impossibleReason) {
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason: domainHints.impossibleReason,
      };
    }

    // 有域名过滤时适当向上游多取一些候选，提升本地白/黑名单过滤后的召回率
    const hasLocalDomainFilter =
      stored.allowedDomains.length > 0 ||
      stored.blockedDomains.length > 0 ||
      requestDomains.length > 0;
    const fetchCount = hasLocalDomainFilter
      ? Math.min(20, effectiveMaxResults * 2)
      : Math.min(WEB_SEARCH_MAX_RESULTS_CAP + 2, effectiveMaxResults + 1);

    try {
      const outcome = await adapter.search({
        query,
        endpointUrl: targetEndpoint,
        apiKey,
        fetchCount,
        timeoutMs: stored.timeoutMs,
        allowPrivateNetwork: this.allowPrivateNetwork(),
        includeDomains: domainHints.includeDomains,
        excludeDomains: domainHints.excludeDomains,
        signal: opts.signal,
        http: this.httpExecutor,
      });

      const extraSecrets = apiKey ? [apiKey] : [];
      const seenUrls = new Set<string>();
      const cleaned: WebSearchResultItem[] = [];

      for (const rawItem of outcome.items) {
        const sanitizedUrl = sanitizeResultUrl(rawItem.url);
        if (!sanitizedUrl) continue;

        if (
          !isDomainAllowed(sanitizedUrl.domain, {
            allowedDomains: stored.allowedDomains,
            blockedDomains: stored.blockedDomains,
            requestDomains,
          })
        ) {
          continue;
        }

        if (seenUrls.has(sanitizedUrl.url)) continue;
        seenUrls.add(sanitizedUrl.url);

        const publishedAt = sanitizePublishedAt(rawItem.publishedAt);
        cleaned.push({
          title: sanitizeTitle(rawItem.title, sanitizedUrl.url, extraSecrets),
          url: sanitizedUrl.url,
          snippet: sanitizeSnippet(rawItem.snippet, extraSecrets),
          domain: sanitizedUrl.domain,
          ...(publishedAt ? { publishedAt } : {}),
        });
      }

      const truncated =
        cleaned.length > effectiveMaxResults ||
        (outcome.hasMoreHint === true && cleaned.length >= effectiveMaxResults);

      return {
        query,
        provider,
        results: cleaned.slice(0, effectiveMaxResults),
        truncated,
      };
    } catch (err: unknown) {
      const degradedReason = this.classifyAndLogError(
        err,
        provider,
        stored.timeoutMs,
        apiKey,
      );
      return {
        query,
        provider,
        results: [],
        truncated: false,
        degradedReason,
      };
    }
  }

  /**
   * 管理面一键试跑检索：记录耗时，允许在 `enabled=false` 时验证配置连通性。
   */
  async testSearch(dto: TestWebSearchDto): Promise<WebSearchTestResponse> {
    const startedAt = Date.now();
    const current = await this.loadStoredConfigSafe();
    const res = await this.search(dto.query, {
      maxResults: dto.maxResults,
      domains: dto.domains,
      bypassEnabledCheck: true,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    return {
      ok: !res.degradedReason,
      latencyMs,
      enabled: current.enabled,
      ...res,
    };
  }

  // ── 内部辅助 ──────────────────────────────────────────────────────────────

  private normalizeStoredConfig(raw: unknown): WebSearchStoredConfig {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {
        ...DEFAULT_WEB_SEARCH_CONFIG,
        allowedDomains: [],
        blockedDomains: [],
      };
    }
    const rec = raw as Record<string, unknown>;
    return {
      enabled: rec.enabled === true,
      provider: isProvider(rec.provider)
        ? rec.provider
        : WEB_SEARCH_DEFAULT_PROVIDER,
      endpointUrl:
        typeof rec.endpointUrl === "string" ? rec.endpointUrl.trim() : "",
      apiKey: typeof rec.apiKey === "string" ? rec.apiKey.trim() : "",
      maxResults: clampInt(
        rec.maxResults,
        WEB_SEARCH_DEFAULT_MAX_RESULTS,
        1,
        WEB_SEARCH_MAX_RESULTS_CAP,
      ),
      timeoutMs: clampInt(
        rec.timeoutMs,
        WEB_SEARCH_DEFAULT_TIMEOUT_MS,
        WEB_SEARCH_MIN_TIMEOUT_MS,
        WEB_SEARCH_MAX_TIMEOUT_MS,
      ),
      allowedDomains: normalizeDomainList(rec.allowedDomains),
      blockedDomains: normalizeDomainList(rec.blockedDomains),
    };
  }

  private async loadStoredConfigSafe(): Promise<WebSearchStoredConfig> {
    const res = await this.loadConfigForSearch();
    if (res.ok === false) {
      return {
        ...DEFAULT_WEB_SEARCH_CONFIG,
        allowedDomains: [],
        blockedDomains: [],
      };
    }
    return res.config;
  }

  private async loadConfigForSearch(): Promise<
    { ok: true; config: WebSearchStoredConfig } | { ok: false; reason: string }
  > {
    if (!this.systemConfig) {
      return {
        ok: true,
        config: {
          ...DEFAULT_WEB_SEARCH_CONFIG,
          allowedDomains: [],
          blockedDomains: [],
        },
      };
    }
    try {
      const row = await this.systemConfig.findOne(WEB_SEARCH_CONFIG_KEY);
      if (!row?.value) {
        return {
          ok: true,
          config: {
            ...DEFAULT_WEB_SEARCH_CONFIG,
            allowedDomains: [],
            blockedDomains: [],
          },
        };
      }
      const parsed: unknown = JSON.parse(row.value);
      return { ok: true, config: this.normalizeStoredConfig(parsed) };
    } catch (err: unknown) {
      if (isConfigNotFoundError(err)) {
        return {
          ok: true,
          config: {
            ...DEFAULT_WEB_SEARCH_CONFIG,
            allowedDomains: [],
            blockedDomains: [],
          },
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to load ${WEB_SEARCH_CONFIG_KEY}: ${msg}`);
      return {
        ok: false,
        reason:
          "config_unavailable: Failed to read enterprise web search configuration.",
      };
    }
  }

  private encryptApiKey(plain: string): string {
    if (!plain) return "";
    if (isEncryptedSecret(plain)) return plain;
    if (this.secretsCrypto?.encryptionEnabled) {
      return this.secretsCrypto.encryptValue(plain);
    }
    return plain;
  }

  private tryDecryptApiKey(
    stored: string,
  ): { ok: true; plain: string } | { ok: false; reason: string } {
    if (!stored) return { ok: true, plain: "" };
    if (!isEncryptedSecret(stored)) {
      return { ok: true, plain: stored };
    }
    if (!this.secretsCrypto?.encryptionEnabled) {
      return {
        ok: false,
        reason:
          "Stored API key is encrypted but SEC_SECRETS_KEY is not configured.",
      };
    }
    try {
      return { ok: true, plain: this.secretsCrypto.decryptValue(stored) };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to decrypt web search apiKey: ${msg}`);
      return {
        ok: false,
        reason: "Stored API key failed decryption (check SEC_SECRETS_KEY).",
      };
    }
  }

  private toConfigView(
    stored: WebSearchStoredConfig,
  ): WebSearchConfigResponseDto {
    const hasApiKey = stored.apiKey.trim().length > 0;
    let maskedKey = "";
    if (hasApiKey) {
      const dec = this.tryDecryptApiKey(stored.apiKey);
      maskedKey = dec.ok === true ? maskApiKey(dec.plain) : "******";
    }
    return {
      enabled: stored.enabled,
      provider: stored.provider,
      endpointUrl: stored.endpointUrl,
      apiKey: maskedKey,
      hasApiKey,
      maxResults: stored.maxResults,
      timeoutMs: stored.timeoutMs,
      allowedDomains: [...stored.allowedDomains],
      blockedDomains: [...stored.blockedDomains],
    };
  }

  private classifyAndLogError(
    err: unknown,
    provider: WebSearchProvider,
    timeoutMs: number,
    apiKey: string,
  ): string {
    const extraSecrets = apiKey ? [apiKey] : [];
    const appErrorCode = extractErrorCode(err);

    if (appErrorCode && appErrorCode.startsWith("SSRF_")) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactSensitiveText(stripHtml(rawMsg), extraSecrets);
      this.logger.warn(
        `Web search outbound blocked (provider=${provider}, code=${appErrorCode}): ${safeMsg}`,
      );
      return `outbound_blocked: Search endpoint rejected by SSRF outbound policy (${appErrorCode}).`;
    }

    const rec =
      err && typeof err === "object"
        ? (err as {
            code?: unknown;
            name?: unknown;
            message?: unknown;
            response?: { status?: unknown };
          })
        : null;

    const code = typeof rec?.code === "string" ? rec.code : "";
    const name = typeof rec?.name === "string" ? rec.name : "";
    const statusRaw = Number(rec?.response?.status);
    const status =
      Number.isFinite(statusRaw) && statusRaw >= 100 && statusRaw <= 599
        ? Math.floor(statusRaw)
        : null;
    const rawMessage =
      err instanceof Error
        ? err.message
        : typeof rec?.message === "string"
          ? rec.message
          : String(err);
    const safeMessage = redactSensitiveText(
      stripHtml(rawMessage),
      extraSecrets,
    ).slice(0, 200);

    if (
      code === "ERR_CANCELED" ||
      name === "AbortError" ||
      name === "CanceledError"
    ) {
      this.logger.warn(`Web search cancelled (provider=${provider})`);
      return "search_aborted: Search request was cancelled.";
    }

    if (
      code === "ECONNABORTED" ||
      code === "ETIMEDOUT" ||
      /timeout/i.test(safeMessage)
    ) {
      this.logger.warn(
        `Web search timed out (provider=${provider}, timeoutMs=${timeoutMs}): ${safeMessage}`,
      );
      return `upstream_timeout: Search provider timed out after ${timeoutMs}ms.`;
    }

    if (status !== null) {
      this.logger.warn(
        `Web search upstream HTTP error (provider=${provider}, status=${status}): ${safeMessage}`,
      );
      if (status >= 300 && status < 400) {
        return `outbound_redirect_blocked: Search endpoint attempted an HTTP ${status} redirect, which is blocked by outbound security policy.`;
      }
      if (status === 401 || status === 403) {
        return `upstream_auth_error: Search provider rejected credentials (HTTP ${status}).`;
      }
      if (status === 429) {
        return "upstream_rate_limited: Search provider rate limit exceeded (HTTP 429).";
      }
      return `upstream_http_error: Search provider returned HTTP ${status}.`;
    }

    this.logger.warn(
      `Web search upstream error (provider=${provider}): ${safeMessage}`,
    );
    return `upstream_error: ${safeMessage || "Search provider request failed."}`;
  }
}
