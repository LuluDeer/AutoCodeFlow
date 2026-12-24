/**
 * R40-S12：用途级 Provider 备选链——配置持久化 + 非流式调用链编排。
 *
 * 分层：
 *  · 纯函数 / 归一：`ai-fallback.ts`；
 *  · 冷却记账：`ai-provider-health.ts`；
 *  · 本服务：读配置、保存校验、按候选顺序串联调用（主用 → 备选），失败记账。
 *
 * 调用链语义（非流式 `chatMultimodal`）：
 *  · 主用成功 → 直接返回；
 *  · 主用抛 **retryable** 错误（429/5xx/网络/超时，判据复用 `isRetryableLlmError`）
 *    → 记冷却，按序尝试备选；
 *  · 抛 **确定性** 错误（400/401/403/404/422 等）→ 不换端点，原样上抛；
 *  · 全部候选失败 → 上抛最后一个错误（保持 Nest HttpException 原样兼容上层）。
 *
 * 流式路径不在本批切换（见交付报告：半段回答风险）。
 */
import { Injectable, Logger, Optional } from "@nestjs/common";
import { SystemConfigService } from "../config/config.service";
import { AuditService } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  AI_PURPOSES,
  LEGACY_DEFAULTS,
  parseProvidersJson,
  type AiPurpose,
} from "./ai-providers";
import {
  fallbackConfigKey,
  MAX_FALLBACKS,
  parseFallbackConfig,
  planCandidates,
  describeErrorKind,
  isNonSwitchable,
  type FallbackEntry,
} from "./ai-fallback";
import type { ResolvedRoute, RouteOverride } from "./ai-route";
import {
  AiProviderHealthService,
  type ProviderHealthView,
} from "./ai-provider-health";
import { isRetryableLlmError } from "../agent/runtime/agent-llm-retry";

/** 候选编排入参：回调由 AiService 提供（复用其注册表加载与 axios 调用）。 */
export interface FallbackChainOptions<T> {
  purpose: AiPurpose;
  /** 已解析的主用路由。 */
  primaryRoute: ResolvedRoute;
  /** 把一个覆盖解析成路由；非法（禁用/deny/能力闸/模型名单/缺密钥）返回 null。 */
  resolve: (override: RouteOverride) => Promise<ResolvedRoute | null>;
  /** 实际调用一个路由并返回归一化响应。 */
  invoke: (route: ResolvedRoute) => Promise<T>;
}

/** 流式编排入参：与非流式相同，但调用回调由 chainStream 第二参单独传入。 */
export type StreamChainOptions<T> = Omit<FallbackChainOptions<T>, "invoke">;

@Injectable()
export class AiFallbackService {
  private readonly logger = new Logger(AiFallbackService.name);

  constructor(
    private readonly systemConfig: SystemConfigService,
    private readonly health: AiProviderHealthService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  /** 读取某用途的已归一备选（空数组 = 无备选，现状行为不变）。 */
  async getFallbacks(purpose: AiPurpose): Promise<FallbackEntry[]> {
    // 空库/未配置用途视为「无备选链」而不是 404：W13-4 真机验收在全新迁移库
    // 上抓出 PUT /ai/fallbacks 因缺键读面抛 CONFIG_ITEM_NOT_FOUND 的缺口。
    let raw: string | undefined;
    try {
      raw = (await this.systemConfig.findOne(fallbackConfigKey(purpose)))
        ?.value;
    } catch {
      raw = undefined;
    }
    return parseFallbackConfig(raw);
  }

  /** 管理面读：三个用途的备选配置 + provider 健康快照。 */
  async listAdminView(): Promise<{
    fallbacks: Record<AiPurpose, FallbackEntry[]>;
    health: ProviderHealthView[];
  }> {
    const purposes: AiPurpose[] = [...AI_PURPOSES];
    const [entries, health] = await Promise.all([
      Promise.all(
        purposes.map(
          async (purpose) =>
            [purpose, await this.getFallbacks(purpose)] as const,
        ),
      ),
      this.health.snapshot(),
    ]);
    return {
      fallbacks: Object.fromEntries(entries) as Record<
        AiPurpose,
        FallbackEntry[]
      >,
      health,
    };
  }

  /** 注册表内已知 provider id（配置条目 + 内置旧键合成条目）。 */
  private async knownProviderIds(): Promise<Set<string>> {
    // 注册表未配置（fresh DB）时 findOne 抛 NOT FOUND：与 legacyDefaults 回落语义一致，
    // 容错为空条目，不能让整条备选链保存在空库上崩掉。
    let raw: string | undefined;
    try {
      raw = (await this.systemConfig.findOne("ai.providers"))?.value;
    } catch {
      raw = undefined;
    }
    const parsed = parseProvidersJson(raw);
    const ids = new Set<string>(parsed.entries.map((e) => e.id));
    for (const id of Object.keys(LEGACY_DEFAULTS)) ids.add(id);
    return ids;
  }

  /**
   * 保存某用途的备选链。
   *
   * 校验：purpose 合法；条数 ≤ 上限；每个 provider 在注册表内存在；model 可选。
   * 空数组 = 一键清空恢复单主用行为。
   */
  async saveFallbacks(
    purpose: AiPurpose,
    entries: ReadonlyArray<{
      provider: string;
      model?: string;
      enabled?: boolean;
    }>,
  ): Promise<FallbackEntry[]> {
    if (!AI_PURPOSES.includes(purpose)) {
      throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PURPOSE, { purpose });
    }
    if (entries.length > MAX_FALLBACKS) {
      throw new AppError(ErrorCode.AI_FALLBACK_TOO_MANY, {
        max: MAX_FALLBACKS,
        count: entries.length,
      });
    }

    const known = await this.knownProviderIds();
    const normalized: FallbackEntry[] = [];
    const seen = new Set<string>();
    entries.forEach((raw) => {
      const provider = (raw.provider ?? "").trim().toLowerCase();
      if (!known.has(provider)) {
        throw new AppError(ErrorCode.AI_FALLBACK_INVALID_PROVIDER, {
          provider,
        });
      }
      if (seen.has(provider)) return; // 同 id 去重，保留首次出现
      seen.add(provider);
      const model = (raw.model ?? "").trim();
      normalized.push({
        provider,
        ...(model ? { model } : {}),
        enabled: raw.enabled !== false,
      });
    });

    await this.systemConfig.upsert({
      key: fallbackConfigKey(purpose),
      value: JSON.stringify({ fallbacks: normalized }),
      description: `${purpose} 用途的备选 provider 链（有序，最多 ${MAX_FALLBACKS} 条）`,
    });

    void this.audit
      ?.log({
        action: "ai.fallback.saved",
        resource: "ai_fallback",
        resourceId: purpose,
        detail: { purpose, count: normalized.length },
        result: "success",
      })
      .catch((err) =>
        this.logger.warn(
          `fallback 保存审计失败：${err instanceof Error ? err.message : String(err)}`,
        ),
      );

    return normalized;
  }

