import { Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { SystemConfigService } from "../config/config.service";
import { AiService } from "../ai/ai.service";
import { estimateInputTokens } from "../ai/ai-quota.util";
import type { MultimodalMessage } from "../ai/ai.service";
import { LlmGatewayError } from "./llm-gateway.errors";

/** PERF-04：粘性绑定 Redis 单键前缀（`acf:llm-gw:sticky:<apiKeyId>:<stickyKey>`）。 */
export const LLM_GATEWAY_STICKY_KEY_PREFIX = "acf:llm-gw:sticky:";

/** 拼装单键粘性路由 Redis key，按 apiKeyId 隔离且 O(1) 零写锁。 */
export function stickyRedisKey(apiKeyId: number, stickyKey: string): string {
  return `${LLM_GATEWAY_STICKY_KEY_PREFIX}${apiKeyId}:${stickyKey}`;
}

/** PERF-04：粘性绑定单键 Redis 最小命令面（ioredis 天然满足，单测可传内存替身）。 */
export interface StickyBindingRedisPort {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode: "EX",
    ttlSeconds: number,
  ): Promise<unknown>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

function parseStickyBinding(
  raw: string | null,
  expectedApiKeyId: number,
  now: number,
): StickyBinding | null {
  if (!raw) return null;
  try {
    const entry = JSON.parse(raw) as Partial<StickyBinding> | null;
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.model !== "string" ||
      entry.model.length === 0 ||
      typeof entry.expiresAt !== "number" ||
      !Number.isFinite(entry.expiresAt) ||
      entry.expiresAt <= now
    ) {
      return null;
    }
    const apiKeyId = Number(entry.apiKeyId);
    if (apiKeyId !== expectedApiKeyId) return null;
    return {
      apiKeyId,
      providerId:
        typeof entry.providerId === "string" ? entry.providerId : null,
      model: entry.model,
      expiresAt: entry.expiresAt,
    };
  } catch {
    return null;
  }
}

/** 单条模型能力元数据。 */
export interface GatewayCapability {
  contextWindow: number | null;
  visionSupported: boolean;
}

/** 粘性绑定记录。 */
export interface StickyBinding {
  apiKeyId: number;
  providerId: string | null;
  model: string;
  expiresAt: number;
}

/**
 * W5-1：网关模型能力元数据 + 会话粘性路由。
 *
 * ## 能力元数据
 *
 * 落 `system_configs`（键 `llmGateway.capabilities`，JSONB）：
 * key = `${providerId}/${model}`，值 `{ contextWindow, visionSupported }`。
 * 未登记的目标按**保守放行**处理：不猜上下文窗口、不假定支持视觉。
 *
 * ## 粘性绑定（PERF-04）
 *
 * 优先走单键 Redis `acf:llm-gw:sticky:<apiKeyId>:<stickyKey>`（原生 `EX` TTL，
 * O(1) 读写、零 PG 单行写锁竞争、无 read-modify-write lost-update）；
 * Redis 缺席或瞬态不可用时退化为进程内有界 LRU Map（`maxSize = 2000`），
 * 不再高频写单行 `system_configs`。TTL 内同 `(apiKeyId, stickyKey)` 固定解析到
 * 同一已授权目标；目标过期 / 被禁用 / 被剔除时重选并覆写绑定。
 */
@Injectable()
export class LlmGatewayRoutingService implements OnModuleDestroy {
  private readonly logger = new Logger(LlmGatewayRoutingService.name);

  /** 能力元数据配置键。 */
  static readonly CONFIG_KEY_CAPABILITIES = "llmGateway.capabilities";
  /** 历史粘性绑定配置键常量（PERF-04 起热路径已迁至单键 Redis / 有界内存 Map）。 */
  static readonly CONFIG_KEY_BINDINGS = "llmGateway.routeBindings";

  /** 缺省会话粘性 TTL（秒）：1800 = 30 分钟。 */
  static readonly DEFAULT_SESSION_TTL_SECONDS = 1_800;
  /** Redis 缺席时的进程内粘性绑定 Map 上限。 */
  static readonly LOCAL_STICKY_MAX_SIZE = 2_000;

