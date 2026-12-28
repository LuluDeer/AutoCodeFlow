import { createHash } from "node:crypto";
import {
  AI_PURPOSES,
  isModelAllowed,
  legacyProviders,
  parseProvidersJson,
  type AiProviderEntry,
  type AiPurpose,
} from "../ai/ai-providers";
import { parseDeniedProviderIds } from "../ai/ai-egress.util";
import {
  LLM_GATEWAY_ALIAS_KEYS,
  detectAliasCycle,
  isKnownProviderTarget,
  resolveAliasChain,
  type LlmGatewayAliasMap,
} from "../llm-gateway/llm-gateway-alias";
import {
  decryptSecretValue,
  isEncryptedSecret,
} from "../../common/utils/secret-crypto.util";
import type { DoctorState } from "./dto/doctor.dto";

export interface DoctorCheckResultPayload {
  state: DoctorState;
  summary: string;
  remediation?: string;
  metrics: Record<string, unknown>;
}

export interface SystemConfigRow {
  key: string;
  value: string | null;
  isSecret: boolean;
}

export interface KeyStateRow {
  providerId: string;
  keyFingerprint: string;
  cooldownUntil: Date | string | null;
  consecutiveFailures: number;
}

export interface ParsedAiRegistry {
  entries: AiProviderEntry[];
  configuredFromJson: boolean;
  parseErrors: string[];
  globalProvider: string;
  deniedProviderIds: string[];
  aliases: LlmGatewayAliasMap;
  aliasParseError: string | null;
}

export type ConfigValueReader = (
  cfgMap: Map<string, SystemConfigRow>,
  dbKey: string,
  envKey?: string,
  fallback?: string,
) => string;

function sha256Prefix16(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 16);
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms =
    value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

export function parseAiRegistry(
  cfgMap: Map<string, SystemConfigRow>,
  readConfig: ConfigValueReader,
): ParsedAiRegistry {
  const providersRaw = readConfig(cfgMap, "ai.providers");
  const parsed = parseProvidersJson(providersRaw);
  const configuredFromJson = parsed.configured && parsed.entries.length > 0;

  const entries = configuredFromJson
    ? parsed.entries
    : legacyProviders({
        openai: {
          baseUrl: readConfig(
            cfgMap,
            "ai.openaiBaseUrl",
            "ai.openaiBaseUrl",
            "https://api.openai.com/v1",
          ),
          model: readConfig(
            cfgMap,
            "ai.openaiModel",
            "ai.openaiModel",
            "gpt-4o-mini",
          ),
          maxTokens: Number(
            readConfig(
              cfgMap,
              "ai.openaiMaxTokens",
              "ai.openaiMaxTokens",
              "500",
            ),
          ),
        },
        qwen: {
          baseUrl: readConfig(
            cfgMap,
            "ai.qwenBaseUrl",
            "ai.qwenBaseUrl",
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
          ),
          model: readConfig(
            cfgMap,
            "ai.qwenModel",
            "ai.qwenModel",
            "qwen-vl-max",
          ),
          maxTokens: Number(
            readConfig(cfgMap, "ai.qwenMaxTokens", "ai.qwenMaxTokens", "4096"),
          ),
          timeoutMs: Number(
            readConfig(
              cfgMap,
              "ai.qwenTimeoutMs",
              "ai.qwenTimeoutMs",
              "120000",
            ),
          ),
        },
        ollama: {
          baseUrl: readConfig(
            cfgMap,
            "ai.ollamaHost",
            "ai.ollamaHost",
            "http://localhost:11434",
          ),
          model: readConfig(
            cfgMap,
            "ai.ollamaModel",
            "ai.ollamaModel",
            "llama3",
          ),
        },
      });

  const globalProvider = readConfig(
    cfgMap,
    "ai.provider",
    "ai.provider",
    "disabled",
  ).toLowerCase();

  const deniedProviderIds = [
    ...parseDeniedProviderIds(cfgMap.get("ai.provider.use.denied")?.value),
  ].sort();

  const aliasesRaw = cfgMap.get("llmGateway.aliases")?.value ?? "";
  const aliases: LlmGatewayAliasMap = {};
  let aliasParseError: string | null = null;
  if (aliasesRaw.trim().length > 0) {
    try {
      const rawObj: unknown = JSON.parse(aliasesRaw);
      if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
        aliasParseError = "llmGateway.aliases 不是合法 JSON 对象";
      } else {
        for (const [k, v] of Object.entries(
          rawObj as Record<string, unknown>,
        )) {
          if (
            v &&
            typeof v === "object" &&
            typeof (v as Record<string, unknown>).providerId === "string" &&
            typeof (v as Record<string, unknown>).model === "string"
          ) {
            const rec = v as Record<string, unknown>;
            aliases[k] = {
              providerId: String(rec.providerId).trim(),
              model: String(rec.model).trim(),
            };
          }
        }
      }
    } catch {
      aliasParseError = "llmGateway.aliases JSON 解析失败";
    }
  }

  return {
    entries,
    configuredFromJson,
    parseErrors: parsed.errors,
    globalProvider,
    deniedProviderIds,
    aliases,
    aliasParseError,
  };
}

