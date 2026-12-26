import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import { SystemConfigService } from "../config/config.service";
import { parseDeniedProviderIds } from "./ai-egress.util";
import { AiKeyPoolService } from "./ai-key-pool.service";
import {
  isModelAllowed,
  legacyProviders,
  parseProvidersJson,
  providerUseVerdict,
  type AiProviderEntry,
} from "./ai-providers";
import { usageCount } from "./ai.service";

/**
 * Wave 42 GW-1：`/v1/embeddings` 透传协作者。
 *
 * 独立 provider 而不是改 `ai.service.ts`（该文件在 size-caps 棘轮线上）：
 * 复用仓内同一套 provider 注册表解析（`ai.providers` JSON → 旧键合成）、
 * 多 Key 池轮换（AiKeyPoolService）与出站 SSRF 守卫（assertAndPinHttpUrl +
 * pinnedAxiosConfig + maxRedirects:0），把 OpenAI 兼容端点的 `/embeddings`
 * 结果解析为 OpenAI 协议形状。
 *
 * 不变量：
 *   1. 未配置 / 被禁用 / 被出域策略禁止 / 模型被策略拒绝的 provider 不发起任何
 *      网络请求（fail-closed，同上送层 route 解析口径）。
 *   2. 密钥解密与 `AiService.resolveProviderKey` 同口径：`enc:v1:` 信封双读。
 *   3. 上游响应是不可信输入：逐条收敛 data / usage，缺失 data 视为上游错误。
 */

/** embeddings 输入形态（已在网关协议层校验）。 */
export type AiEmbeddingsInput = string | string[] | number[] | number[][];

export type AiEmbeddingsErrorCode =
  | "EMBEDDINGS_REQUEST_INVALID"
  | "EMBEDDINGS_TARGET_UNKNOWN"
  | "EMBEDDINGS_TARGET_UNAVAILABLE"
  | "EMBEDDINGS_UPSTREAM";

/** 协作者侧错误：由网关控制器换算为 LlmGatewayError 并落台账。 */
export class AiEmbeddingsError extends Error {
  readonly code: AiEmbeddingsErrorCode;
  readonly providerId: string | null;
  readonly model: string | null;

  constructor(
    code: AiEmbeddingsErrorCode,
    message: string,
    ctx?: { providerId?: string | null; model?: string | null },
  ) {
    super(message);
    this.name = "AiEmbeddingsError";
    this.code = code;
    this.providerId = ctx?.providerId ?? null;
    this.model = ctx?.model ?? null;
  }
}

export interface CreateEmbeddingsParams {
  /** 别名解析出的 provider id；缺省按模型名 / 全局 provider 回落。 */
  providerId?: string | null;
  model: string;
  input: AiEmbeddingsInput;
  encodingFormat?: string;
  dimensions?: number;
  user?: string;
}

export interface EmbeddingItem {
  object: "embedding";
  index: number;
  embedding: unknown;
}

export interface EmbeddingsResult {
  provider: string;
  model: string;
  data: EmbeddingItem[];
  usage: { promptTokens: number; totalTokens: number };
}

@Injectable()
export class AiEmbeddingsCollaborator {
  private readonly logger = new Logger(AiEmbeddingsCollaborator.name);
  private readonly secretsCrypto: SecretsCryptoService;

  constructor(
    private readonly systemConfig: SystemConfigService,
    private readonly config: ConfigService,
    private readonly keyPool: AiKeyPoolService,
  ) {
    this.secretsCrypto = new SecretsCryptoService(config);
  }

