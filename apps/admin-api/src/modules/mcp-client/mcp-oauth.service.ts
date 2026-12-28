// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1430 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import axios, { AxiosError } from "axios";
import { Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import {
  type Lock,
  RedisLockService,
} from "../../common/services/redis-lock.service";
import { isLoopbackHostname } from "../../common/utils/address-category.util";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { classifyAddressRisk } from "../../common/utils/safe-http.util";
import { getEnvVar } from "../../config/env";
import { AuditService } from "../audit/audit.service";
import { SystemConfigService } from "../config/config.service";
import { McpClientServer } from "./entities/mcp-client-server.entity";
import {
  MCP_OAUTH_CONFIG_KEY_SUFFIX,
  MCP_OAUTH_HTTP_TIMEOUT_MS,
  MCP_OAUTH_MAX_EXPIRES_IN_SECONDS,
  MCP_OAUTH_REFRESH_LEASE_TTL_MS,
  MCP_OAUTH_REFRESH_SAFETY_MARGIN_MS,
  MCP_OAUTH_REFRESH_WAIT_TIMEOUT_MS,
  MCP_OAUTH_STATE_MAX_ENTRIES,
  MCP_OAUTH_STATE_TTL_MS,
  MCP_TOKEN_CONFIG_KEY_PREFIX,
} from "./mcp-client.constants";
import { validateMcpServerUrl } from "./mcp-client.ssrf.util";
import type { McpClientActor } from "./dto/mcp-client.dto";
import type {
  McpOAuthCallbackQueryDto,
  McpOAuthExchangeDto,
  McpOAuthExchangeResultDto,
  McpOAuthRefreshResultDto,
  McpOAuthRevokeResultDto,
  McpOAuthStartDto,
  McpOAuthStartResponseDto,
  McpOAuthStatusDto,
} from "./dto/mcp-oauth.dto";

/**
 * 入站 MCP 服务器交互式 OAuth 2.1 + PKCE (S256) 授权与并发刷新租约服务。
 *
 * ## 核心安全不变量
 * - **PKCE S256 强制**：每次 `/oauth/start` 生成 256-bit 随机 `codeVerifier` 与 S256
 *   `codeChallenge` 及 256-bit 不透明 `state`；`state` 严格单次消费（Redis `SET NX`
 *   原子占位 + 删除；Redis 不可用时降级为有界 TTL Map 并同步删除）。
 * - **SSRF + HTTPS 策略**：所有 OAuth 端点出站校验复用 `validateMcpServerUrl`（云元数据
 *   恒拒、禁重定向上限 `maxRedirects: 0`、DNS 首跳全量校验）；公网端点强制 HTTPS，
 *   仅在服务器开启 `allowPrivateNetwork` 且目标全部落在私网/回环时允许内网 HTTP。
 * - **服务器指纹绑定（serverFingerprint）**：对 `{ id, url, authorizationEndpoint,
 *   tokenEndpoint, clientId }` 计算确定性 SHA-256 指纹；授权回调、刷新与运行时取令牌前
 *   均做恒定时间比对，配置被篡改时拒绝发送授权码或 `refresh_token` 并置 `authRequired=true`。
 * - **静态加密存储**：access/refresh token 经 `SecretsCryptoService.encryptForStorage`
 *   加密后落 `system_configs`（`mcp.client.<id>.oauth`，`isSecret: true`），响应/错误/审计
 *   均通过 `RuntimeSecretScrubber` 隔离，绝不泄露明文。
 * - **并发刷新互斥租约**：进程内 `inflightRefresh` 单飞合并 + 跨实例 `RedisLockService`
 *   分布式租约 + 版本号双检，防止多个数字员工并发调用同时打废轮换式 `refresh_token`。
 */

/** 允许走明文 HTTP 的内网地址类别（前提：服务器已显式开启 `allowPrivateNetwork`）。 */
const INTRANET_HTTP_CATEGORIES = new Set(["private-lan", "loopback"]);

/** 分布式刷新租约等待的退避轮询参数（ms）。 */
const REFRESH_POLL_INITIAL_DELAY_MS = 100;
const REFRESH_POLL_MAX_DELAY_MS = 500;
const REFRESH_POLL_BACKOFF_FACTOR = 1.5;

/** Redis 键前缀（state 载荷、state 一次性消费标记、刷新互斥锁）。 */
const REDIS_STATE_PREFIX = "mcp:oauth:state:";
const REDIS_STATE_USED_PREFIX = "mcp:oauth:state-used:";
const REDIS_REFRESH_LOCK_PREFIX = "mcp:oauth:refresh:";

/** `system_configs` 中存储单台 MCP 服务器 OAuth 令牌包的键名。 */
export function mcpOAuthConfigKey(serverId: string): string {
  return `${MCP_TOKEN_CONFIG_KEY_PREFIX}${serverId}${MCP_OAUTH_CONFIG_KEY_SUFFIX}`;
}

/** 恒定时间字符串比对（先做 SHA-256 归一化为 32 字节，避免因长度差异提前返回）。 */
export function constantTimeEquals(left: string, right: string): boolean {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

/** 归一化 URL 用于指纹计算（scheme+host 小写、默认端口归约、保留路径）。 */
function normalizeUrlForFingerprint(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return trimmed;
  }
}

/**
 * 计算 MCP 服务器 OAuth 绑定指纹（SHA-256 hex）。
 * URL、授权端点、令牌端点或 clientId 任一变更都会产生不同指纹，阻止将旧令牌发往变更后的目标。
 */
export function computeMcpServerFingerprint(
  row: Pick<McpClientServer, "id" | "url" | "oauthConfigJson">,
): string {
  const cfg = row.oauthConfigJson ?? {};
  const canonical = JSON.stringify({
    id: row.id,
    url: normalizeUrlForFingerprint(row.url),
    authorizationEndpoint: cfg.authorizationEndpoint
      ? normalizeUrlForFingerprint(cfg.authorizationEndpoint)
      : "",
    tokenEndpoint: cfg.tokenEndpoint
      ? normalizeUrlForFingerprint(cfg.tokenEndpoint)
      : "",
    clientId: (cfg.clientId ?? "").trim(),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** 生成符合 OAuth 2.1 / RFC 7636 的 PKCE S256 对（256-bit 熵）。 */
export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
} {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

/**
 * OAuth 2.1 端点 SSRF + HTTPS 策略校验：
 * 1. 先复用 `validateMcpServerUrl` 执行 SSRF、云元数据恒拒与 DNS 全量检查；
 * 2. 公网目标强制 `https:`；仅在 `allowPrivateNetwork=true` 且所有目标地址均为
 *    `private-lan` / `loopback` 时允许 `http:`（内网/本地调试策略）。
 */
export async function validateOAuthEndpointPolicy(
  rawUrl: string,
  allowPrivateNetwork: boolean,
  fieldName: string,
): Promise<URL> {
  const parsed = await validateMcpServerUrl(rawUrl, allowPrivateNetwork);
  if (parsed.protocol === "https:") {
    return parsed;
  }

  if (!allowPrivateNetwork) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `OAuth ${fieldName} 必须使用 HTTPS 协议（仅在开启私网策略时允许内网 HTTP）`,
    });
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    const risk = classifyAddressRisk(host);
    if (!risk || !INTRANET_HTTP_CATEGORIES.has(risk)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `OAuth ${fieldName} 指向公网地址时必须使用 HTTPS`,
      });
    }
    return parsed;
  }

  if (isLoopbackHostname(host)) {
    return parsed;
  }

  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch (err) {
    throw new AppError(ErrorCode.MCP_CLIENT_HOST_UNRESOLVABLE, {
      host,
      message: err instanceof Error ? err.message : String(err),
    });
  }
  if (addrs.length === 0) {
    throw new AppError(ErrorCode.MCP_CLIENT_HOST_UNRESOLVABLE, { host });
  }
  for (const addr of addrs) {
    const risk = classifyAddressRisk(addr.address);
    if (!risk || !INTRANET_HTTP_CATEGORIES.has(risk)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `OAuth ${fieldName} 解析到公网地址时必须使用 HTTPS`,
      });
    }
  }
  return parsed;
}

