// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1029 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import { SecretsCryptoService } from "../../common/utils/secret-crypto.util.service";
import { SystemConfigService } from "../config/config.service";
import {
  AiProviderKeyState,
  type AiKeyStatus,
} from "./entities/ai-provider-key-state.entity";
import { AiOpsError } from "./ai-ops.errors";
import { describeErrorKind } from "./ai-fallback";
import { fingerprintSecret } from "./ai-quota.util";
import { AiProviderHealthService } from "./ai-provider-health";
import {
  AiProviderBudgetExceededError,
  AiProviderBudgetService,
} from "./ai-provider-budget.service";
import {
  DEFAULT_KEY_AFFINITY_MAX_ENTRIES,
  DEFAULT_KEY_AFFINITY_TTL_MS,
  KEY_POOL_AFFINITY_MODES,
  KeyPoolAffinityStore,
  KeyResponsivenessTracker,
  normalizeAffinityMode,
  scoreKeyResponsiveness,
  type KeyPoolAffinityMode,
  type KeyResponsivenessSample,
  type KeyResponsivenessSnapshot,
} from "./key-pool-affinity.util";

export {
  KEY_POOL_AFFINITY_MODES,
  scoreKeyResponsiveness,
  type KeyPoolAffinityMode,
  type KeyResponsivenessSample,
  type KeyResponsivenessSnapshot,
};

/** 多 Key 池调度策略。 */
export const AI_KEY_POOL_STRATEGIES = [
  "round_robin",
  "drain",
  "weighted",
  "least_error",
  "fastest",
] as const;

export type AiKeyPoolStrategy = (typeof AI_KEY_POOL_STRATEGIES)[number];

/** 单把 Key 故障三态分类结果。 */
export type AiKeyErrorClass =
  "cooldown" | "exhausted" | "model_refusal" | "non_key";

export interface AiKeyErrorClassification {
  kind: AiKeyErrorClass;
  errorKind: string;
  reason: string;
  retryAfterMs: number | null;
}

/** invokeWithKeys 可选调度参数（向后兼容旧 2 参签名）。 */
export interface InvokeWithKeysOptions {
  /** 覆盖当前调用的池调度策略；缺省读取 provider/全局配置，默认 round_robin。 */
  strategy?: AiKeyPoolStrategy;
  /** 可选模型名：提供时开启模型级隔离冷却感知与单模型 404/拒绝隔离。 */
  model?: string | null;
  /**
   * 可选粘性亲和键（如数字员工 sessionId / conversationId / turnId）。
   * 传入非空字符串且未指定 `affinityMode` 时默认开启 `cache_auto`（5 分钟滑窗 TTL），
   * 连续轮次优先命中同一热 Key 以保留上游 Prompt Cache 命中率。
   */
  stickyKey?: string | null;
  /**
   * 亲和模式：`cache_auto` | `session` | `turn` | `off` | `strict`。
   * 缺省：传入 `stickyKey` 时默认 `cache_auto`，未传时为 `off`。
   */
  affinityMode?: KeyPoolAffinityMode;
  /** 可选覆盖本次绑定的亲和 TTL（毫秒）。 */
  affinityTtlMs?: number;
}

/** 管理面编辑单把 Key 状态的载荷。 */
export interface UpdateAiKeyStateInput {
  weight?: number;
  label?: string | null;
  disabled?: boolean;
  /** 手动重置 exhausted / cooldown -> ok（清空冷却与连续失败计数）。 */
  resetStatus?: boolean;
  /** 可选直接设置管理态：'ok'（恢复/重置）或 'disabled'（手动禁用）。 */
  status?: "ok" | "disabled";
}

/** 单把 Key 的管理面视图（不含明文，只有指纹与掩码前缀）。 */
export interface AiKeyView {
  fingerprint: string;
  maskedPreview: string;
  inPool: boolean;
  inCooldown: boolean;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  status: AiKeyStatus;
  weight: number;
  label: string | null;
  lastErrorKind: string | null;
  cooldownReason: string | null;
}

/** 单把 Key 默认冷却 60s（瞬时限流退避基数；可被 env 覆盖）。 */
const DEFAULT_KEY_COOLDOWN_SECONDS = 60;
/** 瞬时限流指数退避封顶 1 小时。 */
const DEFAULT_KEY_MAX_COOLDOWN_SECONDS = 3_600;
/** 永久鉴权 / 欠费耗尽（exhausted）默认长周期隔离 24 小时。 */
const DEFAULT_KEY_EXHAUSTED_COOLDOWN_SECONDS = 86_400;
const MIN_EXHAUSTED_COOLDOWN_SECONDS = 300;
const MAX_KEYS_PER_PROVIDER = 20;
const MAX_KEY_LENGTH = 512;
const MIN_KEY_WEIGHT = 1;
const MAX_KEY_WEIGHT = 100;
const MAX_LABEL_LENGTH = 64;

const EXHAUSTED_TEXT_RE =
  /insufficient_quota|billing_hard_limit_reached|exceeded your current quota|credit balance is too low|account_deactivated|invalid_api_key|payment_required|quota_exceeded/i;

const MODEL_REFUSAL_TEXT_RE =
  /model_not_found|model does not exist|does not have access to model|not found for api version|model_not_available|unsupported_model/i;

function statusOf(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as Record<string, unknown>;
  const response = e.response as { status?: unknown } | undefined;
  const status = Number(response?.status ?? e.status ?? e.statusCode);
  return Number.isFinite(status) && status >= 100 && status <= 599
    ? Math.floor(status)
    : null;
}