  private readonly localBindings = new Map<string, StickyBinding>();
  private redisOverride: StickyBindingRedisPort | null = null;
  private redisClient: Redis | null = null;

  constructor(
    private readonly systemConfig: SystemConfigService,
    // 注册表视图只读；缺席（单测 / 裁剪部署）时目标有效性校验放行空表。
    @Optional() private readonly ai?: AiService,
    // PERF-04：全局 ConfigService（缺席时退化为有界内存 Map，保持既有 2 参构造兼容）。
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** 测试 / 特殊装配：注入单键 Redis 替身（null 恢复默认探测）。 */
  setRedis(port: StickyBindingRedisPort | null): void {
    this.redisOverride = port;
  }

  /** 测试钩子：清空进程内兜底粘性绑定 Map。 */
  clearLocalBindings(): void {
    this.localBindings.clear();
  }

  onModuleDestroy(): void {
    if (this.redisClient && this.redisClient.status !== "end") {
      void this.redisClient.quit().catch(() => {
        this.redisClient?.disconnect();
      });
    }
    this.redisClient = null;
  }

  private getRedis(): StickyBindingRedisPort | null {
    if (this.redisOverride) return this.redisOverride;
    if (!this.config) return null;
    const host = this.config.get<string>("redis.host");
    if (!host) return null;
    if (!this.redisClient || this.redisClient.status === "end") {
      this.redisClient = new Redis({
        host,
        port: this.config.get<number>("redis.port"),
        password: this.config.get<string>("redis.password"),
        db: this.config.get<number>("redis.db", 0),
        commandTimeout: 3_000,
        retryStrategy: (times) => Math.min(times * 100, 3_000),
        enableOfflineQueue: false,
      });
      this.redisClient.on("error", (err: Error) => {
        this.logger.warn(
          `网关粘性路由 Redis 连接错误（回落有界内存 Map）：${err.message}`,
        );
      });
    }
    return this.redisClient as unknown as StickyBindingRedisPort;
  }

  // ── 能力元数据 ──────────────────────────────────────────────────────────

  /** 读取能力表；脏 JSON / 缺行回落空表（fail-open）。 */
  async readCapabilities(): Promise<Record<string, GatewayCapability>> {
    const raw = await this.readJson(
      LlmGatewayRoutingService.CONFIG_KEY_CAPABILITIES,
    );
    const out: Record<string, GatewayCapability> = {};
    for (const [key, rawEntry] of Object.entries(raw)) {
      const entry = rawEntry as Partial<GatewayCapability>;
      const contextWindow =
        typeof entry.contextWindow === "number" &&
        Number.isFinite(entry.contextWindow) &&
        entry.contextWindow > 0
          ? Math.floor(entry.contextWindow)
          : null;
      out[key] = {
        contextWindow,
        visionSupported: entry.visionSupported === true,
      };
    }
    return out;
  }

  /** 管理面：整体保存能力元数据表（key 形态校验在控制器 DTO 之后）。 */
  async saveCapabilities(
    input: Record<string, GatewayCapability>,
  ): Promise<Record<string, GatewayCapability>> {
    const normalized: Record<string, GatewayCapability> = {};
    for (const [key, entry] of Object.entries(input ?? {})) {
      const cleanKey = key.trim();
      if (!cleanKey) continue;
      const contextWindow =
        typeof entry.contextWindow === "number" &&
        Number.isFinite(entry.contextWindow) &&
        entry.contextWindow > 0
          ? Math.floor(entry.contextWindow)
          : null;
      normalized[cleanKey] = {
        contextWindow,
        visionSupported: entry.visionSupported === true,
      };
    }
    await this.systemConfig.upsert({
      key: LlmGatewayRoutingService.CONFIG_KEY_CAPABILITIES,
      value: JSON.stringify(normalized),
      description: "W5-1 网关模型能力元数据（上下文窗口 / 视觉支持）",
      valueType: "json",
    });
    return normalized;
  }

  /** 取某目标的能力元数据；先 `${providerId}/${model}`，再退回纯 model 键。 */
  private async lookupCapability(
    providerId: string | null,
    model: string,
    caps: Record<string, GatewayCapability>,
  ): Promise<GatewayCapability | null> {
    if (providerId) {
      const scoped = caps[`${providerId}/${model}`];
      if (scoped) return scoped;
    }
    return caps[model] ?? null;
  }

  // ── 请求特征探测 ───────────────────────────────────────────────────────

  /** 从消息里探测请求特征：是否含图像 / 视频片段、粗估输入 token。 */
  inspectRequest(messages: MultimodalMessage[]): {
    visionRequired: boolean;
    estimatedTokens: number;
  } {
    let visionRequired = false;
    for (const msg of messages) {
      if (typeof msg.content !== "string" && Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (part.type === "image_url" || part.type === "video_url") {
            visionRequired = true;
          }
        }
      }
    }
    return { visionRequired, estimatedTokens: estimateInputTokens(messages) };
  }