  /** 解析 provider 并调用其 `/embeddings` 端点（SSRF DNS-pin + Key 池轮换）。 */
  async createEmbeddings(
    params: CreateEmbeddingsParams,
  ): Promise<EmbeddingsResult> {
    const denied = await this.loadDeniedProviders();
    const { entry, model, fallbackKey } = await this.resolveTarget(
      params.providerId,
      params.model,
      denied,
    );

    const pinned = await assertAndPinHttpUrl(entry.baseUrl, {
      allowPrivateNetwork:
        this.config.get<boolean>("ai.allowPrivateNetwork") === true,
    });
    const pinCfg = pinnedAxiosConfig(pinned);
    const baseUrl = entry.baseUrl.replace(/\/+$/, "");
    const body: Record<string, unknown> = { model, input: params.input };
    if (params.encodingFormat) body.encoding_format = params.encodingFormat;
    if (
      typeof params.dimensions === "number" &&
      Number.isFinite(params.dimensions)
    ) {
      body.dimensions = Math.floor(params.dimensions);
    }
    if (params.user) body.user = params.user;

    let data: unknown;
    try {
      const response = await this.keyPool.invokeWithKeys(
        entry.id,
        async (poolKey) => {
          const bearer = (poolKey ?? fallbackKey ?? "").trim();
          if (!bearer) {
            throw new AiEmbeddingsError(
              "EMBEDDINGS_TARGET_UNAVAILABLE",
              `provider「${entry.id}」未配置 API Key`,
              { providerId: entry.id, model },
            );
          }
          return axios.post(`${baseUrl}/embeddings`, body, {
            headers: { Authorization: `Bearer ${bearer}` },
            timeout: entry.timeoutMs,
            // R3：maxRedirects=0 —— 3xx 不得绕过首跳 SSRF 校验。
            maxRedirects: 0,
            ...pinCfg,
          });
        },
      );
      data = response?.data;
    } catch (err) {
      if (err instanceof AiEmbeddingsError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `embeddings 上游调用失败（provider=${entry.id}, model=${model}）：${message}`,
      );
      throw new AiEmbeddingsError("EMBEDDINGS_UPSTREAM", message, {
        providerId: entry.id,
        model,
      });
    }

    const parsed = this.parseEmbeddingsResponse(data);
    return {
      provider: entry.id,
      model: parsed.model ?? model,
      data: parsed.data,
      usage: parsed.usage,
    };
  }

  // ── provider 解析 ───────────────────────────────────────────────────────

