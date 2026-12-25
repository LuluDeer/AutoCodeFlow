import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { LlmGatewayAliasService } from "./llm-gateway-alias.service";
import type { ResolvedAlias } from "./llm-gateway-alias";
import { LlmGatewayCallLog } from "./entities/llm-gateway-call-log.entity";
import { LlmGatewayRoutingVariant } from "./entities/llm-gateway-routing-variant.entity";
import { modelRoutingError } from "./model-routing.errors";
import {
  normalizeRoutingVariants,
  pickRoutingVariant,
  routingHashKey,
  type LlmGatewayRoutingReason,
} from "./llm-gateway-routing-variants";

/** 路由变体整组保存的审计 action（与交接单 / 审计标签白名单共用）。 */
export const LLM_GATEWAY_ROUTING_VARIANTS_UPSERT_AUDIT_ACTION =
  "llm_gateway.routing_variants_upsert";

/** 路由变体管理面视图。 */
export interface RoutingVariantView {
  id: string;
  alias: string;
  model: string;
  weight: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 一个 alias 的整组路由变体视图。 */
export interface RoutingVariantGroupView {
  alias: string;
  totalWeight: number;
  variants: RoutingVariantView[];
}

/** 按变体聚合的调用统计行。 */
export interface RoutingVariantStatsRow {
  variant: string;
  calls: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  lastCalledAt: string | null;
}

/** 一次网关请求的别名 + 变体决策结果（供调用台账留痕）。 */
export interface RoutingVariantResolution extends ResolvedAlias {
  routingVariant: string | null;
  routingReason: LlmGatewayRoutingReason;
}

/** 管理面写操作的审计操作者信息。 */
export interface RoutingVariantActor {
  userId?: number;
  username?: string;
  ip?: string;
}

/**
 * W17-4：LLM 网关模型路由 A/B 变体服务。
 *
 * - 管理面：按 alias 读写整组变体（权重和 ≤ 100，非法 400），写
 *   `llm_gateway.routing_variants_upsert` 审计（fail-open，@Optional 注入）；
 * - 网关面：`resolveRequest()` 在别名解析时按稳定哈希键选变体（0 权重跳过，
 *   全禁用 / 桶落空回落原 alias 解析），并返回 routingVariant/routingReason 供
 *   调用台账留痕；
 * - 统计面：`getStats()` 按 `routingVariant` 聚合调用数 / 错误率。
 */
@Injectable()
export class LlmGatewayRoutingVariantsService {
  private readonly logger = new Logger(LlmGatewayRoutingVariantsService.name);

  constructor(
    @InjectRepository(LlmGatewayRoutingVariant)
    private readonly variantRepo: Repository<LlmGatewayRoutingVariant>,
    @InjectRepository(LlmGatewayCallLog)
    private readonly logRepo: Repository<LlmGatewayCallLog>,
    private readonly aliases: LlmGatewayAliasService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  /** 管理面：读取指定 alias 的整组变体（alias 不存在 404 ALIAS_NOT_FOUND）。 */
  async getVariants(alias: string): Promise<RoutingVariantGroupView> {
    const target = this.requireAliasName(alias);
    await this.assertAliasExists(target);
    const rows = await this.variantRepo.find({
      where: { alias: target },
      order: { model: "ASC" },
    });
    return this.toGroupView(target, rows);
  }

  /**
   * 管理面：整组替换指定 alias 的变体。
   *
   * 校验：alias 必须存在于别名映射（否则 404 MODEL_ROUTING_ALIAS_NOT_FOUND）；
   * 载荷经 `normalizeRoutingVariants`（权重 0..100 整数、权重和 ≤ 100、model
   * 唯一非空）→ 非法 400 MODEL_ROUTING_INVALID_VARIANTS。写后留审计（fail-open）。
   */
  async replaceVariants(
    alias: string,
    input: unknown,
    actor?: RoutingVariantActor,
  ): Promise<RoutingVariantGroupView> {
    const target = this.requireAliasName(alias);
    await this.assertAliasExists(target);
    const normalized = normalizeRoutingVariants(input);
    const totalWeight = normalized.reduce((sum, v) => sum + v.weight, 0);

    const manager = this.variantRepo.manager;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (tx) => {
        await tx.delete(LlmGatewayRoutingVariant, { alias: target });
        if (normalized.length > 0) {
          await tx.insert(
            LlmGatewayRoutingVariant,
            normalized.map((v) => ({
              alias: target,
              model: v.model,
              weight: v.weight,
              enabled: v.enabled,
            })),
          );
        }
      });
    } else {
      await this.variantRepo.delete({ alias: target });
      for (const v of normalized) {
        await this.variantRepo.save(
          this.variantRepo.create({
            alias: target,
            model: v.model,
            weight: v.weight,
            enabled: v.enabled,
          }),
        );
      }
    }

