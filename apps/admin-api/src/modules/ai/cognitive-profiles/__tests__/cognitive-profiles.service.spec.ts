import "reflect-metadata";
import {
  BadRequestException,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import type { SystemConfigService } from "../../../config/config.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { ProviderViewWithDeny } from "../../ai-egress.util";
import type { AiProviderEntry } from "../../ai-providers";
import type { AiService } from "../../ai.service";
import { CognitiveProfilesController } from "../cognitive-profiles.controller";
import { CognitiveProfilesService } from "../cognitive-profiles.service";
import {
  COGNITIVE_MODEL_SLOTS,
  DEFAULT_COGNITIVE_PROFILES_CONFIG,
  parseModelRef,
} from "../cognitive-profiles.types";
import {
  ResolveCognitiveSlotDto,
  UpdateCognitiveProfilesDto,
} from "../dto/cognitive-profiles.dto";

type ProviderView = AiProviderEntry & ProviderViewWithDeny;

function createHarness(opts?: {
  store?: Record<string, string>;
  providers?: ProviderView[];
  auditThrows?: boolean;
}) {
  const store: Record<string, string> = { ...(opts?.store ?? {}) };
  const listeners = new Set<(key?: string) => void>();
  const auditLogs: AuditLogPayload[] = [];

  const systemConfig = {
    findOne: jest.fn(async (key: string) => {
      if (!(key in store)) {
        throw new Error(`CONFIG_ITEM_NOT_FOUND: ${key}`);
      }
      return { key, value: store[key] };
    }),
    upsert: jest.fn(async (dto: { key: string; value: string }) => {
      store[dto.key] = dto.value;
      return { key: dto.key, value: dto.value };
    }),
    registerInvalidationListener: jest.fn((cb: (key?: string) => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    }),
  };

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (opts?.auditThrows) {
        throw new Error("audit db temporarily unavailable");
      }
      auditLogs.push(payload);
    }),
  };

  const ai = opts?.providers
    ? {
        listProviderViews: jest.fn(async () => ({
          providers: opts.providers ?? [],
          errors: [],
        })),
      }
    : undefined;

  const service = new CognitiveProfilesService(
    systemConfig as unknown as SystemConfigService,
    audit as unknown as AuditService,
    ai as unknown as AiService | undefined,
  );

  const emitInvalidation = (key?: string) => {
    for (const cb of [...listeners]) {
      cb(key);
    }
  };

  return {
    service,
    store,
    systemConfig,
    audit,
    auditLogs,
    ai,
    listeners,
    emitInvalidation,
  };
}