function extractErrorText(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const e = err as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof e.message === "string") parts.push(e.message);
  if (typeof e.code === "string") parts.push(e.code);
  const response = e.response as
    { data?: Record<string, unknown> | string } | undefined;
  const data = response?.data;
  if (typeof data === "string") {
    parts.push(data.slice(0, 512));
  } else if (data && typeof data === "object") {
    if (typeof data.message === "string") parts.push(data.message);
    if (typeof data.code === "string") parts.push(data.code);
    const inner = data.error as Record<string, unknown> | undefined;
    if (inner && typeof inner === "object") {
      if (typeof inner.code === "string") parts.push(inner.code);
      if (typeof inner.type === "string") parts.push(inner.type);
      if (typeof inner.message === "string") parts.push(inner.message);
    }
  }
  return parts.join(" ");
}

function parseRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const response = (err as Record<string, unknown>).response as
    { headers?: Record<string, unknown> } | undefined;
  const headers = response?.headers;
  if (!headers || typeof headers !== "object") return null;
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.floor(seconds * 1_000);
  }
  const atMs = Date.parse(text);
  if (Number.isFinite(atMs)) {
    const delta = atMs - Date.now();
    return delta > 0 ? delta : null;
  }
  return null;
}

/**
 * 三态故障分类器：
 * - `exhausted`：401 / 402 / insufficient_quota / 欠费或账号吊销 → 长周期隔离；
 * - `model_refusal`：携带 model 上下文且遇到 404 / model_not_found → 仅隔离该模型，不误杀整把 Key；
 * - `cooldown`：429 瞬时限流 / 403 临时拒绝 → 指数退避短期冷却；
 * - `non_key`：5xx / 网络 / 业务参数错 → 不惩罚 Key，原样上抛给上层备选链。
 */
export function classifyKeyPoolError(
  err: unknown,
  model?: string | null,
): AiKeyErrorClassification {
  const status = statusOf(err);
  const text = extractErrorText(err);
  const baseKind = describeErrorKind(err);

  if (status === 401) {
    return {
      kind: "exhausted",
      errorKind: "http_401",
      reason: "auth_failed:http_401",
      retryAfterMs: null,
    };
  }
  if (status === 402) {
    return {
      kind: "exhausted",
      errorKind: "http_402",
      reason: "billing_exhausted:http_402",
      retryAfterMs: null,
    };
  }
  if (EXHAUSTED_TEXT_RE.test(text)) {
    return {
      kind: "exhausted",
      errorKind: "insufficient_quota",
      reason: `exhausted:${baseKind}`,
      retryAfterMs: null,
    };
  }

  const trimmedModel = typeof model === "string" ? model.trim() : "";
  if (trimmedModel && (status === 404 || MODEL_REFUSAL_TEXT_RE.test(text))) {
    const kindTag = status === 404 ? "http_404" : "model_not_found";
    return {
      kind: "model_refusal",
      errorKind: kindTag,
      reason: `model_refusal:${trimmedModel}:${kindTag}`,
      retryAfterMs: null,
    };
  }

  if (status === 429) {
    return {
      kind: "cooldown",
      errorKind: "http_429",
      reason: "rate_limited:http_429",
      retryAfterMs: parseRetryAfterMs(err),
    };
  }
  if (status === 403) {
    return {
      kind: "cooldown",
      errorKind: "http_403",
      reason: "forbidden:http_403",
      retryAfterMs: null,
    };
  }

  return {
    kind: "non_key",
    errorKind: baseKind,
    reason: baseKind,
    retryAfterMs: null,
  };
}

function normalizePoolStrategy(
  raw: unknown,
  fallback: AiKeyPoolStrategy = "round_robin",
): AiKeyPoolStrategy {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  return (AI_KEY_POOL_STRATEGIES as readonly string[]).includes(v)
    ? (v as AiKeyPoolStrategy)
    : fallback;
}

function clampWeight(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return MIN_KEY_WEIGHT;
  return Math.min(MAX_KEY_WEIGHT, Math.max(MIN_KEY_WEIGHT, Math.floor(n)));
}

function effectiveKeyStatus(
  st: Partial<AiProviderKeyState> | undefined,
  now: number,
): AiKeyStatus {
  const raw = st?.status ?? "ok";
  if (raw === "disabled") return "disabled";
  if (raw === "exhausted") {
    if (!st?.cooldownUntil || st.cooldownUntil.getTime() > now) {
      return "exhausted";
    }
    return "ok";
  }
  if (st?.cooldownUntil && st.cooldownUntil.getTime() > now) {
    return "cooldown";
  }
  return "ok";
}

/**
 * W3-2 / W47-1：Provider 多 Key 池。
 *
 *  · 密钥本体加密存 `system_configs`（`ai.providers.<id>.apiKeys`，JSON 信封数组，
 *    `isSecret: true`）；旧单键 `apiKey` 完全保留兼容，与多键合并去重。
 *  · 非密状态（健康分级 / 冷却 / 权重 / 备注 / 计数 / 指纹）落 `ai_provider_key_states`，
 *    绝不存明文或可逆密文。
 *  · 支持 5 种池调度策略（`round_robin` | `drain` | `weighted` | `least_error` | `fastest`），默认
 *    `round_robin` 兼容存量；支持会话/缓存保活亲和（`cache_auto` / `session` / `turn` / `strict` / `off`）、
 *    EWMA TTFT/TPS 响应速度评分、三态健康分级（`ok` / `cooldown` 指数退避 / `exhausted`
 *    长周期隔离 / `disabled` 人工禁用）与模型级隔离冷却、Provider 级预算出池协同。
 */