  /**
   * 评估目标是否承接本次请求。
   *
   * - 未登记能力元数据 → 保守放行（不猜窗口、不假定视觉）；
   * - 登记 `visionSupported=false` 且请求含图像 / 视频 → 剔除；
   * - 登记 `contextWindow>0` 且粗估输入 token 超窗 → 剔除。
   */
  async assessTarget(
    providerId: string | null,
    model: string,
    messages: MultimodalMessage[],
  ): Promise<{ eligible: boolean; reason: string | null }> {
    const caps = await this.readCapabilities();
    const meta = await this.lookupCapability(providerId, model, caps);
    const { visionRequired, estimatedTokens } = this.inspectRequest(messages);

    if (!meta) return { eligible: true, reason: null };

    if (visionRequired && meta.visionSupported === false) {
      return { eligible: false, reason: "vision-unsupported" };
    }
    if (meta.contextWindow != null && estimatedTokens > meta.contextWindow) {
      return { eligible: false, reason: "context-window-exceeded" };
    }
    return { eligible: true, reason: null };
  }

  // ── 粘性绑定（PERF-04：单键 Redis 优先，缺席退化为有界内存 Map）─────────

  private readLocalBinding(
    apiKeyId: number,
    stickyKey: string,
    now: number,
  ): StickyBinding | null {
    const localKey = `${apiKeyId}:${stickyKey}`;
    const entry = this.localBindings.get(localKey);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.localBindings.delete(localKey);
      return null;
    }
    // LRU 刷新访问顺序
    this.localBindings.delete(localKey);
    this.localBindings.set(localKey, entry);
    return entry;
  }

  private writeLocalBinding(
    apiKeyId: number,
    stickyKey: string,
    binding: StickyBinding,
  ): void {
    const localKey = `${apiKeyId}:${stickyKey}`;
    if (this.localBindings.has(localKey)) {
      this.localBindings.delete(localKey);
    } else if (
      this.localBindings.size >= LlmGatewayRoutingService.LOCAL_STICKY_MAX_SIZE
    ) {
      const now = Date.now();
      for (const [k, v] of this.localBindings.entries()) {
        if (v.expiresAt <= now) {
          this.localBindings.delete(k);
        }
      }
      while (
        this.localBindings.size >=
        LlmGatewayRoutingService.LOCAL_STICKY_MAX_SIZE
      ) {
        const oldestKey = this.localBindings.keys().next().value;
        if (oldestKey === undefined) break;
        this.localBindings.delete(oldestKey);
      }
    }
    this.localBindings.set(localKey, binding);
  }

  /**
   * 解析粘性绑定：返回仍有效的目标；绑定不存在 / 过期 / 目标在注册表已不可用
   * 时返回 null（调用方重选并覆写）。
   */
  async resolveSticky(
    stickyKey: string,
    apiKeyId: number,
  ): Promise<StickyBinding | null> {
    const now = Date.now();
    let binding: StickyBinding | null = null;
    const redis = this.getRedis();
    if (redis) {
      try {
        const raw = await redis.get(stickyRedisKey(apiKeyId, stickyKey));
        binding = parseStickyBinding(raw, apiKeyId, now);
      } catch (err) {
        this.logger.warn(
          `读取粘性路由 Redis 失败（回落有界内存 Map）：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        binding = this.readLocalBinding(apiKeyId, stickyKey, now);
      }
    } else {
      binding = this.readLocalBinding(apiKeyId, stickyKey, now);
    }

    if (!binding || binding.apiKeyId !== apiKeyId) return null;
    const valid = await this.isTargetAvailable(
      binding.providerId,
      binding.model,
    );
    return valid ? binding : null;
  }

  /** 写入 / 覆写一条粘性绑定（TTL 秒数；缺省走默认值）。 */
  async saveBinding(
    stickyKey: string,
    apiKeyId: number,
    target: { providerId: string | null; model: string },
    ttlSeconds: number | null,
  ): Promise<void> {
    const floored =
      ttlSeconds != null && Number.isFinite(ttlSeconds)
        ? Math.floor(ttlSeconds)
        : 0;
    const ttl =
      floored > 0
        ? floored
        : LlmGatewayRoutingService.DEFAULT_SESSION_TTL_SECONDS;
    const binding: StickyBinding = {
      apiKeyId,
      providerId: target.providerId,
      model: target.model,
      expiresAt: Date.now() + ttl * 1_000,
    };

    const redis = this.getRedis();
    if (redis) {
      try {
        await redis.set(
          stickyRedisKey(apiKeyId, stickyKey),
          JSON.stringify(binding),
          "EX",
          ttl,
        );
        return;
      } catch (err) {
        this.logger.warn(
          `写入粘性路由 Redis 失败（回落有界内存 Map）：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    this.writeLocalBinding(apiKeyId, stickyKey, binding);
  }

  /**
   * 汇总注册表中当前不可用的 providerId（禁用 / 未配密钥 / 被出域策略拒绝）。
   * 只读、fail-open（无注册表或读失败时返回空集）。
   */
  async getUnavailableProviderIds(): Promise<Set<string>> {
    const out = new Set<string>();
    if (!this.ai) return out;
    try {
      const { providers } = await this.ai.listProviderViews();
      for (const p of providers) {
        if (!p.enabled || !p.hasApiKey || p.deniedForUse) {
          out.add(p.id);
        }
      }
    } catch (err) {
      this.logger.warn(
        `读取注册表不可用状态失败，按全部可用处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return out;
  }

  /** 目标在注册表中是否仍可用（启用、已配密钥、未被出域策略禁止）。 */
  private async isTargetAvailable(
    providerId: string | null,
    model: string,
  ): Promise<boolean> {
    if (!this.ai) return true;
    let providers: Awaited<
      ReturnType<AiService["listProviderViews"]>
    >["providers"];
    try {
      const view = await this.ai.listProviderViews();
      providers = view.providers;
    } catch (err) {
      this.logger.warn(
        `读取注册表视图失败，粘性目标按可用处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return true;
    }
    if (!providerId) {
      // 无 providerId 的目标（纯模型名）：只要注册表非空即视为可用。
      return providers.length > 0;
    }
    const entry = providers.find((p) => p.id === providerId);
    if (!entry || !entry.enabled || !entry.hasApiKey || entry.deniedForUse) {
      return false;
    }
    if (entry.allowedModels && entry.allowedModels.length > 0) {
      return entry.allowedModels.includes(model);
    }
    return true;
  }

  // ── 配置读取兜底 ────────────────────────────────────────────────────────

  private async readJson(key: string): Promise<Record<string, unknown>> {
    try {
      const row = await this.systemConfig.findOne(key);
      const parsed: unknown = JSON.parse(row.value ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      this.logger.warn(
        `读取网关配置 ${key} 失败，按空表处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }
}

/** 能力表 key 形态校验：`providerId/model`，providerId 走注册表 id 字符集。 */
export function validateCapabilityKey(key: string): void {
  const parts = key.split("/");
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: `能力条目键必须为 providerId/model：${key}`,
    });
  }
}