describe("CognitiveProfilesService", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("defaults & admin view", () => {
    it("returns sensible defaults when system_configs has no persisted row", async () => {
      const { service } = createHarness({
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "qwen", model: "qwen-turbo" },
            reasoning: { providerId: "openai", model: "o3-mini" },
          }),
        },
      });

      const view = await service.getAdminView();

      expect(view.config).toEqual(DEFAULT_COGNITIVE_PROFILES_CONFIG);
      expect(view.config.slots.planner.strategy).toBe("primary");
      expect(view.config.slots.verifier.strategy).toBe("primary");
      expect(view.config.slots.auto_review).toEqual({
        strategy: "primary",
        reasoningEffort: "high",
        allowDowngrade: false,
      });

      for (const auxSlot of [
        "compaction",
        "session_title",
        "timeline_summary",
      ] as const) {
        expect(view.config.slots[auxSlot]).toEqual({
          strategy: "default_auxiliary",
          reasoningEffort: "low",
        });
      }

      expect(view.slots).toHaveLength(COGNITIVE_MODEL_SLOTS.length);
      const autoReviewMeta = view.slots.find((s) => s.slot === "auto_review");
      expect(autoReviewMeta?.safetyFloor).toBe(
        "primary_unless_explicit_downgrade",
      );
      expect(view.safetyDefaults.safetyFloorSlots).toEqual(["auto_review"]);
      expect(view.safetyDefaults.autoReviewRequiresExplicitDowngrade).toBe(
        true,
      );
      expect(view.configuredAliases).toEqual({
        fast: { providerId: "qwen", model: "qwen-turbo" },
        reasoning: { providerId: "openai", model: "o3-mini" },
      });
      expect(view.configFingerprint).toMatch(/^[a-f0-9]{16}$/);
    });

    it("parses provider:model, provider/model#effort, and colon-bearing Ollama model names", () => {
      expect(parseModelRef("openai:gpt-5")).toEqual({
        providerId: "openai",
        model: "gpt-5",
      });
      expect(parseModelRef("anthropic:claude-sonnet-4-5#high")).toEqual({
        providerId: "anthropic",
        model: "claude-sonnet-4-5",
        reasoningEffort: "high",
      });
      expect(parseModelRef("ollama/llama3:8b#low")).toEqual({
        providerId: "ollama",
        model: "llama3:8b",
        reasoningEffort: "low",
      });
      expect(parseModelRef("ollama:llama3:8b")).toEqual({
        providerId: "ollama",
        model: "llama3:8b",
      });
      expect(parseModelRef("gpt-5")).toEqual({
        providerId: null,
        model: "gpt-5",
      });
      expect(parseModelRef("")).toBeNull();
    });
  });

  describe("auto_review safety floor", () => {
    it("refuses saving auto_review downgrade to default_auxiliary, alias, or explicit without allowDowngrade=true", async () => {
      const { service, systemConfig } = createHarness();

      for (const badPolicy of [
        { strategy: "default_auxiliary" as const },
        { strategy: "alias" as const, aliasKey: "fast" },
        {
          strategy: "explicit" as const,
          providerId: "openai",
          model: "gpt-4o-mini",
        },
        {
          strategy: "alias" as const,
          aliasKey: "fast",
          allowDowngrade: false,
        },
      ]) {
        await expect(
          service.saveConfig({ slots: { auto_review: badPolicy } }),
        ).rejects.toMatchObject({
          errorCode: ErrorCode.VALIDATION_FAILED,
        });
      }

      expect(systemConfig.upsert).not.toHaveBeenCalled();
    });

    it("allows saving auto_review downgrade only when allowDowngrade=true, and does not silently inherit allowDowngrade on later updates", async () => {
      const { service } = createHarness();

      const saved = await service.saveConfig({
        slots: {
          auto_review: {
            strategy: "alias",
            aliasKey: "balanced",
            reasoningEffort: "medium",
            allowDowngrade: true,
          },
        },
      });
      expect(saved.config.slots.auto_review).toEqual({
        strategy: "alias",
        aliasKey: "balanced",
        reasoningEffort: "medium",
        allowDowngrade: true,
      });

      // 再次更新 auto_review 若省略 allowDowngrade=true，必须重新被拦截
      await expect(
        service.saveConfig({
          slots: {
            auto_review: {
              strategy: "default_auxiliary",
            },
          },
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.VALIDATION_FAILED,
      });
      await expect(
        service.saveConfig({
          slots: {
            auto_review: {
              strategy: "default_auxiliary",
            },
          },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("blocks employeeProfileOverrides from downgrading auto_review without allowDowngrade=true during resolveSlot", async () => {
      const { service } = createHarness({
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "qwen", model: "qwen-turbo" },
          }),
        },
      });

      const blocked = await service.resolveSlot("auto_review", {
        primaryModelRef: "openai:gpt-5",
        employeeProfileOverrides: {
          auto_review: {
            strategy: "alias",
            aliasKey: "fast",
          },
        },
      });

      expect(blocked.safetyFloorEnforced).toBe(true);
      expect(blocked.effectiveStrategy).toBe("primary");
      expect(blocked.resolvedTargetKind).toBe("primary");
      expect(blocked.providerId).toBe("openai");
      expect(blocked.model).toBe("gpt-5");
      expect(blocked.modelRef).toBe("openai:gpt-5");
      expect(
        blocked.notes.some((n) => n.includes("Safety floor blocked")),
      ).toBe(true);

      // 当显式传入 allowDowngrade=true 时允许降级
      const explicitAllowed = await service.resolveSlot("auto_review", {
        primaryModelRef: "openai:gpt-5",
        employeeProfileOverrides: {
          auto_review: {
            strategy: "alias",
            aliasKey: "fast",
            reasoningEffort: "low",
            allowDowngrade: true,
          },
        },
      });

      expect(explicitAllowed.safetyFloorEnforced).toBe(false);
      expect(explicitAllowed.source).toBe("employee_override");
      expect(explicitAllowed.effectiveStrategy).toBe("alias");
      expect(explicitAllowed.allowDowngrade).toBe(true);
      expect(explicitAllowed.providerId).toBe("qwen");
      expect(explicitAllowed.model).toBe("qwen-turbo");
      expect(explicitAllowed.modelRef).toBe("qwen:qwen-turbo");
    });

    it("coerces manually tampered DB config for auto_review back to primary safety floor", async () => {
      const { service } = createHarness({
        store: {
          [CognitiveProfilesService.CONFIG_KEY]: JSON.stringify({
            version: 1,
            defaultAuxiliary: { strategy: "alias", aliasKey: "fast" },
            slots: {
              auto_review: { strategy: "default_auxiliary" },
            },
          }),
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "qwen", model: "qwen-turbo" },
          }),
        },
      });

      const resolved = await service.resolveSlot("auto_review", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(resolved.effectiveStrategy).toBe("primary");
      expect(resolved.providerId).toBe("openai");
      expect(resolved.model).toBe("gpt-5");
      expect(resolved.allowDowngrade).toBe(false);
    });
  });

  describe("resolution precedence & fallback behavior", () => {
    it("follows employeeOverride -> orgSlotPolicy -> default_auxiliary -> primary precedence cleanly", async () => {
      const { service } = createHarness({
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "qwen", model: "qwen-turbo" },
            reasoning: { providerId: "openai", model: "o3-mini" },
          }),
        },
      });

      // 1. 默认 auxiliary 槽位（session_title）解析到 default_auxiliary -> alias: fast
      const defaultAux = await service.resolveSlot("session_title", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(defaultAux.source).toBe("default_slot_policy");
      expect(defaultAux.configuredStrategy).toBe("default_auxiliary");
      expect(defaultAux.effectiveStrategy).toBe("default_auxiliary");
      expect(defaultAux.resolvedTargetKind).toBe("alias");
      expect(defaultAux.aliasKey).toBe("fast");
      expect(defaultAux.providerId).toBe("qwen");
      expect(defaultAux.model).toBe("qwen-turbo");
      expect(defaultAux.providerRef).toBe("qwen/qwen-turbo#low");
      expect(defaultAux.reasoningEffort).toBe("low");
      expect(defaultAux.fallbackTriggered).toBe(false);

      // 2. 组织级保存覆盖（orgSlotPolicy）高于默认基线
      await service.saveConfig({
        slots: {
          planner: {
            strategy: "alias",
            aliasKey: "reasoning",
            reasoningEffort: "high",
          },
          session_title: {
            strategy: "explicit",
            model: "openai:gpt-4.1-nano",
            reasoningEffort: "low",
          },
        },
      });

      const orgPlanner = await service.resolveSlot("planner", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(orgPlanner.source).toBe("org_slot_policy");
      expect(orgPlanner.effectiveStrategy).toBe("alias");
      expect(orgPlanner.providerId).toBe("openai");
      expect(orgPlanner.model).toBe("o3-mini");
      expect(orgPlanner.providerRef).toBe("openai/o3-mini#high");

      const orgTitle = await service.resolveSlot("session_title", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(orgTitle.source).toBe("org_slot_policy");
      expect(orgTitle.effectiveStrategy).toBe("explicit");
      expect(orgTitle.providerId).toBe("openai");
      expect(orgTitle.model).toBe("gpt-4.1-nano");

      // 3. 员工级覆盖（employeeProfileOverrides）高于组织级策略
      const empTitle = await service.resolveSlot("session_title", {
        primaryModelRef: "openai:gpt-5",
        employeeProfileOverrides: {
          session_title: {
            strategy: "explicit",
            providerId: "anthropic",
            model: "claude-haiku-4-5",
            reasoningEffort: "low",
          },
        },
      });
      expect(empTitle.source).toBe("employee_override");
      expect(empTitle.effectiveStrategy).toBe("explicit");
      expect(empTitle.providerId).toBe("anthropic");
      expect(empTitle.model).toBe("claude-haiku-4-5");
      expect(empTitle.modelRef).toBe("anthropic:claude-haiku-4-5");
    });

    it("falls back safely to primary when gateway alias is unconfigured or cyclic", async () => {
      const { service, store } = createHarness({
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "balanced", model: "x" },
            balanced: { providerId: "fast", model: "y" },
          }),
        },
      });

      // 环状别名不崩溃，回落 primary
      const cyclic = await service.resolveSlot("compaction", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(cyclic.fallbackTriggered).toBe(true);
      expect(cyclic.fallbackReason).toBe("alias_chain_invalid");
      expect(cyclic.effectiveStrategy).toBe("primary");
      expect(cyclic.providerId).toBe("openai");
      expect(cyclic.model).toBe("gpt-5");

      // 未配置别名同样安全回落 primary
      delete store["llmGateway.aliases"];
      service.invalidateAliasCache();
      const missing = await service.resolveSlot("timeline_summary", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(missing.fallbackTriggered).toBe(true);
      expect(missing.fallbackReason).toBe(
        "default_auxiliary_alias_not_configured",
      );
      expect(missing.effectiveStrategy).toBe("primary");
      expect(missing.modelRef).toBe("openai:gpt-5");
    });

    it("blocks deniedForUse providers on save and falls back on disabled/denied providers during resolve", async () => {
      const providers: ProviderView[] = [
        {
          id: "blocked-prov",
          label: "Blocked",
          transport: "openai",
          baseUrl: "https://blocked.invalid/v1",
          model: "b-1",
          maxTokens: 4096,
          timeoutMs: 30000,
          supportsVideo: false,
          enabled: true,
          hasApiKey: true,
          legacy: false,
          deniedForUse: true,
        },
        {
          id: "disabled-prov",
          label: "Disabled",
          transport: "openai",
          baseUrl: "https://disabled.invalid/v1",
          model: "d-1",
          maxTokens: 4096,
          timeoutMs: 30000,
          supportsVideo: false,
          enabled: false,
          hasApiKey: true,
          legacy: false,
          deniedForUse: false,
        },
      ];

      const { service } = createHarness({
        providers,
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "disabled-prov", model: "d-1" },
          }),
        },
      });

      await expect(
        service.saveConfig({
          slots: {
            compaction: {
              strategy: "explicit",
              providerId: "blocked-prov",
              model: "b-1",
            },
          },
        }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });

      const resolved = await service.resolveSlot("compaction", {
        primaryModelRef: "openai:gpt-5",
      });
      expect(resolved.fallbackTriggered).toBe(true);
      expect(resolved.fallbackReason).toBe("provider_disabled");
      expect(resolved.modelRef).toBe("openai:gpt-5");
    });

    it("supports unsaved defaultAuxiliaryOverride dry-run preview without mutating persisted config", async () => {
      const { service, systemConfig } = createHarness();

      const preview = await service.resolveSlot("session_title", {
        primaryModelRef: "openai:gpt-5",
        defaultAuxiliaryOverride: {
          strategy: "explicit",
          providerId: "qwen",
          model: "qwen-flash",
          reasoningEffort: "low",
        },
      });

      expect(preview.effectiveStrategy).toBe("default_auxiliary");
      expect(preview.resolvedTargetKind).toBe("explicit");
      expect(preview.providerId).toBe("qwen");
      expect(preview.model).toBe("qwen-flash");
      expect(systemConfig.upsert).not.toHaveBeenCalled();
    });
  });

  describe("caching, cross-instance invalidation & audit logging", () => {
    it("caches config for 5s TTL and evicts immediately on cross-instance invalidation", async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2026-12-26T20:00:00.000Z"));

      const { service, store, systemConfig, emitInvalidation, listeners } =
        createHarness({
          store: {
            [CognitiveProfilesService.CONFIG_KEY]: JSON.stringify({
              ...DEFAULT_COGNITIVE_PROFILES_CONFIG,
              defaultAuxiliary: {
                strategy: "explicit",
                providerId: "qwen",
                model: "qwen-turbo",
                reasoningEffort: "low",
              },
            }),
          },
        });

      service.onModuleInit();
      expect(listeners.size).toBe(1);

      const first = await service.getConfig();
      const second = await service.getConfig();
      expect(first.config.defaultAuxiliary.model).toBe("qwen-turbo");
      expect(second.config.defaultAuxiliary.model).toBe("qwen-turbo");
      expect(systemConfig.findOne).toHaveBeenCalledTimes(1);

      // 远端实例修改了 DB，但无关配置键的失效广播不逐出本缓存
      store[CognitiveProfilesService.CONFIG_KEY] = JSON.stringify({
        ...DEFAULT_COGNITIVE_PROFILES_CONFIG,
        defaultAuxiliary: {
          strategy: "explicit",
          providerId: "openai",
          model: "gpt-4.1-mini",
          reasoningEffort: "low",
        },
      });
      emitInvalidation("unrelated.key");
      const stillCached = await service.getConfig();
      expect(stillCached.config.defaultAuxiliary.model).toBe("qwen-turbo");
      expect(systemConfig.findOne).toHaveBeenCalledTimes(1);

      // 收到对应键的跨实例失效广播 -> 立即逐出并读到新值
      emitInvalidation(CognitiveProfilesService.CONFIG_KEY);
      const afterInvalidation = await service.getConfig();
      expect(afterInvalidation.config.defaultAuxiliary.model).toBe(
        "gpt-4.1-mini",
      );
      expect(systemConfig.findOne).toHaveBeenCalledTimes(2);

      // 超过 5s TTL 自动过期重载
      store[CognitiveProfilesService.CONFIG_KEY] = JSON.stringify({
        ...DEFAULT_COGNITIVE_PROFILES_CONFIG,
        defaultAuxiliary: {
          strategy: "explicit",
          providerId: "qwen",
          model: "qwen-flash",
          reasoningEffort: "low",
        },
      });
      jest.advanceTimersByTime(CognitiveProfilesService.CACHE_TTL_MS + 1);
      const afterTtl = await service.getConfig();
      expect(afterTtl.config.defaultAuxiliary.model).toBe("qwen-flash");
      expect(systemConfig.findOne).toHaveBeenCalledTimes(3);

      // 销毁时正确注销监听
      service.onModuleDestroy();
      expect(listeners.size).toBe(0);
    });

    it("writes append-only audit log on saveConfig and tolerates audit errors", async () => {
      const { service, auditLogs, systemConfig } = createHarness();

      const updated = await service.saveConfig(
        {
          slots: {
            planner: {
              strategy: "alias",
              aliasKey: "reasoning",
              reasoningEffort: "high",
            },
          },
        },
        { userId: 7, username: "admin-alice", ip: "10.0.0.9" },
      );

      expect(systemConfig.upsert).toHaveBeenCalledTimes(1);
      expect(auditLogs).toHaveLength(1);
      expect(auditLogs[0]).toMatchObject({
        action: CognitiveProfilesService.AUDIT_ACTION_UPDATE,
        resource: CognitiveProfilesService.AUDIT_RESOURCE,
        resourceId: CognitiveProfilesService.CONFIG_KEY,
        userId: 7,
        username: "admin-alice",
        ip: "10.0.0.9",
        result: "success",
      });
      expect(auditLogs[0].detail?.changedSlots).toEqual(["planner"]);
      expect(auditLogs[0].detail?.configFingerprint).toBe(
        updated.configFingerprint,
      );

      // 审计库短时异常不阻断已落库的配置更新
      const degraded = createHarness({ auditThrows: true });
      const res = await degraded.service.saveConfig({
        slots: {
          compaction: {
            strategy: "explicit",
            providerId: "qwen",
            model: "qwen-turbo",
          },
        },
      });
      expect(res.config.slots.compaction.model).toBe("qwen-turbo");
    });

    it("bypasses 5s cache on saveConfig, serializes under withAdvisoryLock when available, and invalidates cache after commit", async () => {
      const { service, store, systemConfig } = createHarness();

      // 1. Prime 5s cache with initial default config
      const initial = await service.getConfig();
      expect(initial.config.slots.planner.strategy).toBe("primary");
      expect(systemConfig.findOne).toHaveBeenCalledTimes(1);

      // 2. Simulate another instance updating `verifier` directly in DB during the 5s cache window
      const externalConfig = structuredClone(DEFAULT_COGNITIVE_PROFILES_CONFIG);
      externalConfig.slots.verifier = {
        strategy: "alias",
        aliasKey: "reasoning",
        reasoningEffort: "high",
      };
      store[CognitiveProfilesService.CONFIG_KEY] =
        JSON.stringify(externalConfig);

      // Attach advisory lock support on systemConfig mock
      let lockCalls = 0;
      (
        systemConfig as unknown as {
          withAdvisoryLock: (
            key: string,
            run: (
              read: (
                k: string,
              ) => Promise<{ key: string; value: string } | null>,
            ) => Promise<unknown>,
          ) => Promise<unknown>;
        }
      ).withAdvisoryLock = jest.fn(async (_key, run) => {
        lockCalls += 1;
        return run(async (k) =>
          k in store ? { key: k, value: store[k] } : null,
        );
      });

      // 3. Save a different slot (`planner`) within the 5s TTL — must read fresh DB state and preserve `verifier`
      const saved = await service.saveConfig({
        slots: {
          planner: {
            strategy: "alias",
            aliasKey: "fast",
            reasoningEffort: "medium",
          },
        },
      });

      expect(lockCalls).toBe(1);
      expect(saved.config.slots.planner.strategy).toBe("alias");
      expect(saved.config.slots.planner.aliasKey).toBe("fast");
      // External write to `verifier` MUST NOT be clobbered by stale cached v1
      expect(saved.config.slots.verifier).toEqual({
        strategy: "alias",
        aliasKey: "reasoning",
        reasoningEffort: "high",
      });

      // 4. Cache must have been invalidated after commit so next getConfig() hits store
      const callsBeforeRead = systemConfig.findOne.mock.calls.length;
      const fresh = await service.getConfig();
      expect(systemConfig.findOne.mock.calls.length).toBe(callsBeforeRead + 1);
      expect(fresh.config.slots.verifier.aliasKey).toBe("reasoning");
    });
  });

  describe("controller auth metadata & DTO validation", () => {
    it("declares ADMIN-only JWT guards with zero @Public or @WriteGuard conflicts", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, CognitiveProfilesController),
      ).toBe("ai/cognitive-profiles");
      expect(
        Reflect.getMetadata(GUARDS_METADATA, CognitiveProfilesController),
      ).toContain(JwtAuthGuard);
      expect(
        Reflect.getMetadata(ROLES_KEY, CognitiveProfilesController),
      ).toEqual([UserRole.ADMIN]);
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, CognitiveProfilesController),
      ).toBeUndefined();

      const proto = CognitiveProfilesController.prototype;
      const expectedRoutes: Array<{
        handler: keyof CognitiveProfilesController;
        method: RequestMethod;
        path: string;
      }> = [
        { handler: "getProfiles", method: RequestMethod.GET, path: "/" },
        { handler: "updateProfiles", method: RequestMethod.PUT, path: "/" },
        {
          handler: "resolveSlot",
          method: RequestMethod.POST,
          path: "resolve",
        },
      ];

      for (const route of expectedRoutes) {
        const fn = proto[route.handler];
        expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(route.method);
        expect(Reflect.getMetadata(PATH_METADATA, fn)).toBe(route.path);
        expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual([UserRole.ADMIN]);
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, fn)).toBeUndefined();
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, fn)).toBeUndefined();
      }
    });

    it("delegates controller calls cleanly and extracts forwarded IP for audit", async () => {
      const { service, auditLogs } = createHarness({
        store: {
          "llmGateway.aliases": JSON.stringify({
            fast: { providerId: "qwen", model: "qwen-turbo" },
          }),
        },
      });
      const controller = new CognitiveProfilesController(service);

      const initial = await controller.getProfiles();
      expect(initial.slots).toHaveLength(COGNITIVE_MODEL_SLOTS.length);

      await controller.updateProfiles(
        {
          slots: {
            verifier: {
              strategy: "alias",
              aliasKey: "reasoning",
              reasoningEffort: "high",
            },
          },
        },
        {
          id: 42,
          username: "sec-admin",
          email: "sec-admin@example.com",
          role: UserRole.ADMIN,
          isActive: true,
        },
        {
          ip: "127.0.0.1",
          headers: { "x-forwarded-for": "203.0.113.8, 10.0.0.1" },
        },
      );
      expect(auditLogs[0]?.userId).toBe(42);
      expect(auditLogs[0]?.username).toBe("sec-admin");
      expect(auditLogs[0]?.ip).toBe("203.0.113.8");

      const preview = await controller.resolveSlot({
        slot: "session_title",
        primaryModelRef: "openai:gpt-5",
      });
      expect(preview.providerId).toBe("qwen");
      expect(preview.model).toBe("qwen-turbo");
    });

    it("enforces strict DTO validation under global whitelist + forbidNonWhitelisted pipe", async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      const validUpdate = await pipe.transform(
        {
          defaultAuxiliary: {
            strategy: "alias",
            aliasKey: "fast",
            reasoningEffort: "low",
          },
          slots: {
            compaction: {
              strategy: "default_auxiliary",
              reasoningEffort: "low",
            },
          },
        },
        { type: "body", metatype: UpdateCognitiveProfilesDto },
      );
      expect(validUpdate).toBeInstanceOf(UpdateCognitiveProfilesDto);

      // 未知槽位名被 forbidNonWhitelisted 拒绝
      await expect(
        pipe.transform(
          {
            slots: {
              unknown_slot: { strategy: "primary" },
            },
          },
          { type: "body", metatype: UpdateCognitiveProfilesDto },
        ),
      ).rejects.toThrow();

      // 非法 resolve slot 枚举值被拒绝
      await expect(
        pipe.transform(
          { slot: "not_a_real_slot" },
          { type: "body", metatype: ResolveCognitiveSlotDto },
        ),
      ).rejects.toThrow();
    });
  });
});