@Injectable()
export class AiKeyPoolService {
  private readonly logger = new Logger(AiKeyPoolService.name);
  private readonly secretsCrypto: SecretsCryptoService;
  /** 进程内 RR 游标（providerId → 下一索引）。 */
  private readonly cursor = new Map<string, number>();
  /** 进程内平滑加权轮询（SWRR）当前权重表（providerId → (fp → currentWeight)）。 */
  private readonly weightedState = new Map<string, Map<string, number>>();
  /** 进程内有界 LRU+TTL 会话/缓存亲和表（(providerId, stickyKey) → keyFingerprint）。 */
  private readonly affinityStore: KeyPoolAffinityStore;
  /** 进程内轻量级 EWMA TTFT/TPS 响应速度追踪器（(providerId, keyFingerprint) → snapshot）。 */
  private readonly responsiveness: KeyResponsivenessTracker;
  private readonly keyCooldownMs: number;
  private readonly maxKeyCooldownMs: number;
  private readonly exhaustedCooldownMs: number;
  private readonly defaultStrategy: AiKeyPoolStrategy;

  constructor(
    @InjectRepository(AiProviderKeyState)
    private readonly stateRepo: Repository<AiProviderKeyState>,
    private readonly systemConfig: SystemConfigService,
    config: ConfigService,
    @Optional()
    private readonly health?: AiProviderHealthService,
    @Optional()
    private readonly budget?: AiProviderBudgetService,
  ) {
    this.secretsCrypto = new SecretsCryptoService(config);
    const raw = Number(config.get("AI_KEY_COOLDOWN_SECONDS"));
    this.keyCooldownMs =
      (Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_KEY_COOLDOWN_SECONDS) *
      1_000;
    const rawMax = Number(config.get("AI_KEY_MAX_COOLDOWN_SECONDS"));
    const maxSec =
      Number.isFinite(rawMax) && rawMax > 0
        ? rawMax
        : DEFAULT_KEY_MAX_COOLDOWN_SECONDS;
    this.maxKeyCooldownMs = Math.max(this.keyCooldownMs, maxSec * 1_000);
    const rawExhausted = Number(
      config.get("AI_KEY_EXHAUSTED_COOLDOWN_SECONDS"),
    );
    const exhaustedSec =
      Number.isFinite(rawExhausted) &&
      rawExhausted >= MIN_EXHAUSTED_COOLDOWN_SECONDS
        ? rawExhausted
        : DEFAULT_KEY_EXHAUSTED_COOLDOWN_SECONDS;
    this.exhaustedCooldownMs = exhaustedSec * 1_000;
    this.defaultStrategy = normalizePoolStrategy(
      config.get("AI_KEY_POOL_STRATEGY"),
      "round_robin",
    );
    const rawAffinityTtl = Number(config.get("AI_KEY_AFFINITY_TTL_SECONDS"));
    const affinityTtlMs =
      Number.isFinite(rawAffinityTtl) && rawAffinityTtl > 0
        ? rawAffinityTtl * 1_000
        : DEFAULT_KEY_AFFINITY_TTL_MS;
    const rawAffinityMax = Number(config.get("AI_KEY_AFFINITY_MAX_ENTRIES"));
    const affinityMaxEntries =
      Number.isFinite(rawAffinityMax) && rawAffinityMax >= 1
        ? Math.floor(rawAffinityMax)
        : DEFAULT_KEY_AFFINITY_MAX_ENTRIES;
    this.affinityStore = new KeyPoolAffinityStore({
      ttlMs: affinityTtlMs,
      maxEntries: affinityMaxEntries,
    });
    this.responsiveness = new KeyResponsivenessTracker();
  }

  private multiKeyKey(providerId: string): string {
    return `ai.providers.${providerId}.apiKeys`;
  }

  private singleKeyKey(providerId: string): string {
    return `ai.providers.${providerId}.apiKey`;
  }

  private providerStrategyKey(providerId: string): string {
    return `ai.providers.${providerId}.poolStrategy`;
  }

  private decryptStored(stored: string): string {
    if (!isEncryptedSecret(stored)) return stored;
    if (!this.secretsCrypto.encryptionEnabled) {
      throw new Error(
        "SEC-02：provider apiKey 已加密落库，但当前未配置 SEC_SECRETS_KEY",
      );
    }
    return this.secretsCrypto.decryptValue(stored);
  }

  private encryptStored(plain: string): string {
    if (this.secretsCrypto.encryptionEnabled) {
      return this.secretsCrypto.encryptValue(plain);
    }
    return plain;
  }

  /** 读取 provider 当前生效的池调度策略（provider 级覆盖 → 全局配置 → env → round_robin）。 */
  async getPoolStrategy(providerId: string): Promise<AiKeyPoolStrategy> {
    try {
      const perProvider = await this.systemConfig.findOne(
        this.providerStrategyKey(providerId),
      );
      if (perProvider?.value) {
        return normalizePoolStrategy(perProvider.value, this.defaultStrategy);
      }
      const globalCfg = await this.systemConfig.findOne("ai.keyPool.strategy");
      if (globalCfg?.value) {
        return normalizePoolStrategy(globalCfg.value, this.defaultStrategy);
      }
    } catch {
      // 读配置失败回落默认策略
    }
    return this.defaultStrategy;
  }

