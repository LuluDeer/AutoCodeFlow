import { Injectable, Logger } from "@nestjs/common";
import { AiService } from "./ai.service";
import { AiQuotaService, type ProviderUsageSummary } from "./ai-quota.service";
import { AiKeyPoolService, type AiKeyView } from "./ai-key-pool.service";
import { AiProviderHealthService } from "./ai-provider-health";
import type { ProviderHealthView } from "./ai-provider-health";
import { AiFallbackService } from "./ai-fallback.service";
import type { FallbackEntry } from "./ai-fallback";
import type { AiUsageLedger } from "./entities/ai-usage-ledger.entity";
import type { AiPurpose } from "./ai-providers";
import { describeErrorKind } from "./ai-fallback";

/** 看板单 provider 卡片。 */
export interface AiOpsProviderCard {
  id: string;
  label: string;
  transport: string;
  enabled: boolean;
  health: ProviderHealthView | null;
  keyPool: {
    total: number;
    healthy: number;
    cooled: number;
    keys: AiKeyView[];
  };
  usage: ProviderUsageSummary | null;
}

/** GET /ai/ops/health-dashboard 聚合视图。 */
export interface AiOpsDashboard {
  generatedAt: string;
  providers: AiOpsProviderCard[];
  usageSummary: ProviderUsageSummary[];
  recentLedger: AiUsageLedger[];
  fallbacks: {
    fallbacks: Record<AiPurpose, FallbackEntry[]>;
    health: ProviderHealthView[];
  };
}

/** POST /ai/ops/health-probe 单 provider 探测结果。 */
export interface AiOpsProbeResult {
  providerId: string;
  ok: boolean;
  message: string;
  latencyMs: number;
}

/** 主动探测并发上限（有界，避免对远端打满）。 */
const PROBE_CONCURRENCY = 4;

/**
 * W3-2：AI Ops 看板聚合 + 主动探测。
 *
 * 纯编排层：健康状态来自 AiProviderHealthService，Key 池来自 AiKeyPoolService，
 * 用量聚合来自 AiQuotaService（SQL 分组），备选链摘要来自 AiFallbackService。
 */
@Injectable()
export class AiOpsService {
  private readonly logger = new Logger(AiOpsService.name);

  constructor(
    private readonly aiService: AiService,
    private readonly quota: AiQuotaService,
    private readonly keyPool: AiKeyPoolService,
    private readonly health: AiProviderHealthService,
    private readonly fallback: AiFallbackService,
  ) {}

  /** 聚合看板：健康冷却 + Key 池 + 近窗口用量 + 最近台账 + 备选链摘要。 */
  async dashboard(windowHours = 1): Promise<AiOpsDashboard> {
    const [
      { providers },
      healthSnap,
      usageSummary,
      recentLedger,
      fallbackView,
    ] = await Promise.all([
      this.aiService.listProviderViews(),
      this.health.snapshot(),
      this.quota.usageSummary(windowHours),
      this.quota.recentLedger(50),
      this.fallback.listAdminView(),
    ]);

    const healthBy = new Map(healthSnap.map((h) => [h.providerId, h]));
    const usageBy = new Map(usageSummary.map((u) => [u.providerId, u]));

    const cards: AiOpsProviderCard[] = await Promise.all(
      providers.map(async (entry) => {
        const keys = await this.keyPool.listKeyViews(entry.id);
        const cooled = keys.filter((k) => k.inCooldown).length;
        return {
          id: entry.id,
          label: entry.label,
          transport: entry.transport,
          enabled: entry.enabled,
          health: healthBy.get(entry.id) ?? null,
          keyPool: {
            total: keys.length,
            healthy: keys.length - cooled,
            cooled,
            keys,
          },
          usage: usageBy.get(entry.id) ?? null,
        };
      }),
    );

    return {
      generatedAt: new Date().toISOString(),
      providers: cards,
      usageSummary,
      recentLedger,
      fallbacks: {
        fallbacks: fallbackView.fallbacks,
        health: fallbackView.health,
      },
    };
  }

  /**
   * 主动探测：对启用的 provider 做有界并发连通性测试，结果回写健康服务。
   * 复用 AiService.testProvider（同一套路由 / 守卫 / 配额与台账路径）。
   */
  async probe(): Promise<AiOpsProbeResult[]> {
    const { providers } = await this.aiService.listProviderViews();
    const enabled = providers.filter((p) => p.enabled);

    return this.mapBounded(enabled, PROBE_CONCURRENCY, async (entry) => {
      const started = Date.now();
      try {
        const test = await this.aiService.testProvider({
          providerId: entry.id,
          purpose: "agent",
        });
        if (test.ok) {
          await this.health.recordSuccess(entry.id);
        } else {
          await this.health.recordFailure(entry.id, test.errorCode ?? "probe");
        }
        return {
          providerId: entry.id,
          ok: test.ok,
          message: test.message,
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        const kind = describeErrorKind(err);
        await this.health.recordFailure(entry.id, kind);
        this.logger.warn(
          `health-probe provider=${entry.id} 失败：${err instanceof Error ? err.message : String(err)}`,
        );
        return {
          providerId: entry.id,
          ok: false,
          message: kind,
          latencyMs: Date.now() - started,
        };
      }
    });
  }

  private async mapBounded<T, R>(
    items: T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let cursor = 0;
    const workers = Array.from(
      { length: Math.max(1, Math.min(limit, items.length)) },
      async () => {
        while (cursor < items.length) {
          const i = cursor++;
          results[i] = await fn(items[i], i);
        }
      },
    );
    await Promise.all(workers);
    return results;
  }
}
