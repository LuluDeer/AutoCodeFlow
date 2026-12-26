import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { Repository } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AiProviderHealthService } from "../../../ai/ai-provider-health";
import type { AiService } from "../../../ai/ai.service";
import type { SystemConfigService } from "../../../config/config.service";
import type { LlmGatewayAliasService } from "../../../llm-gateway/llm-gateway-alias.service";
import type { LlmGatewayRoutingService } from "../../../llm-gateway/llm-gateway-routing.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentSessionModelPreference } from "../entities/agent-session-model-preference.entity";
import {
  MODEL_SELECTOR_POLICY_CONFIG_KEY,
  type SafeProviderView,
} from "../model-catalog.util";
import { SessionModelPreferenceService } from "../session-model-preference.service";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";

const ALICE: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeHarness(overrides?: {
  providers?: SafeProviderView[];
  activeRoute?: { provider: string; model: string };
  aliasMap?: Record<string, { providerId: string; model: string }>;
  capabilities?: Record<
    string,
    { contextWindow: number | null; visionSupported: boolean }
  >;
  cooledDown?: string[];
  policyJson?: string | null;
  sessionContext?: Record<string, unknown> | null;
  assignedToUserId?: number | null;
}) {
  const store = new Map<string, AgentSessionModelPreference>();
  const prefsRepo = {
    findOne: jest.fn(async ({ where }: { where: { sessionId: string } }) => {
      const row = store.get(where.sessionId);
      return row ? { ...row } : null;
    }),
    create: jest.fn(
      (input: Partial<AgentSessionModelPreference>) =>
        ({ ...input }) as AgentSessionModelPreference,
    ),
    upsert: jest.fn(async (entity: AgentSessionModelPreference) => {
      store.set(entity.sessionId, { ...entity });
      return { identifiers: [{ sessionId: entity.sessionId }] };
    }),
    update: jest.fn(
      async (
        criteria: { sessionId: string },
        patch: Partial<AgentSessionModelPreference>,
      ) => {
        const existing = store.get(criteria.sessionId);
        if (!existing) return { affected: 0 };
        store.set(criteria.sessionId, { ...existing, ...patch });
        return { affected: 1 };
      },
    ),
    delete: jest.fn(async (criteria: { sessionId: string }) => {
      const existed = store.delete(criteria.sessionId);
      return { affected: existed ? 1 : 0 };
    }),
  } as unknown as Repository<AgentSessionModelPreference>;

  const sessionRecord = {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: overrides?.assignedToUserId ?? null,
    contextJson: overrides?.sessionContext ?? null,
  };

  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (id !== SESSION_ID) {
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      }
      return sessionRecord;
    }),
    findById: jest.fn(async (id: string) =>
      id === SESSION_ID ? sessionRecord : null,
    ),
  } as unknown as AgentSessionService;

  const providers: SafeProviderView[] = overrides?.providers ?? [
    {
      id: "openai",
      label: "OpenAI 兼容端点",
      transport: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      maxTokens: 4096,
      timeoutMs: 60000,
      supportsVideo: false,
      enabled: true,
      hasApiKey: true,
      legacy: false,
      deniedForUse: false,
      allowedModels: ["gpt-4o-mini", "o3-mini"],
    },
    {
      id: "qwen",
      label: "通义千问",
      transport: "openai",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-vl-max",
      maxTokens: 8192,
      timeoutMs: 120000,
      supportsVideo: true,
      enabled: true,
      hasApiKey: true,
      legacy: false,
      deniedForUse: false,
    },
    {
      id: "disabled-vendor",
      label: "已禁用厂商",
      transport: "openai",
      baseUrl: "https://disabled.example.com/v1",
      model: "secret-model",
      maxTokens: 4096,
      timeoutMs: 60000,
      supportsVideo: false,
      enabled: false,
      hasApiKey: true,
      legacy: false,
      deniedForUse: false,
    },
  ];

  const ai = {
    listProviderViews: jest.fn(async () => ({ providers, errors: [] })),
    getActiveRoute: jest.fn(
      async () =>
        overrides?.activeRoute ?? { provider: "qwen", model: "qwen-vl-max" },
    ),
  } as unknown as AiService;

  const aliasMap = overrides?.aliasMap ?? {
    fast: { providerId: "openai", model: "gpt-4o-mini" },
    balanced: { providerId: "qwen", model: "qwen-vl-max" },
    reasoning: { providerId: "openai", model: "o3-mini" },
  };
  const aliasService = {
    readAliasMap: jest.fn(async () => aliasMap),
  } as unknown as LlmGatewayAliasService;

  const capabilities = overrides?.capabilities ?? {
    "openai/gpt-4o-mini": { contextWindow: 128000, visionSupported: false },
    "openai/o3-mini": { contextWindow: 200000, visionSupported: false },
    "qwen/qwen-vl-max": { contextWindow: 32768, visionSupported: true },
  };
  const routingService = {
    readCapabilities: jest.fn(async () => capabilities),
    assessTarget: jest.fn(async (providerId: string | null, model: string) => {
      const cap = capabilities[`${providerId}/${model}`];
      if (cap && cap.visionSupported === false) {
        return { eligible: false, reason: "vision-unsupported" };
      }
      return { eligible: true, reason: null };
    }),
  } as unknown as LlmGatewayRoutingService;

  const cooledSet = new Set(overrides?.cooledDown ?? []);
  const providerHealth = {
    cooledDownIds: jest.fn(async (ids: readonly string[]) => {
      return new Set(ids.filter((id) => cooledSet.has(id)));
    }),
  } as unknown as AiProviderHealthService;

  const systemConfig = {
    findOne: jest.fn(async (key: string) => {
      if (
        key === MODEL_SELECTOR_POLICY_CONFIG_KEY &&
        overrides?.policyJson != null
      ) {
        return { key, value: overrides.policyJson };
      }
      throw new Error("CONFIG_ITEM_NOT_FOUND");
    }),
  } as unknown as SystemConfigService;

  const service = new SessionModelPreferenceService(
    prefsRepo,
    sessions,
    ai,
    aliasService,
    routingService,
    providerHealth,
    systemConfig,
  );

  return { service, store, providers, cooledSet, routingService };
}

