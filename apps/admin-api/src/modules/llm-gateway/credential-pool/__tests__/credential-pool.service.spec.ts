import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import {
  getMetadataArgsStorage,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { SecretsCryptoService } from "../../../../common/secrets/secrets-crypto.service";
import { isEncryptedSecret } from "../../../../common/utils/secret-crypto.util";
import { AddLlmCredentialPool1790000000450 } from "../../../../migrations/1790000000450-AddLlmCredentialPool";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { CredentialPoolController } from "../credential-pool.controller";
import {
  CredentialPoolService,
  LLM_CREDENTIAL_POOL_AUDIT_ACTIONS,
  LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
} from "../credential-pool.service";
import {
  looksLikeMaskedApiKey,
  maskProviderApiKey,
  resolveEffectiveCircuitState,
  selectPoolKey,
  validateBaseUrlOverride,
  type PoolKeyCandidateInput,
  type PoolKeyRuntimeStats,
} from "../credential-pool.util";
import {
  DEFAULT_POOL_ACCOUNT_TIER,
  DEFAULT_POOL_CIRCUIT_STATE,
  DEFAULT_POOL_PRIORITY,
  DEFAULT_POOL_RPM_LIMIT,
  DEFAULT_POOL_TPM_LIMIT,
  DEFAULT_POOL_WEIGHT,
  LlmProviderPoolKey,
} from "../entities/llm-provider-pool-key.entity";

const ADMIN_USER: AuthUser = {
  id: 7,
  username: "pool-admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const TEST_HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeUuid(seq: number): string {
  return `58585858-5858-4858-8858-${seq.toString(16).padStart(12, "0")}`;
}

function makeConfigService(values: Record<string, unknown>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function createHarness(options?: {
  useSecretsCrypto?: boolean;
  configValues?: Record<string, unknown>;
}) {
  const rows: LlmProviderPoolKey[] = [];
  const auditLogs: AuditLogPayload[] = [];
  let idSeq = 1;

  const keyRepo = {
    create: jest.fn((partial: Partial<LlmProviderPoolKey>) => {
      const now = new Date("2026-12-27T06:00:00.000Z");
      return {
        id: makeUuid(idSeq++),
        accountTier: DEFAULT_POOL_ACCOUNT_TIER,
        baseUrlOverride: null,
        weight: DEFAULT_POOL_WEIGHT,
        priority: DEFAULT_POOL_PRIORITY,
        rpmLimit: DEFAULT_POOL_RPM_LIMIT,
        tpmLimit: DEFAULT_POOL_TPM_LIMIT,
        dailyBudgetMicroUsd: null,
        enabled: true,
        circuitState: DEFAULT_POOL_CIRCUIT_STATE,
        cooldownUntil: null,
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastUsedAt: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        ...partial,
      } as LlmProviderPoolKey;
    }),
    save: jest.fn(async (entity: LlmProviderPoolKey) => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      const copy = { ...entity };
      if (idx >= 0) rows[idx] = copy;
      else rows.push(copy);
      return { ...copy };
    }),
    find: jest.fn(async (opts?: { where?: Partial<LlmProviderPoolKey> }) => {
      const where = opts?.where ?? {};
      return rows
        .filter((r) =>
          Object.entries(where).every(
            ([k, v]) =>
              v === undefined ||
              (r as unknown as Record<string, unknown>)[k] === v,
          ),
        )
        .sort((a, b) => {
          if (a.providerId !== b.providerId) {
            return a.providerId.localeCompare(b.providerId);
          }
          if (a.priority !== b.priority) return a.priority - b.priority;
          if (a.weight !== b.weight) return b.weight - a.weight;
          return b.createdAt.getTime() - a.createdAt.getTime();
        })
        .map((r) => ({ ...r }));
    }),
    findOne: jest.fn(async (opts?: { where?: Partial<LlmProviderPoolKey> }) => {
      const id = opts?.where?.id;
      const found = rows.find((r) => r.id === id);
      return found ? { ...found } : null;
    }),
    update: jest.fn(
      async (criteria: { id: string }, patch: Partial<LlmProviderPoolKey>) => {
        const idx = rows.findIndex((r) => r.id === criteria.id);
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...patch, updatedAt: new Date() };
          return { affected: 1 };
        }
        return { affected: 0 };
      },
    ),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = rows.findIndex((r) => r.id === criteria.id);
      if (idx >= 0) {
        rows.splice(idx, 1);
        return { affected: 1 };
      }
      return { affected: 0 };
    }),
  } as unknown as Repository<LlmProviderPoolKey>;

  const configService = makeConfigService(
    options?.configValues ?? {
      "secrets.key": TEST_HEX_KEY,
      "jwt.secret": "test-jwt-secret-value-for-fallback",
      nodeEnv: "test",
    },
  );

  const secretsCrypto =
    options?.useSecretsCrypto === false
      ? undefined
      : new SecretsCryptoService(configService);

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new CredentialPoolService(
    keyRepo,
    secretsCrypto,
    configService,
    auditService,
  );

  return { service, keyRepo, rows, auditLogs, configService, secretsCrypto };
}

