import { type Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { type LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { type SecretsCryptoService } from "../../../common/secrets/secrets-crypto.service";
import { type RedisLockService } from "../../../common/services/redis-lock.service";
import { type AuditService } from "../../audit/audit.service";
import { type UserNotificationService } from "../../user-notification/user-notification.service";
import {
  CREDENTIAL_EXPIRING_SOON_NOTIFICATION_KIND,
  CREDENTIAL_REFRESH_FAILED_NOTIFICATION_KIND,
  CredentialLifecycleWatchService,
} from "../credential-lifecycle-watch.service";
import { CredentialRefreshService } from "../credential-refresh.service";
import { type UserCredential } from "../entities/user-credential.entity";

const fakeSecrets = {
  encryptValue: (plain: string) => `enc:v1:${plain}`,
  decryptValue: (cipher: string) => {
    if (!cipher.startsWith("enc:v1:")) throw new Error("bad envelope");
    return cipher.slice("enc:v1:".length);
  },
} as unknown as SecretsCryptoService;

function makeCredential(
  overrides: Partial<UserCredential> = {},
): UserCredential {
  const now = new Date();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    userId: 42,
    providerKey: "jira",
    label: "work",
    kind: "oauth2",
    payloadEnc: {
      accessToken: fakeSecrets.encryptValue("old-access-secret-123"),
      refreshToken: fakeSecrets.encryptValue("refresh/tok+secret=999"),
      clientSecret: fakeSecrets.encryptValue("client-secret-abc-888"),
      tokenEndpoint: fakeSecrets.encryptValue(
        "https://oauth.example.com/token",
      ),
    },
    scopes: ["read"],
    expiresAt: new Date(now.getTime() + 5 * 60_000),
    refreshState: "ok",
    version: 1,
    refreshLeaseUntil: null,
    refreshAttemptedAt: null,
    refreshLastError: null,
    revokedAt: null,
    revokeReason: null,
    lastUsedAt: null,
    createdBy: "alice",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("CredentialRefreshService（分布式结算等待栅栏 + 动态机密擦除）", () => {
  it("同辈持租约时进入结算等待栅栏，待 version 递增后返回新令牌而非旧过期令牌", async () => {
    const row = makeCredential({
      expiresAt: new Date(Date.now() - 10_000),
      refreshLeaseUntil: new Date(Date.now() + 20_000),
      version: 1,
    });

    let readCount = 0;
    const repo = {
      manager: null,
      createQueryBuilder: jest.fn(() => ({
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn(async () => {
          readCount += 1;
          if (readCount >= 2) {
            row.version = 2;
            row.refreshLeaseUntil = null;
            row.expiresAt = new Date(Date.now() + 3_600_000);
            row.payloadEnc = {
              ...row.payloadEnc,
              accessToken: fakeSecrets.encryptValue("fresh-access-token-2026"),
            };
          }
          return row;
        }),
      })),
    } as unknown as Repository<UserCredential>;

    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;
    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    jest
      .spyOn(
        svc as unknown as { sleep: (ms: number) => Promise<void> },
        "sleep",
      )
      .mockResolvedValue(undefined);

    const res = await svc.refresh(row, { userId: 42, username: "alice" });
    expect(readCount).toBe(2);
    expect(res.version).toBe(2);
    expect(res.payload.accessToken).toBe("fresh-access-token-2026");
  });

  it("等待结算期间同辈写为 failed 终态时立即抛错，不继续空等", async () => {
    const row = makeCredential({
      refreshLeaseUntil: new Date(Date.now() + 20_000),
      version: 3,
    });
    let polls = 0;
    const repo = {
      manager: null,
      createQueryBuilder: jest.fn(() => ({
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn(async () => {
          polls += 1;
          if (polls === 2) {
            row.refreshState = "failed";
            row.refreshLeaseUntil = null;
            row.version = 4;
          }
          return row;
        }),
      })),
    } as unknown as Repository<UserCredential>;

    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;
    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    jest
      .spyOn(
        svc as unknown as { sleep: (ms: number) => Promise<void> },
        "sleep",
      )
      .mockResolvedValue(undefined);

    await expect(
      svc.waitForLeaseSettlement(row.id, 3, 4_500),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RELATED_RESOURCE_NOT_FOUND,
    });
    expect(polls).toBe(2);
  });

  it("等待超时时有界退避结束并返回最新快照，不会无限挂起", async () => {
    const row = makeCredential({
      refreshLeaseUntil: new Date(Date.now() + 30_000),
      version: 1,
    });
    const repo = {
      manager: null,
      createQueryBuilder: jest.fn(() => ({
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn(async () => row),
      })),
    } as unknown as Repository<UserCredential>;

    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;
    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);

    const res = await svc.waitForLeaseSettlement(row.id, 1, 120);
    expect(res.version).toBe(1);
    expect(res.payload.accessToken).toBe("old-access-secret-123");
  });

  it("上游异常回显明文/URL编码/Base64 凭据时，落库与审计及抛错文本全部经 RuntimeSecretScrubber 擦除", async () => {
    const rawRefresh = "refresh/tok+secret=999";
    const rawClientSecret = "client-secret-abc-888";
    const row = makeCredential({
      payloadEnc: {
        accessToken: fakeSecrets.encryptValue("old-access-secret-123"),
        refreshToken: fakeSecrets.encryptValue(rawRefresh),
        clientSecret: fakeSecrets.encryptValue(rawClientSecret),
        tokenEndpoint: fakeSecrets.encryptValue(
          "https://oauth.example.com/token",
        ),
      },
    });
    const repo = {
      manager: null,
      createQueryBuilder: jest.fn(),
    } as unknown as Repository<UserCredential>;
    const auditLogs: Array<Record<string, unknown>> = [];
    const audit = {
      log: jest.fn(async (entry: Record<string, unknown>) => {
        auditLogs.push(entry);
      }),
    } as unknown as AuditService;

    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    const leakedUrl = `https://oauth.example.com/token?rt=${encodeURIComponent(rawRefresh)}&cs=${Buffer.from(rawClientSecret, "utf8").toString("base64")}&raw=${rawRefresh}`;
    jest
      .spyOn(
        svc as unknown as { exchangeRefreshToken: () => Promise<never> },
        "exchangeRefreshToken",
      )
      .mockRejectedValue(
        new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
          reason: `upstream rejected ${leakedUrl}`,
        }),
      );

    let thrownSurface = "";
    try {
      await svc.refresh(row, { userId: 42, username: "alice" });
    } catch (err) {
      const appErr = err as AppError;
      thrownSurface = `${appErr.message} ${JSON.stringify(appErr.params ?? {})}`;
    }

    const encodedRefresh = encodeURIComponent(rawRefresh);
    const b64Client = Buffer.from(rawClientSecret, "utf8").toString("base64");
    for (const surface of [
      row.refreshLastError ?? "",
      JSON.stringify(auditLogs),
      thrownSurface,
    ]) {
      expect(surface).not.toContain(rawRefresh);
      expect(surface).not.toContain(encodedRefresh);
      expect(surface).not.toContain(rawClientSecret);
      expect(surface).not.toContain(b64Client);
      expect(surface).toContain("[REDACTED_SECRET]");
    }
    expect(row.refreshLeaseUntil).toBeNull();
  });

  /**
   * 事务型内存仓储替身：完整模拟 `pessimistic_write` 行锁与 `UPDATE ... WHERE`
   * CAS 谓词求值，用于验证多实例并发刷新与刷新期撤销竞态（BUG-BE-06）。
   */
  function makeTransactionalCredentialRepo(initialRow: UserCredential) {
    const dbRow: UserCredential = {
      ...initialRow,
      payloadEnc: { ...initialRow.payloadEnc },
    };
    const findOneLocks: Array<string | undefined> = [];
    const updateCalls: Array<{
      set: Record<string, unknown>;
      wheres: Array<{ sql: string; params?: Record<string, unknown> }>;
      affected: number;
    }> = [];

    const makeUpdateQueryBuilder = () => {
      let patch: Record<string, unknown> = {};
      const wheres: Array<{ sql: string; params?: Record<string, unknown> }> =
        [];
      const qb = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn((values: Record<string, unknown>) => {
          patch = values;
          return qb;
        }),
        where: jest.fn((sql: string, params?: Record<string, unknown>) => {
          wheres.push({ sql, params });
          return qb;
        }),
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
          wheres.push({ sql, params });
          return qb;
        }),
        execute: jest.fn(async () => {
          const matches = wheres.every(({ sql, params }) => {
            if (sql === '"id" = :id') {
              return dbRow.id === params?.id;
            }
            if (sql === '"version" = :version') {
              return dbRow.version === params?.version;
            }
            if (sql === '"revokedAt" IS NULL') {
              return dbRow.revokedAt === null;
            }
            throw new Error(`未识别的 UPDATE WHERE 谓词: ${sql}`);
          });
          if (!matches) {
            updateCalls.push({ set: patch, wheres: [...wheres], affected: 0 });
            return { affected: 0 };
          }
          for (const [key, value] of Object.entries(patch)) {
            if (key === "version" && typeof value === "function") {
              dbRow.version += 1;
            } else {
              (dbRow as unknown as Record<string, unknown>)[key] = value;
            }
          }
          updateCalls.push({ set: patch, wheres: [...wheres], affected: 1 });
          return { affected: 1 };
        }),
      };
      return qb;
    };

    const txRepo = {
      findOne: jest.fn(
        async (options: {
          where: { id: string };
          lock?: { mode?: string };
        }) => {
          findOneLocks.push(options.lock?.mode);
          if (options.where.id !== dbRow.id) return null;
          return { ...dbRow, payloadEnc: { ...dbRow.payloadEnc } };
        },
      ),
      createQueryBuilder: jest.fn(() => makeUpdateQueryBuilder()),
    };

    const em = {
      getRepository: jest.fn(() => txRepo),
    };

    const repo = {
      manager: {
        transaction: jest.fn(
          async <T>(cb: (entityManager: typeof em) => Promise<T>) => cb(em),
        ),
      },
      createQueryBuilder: jest.fn(() => {
        let queryId: string | undefined;
        const selectQb = {
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn((_sql: string, params?: { id?: string }) => {
            queryId = params?.id;
            return selectQb;
          }),
          getOne: jest.fn(async () => {
            if (queryId && queryId !== dbRow.id) return null;
            return { ...dbRow, payloadEnc: { ...dbRow.payloadEnc } };
          }),
        };
        return selectQb;
      }),
    } as unknown as Repository<UserCredential>;

    return { repo, dbRow, updateCalls, findOneLocks };
  }

  it("并发竞态：慢实例版本落后时绝不覆盖另一实例刚轮换的新令牌，而是安全返回最新持久化凭据", async () => {
    const expiredAt = new Date(Date.now() - 10_000);
    const peerExpiresAt = new Date(Date.now() + 3_600_000);
    const initial = makeCredential({
      expiresAt: expiredAt,
      refreshState: "ok",
      version: 1,
      payloadEnc: {
        accessToken: fakeSecrets.encryptValue("old-access-v1"),
        refreshToken: fakeSecrets.encryptValue("old-refresh-v1"),
        tokenEndpoint: fakeSecrets.encryptValue(
          "https://oauth.example.com/token",
        ),
      },
    });
    const { repo, dbRow, updateCalls, findOneLocks } =
      makeTransactionalCredentialRepo(initial);
    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;

    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    jest
      .spyOn(
        svc as unknown as {
          exchangeRefreshToken: () => Promise<{
            accessToken: string;
            expiresInSeconds: number;
            rotatedRefreshToken: string | null;
            scope: string | null;
            tokenType: string;
          }>;
        },
        "exchangeRefreshToken",
      )
      .mockImplementation(async () => {
        // 慢实例抢占租约时观测到 version=1；换票超 30s 期间，另一实例已抢先完成刷新并轮换 refreshToken 落库（version=2）。
        expect(updateCalls).toHaveLength(1);
        expect(dbRow.refreshLeaseUntil).not.toBeNull();
        dbRow.version = 2;
        dbRow.refreshLeaseUntil = null;
        dbRow.refreshState = "ok";
        dbRow.expiresAt = peerExpiresAt;
        dbRow.payloadEnc = {
          ...dbRow.payloadEnc,
          accessToken: fakeSecrets.encryptValue("peer-access-v2"),
          refreshToken: fakeSecrets.encryptValue("peer-rotated-refresh-v2"),
        };
        return {
          accessToken: "slow-instance-stale-access",
          expiresInSeconds: 3_600,
          rotatedRefreshToken: "slow-instance-stale-refresh",
          scope: null,
          tokenType: "Bearer",
        };
      });

    const staleInputRow: UserCredential = {
      ...initial,
      payloadEnc: { ...initial.payloadEnc },
    };
    const res = await svc.refresh(staleInputRow, {
      userId: 42,
      username: "alice",
    });

    // 返回最新持久化凭据（peer 落库的 version=2 令牌）
    expect(res.version).toBe(2);
    expect(res.payload.accessToken).toBe("peer-access-v2");
    expect(res.payload.refreshToken).toBe("peer-rotated-refresh-v2");
    expect(res.expiresAt?.getTime()).toBe(peerExpiresAt.getTime());

    // 库中行未被慢实例覆盖，persistSuccess 零 UPDATE 写库，也不写重复成功审计
    expect(dbRow.version).toBe(2);
    expect(fakeSecrets.decryptValue(String(dbRow.payloadEnc.accessToken))).toBe(
      "peer-access-v2",
    );
    expect(
      fakeSecrets.decryptValue(String(dbRow.payloadEnc.refreshToken)),
    ).toBe("peer-rotated-refresh-v2");
    expect(updateCalls).toHaveLength(1);
    expect(findOneLocks).toEqual(["pessimistic_write", "pessimistic_write"]);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("并发竞态：刷新期间凭据被撤销时绝不写回令牌或把 refreshState 改回 ok，并直接抛资源不存在异常", async () => {
    const expiredAt = new Date(Date.now() - 10_000);
    const revokedAt = new Date("2026-12-26T19:00:00.000Z");
    const initial = makeCredential({
      expiresAt: expiredAt,
      refreshState: "none",
      version: 1,
      revokedAt: null,
      payloadEnc: {
        accessToken: fakeSecrets.encryptValue("old-access-v1"),
        refreshToken: fakeSecrets.encryptValue("old-refresh-v1"),
        tokenEndpoint: fakeSecrets.encryptValue(
          "https://oauth.example.com/token",
        ),
      },
    });
    const { repo, dbRow, updateCalls } =
      makeTransactionalCredentialRepo(initial);
    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;

    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    jest
      .spyOn(
        svc as unknown as {
          exchangeRefreshToken: () => Promise<{
            accessToken: string;
            expiresInSeconds: number;
            rotatedRefreshToken: string | null;
            scope: string | null;
            tokenType: string;
          }>;
        },
        "exchangeRefreshToken",
      )
      .mockImplementation(async () => {
        // 换票在途期间用户撤销凭据（写 revokedAt + version+1，不翻 refreshState）。
        dbRow.revokedAt = revokedAt;
        dbRow.revokeReason = "user_revoked";
        dbRow.version = 2;
        return {
          accessToken: "revoked-should-not-write-access",
          expiresInSeconds: 3_600,
          rotatedRefreshToken: "revoked-should-not-write-refresh",
          scope: null,
          tokenType: "Bearer",
        };
      });

    await expect(
      svc.refresh(
        { ...initial, payloadEnc: { ...initial.payloadEnc } },
        { userId: 42, username: "alice" },
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RELATED_RESOURCE_NOT_FOUND,
    });

    // 绝不写回新令牌、绝不把 refreshState 改回 ok、persistSuccess 不执行 UPDATE 且不落成功审计
    expect(dbRow.revokedAt).toBe(revokedAt);
    expect(dbRow.refreshState).toBe("none");
    expect(dbRow.version).toBe(2);
    expect(fakeSecrets.decryptValue(String(dbRow.payloadEnc.accessToken))).toBe(
      "old-access-v1",
    );
    expect(
      fakeSecrets.decryptValue(String(dbRow.payloadEnc.refreshToken)),
    ).toBe("old-refresh-v1");
    expect(updateCalls).toHaveLength(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("正常刷新落库透传 claim.observedVersion 并在 UPDATE 中严格附带 version 与 revokedAt IS NULL 双重 CAS 谓词", async () => {
    const expiredAt = new Date(Date.now() - 10_000);
    const dbInitial = makeCredential({
      expiresAt: expiredAt,
      refreshState: "none",
      version: 4,
      revokedAt: null,
    });
    const { repo, dbRow, updateCalls } =
      makeTransactionalCredentialRepo(dbInitial);
    const audit = {
      log: jest.fn(async () => undefined),
    } as unknown as AuditService;

    const svc = new CredentialRefreshService(repo, fakeSecrets, audit, null);
    jest
      .spyOn(
        svc as unknown as {
          exchangeRefreshToken: () => Promise<{
            accessToken: string;
            expiresInSeconds: number;
            rotatedRefreshToken: string | null;
            scope: string | null;
            tokenType: string;
          }>;
        },
        "exchangeRefreshToken",
      )
      .mockResolvedValue({
        accessToken: "fresh-access-v5",
        expiresInSeconds: 3_600,
        rotatedRefreshToken: "fresh-refresh-v5",
        scope: "read write",
        tokenType: "Bearer",
      });

    // 即使调用方传入的快照 version 落后（1 < 4），claimLease 抢占锁后会观测到真实 version=4 并透传给 persistSuccess
    const staleCallerRow = makeCredential({
      id: dbInitial.id,
      expiresAt: expiredAt,
      version: 1,
    });
    const res = await svc.refresh(staleCallerRow, {
      userId: 42,
      username: "alice",
    });

    expect(res.version).toBe(5);
    expect(res.payload.accessToken).toBe("fresh-access-v5");
    expect(res.payload.refreshToken).toBe("fresh-refresh-v5");
    expect(dbRow.version).toBe(5);
    expect(dbRow.refreshState).toBe("ok");
    expect(dbRow.refreshLeaseUntil).toBeNull();
    expect(updateCalls).toHaveLength(2);
    expect(updateCalls[1].wheres).toEqual([
      { sql: '"id" = :id', params: { id: dbInitial.id } },
      { sql: '"version" = :version', params: { version: 4 } },
      { sql: '"revokedAt" IS NULL', params: undefined },
    ]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "credential.refresh.success",
        detail: expect.objectContaining({ version: 5, rotatedRefresh: true }),
      }),
    );
  });
});

describe("CredentialLifecycleWatchService（主动保活 + 临期/失败巡检 + 去重 + LeaderGate）", () => {
  function makeWatchRepo(sets: {
    keepAlive: UserCredential[];
    failed: UserCredential[];
    expiring: UserCredential[];
  }): Repository<UserCredential> {
    let callIdx = 0;
    const batches = [sets.keepAlive, sets.failed, sets.expiring];
    return {
      createQueryBuilder: jest.fn(() => {
        const rows = batches[callIdx % 3] ?? [];
        callIdx += 1;
        return {
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn(async () => rows),
        };
      }),
    } as unknown as Repository<UserCredential>;
  }

  it("自动保活距过期 ≤ 15 分钟且含 refreshToken 的活跃 OAuth 凭据，跳过无 refreshToken 项，并对 failed/临期告警去重", async () => {
    const now = new Date("2026-12-26T18:00:00.000Z");

    const oauthRefreshable = makeCredential({
      id: "aaaa0000-0000-4000-8000-000000000001",
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      refreshState: "ok",
    });
    const oauthNoRefreshToken = makeCredential({
      id: "aaaa0000-0000-4000-8000-000000000002",
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      payloadEnc: {
        accessToken: fakeSecrets.encryptValue("access-only-secret"),
      },
    });
    const failedCred = makeCredential({
      id: "aaaa0000-0000-4000-8000-000000000003",
      refreshState: "failed",
      refreshLastError: "token=secret-should-be-scrubbed-123",
      version: 5,
    });
    const expiringApiKey = makeCredential({
      id: "aaaa0000-0000-4000-8000-000000000004",
      kind: "api_key",
      label: "prod-key",
      expiresAt: new Date(now.getTime() + 6 * 60 * 60_000),
      payloadEnc: { apiKey: fakeSecrets.encryptValue("sk-1234567890") },
      version: 2,
    });
    const healthyOAuth = makeCredential({
      id: "aaaa0000-0000-4000-8000-000000000005",
      kind: "oauth2",
      expiresAt: new Date(now.getTime() + 50 * 60_000), // 50 分钟后过期且有 refreshToken：不误报
      version: 1,
    });

    const repo = makeWatchRepo({
      keepAlive: [oauthRefreshable, oauthNoRefreshToken],
      failed: [failedCred],
      expiring: [oauthRefreshable, expiringApiKey, healthyOAuth],
    });

    const refreshService = {
      refresh: jest.fn(async () => ({
        payload: { accessToken: "new-tok" },
        expiresAt: new Date(now.getTime() + 3_600_000),
        version: 2,
      })),
    } as unknown as CredentialRefreshService;

    const notifications: Array<Record<string, unknown>> = [];
    const userNotification = {
      create: jest.fn(async (input: Record<string, unknown>) => {
        notifications.push(input);
        return null;
      }),
    } as unknown as UserNotificationService;

    const svc = new CredentialLifecycleWatchService(
      repo,
      refreshService,
      { isLeader: true } as LeaderGateService,
      userNotification,
      null,
    );

    const first = await svc.runKeepAliveAndExpirySweep({ now });
    expect(first.keepAliveCandidates).toBe(2);
    expect(first.keepAliveRefreshed).toBe(1);
    expect(first.keepAliveSkippedNoRefreshToken).toBe(1);
    expect(first.keepAliveFailed).toBe(0);
    expect(first.failedTotal).toBe(1);
    // oauthRefreshable 已在阶段 1 刷新、healthyOAuth 有 refreshToken 且在 15m 窗外 → 仅 expiringApiKey 触发临期告警
    expect(first.expiringSoonTotal).toBe(1);
    expect(first.alertsEmitted).toBe(2);
    expect(first.alertsSuppressedByDedup).toBe(0);

    expect(refreshService.refresh).toHaveBeenCalledTimes(1);
    expect(notifications).toHaveLength(2);
    expect(notifications.map((n) => n.kind)).toEqual([
      CREDENTIAL_REFRESH_FAILED_NOTIFICATION_KIND,
      CREDENTIAL_EXPIRING_SOON_NOTIFICATION_KIND,
    ]);
    expect(JSON.stringify(notifications)).not.toContain(
      "secret-should-be-scrubbed-123",
    );

    // 同一去重窗口内再次巡检：不再重复发告警/站内通知
    const second = await svc.runKeepAliveAndExpirySweep({
      now: new Date(now.getTime() + 5 * 60_000),
    });
    expect(second.alertsEmitted).toBe(0);
    expect(second.alertsSuppressedByDedup).toBe(2);
    expect(notifications).toHaveLength(2);

    // version 递增后（例如重新轮换或再次失败），立即恢复告警
    failedCred.version = 6;
    const third = await svc.runKeepAliveAndExpirySweep({
      now: new Date(now.getTime() + 10 * 60_000),
    });
    expect(third.alertsEmitted).toBe(1);
    expect(third.alertsSuppressedByDedup).toBe(1);
  });

  it("非 Leader 实例跳过 Cron 触发；Redis 去重返回 false 时抑制跨实例重复告警", async () => {
    const failedCred = makeCredential({ refreshState: "failed", version: 1 });
    const repo = makeWatchRepo({
      keepAlive: [],
      failed: [failedCred],
      expiring: [],
    });
    const refreshService = {
      refresh: jest.fn(),
    } as unknown as CredentialRefreshService;
    const redisLock = {
      setIfAbsent: jest.fn(async () => false),
    } as unknown as RedisLockService;

    const followerSvc = new CredentialLifecycleWatchService(
      repo,
      refreshService,
      { isLeader: false } as LeaderGateService,
      null,
      redisLock,
    );
    await followerSvc.scheduledKeepAliveAndExpirySweep();
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();

    // 手动触发时遵守 Redis 跨实例去重
    const report = await followerSvc.runKeepAliveAndExpirySweep();
    expect(redisLock.setIfAbsent).toHaveBeenCalledTimes(1);
    expect(report.alertsEmitted).toBe(0);
    expect(report.alertsSuppressedByDedup).toBe(1);
  });
});
