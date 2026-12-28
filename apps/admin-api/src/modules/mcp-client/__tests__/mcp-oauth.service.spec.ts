import { createHash, randomBytes } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import { SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import type { McpClientServer } from "../entities/mcp-client-server.entity";
import {
  computeMcpServerFingerprint,
  McpOAuthService,
  mcpOAuthConfigKey,
  type StoredMcpOAuthRecord,
} from "../mcp-oauth.service";

const SRV_1 = "11111111-1111-1111-1111-111111111111";
const SRV_2 = "22222222-2222-2222-2222-222222222222";
const ACTOR = { userId: 7, username: "admin", ip: "127.0.0.1" };
const TEST_KEY_HEX = randomBytes(32).toString("hex");

function makeCrypto(): SecretsCryptoService {
  const cfg = {
    get: (key: string) => (key === "secrets.key" ? TEST_KEY_HEX : undefined),
  } as unknown as ConfigService;
  return new SecretsCryptoService(cfg);
}

function makeServer(over: Partial<McpClientServer> = {}): McpClientServer {
  return {
    id: SRV_1,
    name: "github-mcp",
    url: "https://203.0.113.10/mcp",
    enabled: true,
    allowPrivateNetwork: false,
    status: "error",
    lastError: "HTTP 401",
    lastConnectedAt: null,
    toolCount: 0,
    toolsHash: null,
    toolsCache: [],
    credentialId: null,
    trustReadOnlyAnnotations: false,
    lastProbeAt: null,
    lastProbeLatencyMs: null,
    lastDriftSummary: null,
    authRequired: true,
    oauthConfigJson: {
      authorizationEndpoint: "https://203.0.113.20/oauth/authorize",
      tokenEndpoint: "https://203.0.113.20/oauth/token",
      revocationEndpoint: "https://203.0.113.20/oauth/revoke",
      redirectUri: "https://admin.example.test/api/mcp-clients/oauth/callback",
      clientId: "acf-mcp-client",
      scopes: ["mcp:read", "tools:call"],
    },
    createdBy: 7,
    createdAt: new Date("2026-12-26T00:00:00Z"),
    updatedAt: new Date("2026-12-26T00:00:00Z"),
    ...over,
  } as McpClientServer;
}

function makeHarness(opts?: { server?: McpClientServer; withRedis?: boolean }) {
  let currentServer = opts?.server ?? makeServer();
  const configStore = new Map<
    string,
    { key: string; value: string; isSecret: boolean }
  >();
  const redisStore = new Map<string, string>();
  const redisUsed = new Set<string>();

  const repo = {
    findOneBy: jest.fn(async ({ id }: { id: string }) =>
      id === currentServer.id ? currentServer : null,
    ),
    update: jest.fn(
      async ({ id }: { id: string }, patch: Partial<McpClientServer>) => {
        if (id === currentServer.id) {
          currentServer = { ...currentServer, ...patch } as McpClientServer;
        }
        return { affected: 1 };
      },
    ),
  };

  const configService = {
    findOne: jest.fn(async (key: string) => {
      const hit = configStore.get(key);
      if (!hit) throw new Error("CONFIG_ITEM_NOT_FOUND");
      return hit;
    }),
    upsert: jest.fn(
      async (dto: { key: string; value: string; isSecret?: boolean }) => {
        const entry = {
          key: dto.key,
          value: dto.value,
          isSecret: dto.isSecret === true,
        };
        configStore.set(dto.key, entry);
        return entry;
      },
    ),
    remove: jest.fn(async (key: string) => {
      configStore.delete(key);
      return { deleted: true };
    }),
  };

  const auditService = {
    log: jest.fn(async () => undefined),
  };

  const redisLock = opts?.withRedis
    ? {
        setValue: jest.fn(async (key: string, value: string) => {
          redisStore.set(key, value);
        }),
        getValue: jest.fn(async (key: string) => redisStore.get(key) ?? null),
        deleteKey: jest.fn(async (key: string) => {
          redisStore.delete(key);
        }),
        setIfAbsent: jest.fn(async (key: string) => {
          if (redisUsed.has(key)) return false;
          redisUsed.add(key);
          return true;
        }),
        acquireLock: jest.fn(async (key: string) => ({
          key,
          lockId: "lock-1",
          ttlMs: 20_000,
          released: false,
          release: jest.fn(async () => true),
        })),
      }
    : null;

  const crypto = makeCrypto();
  const service = new McpOAuthService(
    repo as never,
    crypto,
    configService as never,
    auditService as never,
    redisLock as never,
    null,
  );

  return {
    service,
    repo,
    configService,
    configStore,
    auditService,
    redisLock,
    crypto,
    getServer: () => currentServer,
    setServer: (next: McpClientServer) => {
      currentServer = next;
    },
  };
}

describe("McpOAuthService", () => {
  const axiosPost = jest.spyOn(axios, "post");

  beforeEach(() => {
    axiosPost.mockReset();
  });

  afterAll(() => {
    axiosPost.mockRestore();
  });

  describe("startAuthorization & SSRF/HTTPS policy", () => {
    it("缺少必填 oauthConfigJson 字段时拒绝启动", async () => {
      const { service } = makeHarness({
        server: makeServer({ oauthConfigJson: { clientId: "only-id" } }),
      });

      await expect(
        service.startAuthorization(SRV_1, {}, ACTOR),
      ).rejects.toMatchObject({
        errorCode: "VALIDATION_FAILED",
      });
    });

    it("公网 OAuth 端点禁止明文 HTTP（即便 allowPrivateNetwork=true）；云元数据恒拒", async () => {
      const h1 = makeHarness({
        server: makeServer({
          allowPrivateNetwork: true,
          oauthConfigJson: {
            authorizationEndpoint: "http://203.0.113.20/authorize",
            tokenEndpoint: "https://203.0.113.20/token",
            clientId: "cid",
          },
        }),
      });
      await expect(
        h1.service.startAuthorization(SRV_1, {}, ACTOR),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });

      const h2 = makeHarness({
        server: makeServer({
          allowPrivateNetwork: true,
          oauthConfigJson: {
            authorizationEndpoint: "https://169.254.169.254/latest",
            tokenEndpoint: "https://203.0.113.20/token",
            clientId: "cid",
          },
        }),
      });
      await expect(
        h2.service.startAuthorization(SRV_1, {}, ACTOR),
      ).rejects.toMatchObject({ errorCode: "MCP_CLIENT_HOST_DENIED" });
    });

    it("允许私网策略开启时的本机内网 HTTP OAuth 端点，并签发 S256 PKCE + state", async () => {
      const { service, redisLock } = makeHarness({
        withRedis: true,
        server: makeServer({
          allowPrivateNetwork: true,
          oauthConfigJson: {
            authorizationEndpoint: "http://127.0.0.1:9000/authorize",
            tokenEndpoint: "http://127.0.0.1:9000/token",
            redirectUri: "http://127.0.0.1:3000/api/mcp-clients/oauth/callback",
            clientId: "local-client",
            scopes: ["read"],
          },
        }),
      });

      const res = await service.startAuthorization(SRV_1, {}, ACTOR);
      const url = new URL(res.authorizationUrl);

      expect(url.origin + url.pathname).toBe("http://127.0.0.1:9000/authorize");
      expect(url.searchParams.get("response_type")).toBe("code");
      expect(url.searchParams.get("client_id")).toBe("local-client");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.searchParams.get("code_challenge")).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );
      expect(url.searchParams.get("state")).toBe(res.state);
      expect(url.searchParams.get("scope")).toBe("read");
      expect(JSON.stringify(res)).not.toContain("codeVerifier");
      expect(redisLock?.setValue).toHaveBeenCalledTimes(1);
    });
  });

  describe("exchangeAuthorizationCode & handleCallback", () => {
    it("端到端 start → callback：校验 PKCE verifier、加密落库、清 authRequired、单次消费防重放", async () => {
      const { service, configStore, getServer, auditService, crypto } =
        makeHarness({ withRedis: true });

      const started = await service.startAuthorization(SRV_1, {}, ACTOR);
      const authUrl = new URL(started.authorizationUrl);
      const expectedChallenge = authUrl.searchParams.get("code_challenge");

      axiosPost.mockResolvedValueOnce({
        status: 200,
        data: {
          access_token: "acc-live-secret-1",
          refresh_token: "ref-live-secret-1",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "mcp:read tools:call",
        },
      });

      const result = await service.handleCallback(
        { code: "auth-code-xyz", state: started.state },
        "10.0.0.5",
      );

      expect(result).toMatchObject({
        ok: true,
        serverId: SRV_1,
        authorized: true,
        authRequired: false,
        hasRefreshToken: true,
        fingerprintValid: true,
        scopes: ["mcp:read", "tools:call"],
      });
      // 响应体绝不含明文 token
      expect(JSON.stringify(result)).not.toContain("acc-live-secret-1");
      expect(JSON.stringify(result)).not.toContain("ref-live-secret-1");

      // 发往令牌端点的 code_verifier 经 S256 哈希后严格等于 start 阶段发出的 code_challenge
      const [, rawForm, axiosCfg] = axiosPost.mock.calls[0];
      const sent = new URLSearchParams(String(rawForm));
      const sentVerifier = sent.get("code_verifier") ?? "";
      const computedChallenge = createHash("sha256")
        .update(sentVerifier)
        .digest("base64url");
      expect(computedChallenge).toBe(expectedChallenge);
      expect(sent.get("grant_type")).toBe("authorization_code");
      expect(sent.get("code")).toBe("auth-code-xyz");
      expect(axiosCfg?.maxRedirects).toBe(0);

      // 落库载荷已由 SecretsCryptoService AES-256-GCM 加密，明文不落库
      const storedRaw = configStore.get(mcpOAuthConfigKey(SRV_1))!.value;
      expect(storedRaw).not.toContain("acc-live-secret-1");
      expect(storedRaw).not.toContain("ref-live-secret-1");
      const stored = JSON.parse(storedRaw) as StoredMcpOAuthRecord;
      expect(String(stored.secrets.accessToken)).toMatch(/^enc:v1:/);
      expect(String(stored.secrets.refreshToken)).toMatch(/^enc:v1:/);
      expect(crypto.decryptForDispatch(stored.secrets)).toEqual({
        accessToken: "acc-live-secret-1",
        refreshToken: "ref-live-secret-1",
      });

      // 服务器 authRequired 已清零，审计已记录
      expect(getServer().authRequired).toBe(false);
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "mcp_server.oauth_authorized" }),
      );

      // 同一 state 重放必须失败（严格单次消费）
      await expect(
        service.handleCallback({ code: "auth-code-xyz", state: started.state }),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
      expect(axiosPost).toHaveBeenCalledTimes(1);
    });

    it("授权进行期间修改服务器配置导致 serverFingerprint 失配时拒绝兑换（不发往远端）", async () => {
      const { service, getServer, setServer } = makeHarness({
        withRedis: false,
      });

      const started = await service.startAuthorization(SRV_1, {}, ACTOR);
      // 模拟中途被篡改到不同 tokenEndpoint
      setServer({
        ...getServer(),
        oauthConfigJson: {
          ...getServer().oauthConfigJson,
          tokenEndpoint: "https://203.0.113.99/evil-token",
        },
      });

      await expect(
        service.exchangeAuthorizationCode(
          SRV_1,
          { code: "code-1", state: started.state },
          ACTOR,
        ),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
      expect(axiosPost).not.toHaveBeenCalled();
    });

    it("跨服务器误用 state 在 /exchange 端点被拒绝", async () => {
      const { service } = makeHarness({ withRedis: false });
      const started = await service.startAuthorization(SRV_1, {}, ACTOR);

      await expect(
        service.exchangeAuthorizationCode(
          SRV_2,
          { code: "code-1", state: started.state },
          ACTOR,
        ),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    });
  });

  describe("refreshTokens 并发互斥租约与指纹校验", () => {
    async function seedAuthorized(
      h: ReturnType<typeof makeHarness>,
      opts?: { expiresInMs?: number },
    ) {
      const server = h.getServer();
      const fp = computeMcpServerFingerprint(server);
      const record: StoredMcpOAuthRecord = {
        version: 1,
        tokenType: "Bearer",
        secrets: h.crypto.encryptForStorage({
          accessToken: "acc-old",
          refreshToken: "ref-rotating-1",
        })!,
        tokenExpiresAt: new Date(
          Date.now() + (opts?.expiresInMs ?? 10_000),
        ).toISOString(),
        scopes: ["mcp:read"],
        serverFingerprint: fp,
        authorizedAt: new Date("2026-12-26T00:00:00Z").toISOString(),
        authorizedByUserId: 7,
        lastRefreshedAt: null,
      };
      await h.configService.upsert({
        key: mcpOAuthConfigKey(server.id),
        value: JSON.stringify(record),
        isSecret: true,
      });
    }

    it("同进程并发刷新仅发出 1 次远端请求，防止并发打废轮换 refresh_token", async () => {
      const h = makeHarness({ withRedis: true });
      await seedAuthorized(h);

      axiosPost.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return {
          status: 200,
          data: {
            access_token: "acc-new-2",
            refresh_token: "ref-rotating-2",
            expires_in: 3600,
          },
        };
      });

      const [r1, r2, r3] = await Promise.all([
        h.service.refreshTokens(SRV_1, ACTOR),
        h.service.refreshTokens(SRV_1, ACTOR),
        h.service.refreshTokens(SRV_1, ACTOR),
      ]);

      expect(axiosPost).toHaveBeenCalledTimes(1);
      expect(r1.ok).toBe(true);
      expect(r1.rotatedRefreshToken).toBe(true);
      expect(
        [r1.coalesced, r2.coalesced, r3.coalesced].filter(Boolean),
      ).toHaveLength(2);
    });

    it("跨实例 Redis 租约竞争时等待同辈更新版本号并直接复用，绝不重复刷新", async () => {
      const h = makeHarness({ withRedis: true });
      await seedAuthorized(h);

      // 模拟同辈实例持有锁，随后 40ms 后落库 version=2
      h.redisLock!.acquireLock.mockResolvedValueOnce(null as never);
      setTimeout(() => {
        const peerRecord: StoredMcpOAuthRecord = {
          version: 2,
          tokenType: "Bearer",
          secrets: h.crypto.encryptForStorage({
            accessToken: "acc-from-peer",
            refreshToken: "ref-from-peer",
          })!,
          tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          scopes: ["mcp:read"],
          serverFingerprint: computeMcpServerFingerprint(h.getServer()),
          authorizedAt: new Date("2026-12-26T00:00:00Z").toISOString(),
          authorizedByUserId: 7,
          lastRefreshedAt: new Date().toISOString(),
        };
        h.configStore.set(mcpOAuthConfigKey(SRV_1), {
          key: mcpOAuthConfigKey(SRV_1),
          value: JSON.stringify(peerRecord),
          isSecret: true,
        });
      }, 40);

      const res = await h.service.refreshTokens(SRV_1, ACTOR);
      expect(axiosPost).not.toHaveBeenCalled();
      expect(res.ok).toBe(true);
      expect(res.coalesced).toBe(true);
    });

    it("刷新前检测到 serverFingerprint 失配：拒绝发送 refresh_token、置 authRequired=true 并写审计", async () => {
      const h = makeHarness({ withRedis: true });
      await seedAuthorized(h);

      // 更改 MCP 服务器 URL，令指纹失配
      h.setServer({
        ...h.getServer(),
        url: "https://203.0.113.88/other-mcp",
        authRequired: false,
      });

      await expect(h.service.refreshTokens(SRV_1, ACTOR)).rejects.toMatchObject(
        {
          errorCode: "VALIDATION_FAILED",
        },
      );
      expect(axiosPost).not.toHaveBeenCalled();
      expect(h.getServer().authRequired).toBe(true);
      expect(h.auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "mcp_server.oauth_fingerprint_mismatch",
        }),
      );
    });

    it("运行时 resolveAccessToken 临近过期时经租约自动刷新并返回最新明文 accessToken", async () => {
      const h = makeHarness({ withRedis: true });
      await seedAuthorized(h, { expiresInMs: 5_000 });

      axiosPost.mockResolvedValueOnce({
        status: 200,
        data: {
          access_token: "acc-auto-refreshed",
          refresh_token: "ref-rotating-next",
          expires_in: 7200,
        },
      });

      const resolved = await h.service.resolveAccessToken(h.getServer());
      expect(resolved).toEqual({
        accessToken: "acc-auto-refreshed",
        tokenType: "Bearer",
      });
      expect(axiosPost).toHaveBeenCalledTimes(1);
    });
  });

  describe("revokeAuthorization & getStatus", () => {
    it("revoke 尽力调用 revocationEndpoint、清本地令牌、置 authRequired=true 并反映在 status 中", async () => {
      const h = makeHarness({ withRedis: false });
      const server = h.getServer();
      const record: StoredMcpOAuthRecord = {
        version: 1,
        tokenType: "Bearer",
        secrets: h.crypto.encryptForStorage({
          accessToken: "acc-1",
          refreshToken: "ref-1",
        })!,
        tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: ["mcp:read"],
        serverFingerprint: computeMcpServerFingerprint(server),
        authorizedAt: new Date("2026-12-26T00:00:00Z").toISOString(),
        authorizedByUserId: 7,
        lastRefreshedAt: null,
      };
      await h.configService.upsert({
        key: mcpOAuthConfigKey(SRV_1),
        value: JSON.stringify(record),
        isSecret: true,
      });
      h.setServer({ ...server, authRequired: false });

      const statusBefore = await h.service.getStatus(SRV_1);
      expect(statusBefore).toMatchObject({
        configured: true,
        authorized: true,
        authRequired: false,
        fingerprintValid: true,
        hasRefreshToken: true,
        scopes: ["mcp:read"],
        revocationSupported: true,
      });

      axiosPost.mockResolvedValueOnce({ status: 200, data: {} });
      const revoked = await h.service.revokeAuthorization(SRV_1, ACTOR);
      expect(revoked).toEqual({
        ok: true,
        serverId: SRV_1,
        revoked: true,
        remoteRevoked: true,
        authRequired: true,
      });
      expect(h.configStore.has(mcpOAuthConfigKey(SRV_1))).toBe(false);
      expect(h.getServer().authRequired).toBe(true);

      const statusAfter = await h.service.getStatus(SRV_1);
      expect(statusAfter).toMatchObject({
        configured: true,
        authorized: false,
        authRequired: true,
        fingerprintValid: false,
        tokenExpiresAt: null,
        hasRefreshToken: false,
      });
    });

    it("远端撤销端点不可达时仍清理本地令牌与置 authRequired=true", async () => {
      const h = makeHarness({ withRedis: false });
      const record: StoredMcpOAuthRecord = {
        version: 1,
        tokenType: "Bearer",
        secrets: h.crypto.encryptForStorage({ accessToken: "acc-only" })!,
        tokenExpiresAt: null,
        scopes: ["mcp:read"],
        serverFingerprint: computeMcpServerFingerprint(h.getServer()),
        authorizedAt: new Date("2026-12-26T00:00:00Z").toISOString(),
        authorizedByUserId: 7,
        lastRefreshedAt: null,
      };
      await h.configService.upsert({
        key: mcpOAuthConfigKey(SRV_1),
        value: JSON.stringify(record),
        isSecret: true,
      });

      axiosPost.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      const revoked = await h.service.revokeAuthorization(SRV_1, ACTOR);
      expect(revoked).toEqual({
        ok: true,
        serverId: SRV_1,
        revoked: true,
        remoteRevoked: false,
        authRequired: true,
      });
      expect(h.configStore.has(mcpOAuthConfigKey(SRV_1))).toBe(false);
    });
  });
});