function makeCandidate(
  overrides: Partial<PoolKeyCandidateInput> & { id: string; label: string },
): PoolKeyCandidateInput {
  return {
    providerId: "openai",
    accountTier: "pro",
    keyMask: "sk-***1234",
    keySha256Prefix: "0123456789abcdef",
    baseUrlOverride: null,
    weight: 100,
    priority: 10,
    rpmLimit: 60,
    tpmLimit: 120_000,
    dailyBudgetMicroUsd: null,
    enabled: true,
    circuitState: "closed",
    cooldownUntil: null,
    consecutiveFailures: 0,
    lastErrorCode: null,
    ...overrides,
  };
}

describe("Wave 58 BE-4: LLM Provider Credential Pool & Quota Router", () => {
  describe("Migration 1790000000450 & Entity DDL Invariants", () => {
    it("executes symmetric up() and down() DDL without CONCURRENTLY and aligns users.id integer", async () => {
      const migration = new AddLlmCredentialPool1790000000450();
      const upSql: string[] = [];
      const downSql: string[] = [];

      await migration.up({
        query: jest.fn(async (sql: string) => {
          upSql.push(sql);
        }),
      } as unknown as QueryRunner);

      await migration.down({
        query: jest.fn(async (sql: string) => {
          downSql.push(sql);
        }),
      } as unknown as QueryRunner);

      expect(upSql[0]).toContain(
        'CREATE TABLE IF NOT EXISTS "llm_provider_pool_keys"',
      );
      expect(upSql[0]).toContain('"created_by" integer NULL');
      expect(upSql[0]).toContain('"encrypted_api_key" text NOT NULL');
      expect(upSql[0]).toContain('"daily_budget_micro_usd" bigint NULL');
      expect(upSql.join("\n")).not.toMatch(/CONCURRENTLY/i);

      const createdIndexes = upSql
        .slice(1)
        .map((sql) => /CREATE INDEX IF NOT EXISTS "([^"]+)"/.exec(sql)?.[1]);
      expect(createdIndexes).toEqual([
        "idx_llm_provider_pool_keys_provider_enabled",
        "idx_llm_provider_pool_keys_provider_fp",
        "idx_llm_provider_pool_keys_circuit_cooldown",
        "idx_llm_provider_pool_keys_created_at",
      ]);

      for (const idxName of createdIndexes) {
        expect(
          downSql.some((s) => s.includes(`DROP INDEX IF EXISTS "${idxName}"`)),
        ).toBe(true);
      }
      expect(downSql[downSql.length - 1]).toContain(
        'DROP TABLE IF EXISTS "llm_provider_pool_keys"',
      );
    });

    it("declares ZERO @Index or @Unique decorators on LlmProviderPoolKey entity", () => {
      const storage = getMetadataArgsStorage();
      const entityIndices = storage.indices.filter(
        (idx) => idx.target === LlmProviderPoolKey,
      );
      const entityUniques = storage.uniques.filter(
        (uq) => uq.target === LlmProviderPoolKey,
      );
      expect(entityIndices).toHaveLength(0);
      expect(entityUniques).toHaveLength(0);
    });
  });

  describe("Controller AuthZ & Route Ordering Hygiene", () => {
    it("enforces JwtAuthGuard + ADMIN-only @Roles on every route, zero @WriteGuard, static before :id", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        CredentialPoolController,
      );
      expect(controllerPath).toBe("admin/llm-gateway/credential-pool");

      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        CredentialPoolController,
      ) as unknown[];
      expect(classGuards).toContain(JwtAuthGuard);

      const proto = CredentialPoolController.prototype;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (m) => m !== "constructor",
      );
      expect(methods).toEqual([
        "listKeys",
        "createKey",
        "simulateRoute",
        "updateKey",
        "deleteKey",
        "resetCircuit",
      ]);

      const routePaths: string[] = [];
      for (const methodName of methods) {
        const fn = (proto as unknown as Record<string, object>)[methodName];
        const roles = Reflect.getMetadata(ROLES_KEY, fn) as UserRole[];
        const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, fn);
        const path = Reflect.getMetadata(PATH_METADATA, fn) as string;

        expect(roles).toEqual([UserRole.ADMIN]);
        expect(writeGuard).toBeUndefined();
        routePaths.push(path);
      }

      // Static routes must precede parameterized :id routes
      const firstParamIdx = routePaths.findIndex((p) => p.includes(":id"));
      const lastStaticIdx = routePaths.reduce(
        (acc, p, idx) => (!p.includes(":id") ? idx : acc),
        -1,
      );
      expect(firstParamIdx).toBeGreaterThan(lastStaticIdx);
    });
  });

  describe("Pure Utils: Masking & SSRF Base URL Validation", () => {
    it("masks provider API keys safely without echoing middle secret bytes", () => {
      const secret = "sk-proj-UltraSecretMiddlePayload9a2f";
      const masked = maskProviderApiKey(secret);
      expect(masked.keyMask).toBe("sk-***9a2f");
      expect(masked.keySha256Prefix).toMatch(/^[0-9a-f]{16}$/);
      expect(masked.keyFingerprint).toBe(masked.keySha256Prefix);
      expect(masked.keyMask).not.toContain("UltraSecret");

      const groq = maskProviderApiKey("gsk_longsecretvaluehere7788");
      expect(groq.keyMask).toBe("gsk_***7788");

      const generic = maskProviderApiKey("AIzaSyDummySecretValueABCD");
      expect(generic.keyMask).toBe("AIz***ABCD");

      expect(maskProviderApiKey("short").keyMask).toBe("***");
      expect(maskProviderApiKey("12345678").keyMask).toBe("***78");

      expect(looksLikeMaskedApiKey("sk-***9a2f")).toBe(true);
      expect(looksLikeMaskedApiKey("******")).toBe(true);
      expect(looksLikeMaskedApiKey(secret)).toBe(false);
    });

    it("rejects credentials, non-http(s), cloud metadata, loopback & private SSRF in baseUrlOverride", () => {
      // Valid URLs
      expect(validateBaseUrlOverride(null)).toEqual({
        valid: true,
        normalizedUrl: null,
      });
      expect(validateBaseUrlOverride("   ")).toEqual({
        valid: true,
        normalizedUrl: null,
      });
      expect(validateBaseUrlOverride("https://api.openai.com/v1/")).toEqual({
        valid: true,
        normalizedUrl: "https://api.openai.com/v1",
      });

      // Invalid schemes
      expect(validateBaseUrlOverride("file:///etc/passwd").valid).toBe(false);
      expect(validateBaseUrlOverride("ftp://example.com/v1").valid).toBe(false);
      expect(validateBaseUrlOverride("javascript:alert(1)").valid).toBe(false);

      // Embedded credentials — and verify reason never echoes the password!
      const credRes = validateBaseUrlOverride(
        "https://admin:SuperSecretPass99@api.openai.com/v1",
      );
      expect(credRes.valid).toBe(false);
      if ("reason" in credRes) {
        expect(credRes.reason).not.toContain("SuperSecretPass99");
      }

      // Query string / fragment
      expect(
        validateBaseUrlOverride("https://api.openai.com/v1?api_key=sk-123")
          .valid,
      ).toBe(false);

      // Cloud metadata SSRF — ALWAYS blocked even with allowPrivateNetwork: true
      const metadataUrls = [
        "http://169.254.169.254/latest/meta-data",
        "http://100.100.100.200/latest/meta-data",
        "http://[fd00:ec2::254]/latest",
        "http://[::ffff:169.254.169.254]/latest",
        "http://metadata.google.internal/computeMetadata/v1",
        "http://metadata.goog/",
      ];
      for (const bad of metadataUrls) {
        expect(validateBaseUrlOverride(bad).valid).toBe(false);
        expect(
          validateBaseUrlOverride(bad, { allowPrivateNetwork: true }).valid,
        ).toBe(false);
      }

      // Loopback — ALWAYS blocked
      expect(validateBaseUrlOverride("http://localhost:11434/v1").valid).toBe(
        false,
      );
      expect(validateBaseUrlOverride("http://127.0.0.1:8080/v1").valid).toBe(
        false,
      );
      expect(
        validateBaseUrlOverride("http://[::1]:8080/v1", {
          allowPrivateNetwork: true,
        }).valid,
      ).toBe(false);

      // Private RFC1918 blocked by default, allowed only when explicitly opted in
      expect(validateBaseUrlOverride("http://10.0.0.5:8000/v1").valid).toBe(
        false,
      );
      expect(
        validateBaseUrlOverride("http://10.0.0.5:8000/v1", {
          allowPrivateNetwork: true,
        }),
      ).toEqual({
        valid: true,
        normalizedUrl: "http://10.0.0.5:8000/v1",
      });
    });
  });

  describe("Pure Routing Engine: selectPoolKey()", () => {
    const now = new Date("2026-12-27T06:00:00.000Z");
    const keyA = makeCandidate({
      id: makeUuid(1),
      label: "OpenAI Pro A",
      priority: 10,
      weight: 100,
      rpmLimit: 60,
      tpmLimit: 100_000,
    });
    const keyB = makeCandidate({
      id: makeUuid(2),
      label: "OpenAI Enterprise B",
      accountTier: "enterprise",
      priority: 5,
      weight: 300,
      rpmLimit: 100,
      tpmLimit: 200_000,
    });
    const keyC = makeCandidate({
      id: makeUuid(3),
      label: "OpenAI Backup C",
      priority: 20,
      weight: 100,
      rpmLimit: 60,
      tpmLimit: 100_000,
    });

    it("preserves deterministic KV-cache affinity for sticky_cache_affinity and fails over cleanly when preferred key is unavailable", () => {
      const first = selectPoolKey(
        [keyA, keyB, keyC],
        {},
        {
          providerId: "openai",
          strategy: "sticky_cache_affinity",
          stickyKey: "session-emp-42",
          now,
        },
      );
      const second = selectPoolKey(
        [keyC, keyA, keyB], // reversed input order must yield identical result
        {},
        {
          providerId: "openai",
          strategy: "sticky_cache_affinity",
          stickyKey: "session-emp-42",
          now,
        },
      );

      expect(first.selectedKey).not.toBeNull();
      expect(first.cacheAffinityPreserved).toBe(true);
      expect(first.selectedKey?.id).toBe(first.affinityPreferredKeyId);
      expect(second.selectedKey?.id).toBe(first.selectedKey?.id);
      expect(first.fallbackOrder).toHaveLength(2);
      expect(first.stickyKeyHash).toMatch(/^[0-9a-f]{16}$/);

      // Simulate the preferred affinity key going down -> deterministic failover
      const failover = selectPoolKey(
        [keyA, keyB, keyC],
        {},
        {
          providerId: "openai",
          strategy: "sticky_cache_affinity",
          stickyKey: "session-emp-42",
          excludeKeyIds: [first.selectedKey!.id],
          now,
        },
      );
      expect(failover.cacheAffinityPreserved).toBe(false);
      expect(failover.affinityPreferredKeyId).toBe(first.selectedKey!.id);
      expect(failover.selectedKey?.id).toBe(first.fallbackOrder[0].id);
      expect(failover.skippedReasons).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: first.selectedKey!.id,
            reasonCode: "excluded_or_down",
          }),
        ]),
      );
    });

    it("routes by lowest rpmUsed/rpmLimit + tpmUsed/tpmLimit under least_utilized", () => {
      const stats: Record<string, PoolKeyRuntimeStats> = {
        [keyA.id]: { rpmUsed: 50, tpmUsed: 80_000, dailySpentMicroUsd: 0 },
        [keyB.id]: { rpmUsed: 20, tpmUsed: 40_000, dailySpentMicroUsd: 0 },
        [keyC.id]: { rpmUsed: 3, tpmUsed: 5_000, dailySpentMicroUsd: 0 },
      };

      const res = selectPoolKey([keyA, keyB, keyC], stats, {
        providerId: "openai",
        strategy: "least_utilized",
        estimatedTokens: 2_000,
        now,
      });

      expect(res.selectedKey?.id).toBe(keyC.id);
      expect(res.fallbackOrder.map((k) => k.id)).toEqual([keyB.id, keyA.id]);
    });

    it("routes by lowest priority then highest weight under priority_failover", () => {
      const samePriorityLight = makeCandidate({
        id: makeUuid(4),
        label: "Same Priority Light",
        priority: 5,
        weight: 50,
      });

      const res = selectPoolKey(
        [keyA, samePriorityLight, keyB, keyC],
        {},
        {
          providerId: "openai",
          strategy: "priority_failover",
          now,
        },
      );

      expect(res.selectedKey?.id).toBe(keyB.id); // priority 5, weight 300
      expect(res.fallbackOrder.map((k) => k.id)).toEqual([
        samePriorityLight.id, // priority 5, weight 50
        keyA.id, // priority 10
        keyC.id, // priority 20
      ]);
    });

    it("distributes proportionally by weight under weighted_round_robin", () => {
      const w3 = makeCandidate({
        id: makeUuid(10),
        label: "Heavy 3x",
        priority: 10,
        weight: 3,
      });
      const w1 = makeCandidate({
        id: makeUuid(11),
        label: "Light 1x",
        priority: 10,
        weight: 1,
      });

      const picks = [0, 1, 2, 3].map(
        (counter) =>
          selectPoolKey(
            [w3, w1],
            {},
            {
              providerId: "openai",
              strategy: "weighted_round_robin",
              roundRobinCounter: counter,
              now,
            },
          ).selectedKey?.id,
      );

      expect(picks.filter((id) => id === w3.id)).toHaveLength(3);
      expect(picks.filter((id) => id === w1.id)).toHaveLength(1);
    });

    it("enforces fail-closed checks across disabled, open-circuit, RPM, TPM, daily budget and transitions expired cooldown to half_open", () => {
      const disabledKey = makeCandidate({
        id: makeUuid(20),
        label: "Disabled",
        enabled: false,
      });
      const cooledOpenKey = makeCandidate({
        id: makeUuid(21),
        label: "Open Cooldown",
        circuitState: "open",
        cooldownUntil: new Date(now.getTime() + 60_000),
      });
      const expiredOpenKey = makeCandidate({
        id: makeUuid(22),
        label: "Expired Cooldown -> Half Open",
        circuitState: "open",
        cooldownUntil: new Date(now.getTime() - 1_000),
      });
      const rpmFullKey = makeCandidate({
        id: makeUuid(23),
        label: "RPM Saturated",
        rpmLimit: 10,
      });
      const tpmFullKey = makeCandidate({
        id: makeUuid(24),
        label: "TPM Saturated",
        tpmLimit: 10_000,
      });
      const budgetFullKey = makeCandidate({
        id: makeUuid(25),
        label: "Budget Exhausted",
        dailyBudgetMicroUsd: 500_000,
      });

      expect(
        resolveEffectiveCircuitState(expiredOpenKey, now.getTime())
          .effectiveCircuitState,
      ).toBe("half_open");

      const stats: Record<string, PoolKeyRuntimeStats> = {
        [rpmFullKey.id]: { rpmUsed: 10, tpmUsed: 0, dailySpentMicroUsd: 0 },
        [tpmFullKey.id]: { rpmUsed: 1, tpmUsed: 8_000, dailySpentMicroUsd: 0 },
        [budgetFullKey.id]: {
          rpmUsed: 1,
          tpmUsed: 1_000,
          dailySpentMicroUsd: 500_000,
        },
      };

      const res = selectPoolKey(
        [
          disabledKey,
          cooledOpenKey,
          expiredOpenKey,
          rpmFullKey,
          tpmFullKey,
          budgetFullKey,
        ],
        stats,
        {
          providerId: "openai",
          strategy: "priority_failover",
          estimatedTokens: 3_000, // 8_000 + 3_000 > 10_000 -> skips tpmFullKey
          now,
        },
      );

      expect(res.exhausted).toBe(false);
      expect(res.selectedKey?.id).toBe(expiredOpenKey.id);
      expect(res.selectedKey?.effectiveCircuitState).toBe("half_open");

      const reasonMap = new Map(
        res.skippedReasons.map((s) => [s.id, s.reasonCode]),
      );
      expect(reasonMap.get(disabledKey.id)).toBe("disabled");
      expect(reasonMap.get(cooledOpenKey.id)).toBe("circuit_open");
      expect(reasonMap.get(rpmFullKey.id)).toBe("rpm_exceeded");
      expect(reasonMap.get(tpmFullKey.id)).toBe("tpm_exceeded");
      expect(reasonMap.get(budgetFullKey.id)).toBe("daily_budget_exceeded");

      // Excluding the last remaining key -> fail-closed exhausted
      const exhaustedRes = selectPoolKey(
        [disabledKey, cooledOpenKey, expiredOpenKey],
        {},
        {
          providerId: "openai",
          strategy: "priority_failover",
          excludeKeyIds: [expiredOpenKey.id],
          now,
        },
      );
      expect(exhaustedRes.exhausted).toBe(true);
      expect(exhaustedRes.selectedKey).toBeNull();
    });
  });

  describe("CredentialPoolService CRUD, Encryption, Circuit Breaker, Live Utilization & Audit", () => {
    it("encrypts keys at rest, never leaks plaintext/ciphertext in any response or audit log, and supports runtime decryption", async () => {
      const { service, rows, auditLogs } = createHarness();
      const rawSecret = "sk-live-TopSecretProviderKey9a2f";

      const created = await service.createKey(
        {
          providerId: "openai",
          label: "OpenAI Enterprise Primary",
          apiKey: rawSecret,
          accountTier: "enterprise",
          baseUrlOverride: "https://api.openai.com/v1/",
          weight: 200,
          priority: 5,
          rpmLimit: 120,
          tpmLimit: 300_000,
          dailyBudgetMicroUsd: 50_000_000,
        },
        ADMIN_USER,
      );

      expect(created.keyMask).toBe("sk-***9a2f");
      expect(created.keyFingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(created.keySha256Prefix).toBe(created.keyFingerprint);
      expect(created.baseUrlOverride).toBe("https://api.openai.com/v1");
      expect(created.createdBy).toBe(ADMIN_USER.id);

      // DB row stores AES-256-GCM envelope, never plaintext
      expect(rows).toHaveLength(1);
      expect(isEncryptedSecret(rows[0].encryptedApiKey)).toBe(true);
      expect(rows[0].encryptedApiKey).not.toContain(rawSecret);

      // Response & audit MUST NEVER contain raw secret or encrypted envelope
      const serializedCreated = JSON.stringify(created);
      const serializedAudit = JSON.stringify(auditLogs);
      expect(serializedCreated).not.toContain(rawSecret);
      expect(serializedCreated).not.toContain(rows[0].encryptedApiKey);
      expect(serializedCreated).not.toContain("encryptedApiKey");
      expect(serializedAudit).not.toContain(rawSecret);
      expect(serializedAudit).not.toContain(rows[0].encryptedApiKey);

      expect(auditLogs[0]).toMatchObject({
        userId: ADMIN_USER.id,
        username: ADMIN_USER.username,
        action: LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.create,
        resource: LLM_CREDENTIAL_POOL_AUDIT_RESOURCE,
        resourceId: created.id,
      });

      // Internal runtime decryption round-trips accurately
      const runtime = await service.resolveDecryptedKeyForRuntime(created.id);
      expect(runtime.apiKey).toBe(rawSecret);
      expect(runtime.baseUrlOverride).toBe("https://api.openai.com/v1");
    });

    it("falls back to AES-256-GCM derived from jwt.secret when SecretsCryptoService is absent, and fails closed in production without any secret", async () => {
      const { service, rows } = createHarness({
        useSecretsCrypto: false,
        configValues: { "jwt.secret": "jwt-only-env-secret", nodeEnv: "test" },
      });

      const rawSecret = "sk-ant-FallbackEncryptedKey7788";
      const created = await service.createKey({
        providerId: "anthropic",
        label: "Anthropic Fallback Crypto",
        apiKey: rawSecret,
      });
      expect(isEncryptedSecret(rows[0].encryptedApiKey)).toBe(true);
      const decrypted = await service.resolveDecryptedKeyForRuntime(created.id);
      expect(decrypted.apiKey).toBe(rawSecret);

      // Production fail-closed when both secrets.key and jwt.secret are missing
      const prodHarness = createHarness({
        useSecretsCrypto: false,
        configValues: { nodeEnv: "production" },
      });
      await expect(
        prodHarness.service.createKey({
          providerId: "openai",
          label: "Prod Without Key",
          apiKey: "sk-prod-shouldfailclosed1234",
        }),
      ).rejects.toThrow(InternalServerErrorException);
    });

    it("supports PATCH updates, inline key rotation, rejects masked echo, and records live RPM/TPM + circuit reset + delete", async () => {
      const { service, rows, auditLogs } = createHarness();
      const t0 = new Date("2026-12-27T06:00:00.000Z");

      const k1 = await service.createKey(
        {
          providerId: "openai",
          label: "Primary Key",
          apiKey: "sk-original-secret-value-1111",
          rpmLimit: 10,
          tpmLimit: 20_000,
          dailyBudgetMicroUsd: 1_000_000,
        },
        ADMIN_USER,
        t0,
      );

      // Reject accidental masked literal echo on rotation
      await expect(
        service.updateKey(k1.id, { apiKey: "sk-***1111" }, ADMIN_USER),
      ).rejects.toThrow(BadRequestException);

      // Reject empty patch
      await expect(service.updateKey(k1.id, {}, ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );

      // Rotate key & adjust weight/limits
      const rotatedSecret = "sk-rotated-brand-new-secret-9999";
      const updated = await service.updateKey(
        k1.id,
        {
          label: "Primary Key Rotated",
          apiKey: rotatedSecret,
          weight: 250,
          priority: 2,
          rpmLimit: 20,
        },
        ADMIN_USER,
        t0,
      );
      expect(updated.label).toBe("Primary Key Rotated");
      expect(updated.keyMask).toBe("sk-***9999");
      expect(updated.keyFingerprint).not.toBe(k1.keyFingerprint);
      expect(updated.weight).toBe(250);
      expect(updated.priority).toBe(2);
      expect(JSON.stringify(updated)).not.toContain(rotatedSecret);
      expect((await service.resolveDecryptedKeyForRuntime(k1.id)).apiKey).toBe(
        rotatedSecret,
      );

      // Record live usage & verify sliding 60s window in listKeys
      await service.recordUsage(k1.id, {
        tokens: 5_000,
        costMicroUsd: 250_000,
        now: t0,
      });
      await service.recordUsage(k1.id, {
        tokens: 3_000,
        costMicroUsd: 150_000,
        now: new Date(t0.getTime() + 10_000),
      });

      const listLive = await service.listKeys(
        { providerId: "openai" },
        new Date(t0.getTime() + 15_000),
      );
      expect(listLive.items).toHaveLength(1);
      expect(listLive.items[0].rpmUsed).toBe(2);
      expect(listLive.items[0].tpmUsed).toBe(8_000);
      expect(listLive.items[0].rpmUtilizationPct).toBe(10); // 2/20 = 10%
      expect(listLive.items[0].tpmUtilizationPct).toBe(40); // 8000/20000 = 40%
      expect(listLive.items[0].dailySpentMicroUsd).toBe(400_000);
      expect(listLive.items[0].dailyBudgetUtilizationPct).toBe(40);
      expect(listLive.providers[0]).toMatchObject({
        providerId: "openai",
        totalKeys: 1,
        healthyKeys: 1,
        totalRpmUsed: 2,
        totalTpmUsed: 8_000,
      });
      expect(JSON.stringify(listLive)).not.toContain(rotatedSecret);
      expect(JSON.stringify(listLive)).not.toContain(rows[0].encryptedApiKey);

      // After 65s, 60s sliding window expires (rpmUsed/tpmUsed -> 0), daily spend persists same UTC day
      const listAfterWindow = await service.listKeys(
        { providerId: "openai" },
        new Date(t0.getTime() + 75_000),
      );
      expect(listAfterWindow.items[0].rpmUsed).toBe(0);
      expect(listAfterWindow.items[0].tpmUsed).toBe(0);
      expect(listAfterWindow.items[0].dailySpentMicroUsd).toBe(400_000);

      // Simulate upstream 429 failure -> immediately opens circuit
      const failed = await service.recordFailure(k1.id, "429", {
        now: new Date(t0.getTime() + 20_000),
      });
      expect(failed?.circuitState).toBe("open");
      expect(failed?.inCooldown).toBe(true);
      expect(failed?.lastErrorCode).toBe("429");

      // Dry-run simulateRoute sees circuit_open without mutating stats
      const simOpen = await service.simulateRoute(
        { providerId: "openai", strategy: "sticky_cache_affinity" },
        new Date(t0.getTime() + 25_000),
      );
      expect(simOpen.exhausted).toBe(true);
      expect(simOpen.skippedKeys[0].reasonCode).toBe("circuit_open");

      // Manual reset-circuit closes circuit & clears cooldown
      const resetRes = await service.resetCircuit(
        k1.id,
        ADMIN_USER,
        new Date(t0.getTime() + 26_000),
      );
      expect(resetRes.reset).toBe(true);
      expect(resetRes.previousCircuitState).toBe("open");
      expect(resetRes.previousConsecutiveFailures).toBe(1);
      expect(resetRes.key.circuitState).toBe("closed");
      expect(resetRes.key.cooldownUntil).toBeNull();
      expect(resetRes.key.consecutiveFailures).toBe(0);

      // Dry-run simulateRoute now succeeds cleanly
      const simClosed = await service.simulateRoute(
        {
          providerId: "openai",
          strategy: "sticky_cache_affinity",
          stickyKey: "session-99",
          estimatedTokens: 1_000,
        },
        new Date(t0.getTime() + 27_000),
      );
      expect(simClosed.exhausted).toBe(false);
      expect(simClosed.selectedKey?.id).toBe(k1.id);
      expect(simClosed.cacheAffinityPreserved).toBe(true);
      expect(JSON.stringify(simClosed)).not.toContain(rotatedSecret);

      // Delete key & verify 404 thereafter
      const deleted = await service.deleteKey(k1.id, ADMIN_USER);
      expect(deleted).toEqual({
        deleted: true,
        id: k1.id,
        providerId: "openai",
        keyMask: "sk-***9999",
        keyFingerprint: updated.keyFingerprint,
      });

      await expect(service.resetCircuit(k1.id, ADMIN_USER)).rejects.toThrow(
        NotFoundException,
      );

      // Verify all 4 audit actions fired with zero secrets
      expect(auditLogs.map((a) => a.action)).toEqual([
        LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.create,
        LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.update,
        LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.resetCircuit,
        LLM_CREDENTIAL_POOL_AUDIT_ACTIONS.delete,
      ]);
      expect(JSON.stringify(auditLogs)).not.toContain(rotatedSecret);
      expect(JSON.stringify(auditLogs)).not.toContain(
        "sk-original-secret-value-1111",
      );
    });
  });
});
