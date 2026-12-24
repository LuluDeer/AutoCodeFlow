import { Injectable, Logger, Optional } from "@nestjs/common";
import { SystemConfigService } from "../config/config.service";
import { AiService } from "../ai/ai.service";
import { estimateInputTokens } from "../ai/ai-quota.util";
import type { MultimodalMessage } from "../ai/ai.service";
import { LlmGatewayError } from "./llm-gateway.errors";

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
 * ## 粘性绑定
 *
 * 落 `system_configs`（键 `llmGateway.routeBindings`，JSONB）：
 * key = 粘性键（会话头 `x-llm-session` → 请求 `user` → 主体 userId），
 * 值 `{ apiKeyId, providerId, model, expiresAt }`。TTL 内同粘性键固定解析到
 * 同一已授权目标；目标过期 / 被禁用 / 被剔除时重选并覆写绑定。
 *
 * 多副本口径：绑定与能力表都在共享 DB（`system_configs`），副本间最终一致；
 * 本服务不做进程内缓存，每次现读，避免重启 / 副本切换后粘性漂移。
 */
@Injectable()
export class LlmGatewayRoutingService {
  private readonly logger = new Logger(LlmGatewayRoutingService.name);

  /** 能力元数据配置键。 */
  static readonly CONFIG_KEY_CAPABILITIES = "llmGateway.capabilities";
  /** 粘性绑定配置键。 */
  static readonly CONFIG_KEY_BINDINGS = "llmGateway.routeBindings";

  /** 缺省会话粘性 TTL（秒）：1800 = 30 分钟。 */
  static readonly DEFAULT_SESSION_TTL_SECONDS = 1_800;

  constructor(
    private readonly systemConfig: SystemConfigService,
    // 注册表视图只读；缺席（单测 / 裁剪部署）时目标有效性校验放行空表。
    @Optional() private readonly ai?: AiService,
  ) {}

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

  // ── 粘性绑定 ────────────────────────────────────────────────────────────

  /** 读取绑定表；脏 JSON / 缺行回落空表。 */
  private async readBindings(): Promise<Record<string, StickyBinding>> {
    const raw = await this.readJson(
      LlmGatewayRoutingService.CONFIG_KEY_BINDINGS,
    );
    const out: Record<string, StickyBinding> = {};
    const now = Date.now();
    for (const [key, rawEntry] of Object.entries(raw)) {
      const entry = rawEntry as Partial<StickyBinding>;
      if (
        typeof entry.model === "string" &&
        entry.model.length > 0 &&
        typeof entry.expiresAt === "number" &&
        entry.expiresAt > now
      ) {
        out[key] = {
          apiKeyId: Number(entry.apiKeyId),
          providerId:
            typeof entry.providerId === "string" ? entry.providerId : null,
          model: entry.model,
          expiresAt: entry.expiresAt,
        };
      }
    }
    return out;
  }

  /**
   * 解析粘性绑定：返回仍有效的目标；绑定不存在 / 过期 / 目标在注册表已不可用
   * 时返回 null（调用方重选并覆写）。
   */
  async resolveSticky(
    stickyKey: string,
    apiKeyId: number,
  ): Promise<StickyBinding | null> {
    const bindings = await this.readBindings();
    const binding = bindings[stickyKey];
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
    const ttl =
      ttlSeconds != null && ttlSeconds > 0
        ? Math.floor(ttlSeconds)
        : LlmGatewayRoutingService.DEFAULT_SESSION_TTL_SECONDS;
    const bindings = await this.readBindings();
    bindings[stickyKey] = {
      apiKeyId,
      providerId: target.providerId,
      model: target.model,
      expiresAt: Date.now() + ttl * 1_000,
    };
    await this.systemConfig.upsert({
      key: LlmGatewayRoutingService.CONFIG_KEY_BINDINGS,
      value: JSON.stringify(bindings),
      description: "W5-1 网关会话粘性路由绑定",
      valueType: "json",
    });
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