/** 校验 OAuth 回调地址（仅校验形态与协议，不作为服务端出站抓取目标）。 */
function validateRedirectUri(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "OAuth redirectUri 必须为 1~500 字符的合法 URL",
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "OAuth redirectUri 不是合法绝对 URL",
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "OAuth redirectUri 仅支持 http/https 协议",
    });
  }
  if (parsed.username || parsed.password) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "OAuth redirectUri 不允许内嵌用户名或密码",
    });
  }
  return trimmed;
}

/** 清洗并去重 scope 列表。 */
function normalizeScopes(raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 拆分 OAuth 响应中以空格分隔的 `scope` 字符串。 */
function parseScopeString(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  const parts = raw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? normalizeScopes(parts) : null;
}

/** 服务端存储的 pending PKCE state 结构。 */
interface StoredPendingState {
  serverId: string;
  userId: number;
  username?: string | null;
  serverFingerprint: string;
  redirectUri: string;
  scopes: string[];
  expiresAt: number;
  /** 经 SecretsCryptoService 加密后的 `{ codeVerifier }` 信封（或降级形态）。 */
  secrets: Record<string, unknown>;
}

/** 解密还原后的 pending PKCE state。 */
interface ResolvedPendingState {
  serverId: string;
  codeVerifier: string;
  userId: number;
  username?: string | null;
  serverFingerprint: string;
  redirectUri: string;
  scopes: string[];
  expiresAt: number;
}

/** 持久化在 `system_configs`（`mcp.client.<id>.oauth`）中的加密令牌与非密元数据。 */
export interface StoredMcpOAuthRecord {
  version: number;
  tokenType: string;
  secrets: Record<string, unknown>;
  tokenExpiresAt: string | null;
  scopes: string[];
  serverFingerprint: string;
  authorizedAt: string;
  authorizedByUserId: number | null;
  lastRefreshedAt: string | null;
}

/** 远端令牌端点解析后的归一化结果。 */
interface ParsedTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  tokenExpiresAt: string | null;
  scopes: string[] | null;
}

/** 内部刷新结果（携带解密后的 accessToken 供运行时调用面复用，绝不直接暴露给 HTTP）。 */
interface InternalRefreshResult {
  dto: McpOAuthRefreshResultDto;
  accessToken: string;
  tokenType: string;
}

/** 提取且必须齐备的 OAuth 2.1 基础配置。 */
interface RequiredOAuthConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  revocationEndpoint?: string;
  redirectUri?: string;
  scopes: string[];
}

@Injectable()
export class McpOAuthService {
  private readonly logger = new Logger(McpOAuthService.name);

  /** Redis 不可用或未注入时的有界内存 TTL state 存储（key = sha256(state)）。 */
  private readonly localStates = new Map<string, StoredPendingState>();

  /** 进程内并发刷新单飞表（serverId → 正在进行的刷新 Promise）。 */
  private readonly inflightRefresh = new Map<
    string,
    Promise<InternalRefreshResult>
  >();

  constructor(
    @InjectRepository(McpClientServer)
    private readonly repo: Repository<McpClientServer>,
    private readonly secretsCrypto: SecretsCryptoService,
    private readonly configService: SystemConfigService,
    @Optional()
    private readonly auditService: AuditService | null = null,
    @Optional()
    private readonly redisLock: RedisLockService | null = null,
    @Optional()
    private readonly appConfig: ConfigService | null = null,
  ) {}

  // ───────────────────────── 交互式授权起点 ─────────────────────────

  /**
   * 发起 OAuth 2.1 + PKCE (S256) 授权流程：
   * 校验配置齐备性与端点 SSRF/HTTPS 策略，生成单次 state + PKCE 对并落存 10 分钟 TTL。
   */
  async startAuthorization(
    serverId: string,
    dto: McpOAuthStartDto,
    actor: McpClientActor,
    requestOrigin?: string,
  ): Promise<McpOAuthStartResponseDto> {
    const row = await this.getServerOrThrow(serverId);
    const oauthCfg = this.assertOAuthConfigured(row);

    await validateOAuthEndpointPolicy(
      oauthCfg.authorizationEndpoint,
      row.allowPrivateNetwork,
      "authorizationEndpoint",
    );
    await validateOAuthEndpointPolicy(
      oauthCfg.tokenEndpoint,
      row.allowPrivateNetwork,
      "tokenEndpoint",
    );

    const redirectUri = this.resolveRedirectUri(
      dto.redirectUri,
      oauthCfg.redirectUri,
      requestOrigin,
    );
    const effectiveScopes =
      dto.scopes !== undefined ? normalizeScopes(dto.scopes) : oauthCfg.scopes;

    const { codeVerifier, codeChallenge, codeChallengeMethod } =
      generatePkcePair();
    const state = randomBytes(32).toString("base64url");
    const expiresAtMs = Date.now() + MCP_OAUTH_STATE_TTL_MS;
    const serverFingerprint = computeMcpServerFingerprint(row);

    const encryptedSecrets = this.secretsCrypto.encryptForStorage({
      codeVerifier,
    }) ?? {
      codeVerifier,
    };

    const pendingRecord: StoredPendingState = {
      serverId: row.id,
      userId: actor.userId,
      username: actor.username ?? null,
      serverFingerprint,
      redirectUri,
      scopes: effectiveScopes,
      expiresAt: expiresAtMs,
      secrets: encryptedSecrets,
    };

    await this.savePendingState(state, pendingRecord);

    const authUrl = new URL(oauthCfg.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", oauthCfg.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", codeChallengeMethod);
    authUrl.searchParams.set("state", state);
    if (effectiveScopes.length > 0) {
      authUrl.searchParams.set("scope", effectiveScopes.join(" "));
    }
    if (dto.resource?.trim()) {
      authUrl.searchParams.set("resource", dto.resource.trim());
    }

    await this.writeAudit("mcp_server.oauth_started", row, actor, {
      redirectUri,
      scopes: effectiveScopes,
      fingerprintPrefix: serverFingerprint.slice(0, 12),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });

    return {
      authorizationUrl: authUrl.toString(),
      state,
      expiresAt: new Date(expiresAtMs).toISOString(),
      redirectUri,
    };
  }