    await this.writeAudit({
      action: LLM_GATEWAY_ROUTING_VARIANTS_UPSERT_AUDIT_ACTION,
      resource: "llm_gateway_routing_variant",
      resourceId: target,
      // detail 只记配置数字与模型名，绝不记请求正文或密钥
      detail: {
        alias: target,
        totalWeight,
        variants: normalized.map((v) => ({
          model: v.model,
          weight: v.weight,
          enabled: v.enabled,
        })),
      },
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
    });

    const rows = await this.variantRepo.find({
      where: { alias: target },
      order: { model: "ASC" },
    });
    return this.toGroupView(target, rows);
  }

  /**
   * 网关面：别名解析 + 变体选择。
   *
   * - 请求直接点名 model（非 alias）→ routingReason=`explicit`，routingVariant=null；
   * - alias 无变体配置 → 原 alias 解析，routingReason=`single`，routingVariant=null；
   * - 有变体 → 稳定哈希桶选 model（weighted / single）；全禁用 / 0 权重 / 桶落空
   *   → `fallback`，回落原 alias 解析，routingVariant=null。
   */
  async resolveRequest(
    requested: string,
    apiKeyId: number,
    stickyKey: string | null,
  ): Promise<RoutingVariantResolution> {
    const base = await this.aliases.resolve(requested);
    if (!base.aliasKey) {
      return { ...base, routingVariant: null, routingReason: "explicit" };
    }

    let rows: LlmGatewayRoutingVariant[];
    try {
      rows = await this.variantRepo.find({ where: { alias: base.aliasKey } });
    } catch (err) {
      // 变体表不可读（迁移未完成 / 临时故障）→ 回落原 alias 解析，不阻断主链路
      this.logger.warn(
        `读取路由变体失败，按原 alias 解析处理：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { ...base, routingVariant: null, routingReason: "single" };
    }

    if (rows.length === 0) {
      return { ...base, routingVariant: null, routingReason: "single" };
    }

    const decision = pickRoutingVariant(
      rows,
      routingHashKey(apiKeyId, stickyKey),
    );
    if (!decision.variant) {
      return { ...base, routingVariant: null, routingReason: decision.reason };
    }

    const target = await this.resolveVariantTarget(decision.variant, base);
    return {
      ...target,
      aliasKey: base.aliasKey,
      routingVariant: decision.variant,
      routingReason: decision.reason,
    };
  }

  /**
   * 管理面：按 routingVariant 聚合调用数与错误率。
   *
   * 错误 = `llm_gateway_call_logs.status <> 'ok'`（error / denied / rate_limited 均
   * 算非成功）；`errorRate` 是 0..1 的四位小数比例。传 `alias` 时限定该 alias
   * 的 modelRequested，并补齐该 alias 已配置但暂无调用的变体（calls=0）。
   */
  async getStats(alias?: string | null): Promise<RoutingVariantStatsRow[]> {
    const target = alias != null && alias.trim() ? alias.trim() : null;
    if (target) await this.assertAliasExists(target);

    const raw: unknown = await this.logRepo.query(
      `SELECT "routingVariant" AS "variant",
              COUNT(*)::int AS "calls",
              COUNT(*) FILTER (WHERE "status" <> 'ok')::int AS "errors",
              COALESCE(ROUND(AVG("latencyMs")), 0)::int AS "avgLatencyMs",
              COALESCE(SUM("promptTokens"), 0)::int AS "promptTokens",
              COALESCE(SUM("completionTokens"), 0)::int AS "completionTokens",
              COALESCE(SUM("costMicroUsd"), 0)::text AS "costMicroUsd",
              MAX("createdAt") AS "lastCalledAt"
         FROM "llm_gateway_call_logs"
        WHERE "routingVariant" IS NOT NULL
          AND ($1::text IS NULL OR "modelRequested" = $1)
        GROUP BY "routingVariant"
        ORDER BY "calls" DESC, "variant" ASC`,
      [target],
    );
    const rows = Array.isArray(raw)
      ? (raw as Array<Record<string, unknown>>)
      : [];
    const stats: RoutingVariantStatsRow[] = rows.map((row) => {
      const calls = Number(row.calls ?? 0);
      const errors = Number(row.errors ?? 0);
      const last = row.lastCalledAt;
      return {
        variant: String(row.variant ?? ""),
        calls,
        errors,
        errorRate: calls > 0 ? Math.round((errors / calls) * 10000) / 10000 : 0,
        avgLatencyMs: Number(row.avgLatencyMs ?? 0),
        promptTokens: Number(row.promptTokens ?? 0),
        completionTokens: Number(row.completionTokens ?? 0),
        costMicroUsd: Number(row.costMicroUsd ?? 0),
        lastCalledAt:
          last == null
            ? null
            : last instanceof Date
              ? last.toISOString()
              : String(last),
      };
    });

    if (target) {
      const configured = await this.variantRepo.find({
        where: { alias: target },
      });
      const seen = new Set(stats.map((row) => row.variant));
      for (const variant of configured) {
        if (seen.has(variant.model)) continue;
        stats.push({
          variant: variant.model,
          calls: 0,
          errors: 0,
          errorRate: 0,
          avgLatencyMs: 0,
          promptTokens: 0,
          completionTokens: 0,
          costMicroUsd: 0,
          lastCalledAt: null,
        });
      }
    }
    return stats;
  }

  private requireAliasName(alias: string): string {
    const target = (alias ?? "").trim();
    if (!target || target.length > 128) {
      throw modelRoutingError("MODEL_ROUTING_ALIAS_NOT_FOUND", {
        alias: target,
      });
    }
    return target;
  }

  private async assertAliasExists(alias: string): Promise<void> {
    const map = await this.aliases.getAliasesView();
    if (!Object.prototype.hasOwnProperty.call(map, alias)) {
      throw modelRoutingError("MODEL_ROUTING_ALIAS_NOT_FOUND", { alias });
    }
  }

  /**
   * 把命中的变体 model 解析为最终目标：`provider/model` 复合名直接拆；
   * 命中别名映射（变体 model 是另一个 alias）沿链解引用；否则沿用原 alias 的
   * providerId（变体 model 视为同 provider 的模型名）。
   */
  private async resolveVariantTarget(
    variantModel: string,
    base: ResolvedAlias,
  ): Promise<{ providerId: string | null; model: string }> {
    const trimmed = variantModel.trim();
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
      return {
        providerId: trimmed.slice(0, slash),
        model: trimmed.slice(slash + 1),
      };
    }
    try {
      const resolved = await this.aliases.resolve(trimmed);
      if (resolved.aliasKey) {
        return { providerId: resolved.providerId, model: resolved.model };
      }
    } catch {
      // 变体名按普通模型名处理
    }
    return { providerId: base.providerId, model: trimmed };
  }

  private toGroupView(
    alias: string,
    rows: LlmGatewayRoutingVariant[],
  ): RoutingVariantGroupView {
    return {
      alias,
      totalWeight: rows.reduce((sum, row) => sum + Number(row.weight), 0),
      variants: rows.map((row) => ({
        id: row.id,
        alias: row.alias,
        model: row.model,
        weight: Number(row.weight),
        enabled: row.enabled,
        createdAt: this.toIso(row.createdAt),
        updatedAt: this.toIso(row.updatedAt),
      })),
    };
  }

  private toIso(value: Date | string | null | undefined): string {
    if (value == null) return "";
    return value instanceof Date ? value.toISOString() : String(value);
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `路由变体审计写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