  /**
   * 规划候选顺序并解析为可用路由（非流式 / 流式共用）。
   */
  private async resolveCandidates<T>(opts: StreamChainOptions<T>): Promise<
    Array<{
      route: ResolvedRoute;
      source: "primary" | "fallback";
      fallbackIndex: number;
    }>
  > {
    const fallbacks = await this.getFallbacks(opts.purpose);
    const candidateIds = [
      opts.primaryRoute.provider,
      ...fallbacks.map((f) => f.provider),
    ];
    const cooled = await this.health.cooledDownIds(candidateIds);

    const primaryOverride: RouteOverride = {
      provider: opts.primaryRoute.provider,
      model: opts.primaryRoute.model,
    };
    const plans = planCandidates(
      primaryOverride,
      opts.primaryRoute.provider,
      fallbacks,
      cooled,
    );

    const candidates: Array<{
      route: ResolvedRoute;
      source: "primary" | "fallback";
      fallbackIndex: number;
    }> = [];
    for (const plan of plans) {
      const route =
        plan.source === "primary"
          ? opts.primaryRoute
          : await opts.resolve(plan.override);
      if (route) {
        candidates.push({
          route,
          source: plan.source,
          fallbackIndex: plan.fallbackIndex,
        });
      }
    }
    return candidates;
  }

  /**
   * 非流式候选链编排（详见文件头语义）。
   *
   * 确定性错误原样上抛；retryable 错误才切候选并记冷却；全程不碰流式主循环。
   */
  async chainNonFallback<T>(opts: FallbackChainOptions<T>): Promise<T> {
    const candidates = await this.resolveCandidates(opts);

    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const result = await opts.invoke(candidate.route);
        await this.health.recordSuccess(candidate.route.provider);
        return result;
      } catch (err) {
        lastError = err;
        // 确定性业务错误：不换端点，原样上抛（保持上层既有错误形态）。
        if (!isRetryableLlmError(err)) throw err;

        const kind = describeErrorKind(err);
        await this.health.recordFailure(candidate.route.provider, kind);
        this.logger.warn(
          `fallback(${opts.purpose}): provider=${candidate.route.provider} ` +
            `失败（${kind}），切换下一候选`,
        );
      }
    }
    throw lastError;
  }

  /**
   * 流式候选链编排（`chatMultimodalStream`）。
   *
   * 与非流式的唯一语义差异：首块之前失败（可重试）才切候选；一旦已产出 chunk，
   * 后续流中错误只记冷却并上抛——严禁换 provider 重发导致重复 token / 错乱工具调用。
   * 调用方通过 `markNonSwitchable` 标记首块后失败的错误。
   */
  async chainStream<T>(
    opts: StreamChainOptions<T>,
    invoke: (route: ResolvedRoute) => Promise<StreamChainInvocation<T>>,
  ): Promise<T> {
    const candidates = await this.resolveCandidates(opts);

    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const invocation = await invoke(candidate.route);
        await this.health.recordSuccess(candidate.route.provider);
        return invocation.result;
      } catch (err) {
        lastError = err;
        // 已产出后失败（不可切换标记）或确定性错误：不换端点，原样上抛。
        if (isNonSwitchable(err) || !isRetryableLlmError(err)) throw err;

        const kind = describeErrorKind(err);
        await this.health.recordFailure(candidate.route.provider, kind);
        this.logger.warn(
          `fallback-stream(${opts.purpose}): provider=${candidate.route.provider} ` +
            `首块前失败（${kind}），切换下一候选`,
        );
      }
    }
    throw lastError;
  }
}

/**
 * 流式候选编排结果：归一化响应 + 是否已向消费者产出过 chunk。
 *
 * `produced` 是"首块边界"判据：false 表示本次尝试在吐出任何 chunk 前就失败了，
 * 备选链可以切下一家；true 之后再失败，标记为不可切换并原样上抛。
 */
export interface StreamChainInvocation<T> {
  result: T;
  produced: boolean;
}