  /** 保存指定 provider 的池调度策略。 */
  async setPoolStrategy(
    providerId: string,
    strategy: AiKeyPoolStrategy,
  ): Promise<AiKeyPoolStrategy> {
    if (!(AI_KEY_POOL_STRATEGIES as readonly string[]).includes(strategy)) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: `poolStrategy 必须为 ${AI_KEY_POOL_STRATEGIES.join(" / ")}`,
      });
    }
    await this.systemConfig.upsert({
      key: this.providerStrategyKey(providerId),
      value: strategy,
      description: `provider ${providerId} 的 Key 池调度策略`,
      isSecret: false,
    });
    return strategy;
  }

  /** 读取某 provider 当前明文 Key 列表（多键在前，旧单键收尾去重；仅本服务内部使用）。 */
  async loadPlainKeys(providerId: string): Promise<string[]> {
    let multiRaw = "";
    try {
      multiRaw = (await this.systemConfig.findOne(this.multiKeyKey(providerId)))
        ?.value;
    } catch {
      multiRaw = "";
    }
    const plain: string[] = [];
    const seen = new Set<string>();
    if (multiRaw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(multiRaw);
      } catch {
        parsed = [];
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== "string" || !item.trim()) continue;
          let plainItem: string;
          try {
            plainItem = this.decryptStored(item);
          } catch (err) {
            this.logger.warn(
              `Key 解密失败（provider=${providerId}）：${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
          const trimmed = plainItem.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            plain.push(trimmed);
          }
        }
      }
    }

    // 旧单键兼容：并入池尾
    try {
      const single = (
        await this.systemConfig.findOne(this.singleKeyKey(providerId))
      )?.value;
      if (single && single !== "***") {
        const legacy = this.decryptStored(single).trim();
        if (legacy && !seen.has(legacy)) plain.push(legacy);
      }
    } catch {
      // 旧键缺失不影响多键池
    }
    return plain;
  }

  private toView(
    st: Partial<AiProviderKeyState>,
    fingerprint: string,
    maskedPreview: string,
    inPool: boolean,
    now: number,
  ): AiKeyView {
    const status = effectiveKeyStatus(st, now);
    const hasFutureCooldown = !!(
      st.cooldownUntil && st.cooldownUntil.getTime() > now
    );
    const inCooldown =
      status === "cooldown" || (status === "exhausted" && hasFutureCooldown);
    return {
      fingerprint,
      maskedPreview,
      inPool,
      inCooldown,
      cooldownUntil: st.cooldownUntil ? st.cooldownUntil.toISOString() : null,
      consecutiveFailures: st.consecutiveFailures ?? 0,
      totalCalls: Number(st.totalCalls ?? 0),
      totalFailures: Number(st.totalFailures ?? 0),
      lastSuccessAt: st.lastSuccessAt ? st.lastSuccessAt.toISOString() : null,
      lastFailureAt: st.lastFailureAt ? st.lastFailureAt.toISOString() : null,
      status,
      weight: clampWeight(st.weight ?? MIN_KEY_WEIGHT),
      label: st.label ?? null,
      lastErrorKind: st.lastErrorKind ?? null,
      cooldownReason: st.cooldownReason ?? null,
    };
  }

  /** 管理面读：Key 指纹 / 掩码 / 健康分级 / 冷却状态（绝不回传明文）。 */
  async listKeyViews(providerId: string): Promise<AiKeyView[]> {
    const plain = await this.loadPlainKeys(providerId);
    const plainByFp = new Map(plain.map((k) => [fingerprintSecret(k), k]));
    const states = await this.stateRepo.find({ where: { providerId } });
    const now = Date.now();

    const views: AiKeyView[] = states.map((st) => {
      const key = plainByFp.get(st.keyFingerprint);
      return this.toView(
        st,
        st.keyFingerprint,
        key ? this.mask(key) : "",
        key !== undefined,
        now,
      );
    });

    // 池内有、但状态行还没建的 Key（首次调用前）
    for (const [fp, key] of plainByFp.entries()) {
      if (!states.some((s) => s.keyFingerprint === fp)) {
        views.push(this.toView({}, fp, this.mask(key), true, now));
      }
    }
    return views.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  }

  private mask(plain: string): string {
    const head = plain.slice(0, 3);
    return `${head}•••${plain.slice(-2)}`;
  }

  /** 保存多 Key 池（整体替换语义）；加密落库并同步非密状态行。 */
  async saveKeys(providerId: string, keys: string[]): Promise<void> {
    if (!Array.isArray(keys)) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: "keys 必须是数组",
      });
    }
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const raw of keys) {
      if (typeof raw !== "string") {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: "每把 Key 必须是字符串",
        });
      }
      const trimmed = raw.trim();
      if (!trimmed || trimmed === "***") continue;
      if (trimmed.length > MAX_KEY_LENGTH) {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: `Key 长度超限（≤${MAX_KEY_LENGTH}）`,
        });
      }
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    if (normalized.length > MAX_KEYS_PER_PROVIDER) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: `单 provider 最多 ${MAX_KEYS_PER_PROVIDER} 把 Key`,
      });
    }

    const envelopes = normalized.map((k) => this.encryptStored(k));
    await this.systemConfig.upsert({
      key: this.multiKeyKey(providerId),
      value: JSON.stringify(envelopes),
      description: `provider ${providerId} 的多把 API Key（加密 JSON 数组）`,
      isSecret: true,
    });

    // 同步状态行：池内指纹确保存在；脱离池的指纹删除状态行
    const fps = new Set(normalized.map((k) => fingerprintSecret(k)));
    const existing = await this.stateRepo.find({ where: { providerId } });
    for (const st of existing) {
      if (!fps.has(st.keyFingerprint)) {
        await this.stateRepo.remove(st);
        this.affinityStore.invalidateProvider(providerId, st.keyFingerprint);
        this.responsiveness.invalidateProvider(providerId, st.keyFingerprint);
      }
    }
    for (const fp of fps) {
      const row = existing.find((s) => s.keyFingerprint === fp);
      if (!row) {
        await this.stateRepo.insert({
          providerId,
          keyFingerprint: fp,
          status: "ok",
          weight: MIN_KEY_WEIGHT,
          label: null,
          lastErrorKind: null,
          cooldownReason: null,
        });
      }
    }
    this.weightedState.delete(providerId);
  }

  /** 删除指定指纹的 Key（同时清状态行）。 */
  async removeKey(providerId: string, fingerprint: string): Promise<void> {
    const plain = await this.loadPlainKeys(providerId);
    const target = plain.find((k) => fingerprintSecret(k) === fingerprint);
    if (!target) {
      throw new AiOpsError("AI_KEY_NOT_FOUND", { providerId, fingerprint });
    }
    const remaining = plain.filter((k) => fingerprintSecret(k) !== fingerprint);
    await this.saveKeys(providerId, remaining);
  }

  /**
   * 管理面更新单把 Key 的权重 / 备注 / 启用态，或手动重置 `exhausted` / `cooldown` -> `ok`。
   */
  async updateKeyState(
    providerId: string,
    fingerprint: string,
    patch: UpdateAiKeyStateInput,
  ): Promise<AiKeyView> {
    const pid = providerId.trim();
    const fp = fingerprint.trim();
    const plain = await this.loadPlainKeys(pid);
    const matchedPlain = plain.find((k) => fingerprintSecret(k) === fp);
    const existing = await this.stateRepo.findOneBy({
      providerId: pid,
      keyFingerprint: fp,
    });
    if (!existing && !matchedPlain) {
      throw new AiOpsError("AI_KEY_NOT_FOUND", {
        providerId: pid,
        fingerprint: fp,
      });
    }

    if (
      patch.disabled === true &&
      (patch.resetStatus === true || patch.status === "ok")
    ) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: "disabled=true 与重置/启用状态冲突",
      });
    }
    if (patch.disabled === false && patch.status === "disabled") {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: "disabled=false 与 status='disabled' 冲突",
      });
    }

    const row = existing ?? (await this.ensureRow(pid, fp));

    if (patch.weight !== undefined) {
      if (
        typeof patch.weight !== "number" ||
        !Number.isInteger(patch.weight) ||
        patch.weight < MIN_KEY_WEIGHT ||
        patch.weight > MAX_KEY_WEIGHT
      ) {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: `weight 必须为 ${MIN_KEY_WEIGHT}..${MAX_KEY_WEIGHT} 的整数`,
        });
      }
      row.weight = patch.weight;
    }

    if (patch.label !== undefined) {
      if (patch.label === null) {
        row.label = null;
      } else if (typeof patch.label !== "string") {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: "label 必须为字符串或 null",
        });
      } else {
        const trimmed = patch.label.trim();
        if (trimmed.length > MAX_LABEL_LENGTH) {
          throw new AiOpsError("AI_KEY_POOL_INVALID", {
            detail: `label 长度不得超过 ${MAX_LABEL_LENGTH}`,
          });
        }
        row.label = trimmed || null;
      }
    }

    if (patch.disabled === true || patch.status === "disabled") {
      row.status = "disabled";
      row.cooldownUntil = null;
      row.cooldownReason = "disabled_by_admin";
    } else if (
      patch.resetStatus === true ||
      patch.status === "ok" ||
      patch.disabled === false
    ) {
      row.status = "ok";
      row.cooldownUntil = null;
      row.consecutiveFailures = 0;
      row.cooldownReason = null;
      if (patch.resetStatus === true || patch.status === "ok") {
        row.lastErrorKind = null;
      }
    }

    // adr-026-exempt: ADMIN 管理面编辑单把 Key 权重/备注/禁用或重置状态，按唯一指纹更新配置属性
    const saved = await this.stateRepo.save(row);
    this.weightedState.delete(pid);
    return this.toView(
      saved,
      fp,
      matchedPlain ? this.mask(matchedPlain) : "",
      matchedPlain !== undefined,
      Date.now(),
    );
  }

  /** 重置某 provider 全部（或指定指纹）Key 的冷却与耗尽态（保留人工 disabled）。 */
  async resetCooldown(providerId: string, fingerprint?: string): Promise<void> {
    const rows = fingerprint
      ? await this.stateRepo.find({
          where: { providerId, keyFingerprint: fingerprint },
        })
      : await this.stateRepo.find({ where: { providerId } });
    if (fingerprint && rows.length === 0) {
      throw new AiOpsError("AI_KEY_NOT_FOUND", { providerId, fingerprint });
    }
    for (const row of rows) {
      row.cooldownUntil = null;
      row.consecutiveFailures = 0;
      row.cooldownReason = null;
      row.lastErrorKind = null;
      if ((row.status ?? "ok") !== "disabled") {
        row.status = "ok";
      }
      // adr-026-exempt: 手动重置 Key 冷却与耗尽态：清空 cooldownUntil 与连续失败计数为幂等值
      await this.stateRepo.save(row);
    }
  }

  /** 记录指定 Key 的真实 TTFT / 吞吐（TPS）样本（供流式路径或上层指标回填）。 */
  recordKeyResponsiveness(
    providerId: string,
    fingerprint: string,
    sample: KeyResponsivenessSample,
  ): KeyResponsivenessSnapshot | null {
    return this.responsiveness.record(providerId, fingerprint, sample);
  }

  /** 查询指定 Key 当前的 EWMA TTFT/TPS 响应速度快照。 */
  getKeyResponsiveness(
    providerId: string,
    fingerprint: string,
  ): KeyResponsivenessSnapshot | null {
    return this.responsiveness.getSnapshot(providerId, fingerprint);
  }

  /** 查询指定 `(providerId, stickyKey)` 当前命中的粘性热 Key 指纹（过期返回 null）。 */
  getPinnedKeyFingerprint(
    providerId: string,
    stickyKey: string,
  ): string | null {
    return this.affinityStore.getFingerprint(providerId, stickyKey);
  }

  /** 清理某 provider 下指定 stickyKey（或全部）的亲和绑定。 */
  clearAffinity(providerId: string, stickyKey?: string): void {
    if (typeof stickyKey === "string" && stickyKey.trim().length > 0) {
      this.affinityStore.delete(providerId, stickyKey);
      return;
    }
    this.affinityStore.invalidateProvider(providerId);
  }

  /**
   * 用 Key 池执行一次远端调用：
   *  1. 若配置了 Provider 级预算且已超限，直接抛出 HTTP 429 自动出池；
   *  2. 若传入 `stickyKey`，按 `affinityMode`（缺省 `cache_auto`）优先尝试热 Key 保活 Prompt Cache：
   *     - `cache_auto` / `session` / `turn`：热 Key 健康时置顶优先，冷却或失败时无缝故障切换并重钉；
   *     - `strict`：热 Key 不可用或失败时 fail-closed，绝不溢出到其他 Key；
   *     - `off`：关闭亲和，完全按池策略调度；
   *  3. 按 `poolStrategy`（round_robin / drain / weighted / least_error / fastest）排布健康 Key；
   *     跳过 `disabled`、处于长周期隔离的 `exhausted`、以及被当前模型隔离冷却的 Key；
   *  4. 三态故障处理与响应耗时采样：
   *     - 成功时记录调用耗时样本（驱动 `fastest` 评分）并刷新亲和绑定；
   *     - 401/402/insufficient_quota → `exhausted` 长周期隔离并轮换下一把 Key；
   *     - 模型级 404/拒绝（携带 `options.model`）→ 仅记模型级冷却并轮换下一把 Key，不惩罚整把 Key；
   *     - 429/403 瞬时错误 → `cooldown` 指数退避并轮换下一把 Key；
   *     - 非 Key 级错误（5xx/网络等）→ 原样上抛给外层备选链。
   *  5. 池为空时退化为单次调用（沿用 route.apiKey 的旧路径，行为不变）。
   */
  async invokeWithKeys<T>(
    providerId: string,
    fn: (
      key: string | undefined,
      fingerprint: string | undefined,
    ) => Promise<T>,
    options?: InvokeWithKeysOptions,
  ): Promise<T> {
    if (this.budget && (await this.budget.isProviderOverBudget(providerId))) {
      throw new AiProviderBudgetExceededError(providerId);
    }

    const plain = await this.loadPlainKeys(providerId);
    if (plain.length === 0) {
      return fn(undefined, undefined);
    }

    const plainByFp = new Map(plain.map((k) => [fingerprintSecret(k), k]));
    const states = await this.stateRepo.find({ where: { providerId } });
    const stateByFp = new Map(states.map((s) => [s.keyFingerprint, s]));
    const now = Date.now();
    const model = options?.model?.trim() || null;

    const healthy: string[] = [];
    const cooled: string[] = [];
    const modelCooled: string[] = [];

    for (const fp of plainByFp.keys()) {
      const st = stateByFp.get(fp);
      const status = effectiveKeyStatus(st, now);
      if (status === "disabled" || status === "exhausted") {
        continue;
      }
      if (status === "cooldown") {
        cooled.push(fp);
        continue;
      }
      if (
        model &&
        this.health &&
        (await this.health.isModelCoolingDown(providerId, model, fp, now))
      ) {
        modelCooled.push(fp);
        continue;
      }
      healthy.push(fp);
    }

    const stickyKey =
      typeof options?.stickyKey === "string" ? options.stickyKey.trim() : "";
    const affinityMode: KeyPoolAffinityMode = stickyKey
      ? normalizeAffinityMode(options?.affinityMode, "cache_auto")
      : "off";
    const pinnedFp =
      affinityMode !== "off"
        ? this.affinityStore.getFingerprint(providerId, stickyKey, now)
        : null;

    const strategy = options?.strategy
      ? normalizePoolStrategy(options.strategy, this.defaultStrategy)
      : await this.getPoolStrategy(providerId);
    const healthySet = new Set(healthy);
    let order: string[];

    if (affinityMode === "strict") {
      if (pinnedFp !== null) {
        if (healthySet.has(pinnedFp)) {
          order = [pinnedFp];
        } else {
          const st = stateByFp.get(pinnedFp);
          const status = !plainByFp.has(pinnedFp)
            ? "removed"
            : modelCooled.includes(pinnedFp)
              ? `model_cooldown:${model}`
              : effectiveKeyStatus(st, now);
          throw new AiOpsError("AI_KEY_POOL_INVALID", {
            detail: `provider「${providerId}」严格亲和键「${stickyKey}」绑定的 Key(${pinnedFp}) 当前不可用（状态=${status}），拒绝溢出到其他 Key`,
          });
        }
      } else {
        const orderedHealthy = this.orderHealthy(
          healthy,
          providerId,
          strategy,
          stateByFp,
          now,
        );
        if (orderedHealthy.length === 0) {
          if (modelCooled.length > 0 && model) {
            throw new AiOpsError("AI_KEY_POOL_INVALID", {
              detail: `provider「${providerId}」模型「${model}」全部 Key 均处于模型级冷却`,
            });
          }
          throw new AiOpsError("AI_KEY_POOL_INVALID", {
            detail: `provider「${providerId}」严格亲和模式下无可用健康 Key（拒绝溢出到冷却或禁用 Key）`,
          });
        }
        order = [orderedHealthy[0]];
      }
    } else if (pinnedFp !== null && healthySet.has(pinnedFp)) {
      const restHealthy = healthy.filter((fp) => fp !== pinnedFp);
      const orderedRest = this.orderHealthy(
        restHealthy,
        providerId,
        strategy,
        stateByFp,
        now,
      );
      order = [pinnedFp, ...orderedRest, ...cooled];
    } else {
      const orderedHealthy = this.orderHealthy(
        healthy,
        providerId,
        strategy,
        stateByFp,
        now,
      );
      order = [...orderedHealthy, ...cooled];
    }

    if (order.length === 0) {
      if (modelCooled.length > 0 && model) {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: `provider「${providerId}」模型「${model}」全部 Key 均处于模型级冷却`,
        });
      }
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: `provider「${providerId}」Key 池中无可用 Key（全部已禁用或处于耗尽隔离）`,
      });
    }

    let lastErr: unknown;
    for (const fp of order) {
      const key = plainByFp.get(fp);
      const attemptStartedAt = Date.now();
      try {
        const result = await fn(key, fp);
        const elapsedMs = Math.max(1, Date.now() - attemptStartedAt);
        this.responsiveness.record(providerId, fp, { latencyMs: elapsedMs });
        if (affinityMode !== "off" && stickyKey) {
          this.affinityStore.set(providerId, stickyKey, fp, {
            mode: affinityMode,
            ttlMs: options?.affinityTtlMs,
          });
        }
        await this.reportSuccess(providerId, fp);
        return result;
      } catch (err) {
        lastErr = err;
        const classified = classifyKeyPoolError(err, model);
        if (classified.kind === "non_key") throw err;
        if (classified.kind === "model_refusal" && model) {
          await this.health?.recordModelRefusal(
            providerId,
            model,
            fp,
            undefined,
            classified.errorKind,
          );
          continue;
        }
        await this.reportFailure(providerId, fp, classified.errorKind, {
          classification:
            classified.kind === "exhausted" ? "exhausted" : "cooldown",
          reason: classified.reason,
          retryAfterMs: classified.retryAfterMs,
        });
        // 继续下一把健康 Key（strict 模式下 order 长度恒为 1，直接退出循环上抛 lastErr）
      }
    }
    throw lastErr;
  }

  /** 按指定池策略排布健康 Key 顺序。 */
  private orderHealthy(
    healthy: string[],
    providerId: string,
    strategy: AiKeyPoolStrategy,
    stateByFp: Map<string, AiProviderKeyState>,
    now: number = Date.now(),
  ): string[] {
    if (healthy.length <= 1) return [...healthy];

    switch (strategy) {
      case "drain": {
        return [...healthy].sort((a, b) => {
          const wa = clampWeight(stateByFp.get(a)?.weight);
          const wb = clampWeight(stateByFp.get(b)?.weight);
          return wb - wa;
        });
      }

      case "weighted": {
        return this.orderWeightedSmooth(healthy, providerId, stateByFp);
      }

      case "fastest": {
        const rotated = this.rotate(healthy, providerId);
        const rankIndex = new Map(rotated.map((fp, idx) => [fp, idx]));
        return [...rotated].sort((a, b) => {
          const scoreA = scoreKeyResponsiveness(
            this.responsiveness.getSnapshot(providerId, a, now),
          );
          const scoreB = scoreKeyResponsiveness(
            this.responsiveness.getSnapshot(providerId, b, now),
          );
          if (Math.abs(scoreB - scoreA) > 1e-6) return scoreB - scoreA;
          const consA = stateByFp.get(a)?.consecutiveFailures ?? 0;
          const consB = stateByFp.get(b)?.consecutiveFailures ?? 0;
          if (consA !== consB) return consA - consB;
          return (rankIndex.get(a) ?? 0) - (rankIndex.get(b) ?? 0);
        });
      }

      case "least_error": {
        const rotated = this.rotate(healthy, providerId);
        const rankIndex = new Map(rotated.map((fp, idx) => [fp, idx]));
        return [...rotated].sort((a, b) => {
          const sa = stateByFp.get(a);
          const sb = stateByFp.get(b);
          const consA = sa?.consecutiveFailures ?? 0;
          const consB = sb?.consecutiveFailures ?? 0;
          if (consA !== consB) return consA - consB;

          const callsA = Number(sa?.totalCalls ?? 0);
          const failsA = Number(sa?.totalFailures ?? 0);
          const callsB = Number(sb?.totalCalls ?? 0);
          const failsB = Number(sb?.totalFailures ?? 0);
          const rateA = callsA > 0 ? failsA / callsA : 0;
          const rateB = callsB > 0 ? failsB / callsB : 0;
          if (Math.abs(rateA - rateB) > 1e-9) return rateA - rateB;
          if (failsA !== failsB) return failsA - failsB;
          return (rankIndex.get(a) ?? 0) - (rankIndex.get(b) ?? 0);
        });
      }

      case "round_robin":
      default:
        return this.rotate(healthy, providerId);
    }
  }

  /** 平滑加权轮询（SWRR）：按权重平滑分摊流量，避免大权重 Key 连续扎堆。 */
  private orderWeightedSmooth(
    healthy: string[],
    providerId: string,
    stateByFp: Map<string, AiProviderKeyState>,
  ): string[] {
    let currentMap = this.weightedState.get(providerId);
    if (!currentMap) {
      currentMap = new Map<string, number>();
      this.weightedState.set(providerId, currentMap);
    }

    let totalWeight = 0;
    const weights = new Map<string, number>();
    for (const fp of healthy) {
      const w = clampWeight(stateByFp.get(fp)?.weight);
      weights.set(fp, w);
      totalWeight += w;
    }

    let bestFp = healthy[0];
    let bestScore = -Infinity;
    for (const fp of healthy) {
      const nextScore = (currentMap.get(fp) ?? 0) + (weights.get(fp) ?? 1);
      currentMap.set(fp, nextScore);
      if (nextScore > bestScore) {
        bestScore = nextScore;
        bestFp = fp;
      }
    }
    currentMap.set(bestFp, bestScore - totalWeight);

    // 清理已不在池内的旧指纹
    const active = new Set(healthy);
    for (const k of currentMap.keys()) {
      if (!active.has(k)) currentMap.delete(k);
    }

    const rest = healthy
      .filter((fp) => fp !== bestFp)
      .sort((a, b) => {
        const diff = (currentMap!.get(b) ?? 0) - (currentMap!.get(a) ?? 0);
        if (diff !== 0) return diff;
        return (weights.get(b) ?? 1) - (weights.get(a) ?? 1);
      });
    return [bestFp, ...rest];
  }

  /** RR 轮换：按进程内游标旋转数组，返回新顺序。 */
  private rotate<T>(list: T[], providerId: string): T[] {
    if (list.length <= 1) return [...list];
    const next = this.cursor.get(providerId) ?? 0;
    this.cursor.set(providerId, (next + 1) % list.length);
    const shift = next % list.length;
    return [...list.slice(shift), ...list.slice(0, shift)];
  }

  /** 记成功：清冷却、恢复健康态、连续失败归零、记成功时间与总调用。 */
  async reportSuccess(providerId: string, fingerprint: string): Promise<void> {
    const row = await this.ensureRow(providerId, fingerprint);
    row.consecutiveFailures = 0;
    row.cooldownUntil = null;
    row.cooldownReason = null;
    row.lastErrorKind = null;
    if ((row.status ?? "ok") !== "disabled") {
      row.status = "ok";
    }
    row.lastSuccessAt = new Date();
    row.totalCalls = String(Number(row.totalCalls || 0) + 1);
    // adr-026-exempt: 新建实体首次落库插入或按唯一指纹回写成功指标，不涉及并发状态机跃迁
    await this.stateRepo.save(row);
  }

  /**
   * 记失败：区分永久耗尽（`exhausted` 长周期隔离）与瞬时限流（`cooldown` 指数退避）。
   * 保留 3 参向后兼容签名，缺省 `opts` 时自动按 `errorKind` 推断分类。
   */
  async reportFailure(
    providerId: string,
    fingerprint: string,
    errorKind: string,
    opts?: {
      classification?: "cooldown" | "exhausted";
      reason?: string;
      retryAfterMs?: number | null;
    },
  ): Promise<void> {
    const row = await this.ensureRow(providerId, fingerprint);
    row.consecutiveFailures = (row.consecutiveFailures || 0) + 1;
    row.lastFailureAt = new Date();
    row.lastErrorKind = (errorKind || "unknown").slice(0, 64);
    row.totalCalls = String(Number(row.totalCalls || 0) + 1);
    row.totalFailures = String(Number(row.totalFailures || 0) + 1);

    const isExhausted =
      opts?.classification === "exhausted" ||
      (!opts?.classification &&
        (errorKind === "http_401" ||
          errorKind === "http_402" ||
          errorKind === "insufficient_quota"));

    if (isExhausted) {
      row.status = "exhausted";
      row.cooldownUntil = new Date(Date.now() + this.exhaustedCooldownMs);
      row.cooldownReason = (
        opts?.reason || `exhausted:${row.lastErrorKind}`
      ).slice(0, 256);
    } else {
      const expFactor = Math.pow(2, Math.min(row.consecutiveFailures - 1, 6));
      const expMs = Math.min(
        this.maxKeyCooldownMs,
        this.keyCooldownMs * expFactor,
      );
      const retryMs =
        opts?.retryAfterMs && opts.retryAfterMs > expMs
          ? Math.min(this.maxKeyCooldownMs, opts.retryAfterMs)
          : expMs;
      row.status = "cooldown";
      row.cooldownUntil = new Date(Date.now() + retryMs);
      row.cooldownReason = (
        opts?.reason || `cooldown:${row.lastErrorKind}`
      ).slice(0, 256);
    }

    // adr-026-exempt: 按唯一指纹回写冷却/耗尽隔离与失败计数
    await this.stateRepo.save(row);
  }

  private async ensureRow(providerId: string, fingerprint: string) {
    const existing = await this.stateRepo.findOneBy({
      providerId,
      keyFingerprint: fingerprint,
    });
    if (existing) return existing;
    // 新建实体必须显式初始化 bigint 字符串计数器与新增列默认值：DB default 在 INSERT 前
    // 不会回填到实体属性，直接 Number(row.totalCalls)+1 会算出 "NaN" 并触发 PG 22P02。
    return this.stateRepo.create({
      providerId,
      keyFingerprint: fingerprint,
      status: "ok",
      weight: MIN_KEY_WEIGHT,
      label: null,
      lastErrorKind: null,
      cooldownReason: null,
      totalCalls: "0",
      totalFailures: "0",
      consecutiveFailures: 0,
    });
  }
}