function collectConfiguredProviderKeys(
  providerId: string,
  cfgMap: Map<string, SystemConfigRow>,
  readConfig: ConfigValueReader,
  secretsKey: Buffer | null,
): { fingerprints: Set<string>; undecryptableCount: number } {
  const fingerprints = new Set<string>();
  let undecryptableCount = 0;

  const ingestRawKey = (rawItem: string) => {
    const trimmed = rawItem.trim();
    if (!trimmed || trimmed === "***") return;
    if (isEncryptedSecret(trimmed)) {
      if (!secretsKey) {
        undecryptableCount += 1;
        return;
      }
      try {
        const decrypted = decryptSecretValue(trimmed, secretsKey).trim();
        if (decrypted) fingerprints.add(sha256Prefix16(decrypted));
      } catch {
        undecryptableCount += 1;
      }
    } else {
      fingerprints.add(sha256Prefix16(trimmed));
    }
  };

  const multiRaw = cfgMap.get(`ai.providers.${providerId}.apiKeys`)?.value;
  if (multiRaw) {
    try {
      const parsed: unknown = JSON.parse(multiRaw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") ingestRawKey(item);
        }
      }
    } catch {
      // 畸形 JSON 视为空多键列表，继续回落单键
    }
  }

  const singleDb = cfgMap.get(`ai.providers.${providerId}.apiKey`)?.value;
  if (singleDb) ingestRawKey(singleDb);

  if (providerId === "openai") {
    const legacy = readConfig(cfgMap, "ai.openaiApiKey", "ai.openaiApiKey");
    if (legacy) ingestRawKey(legacy);
  } else if (providerId === "qwen") {
    const legacy = readConfig(cfgMap, "ai.qwenApiKey", "ai.qwenApiKey");
    if (legacy) ingestRawKey(legacy);
  }

  return { fingerprints, undecryptableCount };
}

