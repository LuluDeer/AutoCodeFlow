import { Injectable, Logger, Optional } from "@nestjs/common";
import { SystemConfigService } from "../config/config.service";
import type { AiProviderEntry } from "../ai/ai-providers";
import { AiService } from "../ai/ai.service";
import {
  detectAliasCycle,
  isKnownProviderTarget,
  LLM_GATEWAY_ALIAS_KEYS,
  resolveAliasChain,
  validateAliasTargetShape,
  type LlmGatewayAliasMap,
  type LlmGatewayAliasTarget,
  type ResolvedAlias,
} from "./llm-gateway-alias";
import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W4-1：稳定模型别名层。
 *
 * 映射落 `system_configs`（JSONB 文本），不存明文密钥；别名 → provider/model。
 * 已知目标校验走 AiService 的注册表视图（只读，不改 `modules/ai/` 现有文件）。
 */
@Injectable()
export class LlmGatewayAliasService {
  private readonly logger = new Logger(LlmGatewayAliasService.name);

  /** 别名映射在 system_configs 里的配置键。 */
  static readonly CONFIG_KEY = "llmGateway.aliases";

  constructor(
    private readonly systemConfig: SystemConfigService,
    // AiService 只读取注册表视图；缺席（单测 / 裁剪部署）时 known-target 校验放行空表。
    @Optional() private readonly ai?: AiService,
  ) {}

  /** 读别名映射；缺行 / 脏 JSON 一律回落空表（fail-open，不阻断默认路由）。 */
  async readAliasMap(): Promise<LlmGatewayAliasMap> {
    try {
      const row = await this.systemConfig.findOne(
        LlmGatewayAliasService.CONFIG_KEY,
      );
      const parsed: unknown = JSON.parse(row.value ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      const out: LlmGatewayAliasMap = {};
      for (const [key, raw] of Object.entries(
        parsed as Record<string, unknown>,
      )) {
        const target = raw as Partial<LlmGatewayAliasTarget>;
        if (
          target &&
          typeof target.providerId === "string" &&
          typeof target.model === "string"
        ) {
          out[key] = {
            providerId: target.providerId.trim(),
            model: target.model.trim(),
          };
        }
      }
      return out;
    } catch (err) {
      this.logger.warn(
        `读取网关别名映射失败，按空表处理：${err instanceof Error ? err.message : String(err)}`,
      );
      return {};
    }
  }

  /** 管理面读：当前别名映射。 */
  async getAliasesView(): Promise<LlmGatewayAliasMap> {
    return this.readAliasMap();
  }

  /** 管理面写：校验键名 / 形态 / 自映射 / 已知目标 / 别名环后整体落库。 */
  async saveAliases(
    input: Record<string, LlmGatewayAliasTarget>,
  ): Promise<LlmGatewayAliasMap> {
    const allowed = new Set<string>(LLM_GATEWAY_ALIAS_KEYS);
    const map: LlmGatewayAliasMap = {};

    for (const [key, target] of Object.entries(input ?? {})) {
      if (!allowed.has(key)) {
        throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", {
          detail: `未知别名「${key}」`,
        });
      }
      const shape = validateAliasTargetShape(target);
      if (shape) {
        throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", {
          detail: `${key}：${shape}`,
        });
      }
      const providerId = target.providerId.trim();
      const model = target.model.trim();
      if (providerId === key || model === key) {
        throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", {
          detail: `${key} 不能自映射到自身`,
        });
      }
      map[key] = { providerId, model };
    }

    const entries = await this.providerEntries();
    for (const target of Object.values(map)) {
      const entry = entries.find((e) => e.id === target.providerId);
      if (!isKnownProviderTarget(entry, target.model)) {
        throw new LlmGatewayError("LLM_GATEWAY_TARGET_UNKNOWN", {
          providerId: target.providerId,
          model: target.model,
        });
      }
    }

    const cycle = detectAliasCycle(map);
    if (cycle) {
      throw new LlmGatewayError("LLM_GATEWAY_ALIAS_INVALID", { detail: cycle });
    }

    await this.systemConfig.upsert({
      key: LlmGatewayAliasService.CONFIG_KEY,
      value: JSON.stringify(map),
      description: "W4-1 网关稳定模型别名映射",
      valueType: "json",
    });
    return map;
  }

  /** 网关调用前解析：别名沿链解引用；真实模型名原样返回。 */
  async resolve(requested: string): Promise<ResolvedAlias> {
    const map = await this.readAliasMap();
    return resolveAliasChain(map, requested);
  }

  /** 目录视图：注册表真实模型 + 三个别名；`/v1/models` 列出用。 */
  async listCatalog(): Promise<
    Array<{ id: string; ownedBy: string; isAlias: boolean }>
  > {
    const map = await this.readAliasMap();
    const entries = await this.providerEntries();
    const models = entries.map((e) => ({
      id: e.id,
      ownedBy: "platform",
      isAlias: false,
    }));
    for (const key of Object.keys(map)) {
      models.push({ id: key, ownedBy: "alias", isAlias: true });
    }
    return models;
  }

  private async providerEntries(): Promise<AiProviderEntry[]> {
    if (!this.ai) return [];
    try {
      const { providers } = await this.ai.listProviderViews();
      return providers;
    } catch (err) {
      this.logger.warn(
        `读取 AI 注册表视图失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }
}