  private async resolveTarget(
    providerIdRaw: string | null | undefined,
    modelRaw: string,
    denied: readonly string[],
  ): Promise<{ entry: AiProviderEntry; model: string; fallbackKey: string }> {
    const requestedModel = (modelRaw ?? "").trim();
    if (!requestedModel) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_REQUEST_INVALID",
        "model 不能为空",
      );
    }
    const { entries, keys } = await this.loadProviders();
    const providerId = (providerIdRaw ?? "").trim().toLowerCase();

    let entry: AiProviderEntry | undefined;
    if (providerId) {
      entry = entries.find((e) => e.id === providerId);
      if (!entry) {
        throw new AiEmbeddingsError(
          "EMBEDDINGS_TARGET_UNKNOWN",
          `未知 provider「${providerId}」`,
          { providerId, model: requestedModel },
        );
      }
    } else {
      // 未走别名：优先匹配注册表里默认模型同名的条目，再回落全局 ai.provider。
      entry = entries.find(
        (e) =>
          e.model === requestedModel && e.transport === "openai" && e.enabled,
      );
      if (!entry) {
        const globalId = (await this.getAiConfig("provider", "disabled"))
          .trim()
          .toLowerCase();
        entry = entries.find((e) => e.id === globalId);
      }
    }
    if (!entry) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNKNOWN",
        "未找到可用的 OpenAI 兼容 provider",
        { providerId: providerId || null, model: requestedModel },
      );
    }

    const model = requestedModel || entry.model;
    const ctx = { providerId: entry.id, model };
    if (!entry.enabled) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNAVAILABLE",
        `provider「${entry.id}」已被禁用`,
        ctx,
      );
    }
    if (entry.transport !== "openai") {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNAVAILABLE",
        `provider「${entry.id}」不是 OpenAI 兼容传输面，无法调用 /embeddings`,
        ctx,
      );
    }
    if (!providerUseVerdict(entry, denied).allowed) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNAVAILABLE",
        `provider「${entry.id}」被中台出域策略禁止`,
        ctx,
      );
    }
    if (!isModelAllowed(entry, model)) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNAVAILABLE",
        `provider「${entry.id}」的模型「${model}」被模型策略拒绝`,
        ctx,
      );
    }
    if (!/^https?:\/\//i.test(entry.baseUrl)) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_TARGET_UNAVAILABLE",
        `provider「${entry.id}」的 baseUrl 不是 http(s) URL`,
        ctx,
      );
    }
    return { entry, model, fallbackKey: keys[entry.id] ?? "" };
  }

  /** 与 AiService.loadProviders 同口径的注册表读取（JSON → 旧键合成 + 密钥双读）。 */
  private async loadProviders(): Promise<{
    entries: AiProviderEntry[];
    keys: Record<string, string>;
  }> {
    const raw = await this.getAiConfig("providers", "");
    const parsed = parseProvidersJson(raw);
    const [
      openaiBaseUrl,
      openaiModel,
      openaiMaxTokens,
      qwenBaseUrl,
      qwenModel,
      qwenMaxTokens,
      qwenTimeoutMs,
      ollamaHost,
      ollamaModel,
    ] = await Promise.all([
      this.getAiConfig("openaiBaseUrl", "https://api.openai.com/v1"),
      this.getAiConfig("openaiModel", "gpt-4o-mini"),
      this.getAiConfig("openaiMaxTokens", "500"),
      this.getAiConfig(
        "qwenBaseUrl",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      ),
      this.getAiConfig("qwenModel", "qwen-vl-max"),
      this.getAiConfig("qwenMaxTokens", "4096"),
      this.getAiConfig("qwenTimeoutMs", "120000"),
      this.getAiConfig("ollamaHost", "http://localhost:11434"),
      this.getAiConfig("ollamaModel", "llama3"),
    ]);

    const legacyEntries = legacyProviders({
      openai: {
        baseUrl: openaiBaseUrl,
        model: openaiModel,
        maxTokens: Number(openaiMaxTokens),
      },
      qwen: {
        baseUrl: qwenBaseUrl,
        model: qwenModel,
        maxTokens: Number(qwenMaxTokens),
        timeoutMs: Number(qwenTimeoutMs),
      },
      ollama: { baseUrl: ollamaHost, model: ollamaModel },
    });
    const fromJson = parsed.configured && parsed.entries.length > 0;
    const entries = fromJson ? parsed.entries : legacyEntries;

    const keys: Record<string, string> = {};
    await Promise.all(
      entries.map(async (entry) => {
        const scoped = await this.getAiConfig(
          `providers.${entry.id}.apiKey`,
          "",
        );
        if (scoped) {
          keys[entry.id] = this.resolveProviderKey(scoped);
          return;
        }
        if (entry.id === "qwen") {
          keys[entry.id] = await this.getAiConfig("qwenApiKey", "");
        } else if (entry.id === "openai") {
          keys[entry.id] = await this.getAiConfig("openaiApiKey", "");
        }
      }),
    );
    return { entries, keys };
  }

  private async loadDeniedProviders(): Promise<readonly string[]> {
    try {
      return parseDeniedProviderIds(
        (await this.systemConfig.findOne("ai.provider.use.denied"))?.value,
      );
    } catch {
      return [];
    }
  }

  private async getAiConfig(key: string, defaultValue = ""): Promise<string> {
    try {
      const record = await this.systemConfig.findOne(`ai.${key}`);
      if (record?.value != null && record.value !== "") return record.value;
    } catch {
      // not in DB — fall through to env
    }
    const envValue = this.config.get<string | number>(
      `ai.${key}`,
      defaultValue,
    );
    if (typeof envValue === "string") return envValue;
    if (typeof envValue === "number" && Number.isFinite(envValue)) {
      return String(envValue);
    }
    return defaultValue ?? "";
  }

  /** SEC-02 双读：`enc:v1:` 信封解密；明文原样返回。 */
  private resolveProviderKey(stored: string): string {
    if (!isEncryptedSecret(stored)) return stored;
    if (!this.secretsCrypto.encryptionEnabled) {
      throw new Error(
        "SEC-02：provider apiKey 已加密落库，但当前未配置 SEC_SECRETS_KEY",
      );
    }
    return this.secretsCrypto.decryptValue(stored);
  }

  // ── 响应解析 ────────────────────────────────────────────────────────────

  private parseEmbeddingsResponse(raw: unknown): {
    model: string | null;
    data: EmbeddingItem[];
    usage: { promptTokens: number; totalTokens: number };
  } {
    const rec =
      raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const rows = Array.isArray(rec.data) ? rec.data : [];
    const data: EmbeddingItem[] = [];
    rows.forEach((item, index) => {
      if (!item || typeof item !== "object") return;
      const row = item as Record<string, unknown>;
      if (row.embedding === undefined || row.embedding === null) return;
      data.push({
        object: "embedding",
        index:
          typeof row.index === "number" && Number.isFinite(row.index)
            ? Math.floor(row.index)
            : index,
        embedding: row.embedding,
      });
    });
    if (data.length === 0) {
      throw new AiEmbeddingsError(
        "EMBEDDINGS_UPSTREAM",
        "上游 /embeddings 响应缺少 data 向量",
      );
    }
    const usageRaw =
      rec.usage && typeof rec.usage === "object"
        ? (rec.usage as Record<string, unknown>)
        : {};
    const promptTokens = usageCount(
      usageRaw.prompt_tokens ?? usageRaw.input_tokens ?? usageRaw.total_tokens,
    );
    const totalTokens = Math.max(
      promptTokens,
      usageCount(usageRaw.total_tokens),
    );
    const model =
      typeof rec.model === "string" && rec.model.trim()
        ? rec.model.trim()
        : null;
    return {
      model,
      data,
      usage: { promptTokens, totalTokens: totalTokens || promptTokens },
    };
  }
}