export function evaluateKeyPoolsCheck(input: {
  now: Date;
  cfgMap: Map<string, SystemConfigRow>;
  stateRows: readonly KeyStateRow[];
  readConfig: ConfigValueReader;
  secretsKey: Buffer | null;
}): DoctorCheckResultPayload {
  const { now, cfgMap, stateRows, readConfig, secretsKey } = input;
  const registry = parseAiRegistry(cfgMap, readConfig);
  const nowMs = now.getTime();

  const statesByProvider = new Map<string, KeyStateRow[]>();
  for (const row of stateRows) {
    const pid = (row.providerId ?? "").trim();
    if (!pid) continue;
    const list = statesByProvider.get(pid) ?? [];
    list.push(row);
    statesByProvider.set(pid, list);
  }

  const deniedSet = new Set(registry.deniedProviderIds);
  const activeEntries = registry.configuredFromJson
    ? registry.entries.filter(
        (e) => e.enabled && !deniedSet.has(e.id.toLowerCase()),
      )
    : registry.globalProvider !== "disabled"
      ? registry.entries.filter(
          (e) =>
            e.id.toLowerCase() === registry.globalProvider &&
            e.enabled &&
            !deniedSet.has(e.id.toLowerCase()),
        )
      : [];

  const entryById = new Map(activeEntries.map((e) => [e.id, e]));
  const trackedProviderIds = new Set<string>([
    ...activeEntries.map((e) => e.id),
    ...statesByProvider.keys(),
  ]);

  let totalKeys = 0;
  let availableKeys = 0;
  let coolingKeys = 0;
  let undecryptableKeys = 0;
  let earliestRecoveryMs: number | null = null;
  let keyRequiringProviders = 0;
  let ollamaOnlyProviders = 0;
  const exhaustedProviders: string[] = [];

  const providersSummary: Array<{
    providerId: string;
    enabled: boolean;
    requiresApiKey: boolean;
    totalKeys: number;
    availableKeys: number;
    coolingKeys: number;
    undecryptableKeys: number;
    earliestRecoveryAt: string | null;
  }> = [];

  for (const providerId of [...trackedProviderIds].sort()) {
    const entry = entryById.get(providerId);
    const requiresApiKey = entry ? entry.transport !== "ollama" : true;
    const enabled = Boolean(entry?.enabled);

    if (entry && !requiresApiKey) {
      ollamaOnlyProviders += 1;
      providersSummary.push({
        providerId,
        enabled,
        requiresApiKey: false,
        totalKeys: 0,
        availableKeys: 0,
        coolingKeys: 0,
        undecryptableKeys: 0,
        earliestRecoveryAt: null,
      });
      continue;
    }

    if (enabled && requiresApiKey) keyRequiringProviders += 1;

    const states = statesByProvider.get(providerId) ?? [];
    const stateByFp = new Map(states.map((s) => [s.keyFingerprint, s]));
    const { fingerprints, undecryptableCount } = collectConfiguredProviderKeys(
      providerId,
      cfgMap,
      readConfig,
      secretsKey,
    );

    const effectiveFingerprints =
      fingerprints.size > 0
        ? [...fingerprints]
        : states.map((s) => s.keyFingerprint);

    let pCooling = 0;
    let pAvailable = 0;
    let pEarliestMs: number | null = null;

    for (const fp of effectiveFingerprints) {
      const st = stateByFp.get(fp);
      const untilMs = toTimestampMs(st?.cooldownUntil);
      if (untilMs !== null && untilMs > nowMs) {
        pCooling += 1;
        if (pEarliestMs === null || untilMs < pEarliestMs) {
          pEarliestMs = untilMs;
        }
        if (earliestRecoveryMs === null || untilMs < earliestRecoveryMs) {
          earliestRecoveryMs = untilMs;
        }
      } else {
        pAvailable += 1;
      }
    }

    const pTotal = effectiveFingerprints.length + undecryptableCount;
    totalKeys += pTotal;
    availableKeys += pAvailable;
    coolingKeys += pCooling;
    undecryptableKeys += undecryptableCount;

    if (pAvailable === 0 && (enabled || states.length > 0)) {
      exhaustedProviders.push(providerId);
    }

    providersSummary.push({
      providerId,
      enabled,
      requiresApiKey,
      totalKeys: pTotal,
      availableKeys: pAvailable,
      coolingKeys: pCooling,
      undecryptableKeys: undecryptableCount,
      earliestRecoveryAt:
        pEarliestMs !== null ? new Date(pEarliestMs).toISOString() : null,
    });
  }

  const earliestRecoveryAt =
    earliestRecoveryMs !== null
      ? new Date(earliestRecoveryMs).toISOString()
      : null;

  const hasTrackedKeyPools = keyRequiringProviders > 0 || stateRows.length > 0;

  let state: DoctorState;
  let summary: string;
  let remediation: string | undefined;

  if (!hasTrackedKeyPools) {
    if (ollamaOnlyProviders > 0) {
      state = "ok";
      summary = `当前仅启用本地 Ollama 端点（${ollamaOnlyProviders} 个），无需 API Key 池`;
    } else {
      state = "warn";
      summary = "AI 尚未启用或未配置需要 API Key 的 Provider Key 池";
      remediation =
        "如需启用云端模型，请在 AI 设置中配置 Provider 与 API Key 池。";
    }
  } else if (availableKeys === 0) {
    state = "problem";
    summary =
      coolingKeys > 0
        ? `无可用 AI API Key（总数 ${totalKeys}，冷却中 ${coolingKeys}，最早恢复 ${earliestRecoveryAt}）`
        : undecryptableKeys > 0
          ? `无可用 AI API Key（${undecryptableKeys} 把已加密 Key 无法解密，请核对 SEC_SECRETS_KEY）`
          : `无可用 AI API Key（已启用需要密钥的 Provider ${keyRequiringProviders} 个，但均未配置有效 Key）`;
    remediation =
      coolingKeys > 0
        ? "补充备用 API Key、排查上游 401/429 限流，或等待冷却窗口到期后恢复。"
        : "在系统设置中为启用的 AI Provider 配置有效 API Key，并确保 SEC_SECRETS_KEY 与加密密钥一致。";
  } else if (
    coolingKeys > 0 ||
    exhaustedProviders.length > 0 ||
    undecryptableKeys > 0
  ) {
    state = "warn";
    const notes: string[] = [];
    if (coolingKeys > 0) {
      notes.push(`冷却中 ${coolingKeys}（最早恢复 ${earliestRecoveryAt}）`);
    }
    if (exhaustedProviders.length > 0) {
      notes.push(`无可用 Key 的 Provider：${exhaustedProviders.join(", ")}`);
    }
    if (undecryptableKeys > 0) {
      notes.push(`无法解密 Key ${undecryptableKeys} 把`);
    }
    summary = `AI Key 池部分受限：可用 ${availableKeys}/${totalKeys}，${notes.join("；")}`;
    remediation =
      "建议检查处于冷却或无可用 Key 的 Provider，及时补充备用 Key 或核查上游配额。";
  } else {
    state = "ok";
    summary = `AI Key 池健康：可用 ${availableKeys}/${totalKeys}，冷却中 0`;
  }

  return {
    state,
    summary,
    remediation,
    metrics: {
      totalKeys,
      availableKeys,
      coolingKeys,
      undecryptableKeys,
      earliestRecoveryAt,
      exhaustedProviders,
      providers: providersSummary,
    },
  };
}