describe("SessionModelPreferenceService", () => {
  it("listAvailableModels 返回健康模型与标准档位、能力标签且不泄露密钥或连接地址", async () => {
    const { service } = makeHarness({ cooledDown: ["openai"] });
    const res = await service.listAvailableModels(ALICE);

    expect(res.models.map((m) => `${m.provider}/${m.model}`)).toEqual([
      "openai/gpt-4o-mini",
      "openai/o3-mini",
      "qwen/qwen-vl-max",
    ]);
    expect(
      res.models.find((m) => m.provider === "disabled-vendor"),
    ).toBeUndefined();

    const qwen = res.models.find((m) => m.provider === "qwen")!;
    expect(qwen.healthy).toBe(true);
    expect(qwen.isDefault).toBe(true);
    expect(qwen.capabilities).toEqual({
      vision: true,
      tools: true,
      contextWindow: 32768,
      tier: "balanced",
    });

    const o3 = res.models.find((m) => m.model === "o3-mini")!;
    expect(o3.healthy).toBe(false);
    expect(o3.inCooldown).toBe(true);
    expect(o3.capabilities.tier).toBe("reasoning");

    const fastAlias = res.aliases.find((a) => a.alias === "fast")!;
    expect(fastAlias.configured).toBe(true);
    expect(fastAlias.healthy).toBe(false);
    expect(fastAlias.target).toEqual({
      provider: "openai",
      providerLabel: "OpenAI 兼容端点",
      model: "gpt-4o-mini",
    });

    // 安全守卫：序列化结果不得出现密钥字段或内部 baseUrl
    const raw = JSON.stringify(res);
    expect(raw).not.toContain("apiKey");
    expect(raw).not.toContain("hasApiKey");
    expect(raw).not.toContain("baseUrl");
    expect(raw).not.toContain("https://api.openai.com");
  });

  it("listAvailableModels 支持企业策略与员工级范围收紧", async () => {
    const policy = JSON.stringify({
      allowedAliases: ["fast", "balanced"],
      employeeOverrides: {
        [EMPLOYEE_ID]: {
          allowedProviders: ["qwen"],
        },
      },
    });
    const { service } = makeHarness({ policyJson: policy });

    const res = await service.listAvailableModels(ALICE, EMPLOYEE_ID);
    expect(res.restrictedByPolicy).toBe(true);
    expect(res.aliases.map((a) => a.alias)).toEqual(["fast", "balanced"]);
    expect(res.aliases.find((a) => a.alias === "fast")?.configured).toBe(false);
    expect(res.models.map((m) => `${m.provider}/${m.model}`)).toEqual([
      "qwen/qwen-vl-max",
    ]);
  });

  it("严格校验会话属主或 ADMIN，并在写面落 ownership 断言证据", async () => {
    const { service } = makeHarness({ assignedToUserId: BOB.id });

    // 非属主且为只读交接接收人：可读，但写操作 404 拒绝
    const readByAssignee = await service.getPreference(SESSION_ID, BOB);
    expect(readByAssignee.isDefault).toBe(true);

    await expect(
      service.setPreference(SESSION_ID, { alias: "fast" }, BOB),
    ).rejects.toThrow(NotFoundException);

    // 属主写入成功且记录 ownership 证据
    const assertedOnSet = await runOwnershipScope(async () => {
      const saved = await service.setPreference(
        SESSION_ID,
        { alias: "reasoning" },
        ALICE,
      );
      expect(saved.alias).toBe("reasoning");
      expect(saved.provider).toBeNull();
      expect(saved.model).toBeNull();
      expect(saved.updatedBy).toBe("user:alice");
      expect(saved.isDefault).toBe(false);
      return hasOwnershipAssertion("agent-session-model-preference", "write");
    });
    expect(assertedOnSet).toBe(true);

    // ADMIN 可清除他人会话偏好且记录 ownership 证据
    const assertedOnClear = await runOwnershipScope(async () => {
      const cleared = await service.clearPreference(SESSION_ID, ADMIN);
      expect(cleared).toEqual({
        sessionId: SESSION_ID,
        cleared: true,
        hadPreference: true,
      });
      return hasOwnershipAssertion("agent-session-model-preference", "write");
    });
    expect(assertedOnClear).toBe(true);
  });

  it("setPreference 对非法、禁用或互斥参数返回 400", async () => {
    const { service } = makeHarness();

    await expect(
      service.setPreference(
        SESSION_ID,
        { provider: "disabled-vendor", model: "secret-model" },
        ALICE,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.setPreference(
        SESSION_ID,
        { alias: "fast", provider: "qwen", model: "qwen-vl-max" },
        ALICE,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.setPreference(SESSION_ID, { provider: "qwen" }, ALICE),
    ).rejects.toThrow(BadRequestException);

    await expect(service.setPreference(SESSION_ID, {}, ALICE)).rejects.toThrow(
      BadRequestException,
    );
  });

  it("resolveEffectiveModelForSession 优先命中健康且合规的会话偏好", async () => {
    const { service } = makeHarness();
    await service.setPreference(SESSION_ID, { alias: "reasoning" }, ALICE);

    const resolved = await service.resolveEffectiveModelForSession(SESSION_ID, {
      tools: true,
    });
    expect(resolved).toEqual({
      provider: "openai",
      model: "o3-mini",
      providerRef: "openai/o3-mini",
      source: "session_alias",
      alias: "reasoning",
      fallbackTriggered: false,
      fallbackReason: null,
    });
  });

  it("resolveEffectiveModelForSession 在视觉能力不满足或 Provider 不健康时自动回落并记录 lastFallbackReason", async () => {
    const { service, store, cooledSet } = makeHarness();
    await service.setPreference(
      SESSION_ID,
      { provider: "openai", model: "gpt-4o-mini" },
      ALICE,
    );

    // 场景 1：请求需要视觉，但 gpt-4o-mini 登记为 visionSupported=false → 回落 balanced（qwen-vl-max）
    const visionFallback = await service.resolveEffectiveModelForSession(
      SESSION_ID,
      { vision: true },
    );
    expect(visionFallback.fallbackTriggered).toBe(true);
    expect(visionFallback.provider).toBe("qwen");
    expect(visionFallback.model).toBe("qwen-vl-max");
    expect(visionFallback.source).toBe("fallback_alias");
    expect(visionFallback.alias).toBe("balanced");
    expect(visionFallback.fallbackReason).toContain("vision");
    expect(store.get(SESSION_ID)?.lastFallbackReason).toContain("vision");

    // 场景 2：openai 进入冷却熔断 → 回落 balanced 并覆盖留痕原因
    cooledSet.add("openai");
    const healthFallback =
      await service.resolveEffectiveModelForSession(SESSION_ID);
    expect(healthFallback.fallbackTriggered).toBe(true);
    expect(healthFallback.provider).toBe("qwen");
    expect(healthFallback.model).toBe("qwen-vl-max");
    expect(healthFallback.fallbackReason).toBe(
      "provider_unhealthy:openai:in_cooldown",
    );
    expect(store.get(SESSION_ID)?.lastFallbackReason).toBe(
      "provider_unhealthy:openai:in_cooldown",
    );
  });
});