  // ───────────────────────── 授权码兑换与回调 ─────────────────────────

  /**
   * 管理员显式提交 `code + state` 完成令牌兑换（`POST /mcp-clients/:id/oauth/exchange`）。
   */
  async exchangeAuthorizationCode(
    serverId: string,
    dto: McpOAuthExchangeDto,
    actor: McpClientActor,
  ): Promise<McpOAuthExchangeResultDto> {
    const pending = await this.consumePendingState(dto.state);
    if (pending.serverId !== serverId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "OAuth state 与目标 MCP 服务器不匹配",
      });
    }
    if (dto.redirectUri !== undefined) {
      const normalized = validateRedirectUri(dto.redirectUri);
      if (normalized !== pending.redirectUri) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "OAuth redirectUri 与授权发起时不一致",
        });
      }
    }
    return this.completeCodeExchange(pending, dto.code, actor);
  }

  /**
   * 外部授权服务器浏览器回跳入口（`GET /mcp-clients/oauth/callback`）。
   * 通过单次高熵 state 反查 serverId 与发起管理员，原子消费后完成 PKCE 兑换。
   */
  async handleCallback(
    query: McpOAuthCallbackQueryDto,
    ip?: string | null,
  ): Promise<McpOAuthExchangeResultDto> {
    const scrubber = new RuntimeSecretScrubber();
    if (query.error) {
      let boundServerId: string | undefined;
      if (query.state) {
        try {
          const consumed = await this.consumePendingState(query.state);
          boundServerId = consumed.serverId;
          const row = await this.repo.findOneBy({ id: consumed.serverId });
          if (row) {
            await this.writeAudit(
              "mcp_server.oauth_exchange_failed",
              row,
              {
                userId: consumed.userId,
                username: consumed.username ?? "oauth-callback",
                ip: ip ?? null,
              },
              {
                reason: scrubber.scrub(
                  `${query.error}${query.error_description ? `: ${query.error_description}` : ""}`,
                ),
                via: "callback",
              },
            );
          }
        } catch {
          // state 可能已过期或非法；忽略二次异常，按远端拒绝主因返回。
        }
      }
      const safeError = scrubber.scrub(query.error).slice(0, 120);
      const safeDesc = query.error_description
        ? ` (${scrubber.scrub(query.error_description).slice(0, 200)})`
        : "";
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `OAuth 授权服务器拒绝了请求：${safeError}${safeDesc}`,
        ...(boundServerId ? { serverId: boundServerId } : {}),
      });
    }

    if (!query.code?.trim() || !query.state?.trim()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "OAuth 回调缺少必填参数 code 或 state",
      });
    }

    const pending = await this.consumePendingState(query.state);
    return this.completeCodeExchange(pending, query.code, {
      userId: pending.userId,
      username: pending.username ?? "oauth-callback",
      ip: ip ?? null,
    });
  }

  /** 共用授权码兑换实现：核验指纹 → 复跑 SSRF/HTTPS → 兑换 → 加密落库 → 清 authRequired → 写审计。 */
  private async completeCodeExchange(
    pending: ResolvedPendingState,
    code: string,
    actor: McpClientActor,
  ): Promise<McpOAuthExchangeResultDto> {
    const row = await this.getServerOrThrow(pending.serverId);
    const oauthCfg = this.assertOAuthConfigured(row);
    const scrubber = new RuntimeSecretScrubber();
    scrubber.remember(code);
    scrubber.remember(pending.codeVerifier);

    const currentFingerprint = computeMcpServerFingerprint(row);
    if (!constantTimeEquals(pending.serverFingerprint, currentFingerprint)) {
      await this.writeAudit(
        "mcp_server.oauth_fingerprint_mismatch",
        row,
        actor,
        {
          phase: "exchange",
          expectedPrefix: pending.serverFingerprint.slice(0, 12),
          currentPrefix: currentFingerprint.slice(0, 12),
        },
      );
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "MCP 服务器配置在授权流程期间发生变更，请重新发起 OAuth 授权",
      });
    }

    await validateOAuthEndpointPolicy(
      oauthCfg.tokenEndpoint,
      row.allowPrivateNetwork,
      "tokenEndpoint",
    );

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: code.trim(),
      redirect_uri: pending.redirectUri,
      client_id: oauthCfg.clientId,
      code_verifier: pending.codeVerifier,
    });

    const exchanged = await this.requestTokenEndpoint(
      oauthCfg.tokenEndpoint,
      form,
      scrubber,
      "exchange",
    );
    scrubber.remember(exchanged.accessToken);
    if (exchanged.refreshToken) {
      scrubber.remember(exchanged.refreshToken);
    }

    const existing = await this.readStoredRecord(row.id);
    const now = new Date();
    const effectiveScopes =
      exchanged.scopes ??
      (pending.scopes.length > 0 ? pending.scopes : oauthCfg.scopes);

    const secretPayload: Record<string, string> = {
      accessToken: exchanged.accessToken,
    };
    if (exchanged.refreshToken) {
      secretPayload.refreshToken = exchanged.refreshToken;
    }

    const encryptedSecrets =
      this.secretsCrypto.encryptForStorage(secretPayload) ?? secretPayload;

    const record: StoredMcpOAuthRecord = {
      version: (existing?.version ?? 0) + 1,
      tokenType: exchanged.tokenType,
      secrets: encryptedSecrets,
      tokenExpiresAt: exchanged.tokenExpiresAt,
      scopes: effectiveScopes,
      serverFingerprint: currentFingerprint,
      authorizedAt: now.toISOString(),
      authorizedByUserId: actor.userId,
      lastRefreshedAt: null,
    };

    await this.saveStoredRecord(row.id, record);
    await this.repo.update(
      { id: row.id },
      { authRequired: false, lastError: null },
    );

    await this.writeAudit("mcp_server.oauth_authorized", row, actor, {
      version: record.version,
      scopes: record.scopes,
      hasRefreshToken: Boolean(exchanged.refreshToken),
      tokenExpiresAt: record.tokenExpiresAt,
      fingerprintPrefix: currentFingerprint.slice(0, 12),
    });

    return {
      ok: true,
      serverId: row.id,
      serverName: row.name,
      authorized: true,
      authRequired: false,
      tokenExpiresAt: record.tokenExpiresAt,
      scopes: record.scopes,
      hasRefreshToken: Boolean(exchanged.refreshToken),
      fingerprintValid: true,
    };
  }

  // ───────────────────────── 并发互斥刷新租约 ─────────────────────────

  /**
   * 管理员显式触发或运行时自动触发 OAuth 令牌刷新。
   * 同进程走 `inflightRefresh` 单飞合并，跨实例走 `RedisLockService` 分布式租约，
   * 确保轮换式 `refresh_token` 绝不因并发请求被竞态打废。
   */
  async refreshTokens(
    serverId: string,
    actor?: McpClientActor,
    opts?: { force?: boolean },
  ): Promise<McpOAuthRefreshResultDto> {
    const result = await this.refreshTokensInternal(serverId, actor, opts);
    return result.dto;
  }

  /**
   * 内部刷新入口（同时返回解密后的 `accessToken` 给 `McpClientService.loadCredentials` 消费）。
   */
  private async refreshTokensInternal(
    serverId: string,
    actor?: McpClientActor,
    opts?: { force?: boolean },
  ): Promise<InternalRefreshResult> {
    const inflight = this.inflightRefresh.get(serverId);
    if (inflight) {
      const shared = await inflight;
      return {
        ...shared,
        dto: { ...shared.dto, coalesced: true },
      };
    }

    const force = opts?.force ?? true;
    const promise = this.executeRefreshWithLease(
      serverId,
      actor,
      force,
    ).finally(() => {
      this.inflightRefresh.delete(serverId);
    });
    this.inflightRefresh.set(serverId, promise);
    return promise;
  }

  private async executeRefreshWithLease(
    serverId: string,
    actor: McpClientActor | undefined,
    force: boolean,
  ): Promise<InternalRefreshResult> {
    const initialRow = await this.getServerOrThrow(serverId);
    this.assertOAuthConfigured(initialRow);

    const initialRecord = await this.readStoredRecord(serverId);
    if (!initialRecord) {
      await this.markAuthRequiredQuietly(serverId);
      throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
    }
    const observedVersion = initialRecord.version;

    let lease: Lock | null = null;
    if (this.redisLock) {
      lease = await this.acquireOrWaitRefreshLease(serverId, observedVersion);
      if (lease === null) {
        // 说明等待期间同辈实例已刷新完毕并递增了版本号，直接返回最新结果。
        const refreshedRecord = await this.readStoredRecord(serverId);
        if (refreshedRecord && refreshedRecord.version > observedVersion) {
          const tokens = this.decryptTokens(refreshedRecord);
          return this.buildRefreshResult(
            serverId,
            refreshedRecord,
            tokens.accessToken,
            {
              coalesced: true,
              rotatedRefreshToken: false,
            },
          );
        }
      }
    }

    try {
      // 双检最新实体与令牌记录（防获取租约瞬间被同辈抢先完成刷新）。
      const row = await this.getServerOrThrow(serverId);
      const oauthCfg = this.assertOAuthConfigured(row);
      const currentRecord = await this.readStoredRecord(serverId);
      if (!currentRecord) {
        await this.markAuthRequiredQuietly(serverId);
        throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
      }

      const currentFingerprint = computeMcpServerFingerprint(row);
      if (
        !constantTimeEquals(currentRecord.serverFingerprint, currentFingerprint)
      ) {
        await this.markAuthRequiredQuietly(serverId);
        await this.writeAudit(
          "mcp_server.oauth_fingerprint_mismatch",
          row,
          actor,
          {
            phase: "refresh",
            expectedPrefix: currentRecord.serverFingerprint.slice(0, 12),
            currentPrefix: currentFingerprint.slice(0, 12),
          },
        );
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail:
            "MCP 服务器配置指纹与授权时不一致，已拒绝发送刷新令牌，请重新授权",
        });
      }

      if (currentRecord.version > observedVersion) {
        const tokens = this.decryptTokens(currentRecord);
        return this.buildRefreshResult(
          serverId,
          currentRecord,
          tokens.accessToken,
          {
            coalesced: true,
            rotatedRefreshToken: false,
          },
        );
      }

      if (
        !force &&
        currentRecord.tokenExpiresAt &&
        new Date(currentRecord.tokenExpiresAt).getTime() >
          Date.now() + MCP_OAUTH_REFRESH_SAFETY_MARGIN_MS
      ) {
        const tokens = this.decryptTokens(currentRecord);
        return this.buildRefreshResult(
          serverId,
          currentRecord,
          tokens.accessToken,
          {
            coalesced: true,
            rotatedRefreshToken: false,
          },
        );
      }

      const currentTokens = this.decryptTokens(currentRecord);
      if (!currentTokens.refreshToken) {
        await this.markAuthRequiredQuietly(serverId);
        throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
      }

      const scrubber = new RuntimeSecretScrubber();
      scrubber.remember(currentTokens.accessToken);
      scrubber.remember(currentTokens.refreshToken);

      await validateOAuthEndpointPolicy(
        oauthCfg.tokenEndpoint,
        row.allowPrivateNetwork,
        "tokenEndpoint",
      );

      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: currentTokens.refreshToken,
        client_id: oauthCfg.clientId,
      });

      let exchanged: ParsedTokenResponse;
      try {
        exchanged = await this.requestTokenEndpoint(
          oauthCfg.tokenEndpoint,
          form,
          scrubber,
          "refresh",
        );
      } catch (err) {
        const errorCode =
          err && typeof err === "object" && "errorCode" in err
            ? String((err as { errorCode?: unknown }).errorCode ?? "")
            : "";
        const terminal = errorCode === ErrorCode.OAUTH_REFRESH_INVALID_GRANT;
        if (terminal) {
          await this.markAuthRequiredQuietly(serverId);
        }
        await this.writeAudit("mcp_server.oauth_refresh_failed", row, actor, {
          terminal,
          reason: scrubber.scrubError(err, { maxLength: 240 }),
        });
        throw err;
      }

      scrubber.remember(exchanged.accessToken);
      if (exchanged.refreshToken) {
        scrubber.remember(exchanged.refreshToken);
      }

      const rotatedRefreshToken = Boolean(exchanged.refreshToken);
      const nextRefreshToken =
        exchanged.refreshToken ?? currentTokens.refreshToken;
      const secretPayload: Record<string, string> = {
        accessToken: exchanged.accessToken,
        refreshToken: nextRefreshToken,
      };
      const encryptedSecrets =
        this.secretsCrypto.encryptForStorage(secretPayload) ?? secretPayload;
      const nowIso = new Date().toISOString();

      const nextRecord: StoredMcpOAuthRecord = {
        version: currentRecord.version + 1,
        tokenType: exchanged.tokenType || currentRecord.tokenType,
        secrets: encryptedSecrets,
        tokenExpiresAt: exchanged.tokenExpiresAt,
        scopes: exchanged.scopes ?? currentRecord.scopes,
        serverFingerprint: currentFingerprint,
        authorizedAt: currentRecord.authorizedAt,
        authorizedByUserId: currentRecord.authorizedByUserId,
        lastRefreshedAt: nowIso,
      };

      await this.saveStoredRecord(serverId, nextRecord);
      await this.repo.update(
        { id: serverId },
        { authRequired: false, lastError: null },
      );

      await this.writeAudit("mcp_server.oauth_refreshed", row, actor, {
        version: nextRecord.version,
        rotatedRefreshToken,
        tokenExpiresAt: nextRecord.tokenExpiresAt,
      });

      return this.buildRefreshResult(
        serverId,
        nextRecord,
        exchanged.accessToken,
        {
          coalesced: false,
          rotatedRefreshToken,
        },
      );
    } finally {
      if (lease) {
        try {
          await lease.release();
        } catch (releaseErr) {
          this.logger.warn(
            `Failed to release MCP OAuth refresh lease for server ${serverId}: ${
              releaseErr instanceof Error
                ? releaseErr.message
                : String(releaseErr)
            }`,
          );
        }
      }
    }
  }

  /**
   * 尝试获取分布式刷新租约；若被同辈实例持有，则有界退避轮询等待版本更新或锁释放。
   * - 返回 `Lock`：本实例获得执行权；
   * - 返回 `null`：同辈已完成刷新（版本号递增）或 Redis 不可用（降级为进程内单飞）。
   */
  private async acquireOrWaitRefreshLease(
    serverId: string,
    observedVersion: number,
  ): Promise<Lock | null> {
    if (!this.redisLock) return null;
    const lockKey = `${REDIS_REFRESH_LOCK_PREFIX}${serverId}`;

    try {
      const first = await this.redisLock.acquireLock(
        lockKey,
        MCP_OAUTH_REFRESH_LEASE_TTL_MS,
        { renew: false },
      );
      if (first) return first;
    } catch (err) {
      this.logger.warn(
        `Redis refresh lease unavailable for MCP server ${serverId}; falling back to in-process mutex: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }

    const deadline = Date.now() + MCP_OAUTH_REFRESH_WAIT_TIMEOUT_MS;
    let delayMs = REFRESH_POLL_INITIAL_DELAY_MS;

    while (Date.now() < deadline) {
      await this.sleep(Math.min(delayMs, Math.max(10, deadline - Date.now())));

      const latest = await this.readStoredRecord(serverId);
      if (latest && latest.version > observedVersion) {
        return null;
      }

      try {
        const retryLock = await this.redisLock.acquireLock(
          lockKey,
          MCP_OAUTH_REFRESH_LEASE_TTL_MS,
          { renew: false },
        );
        if (retryLock) return retryLock;
      } catch {
        return null;
      }

      delayMs = Math.min(
        Math.round(delayMs * REFRESH_POLL_BACKOFF_FACTOR),
        REFRESH_POLL_MAX_DELAY_MS,
      );
    }

    throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
      reason: "MCP OAuth 令牌刷新正在其他实例进行中，等待超时请稍后重试",
    });
  }

  // ───────────────────────── 运行时数据面取令牌 ─────────────────────────

  /**
   * 供 `McpClientService.loadCredentials` 调用：
   * - 未授权 OAuth 时返回 `null`（交由调用方回落静态 token）；
   * - 已授权时校验 `serverFingerprint`；
   * - 若访问令牌距到期不足安全余量且存有 `refresh_token`，经互斥租约自动刷新。
   */
  async resolveAccessToken(
    row: McpClientServer,
    actor?: McpClientActor,
  ): Promise<{ accessToken: string; tokenType: string } | null> {
    const record = await this.readStoredRecord(row.id);
    if (!record) return null;

    const currentFingerprint = computeMcpServerFingerprint(row);
    if (!constantTimeEquals(record.serverFingerprint, currentFingerprint)) {
      await this.markAuthRequiredQuietly(row.id);
      await this.writeAudit(
        "mcp_server.oauth_fingerprint_mismatch",
        row,
        actor,
        {
          phase: "dispatch",
          expectedPrefix: record.serverFingerprint.slice(0, 12),
          currentPrefix: currentFingerprint.slice(0, 12),
        },
      );
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "MCP 服务器配置指纹已变更，已拒绝使用旧 OAuth 令牌，请重新授权",
      });
    }

    const expiresAtMs = record.tokenExpiresAt
      ? new Date(record.tokenExpiresAt).getTime()
      : null;
    const nearExpiry =
      expiresAtMs !== null &&
      Number.isFinite(expiresAtMs) &&
      expiresAtMs <= Date.now() + MCP_OAUTH_REFRESH_SAFETY_MARGIN_MS;

    const hasRefresh = Boolean(record.secrets?.refreshToken);
    if (nearExpiry) {
      if (hasRefresh) {
        const refreshed = await this.refreshTokensInternal(row.id, actor, {
          force: false,
        });
        return {
          accessToken: refreshed.accessToken,
          tokenType: refreshed.tokenType,
        };
      }
      if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
        await this.markAuthRequiredQuietly(row.id);
        throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
      }
    }

    const decrypted = this.decryptTokens(record);
    return {
      accessToken: decrypted.accessToken,
      tokenType: record.tokenType || "Bearer",
    };
  }

  /** 判断服务器是否已持久化 OAuth 令牌（供脱敏视图 `hasToken` 使用，不解密明文）。 */
  async hasStoredOAuthToken(serverId: string): Promise<boolean> {
    const record = await this.readStoredRecord(serverId);
    return Boolean(record?.secrets?.accessToken);
  }

  // ───────────────────────── 撤销与清理 ─────────────────────────

  /**
   * 撤销 OAuth 授权：若配置了 `revocationEndpoint` 则尽力按 RFC 7009 通知远端，
   * 无论远端成功与否均强制清理本地加密令牌、置 `authRequired = true` 并写审计。
   */
  async revokeAuthorization(
    serverId: string,
    actor: McpClientActor,
  ): Promise<McpOAuthRevokeResultDto> {
    const row = await this.getServerOrThrow(serverId);
    const record = await this.readStoredRecord(serverId);
    const revocationEndpoint = row.oauthConfigJson?.revocationEndpoint?.trim();
    const clientId = row.oauthConfigJson?.clientId?.trim();

    let remoteRevoked = false;
    if (revocationEndpoint && record) {
      remoteRevoked = await this.bestEffortRemoteRevoke(
        row,
        revocationEndpoint,
        clientId,
        record,
      );
    }

    await this.removeOAuthSecret(serverId);
    await this.repo.update({ id: serverId }, { authRequired: true });

    await this.writeAudit("mcp_server.oauth_revoked", row, actor, {
      hadTokens: Boolean(record),
      revocationEndpointConfigured: Boolean(revocationEndpoint),
      remoteRevoked,
    });

    return {
      ok: true,
      serverId: row.id,
      revoked: true,
      remoteRevoked,
      authRequired: true,
    };
  }

  /** 删除服务器时联动清理本地 OAuth 密钥配置项。 */
  async removeOAuthSecret(serverId: string): Promise<void> {
    try {
      await this.configService.remove(mcpOAuthConfigKey(serverId));
    } catch {
      // 配置项本就不存在时忽略
    }
  }

  // ───────────────────────── 非密姿态读面 ─────────────────────────

  /** 返回非密 OAuth 姿态（配置完整度、授权状态、到期时间、scope、指纹有效性）。 */
  async getStatus(serverId: string): Promise<McpOAuthStatusDto> {
    const row = await this.getServerOrThrow(serverId);
    const cfg = row.oauthConfigJson ?? null;
    const configured = Boolean(
      cfg?.authorizationEndpoint && cfg?.tokenEndpoint && cfg?.clientId,
    );
    const record = await this.readStoredRecord(serverId);
    const hasAccessToken = Boolean(record?.secrets?.accessToken);
    const hasRefreshToken = Boolean(record?.secrets?.refreshToken);

    const currentFingerprint = computeMcpServerFingerprint(row);
    const fingerprintValid =
      hasAccessToken && record !== null
        ? constantTimeEquals(record.serverFingerprint, currentFingerprint)
        : false;

    const tokenExpiresAt = record?.tokenExpiresAt ?? null;
    const tokenExpired =
      tokenExpiresAt !== null &&
      Number.isFinite(new Date(tokenExpiresAt).getTime()) &&
      new Date(tokenExpiresAt).getTime() <= Date.now();

    const authorized =
      hasAccessToken && fingerprintValid && (!tokenExpired || hasRefreshToken);

    const scopes =
      record && record.scopes.length > 0
        ? record.scopes
        : normalizeScopes(cfg?.scopes);

    return {
      serverId: row.id,
      serverName: row.name,
      configured,
      authorized,
      authRequired: row.authRequired === true,
      tokenExpiresAt,
      tokenExpired,
      scopes,
      fingerprintValid,
      hasRefreshToken,
      lastRefreshedAt: record?.lastRefreshedAt ?? null,
      revocationSupported: Boolean(cfg?.revocationEndpoint),
    };
  }

  // ───────────────────────── 内部实现 ─────────────────────────

  private async getServerOrThrow(serverId: string): Promise<McpClientServer> {
    const row = await this.repo.findOneBy({ id: serverId });
    if (!row) {
      throw new AppError(ErrorCode.MCP_CLIENT_NOT_FOUND, { id: serverId });
    }
    return row;
  }

  private assertOAuthConfigured(row: McpClientServer): RequiredOAuthConfig {
    const cfg = row.oauthConfigJson;
    const missing: string[] = [];
    if (!cfg?.authorizationEndpoint?.trim()) {
      missing.push("authorizationEndpoint");
    }
    if (!cfg?.tokenEndpoint?.trim()) {
      missing.push("tokenEndpoint");
    }
    if (!cfg?.clientId?.trim()) {
      missing.push("clientId");
    }
    if (missing.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `MCP 服务器缺少必填 OAuth 2.1 配置：${missing.join(", ")}`,
      });
    }
    return {
      authorizationEndpoint: cfg!.authorizationEndpoint!.trim(),
      tokenEndpoint: cfg!.tokenEndpoint!.trim(),
      clientId: cfg!.clientId!.trim(),
      revocationEndpoint: cfg!.revocationEndpoint?.trim() || undefined,
      redirectUri: cfg!.redirectUri?.trim() || undefined,
      scopes: normalizeScopes(cfg!.scopes),
    };
  }

  private resolveRedirectUri(
    overrideUri: string | undefined,
    configuredUri: string | undefined,
    requestOrigin?: string,
  ): string {
    if (overrideUri?.trim()) {
      return validateRedirectUri(overrideUri);
    }
    if (configuredUri?.trim()) {
      return validateRedirectUri(configuredUri);
    }
    const baseFromConfig =
      this.appConfig?.get<string>("app.publicUrl") ??
      this.appConfig?.get<string>("PUBLIC_BASE_URL") ??
      getEnvVar("PUBLIC_BASE_URL") ??
      "";
    const base = (baseFromConfig.trim() || requestOrigin?.trim() || "").replace(
      /\/+$/,
      "",
    );
    if (base) {
      return validateRedirectUri(`${base}/api/mcp-clients/oauth/callback`);
    }
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        "无法推导 OAuth redirectUri：请在请求体或 oauthConfigJson.redirectUri 中显式提供",
    });
  }

  private stateHash(state: string): string {
    return createHash("sha256").update(state).digest("hex");
  }

  private async savePendingState(
    state: string,
    record: StoredPendingState,
  ): Promise<void> {
    const hash = this.stateHash(state);
    const serialized = JSON.stringify(record);

    if (this.redisLock) {
      try {
        await this.redisLock.setValue(
          `${REDIS_STATE_PREFIX}${hash}`,
          serialized,
          MCP_OAUTH_STATE_TTL_MS,
        );
        return;
      } catch (err) {
        this.logger.warn(
          `Redis unavailable when storing MCP OAuth state; falling back to bounded TTL Map: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    this.pruneLocalStates();
    if (this.localStates.size >= MCP_OAUTH_STATE_MAX_ENTRIES) {
      const oldestKey = this.localStates.keys().next().value;
      if (oldestKey !== undefined) {
        this.localStates.delete(oldestKey);
      }
    }
    this.localStates.set(hash, record);
  }

  private async consumePendingState(
    state: string,
  ): Promise<ResolvedPendingState> {
    const trimmed = state.trim();
    if (!trimmed || trimmed.length > 512) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "OAuth state 无效或格式不正确",
      });
    }

    const hash = this.stateHash(trimmed);
    let stored: StoredPendingState | null = null;

    if (this.redisLock) {
      let claimed: boolean | null = null;
      try {
        // 原子单次消费门禁：并发重复提交同一 state 时只有首个请求能通过。
        claimed = await this.redisLock.setIfAbsent(
          `${REDIS_STATE_USED_PREFIX}${hash}`,
          MCP_OAUTH_STATE_TTL_MS,
          "1",
        );
        if (claimed) {
          const raw = await this.redisLock.getValue(
            `${REDIS_STATE_PREFIX}${hash}`,
          );
          await this.redisLock.deleteKey(`${REDIS_STATE_PREFIX}${hash}`);
          if (raw) {
            stored = JSON.parse(raw) as StoredPendingState;
          }
        }
      } catch (err) {
        this.logger.warn(
          `Redis unavailable when consuming MCP OAuth state; checking local TTL Map: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      if (claimed === false) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "OAuth state 无效或已被消费，请重新发起授权",
        });
      }
    }

    if (!stored) {
      const local = this.localStates.get(hash);
      this.localStates.delete(hash);
      stored = local ?? null;
    }

    if (!stored || Date.now() > stored.expiresAt) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "OAuth state 无效、已过期或已被消费，请重新发起授权",
      });
    }

    let decrypted: Record<string, unknown> | null | undefined;
    try {
      decrypted = this.secretsCrypto.decryptForDispatch(stored.secrets);
    } catch {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason:
          "OAuth PKCE verifier 解密失败（SEC_SECRETS_KEY 变更或信封损坏）",
      });
    }

    const codeVerifier =
      typeof decrypted?.codeVerifier === "string" ? decrypted.codeVerifier : "";
    if (!codeVerifier) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "OAuth state 缺少 PKCE codeVerifier，请重新发起授权",
      });
    }

    return {
      serverId: stored.serverId,
      codeVerifier,
      userId: stored.userId,
      username: stored.username ?? null,
      serverFingerprint: stored.serverFingerprint,
      redirectUri: stored.redirectUri,
      scopes: Array.isArray(stored.scopes) ? stored.scopes : [],
      expiresAt: stored.expiresAt,
    };
  }

  private pruneLocalStates(): void {
    const now = Date.now();
    for (const [key, entry] of this.localStates.entries()) {
      if (now > entry.expiresAt) {
        this.localStates.delete(key);
      }
    }
  }

  private async requestTokenEndpoint(
    tokenEndpoint: string,
    form: URLSearchParams,
    scrubber: RuntimeSecretScrubber,
    mode: "exchange" | "refresh",
  ): Promise<ParsedTokenResponse> {
    let response;
    try {
      response = await axios.post(tokenEndpoint, form.toString(), {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        timeout: MCP_OAUTH_HTTP_TIMEOUT_MS,
        // 禁止出站跟随重定向，确保 SSRF/HTTPS 校验覆盖唯一出站目标。
        maxRedirects: 0,
        validateStatus: () => true,
      });
    } catch (err) {
      if (
        err instanceof AxiosError &&
        (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT")
      ) {
        throw new AppError(ErrorCode.MCP_CLIENT_TIMEOUT, {
          message: scrubber.scrubError(err, { maxLength: 200 }),
        });
      }
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: `OAuth token endpoint unreachable: ${scrubber.scrubError(err, { maxLength: 200 })}`,
      });
    }

    const body = this.parseJsonObject(response.data);
    if (response.status >= 400 && response.status < 500) {
      const oauthError =
        typeof body.error === "string" ? body.error : `http_${response.status}`;
      const oauthDesc =
        typeof body.error_description === "string"
          ? body.error_description
          : "";
      if (mode === "refresh") {
        throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
      }
      const detail = scrubber
        .scrub(
          `OAuth 令牌兑换被拒绝（HTTP ${response.status}: ${oauthError}${oauthDesc ? ` - ${oauthDesc}` : ""}）`,
        )
        .slice(0, 300);
      throw new AppError(ErrorCode.VALIDATION_FAILED, { detail });
    }

    if (response.status < 200 || response.status >= 300) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: `OAuth token endpoint returned HTTP ${response.status}`,
      });
    }

    const accessToken =
      typeof body.access_token === "string" ? body.access_token.trim() : "";
    if (!accessToken) {
      throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_ERROR, {
        message: "OAuth token endpoint response missing access_token",
      });
    }

    const refreshToken =
      typeof body.refresh_token === "string" && body.refresh_token.trim()
        ? body.refresh_token.trim()
        : null;

    const tokenType =
      typeof body.token_type === "string" && body.token_type.trim()
        ? body.token_type.trim()
        : "Bearer";

    const expiresInRaw = Number(body.expires_in);
    const tokenExpiresAt =
      Number.isFinite(expiresInRaw) && expiresInRaw > 0
        ? new Date(
            Date.now() +
              Math.min(
                Math.floor(expiresInRaw),
                MCP_OAUTH_MAX_EXPIRES_IN_SECONDS,
              ) *
                1000,
          ).toISOString()
        : null;

    return {
      accessToken,
      refreshToken,
      tokenType,
      tokenExpiresAt,
      scopes: parseScopeString(body.scope),
    };
  }

  private async bestEffortRemoteRevoke(
    row: McpClientServer,
    revocationEndpoint: string,
    clientId: string | undefined,
    record: StoredMcpOAuthRecord,
  ): Promise<boolean> {
    const scrubber = new RuntimeSecretScrubber();
    try {
      await validateOAuthEndpointPolicy(
        revocationEndpoint,
        row.allowPrivateNetwork,
        "revocationEndpoint",
      );
      const tokens = this.decryptTokens(record);
      scrubber.remember(tokens.accessToken);
      if (tokens.refreshToken) {
        scrubber.remember(tokens.refreshToken);
      }

      const tokenToRevoke = tokens.refreshToken ?? tokens.accessToken;
      const tokenTypeHint = tokens.refreshToken
        ? "refresh_token"
        : "access_token";

      const form = new URLSearchParams({
        token: tokenToRevoke,
        token_type_hint: tokenTypeHint,
      });
      if (clientId) {
        form.set("client_id", clientId);
      }

      const response = await axios.post(revocationEndpoint, form.toString(), {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        timeout: MCP_OAUTH_HTTP_TIMEOUT_MS,
        maxRedirects: 0,
        validateStatus: () => true,
      });
      return response.status >= 200 && response.status < 300;
    } catch (err) {
      this.logger.warn(
        `Best-effort MCP OAuth remote revocation failed for server ${row.id}: ${scrubber.scrubError(err, { maxLength: 200 })}`,
      );
      return false;
    }
  }

  private parseJsonObject(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // 非 JSON 响应体返回空对象
      }
    }
    return {};
  }

  private async readStoredRecord(
    serverId: string,
  ): Promise<StoredMcpOAuthRecord | null> {
    try {
      const cfg = await this.configService.findOne(mcpOAuthConfigKey(serverId));
      if (!cfg?.value) return null;
      const parsed = JSON.parse(cfg.value) as Partial<StoredMcpOAuthRecord>;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.serverFingerprint !== "string" ||
        !parsed.secrets ||
        typeof parsed.secrets !== "object"
      ) {
        return null;
      }
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        tokenType:
          typeof parsed.tokenType === "string" ? parsed.tokenType : "Bearer",
        secrets: parsed.secrets,
        tokenExpiresAt:
          typeof parsed.tokenExpiresAt === "string"
            ? parsed.tokenExpiresAt
            : null,
        scopes: Array.isArray(parsed.scopes)
          ? parsed.scopes.filter((s): s is string => typeof s === "string")
          : [],
        serverFingerprint: parsed.serverFingerprint,
        authorizedAt:
          typeof parsed.authorizedAt === "string"
            ? parsed.authorizedAt
            : new Date(0).toISOString(),
        authorizedByUserId:
          typeof parsed.authorizedByUserId === "number"
            ? parsed.authorizedByUserId
            : null,
        lastRefreshedAt:
          typeof parsed.lastRefreshedAt === "string"
            ? parsed.lastRefreshedAt
            : null,
      };
    } catch {
      return null;
    }
  }

  private async saveStoredRecord(
    serverId: string,
    record: StoredMcpOAuthRecord,
  ): Promise<void> {
    await this.configService.upsert({
      key: mcpOAuthConfigKey(serverId),
      value: JSON.stringify(record),
      description: "MCP client OAuth 2.1 tokens (SecretsCrypto encrypted)",
      valueType: "json",
      isSecret: true,
    });
  }

  private decryptTokens(record: StoredMcpOAuthRecord): {
    accessToken: string;
    refreshToken: string | null;
  } {
    let decrypted: Record<string, unknown> | null | undefined;
    try {
      decrypted = this.secretsCrypto.decryptForDispatch(record.secrets);
    } catch {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "MCP OAuth 凭据解密失败（SEC_SECRETS_KEY 变更或信封损坏）",
      });
    }
    const accessToken =
      typeof decrypted?.accessToken === "string" ? decrypted.accessToken : "";
    const refreshToken =
      typeof decrypted?.refreshToken === "string" && decrypted.refreshToken
        ? decrypted.refreshToken
        : null;
    if (!accessToken) {
      throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
    }
    return { accessToken, refreshToken };
  }

  private buildRefreshResult(
    serverId: string,
    record: StoredMcpOAuthRecord,
    accessToken: string,
    flags: { coalesced: boolean; rotatedRefreshToken: boolean },
  ): InternalRefreshResult {
    return {
      accessToken,
      tokenType: record.tokenType || "Bearer",
      dto: {
        ok: true,
        serverId,
        refreshed: true,
        coalesced: flags.coalesced,
        authRequired: false,
        tokenExpiresAt: record.tokenExpiresAt,
        scopes: record.scopes,
        hasRefreshToken: Boolean(record.secrets?.refreshToken),
        rotatedRefreshToken: flags.rotatedRefreshToken,
        fingerprintValid: true,
        lastRefreshedAt: record.lastRefreshedAt,
      },
    };
  }

  private async markAuthRequiredQuietly(serverId: string): Promise<void> {
    try {
      await this.repo.update({ id: serverId }, { authRequired: true });
    } catch (err) {
      this.logger.warn(
        `Failed to mark authRequired=true for MCP server ${serverId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async writeAudit(
    action:
      | "mcp_server.oauth_started"
      | "mcp_server.oauth_authorized"
      | "mcp_server.oauth_exchange_failed"
      | "mcp_server.oauth_refreshed"
      | "mcp_server.oauth_refresh_failed"
      | "mcp_server.oauth_revoked"
      | "mcp_server.oauth_fingerprint_mismatch",
    row: McpClientServer,
    actor: McpClientActor | undefined,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      const payload = {
        userId: actor?.userId,
        username: actor?.username ?? "system:mcp-oauth",
        resource: "mcp_client_server",
        resourceId: row.id,
        ip: actor?.ip ?? undefined,
        result:
          action.endsWith("_failed") || action.endsWith("_mismatch")
            ? ("failure" as const)
            : ("success" as const),
        detail: {
          serverName: row.name,
          ...detail,
        },
      };
      // 按字面量分支写审计，确保静态审计清单扫描工具可识别每条动作。
      if (action === "mcp_server.oauth_started") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_started",
        });
      } else if (action === "mcp_server.oauth_authorized") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_authorized",
        });
      } else if (action === "mcp_server.oauth_exchange_failed") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_exchange_failed",
        });
      } else if (action === "mcp_server.oauth_refreshed") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_refreshed",
        });
      } else if (action === "mcp_server.oauth_refresh_failed") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_refresh_failed",
        });
      } else if (action === "mcp_server.oauth_revoked") {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_revoked",
        });
      } else {
        await this.auditService.log({
          ...payload,
          action: "mcp_server.oauth_fingerprint_mismatch",
        });
      }
    } catch (auditErr) {
      this.logger.warn(
        `Failed to write MCP OAuth audit (${action}) for server ${row.id}: ${
          auditErr instanceof Error ? auditErr.message : String(auditErr)
        }`,
      );
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