export function evaluateRouteCoverageCheck(input: {
  cfgMap: Map<string, SystemConfigRow>;
  readConfig: ConfigValueReader;
}): DoctorCheckResultPayload {
  const { cfgMap, readConfig } = input;
  const registry = parseAiRegistry(cfgMap, readConfig);
  const deniedSet = new Set(registry.deniedProviderIds);

  const entryById = new Map(
    registry.entries.map((e) => [e.id.toLowerCase(), e]),
  );
  const validEnabledProviders = registry.entries.filter(
    (entry) =>
      entry.enabled &&
      !deniedSet.has(entry.id.toLowerCase()) &&
      /^https?:\/\//i.test(entry.baseUrl) &&
      Boolean(entry.model.trim()),
  );

  const routeStatuses: Record<
    string,
    { provider: string; model: string; valid: boolean; reason?: string }
  > = {};
  const brokenCriticalRoutes: string[] = [];
  const brokenOptionalRoutes: string[] = [];
  let coveredRouteCount = 0;

  const evaluateRoute = (
    routeName: string,
    purpose: AiPurpose | "default",
    rawProviderId: string,
    rawModelOverride: string,
    explicitlyConfigured: boolean,
  ) => {
    const pid = rawProviderId.trim().toLowerCase();
    if (!pid || pid === "disabled") {
      routeStatuses[routeName] = {
        provider: pid || "disabled",
        model: "",
        valid: false,
        reason: "disabled",
      };
      return;
    }
    const entry = entryById.get(pid);
    const fail = (reason: string, provider = pid, model = rawModelOverride) => {
      routeStatuses[routeName] = { provider, model, valid: false, reason };
      if (purpose === "video") {
        if (explicitlyConfigured || reason !== "video_capability_missing") {
          brokenOptionalRoutes.push(routeName);
        }
      } else {
        brokenCriticalRoutes.push(routeName);
      }
    };

    if (!entry) return fail("unknown_provider");
    const effectiveModel = rawModelOverride.trim() || entry.model.trim();
    if (!entry.enabled)
      return fail("provider_disabled", entry.id, effectiveModel);
    if (deniedSet.has(entry.id.toLowerCase())) {
      return fail("provider_denied", entry.id, effectiveModel);
    }
    if (!/^https?:\/\//i.test(entry.baseUrl)) {
      return fail("invalid_base_url", entry.id, effectiveModel);
    }
    if (
      purpose === "video" &&
      (!entry.supportsVideo || entry.transport !== "openai")
    ) {
      return fail("video_capability_missing", entry.id, effectiveModel);
    }
    if (!effectiveModel || !isModelAllowed(entry, effectiveModel)) {
      return fail("model_not_allowed", entry.id, effectiveModel);
    }
    routeStatuses[routeName] = {
      provider: entry.id,
      model: effectiveModel,
      valid: true,
    };
    coveredRouteCount += 1;
  };

  evaluateRoute(
    "default",
    "default",
    registry.globalProvider,
    "",
    registry.globalProvider !== "disabled",
  );

  for (const purpose of AI_PURPOSES) {
    const overrideProvider = readConfig(
      cfgMap,
      `ai.routes.${purpose}.provider`,
    );
    const overrideModel = readConfig(cfgMap, `ai.routes.${purpose}.model`);
    evaluateRoute(
      purpose,
      purpose,
      overrideProvider || registry.globalProvider,
      overrideModel,
      Boolean(overrideProvider),
    );
  }

  const aliasCycleError = detectAliasCycle(registry.aliases);
  const configuredAliasKeys = Object.keys(registry.aliases).sort();
  const validAliases: string[] = [];
  const brokenAliases: Array<{ alias: string; reason: string }> = [];

  if (!aliasCycleError) {
    for (const aliasKey of configuredAliasKeys) {
      try {
        const resolved = resolveAliasChain(registry.aliases, aliasKey);
        const targetEntry = resolved.providerId
          ? entryById.get(resolved.providerId.toLowerCase())
          : undefined;
        const allowed =
          Boolean(targetEntry) &&
          !deniedSet.has(targetEntry!.id.toLowerCase()) &&
          isKnownProviderTarget(targetEntry, resolved.model);
        if (allowed) {
          validAliases.push(aliasKey);
        } else {
          brokenAliases.push({
            alias: aliasKey,
            reason: !targetEntry
              ? "unknown_provider"
              : !targetEntry.enabled
                ? "provider_disabled"
                : deniedSet.has(targetEntry.id.toLowerCase())
                  ? "provider_denied"
                  : "target_not_allowed",
          });
        }
      } catch (err: unknown) {
        brokenAliases.push({
          alias: aliasKey,
          reason: err instanceof Error ? err.message : "alias_invalid",
        });
      }
    }
  }

  const validAliasSet = new Set(validAliases);
  const missingStandardAliases = LLM_GATEWAY_ALIAS_KEYS.filter(
    (k) => !validAliasSet.has(k),
  );

  let state: DoctorState;
  let summary: string;
  let remediation: string | undefined;

  if (aliasCycleError || registry.aliasParseError) {
    state = "problem";
    summary = `LLM 网关别名配置异常：${aliasCycleError ?? registry.aliasParseError}`;
    remediation =
      "修正 system_configs 中 llmGateway.aliases 的 JSON 格式并消除循环别名。";
  } else if (validEnabledProviders.length === 0) {
    state = "problem";
    summary = `无有效已启用的 AI Provider（总配置 ${registry.entries.length} 个，解析错误 ${registry.parseErrors.length} 条）`;
    remediation = "至少启用一个具备合法 baseUrl 与模型名的 AI Provider。";
  } else if (brokenCriticalRoutes.length > 0) {
    state = "problem";
    summary = `默认或核心用途路由指向无效目标：${brokenCriticalRoutes.join(", ")}（有效启用 Provider ${validEnabledProviders.length} 个）`;
    remediation =
      "调整 ai.provider 或 ai.routes.<purpose>.provider 使其指向已启用且允许的 Provider 与模型。";
  } else if (configuredAliasKeys.length > 0 && validAliases.length === 0) {
    state = "problem";
    summary = `已配置的 ${configuredAliasKeys.length} 个网关别名均未命中有效启用目标`;
    remediation =
      "更新 llmGateway.aliases 中的 providerId/model 使其指向已启用的 OpenAI 兼容端点。";
  } else if (coveredRouteCount === 0 && validAliases.length === 0) {
    state = registry.configuredFromJson ? "problem" : "warn";
    summary = `当前无生效默认路由或网关别名覆盖任何已启用目标（已启用 Provider ${validEnabledProviders.length} 个，ai.provider=${registry.globalProvider}）`;
    remediation = "设置 ai.provider 或至少配置一条有效的用途路由 / 网关别名。";
  } else if (
    brokenAliases.length > 0 ||
    brokenOptionalRoutes.length > 0 ||
    registry.parseErrors.length > 0
  ) {
    state = "warn";
    const issues: string[] = [];
    if (brokenAliases.length > 0) {
      issues.push(`失效别名：${brokenAliases.map((a) => a.alias).join(", ")}`);
    }
    if (brokenOptionalRoutes.length > 0) {
      issues.push(`可选路由异常：${brokenOptionalRoutes.join(", ")}`);
    }
    if (registry.parseErrors.length > 0) {
      issues.push(
        `Provider 注册表存在 ${registry.parseErrors.length} 条解析告警`,
      );
    }
    summary = `路由主体可用，但存在部分配置漂移：${issues.join("；")}`;
    remediation = "清理或修正失效的别名映射与可选用途路由配置。";
  } else {
    state = "ok";
    summary = `路由覆盖正常：有效启用 Provider ${validEnabledProviders.length} 个，生效路由 ${coveredRouteCount} 条，有效别名 ${validAliases.length}/${configuredAliasKeys.length}`;
  }

  return {
    state,
    summary,
    remediation,
    metrics: {
      configuredFromJson: registry.configuredFromJson,
      totalProviders: registry.entries.length,
      validEnabledProviderCount: validEnabledProviders.length,
      validEnabledProviderIds: validEnabledProviders.map((p) => p.id).sort(),
      globalProvider: registry.globalProvider,
      deniedProviderCount: registry.deniedProviderIds.length,
      coveredRouteCount,
      routes: routeStatuses,
      configuredAliasCount: configuredAliasKeys.length,
      validAliases,
      brokenAliases,
      missingStandardAliases,
      aliasCycleError,
      parseErrorCount: registry.parseErrors.length,
    },
  };
}
