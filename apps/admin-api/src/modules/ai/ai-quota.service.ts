import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AI_PURPOSES, type AiPurpose } from "./ai-providers";
import { AiQuotaRule } from "./entities/ai-quota-rule.entity";
import type {
  AiQuotaPeriod,
  AiQuotaTargetType,
} from "./entities/ai-quota-rule.entity";
import { AiQuotaBucket } from "./entities/ai-quota-bucket.entity";
import { AiUsageLedger } from "./entities/ai-usage-ledger.entity";
import type { AiUsageStatus } from "./entities/ai-usage-ledger.entity";
import { AiOpsError } from "./ai-ops.errors";
import {
  periodBucketKey,
  ruleMatchesScope,
  scopePriority,
} from "./ai-quota.util";

/** 调用配额上下文（过闸入参）。 */
export interface QuotaContext {
  purpose: AiPurpose;
  providerId: string;
  callerUserId?: string | null;
  callerRef?: string | null;
  /**
   * W38-4：本次调用归属的 agent 会话（可空）。
   *
   * 只有 agent 运行时会话能带上这个键；analysis / 网关等非会话调用保持 null。
   * `callerRef` 仍按既有口径写调用方覆盖的 provider 名，不拿它当会话键。
   */
  sessionId?: string | null;
  /** W47-6：关联的 agent_steps.seq（可选，随会话透传至台账）。 */
  stepSeq?: number | null;
  /** 预占 token 估值（输出预算 + 输入粗估）。 */
  estTokens: number;
  /** 预占调用次数，缺省 1。 */
  estCalls?: number;
}

/** 一条已预占的规则桶。 */
export interface QuotaHoldEntry {
  rule: AiQuotaRule;
  periodBucket: string;
  estTokens: number;
  estCalls: number;
}

/** 一次调用的预占句柄；结算 / 失败释放都按它回写。 */
export interface QuotaHold {
  entries: QuotaHoldEntry[];
  ctx: QuotaContext;
}

/** 台账写入的用量口径。 */
export interface LedgerUsage {
  tokensIn: number;
  tokensOut: number;
  cachedTokens?: number;
}

/** 台账归因元数据。 */
export interface LedgerMeta {
  providerId: string;
  model: string;
  latencyMs: number;
  errorKind?: string | null;
  callerUserId?: string | null;
  callerRef?: string | null;
  /** W38-4：归属会话；缺省时结算路径回落到 `hold.ctx.sessionId`。 */
  sessionId?: string | null;
  /** W47-6：关联的 agent_steps.seq；缺省时回落到 `hold.ctx.stepSeq`。 */
  stepSeq?: number | null;
  /** W47-6：流式首块到达延迟毫秒数（非流式或失败未出块可为 null）。 */
  ttftMs?: number | null;
  /** W47-6：流式纯生成阶段耗时毫秒数（`totalMs - ttftMs`；输出速率唯一分母）。 */
  generationDurationMs?: number | null;
  /** W47-6：本次调用实际尝试次数（含重试/换 Key/切备选，缺省 1）。 */
  attemptCount?: number;
  /** W47-6：本次调用经历的备选 Provider / 模型切换跳数（缺省 0）。 */
  fallbackHops?: number;
  /** W47-6：实际使用 Key 的 16 位脱敏短指纹（用于多 Key 池归因，非明文）。 */
  keyFingerprint?: string | null;
}

/** 台账 Trace 观测字段（W47-6，全可选，向后兼容）。 */
export interface LedgerTrace {
  stepSeq?: number | null;
  ttftMs?: number | null;
  generationDurationMs?: number | null;
  attemptCount?: number;
  fallbackHops?: number;
  keyFingerprint?: string | null;
}

/** 规则 CRUD 入参。 */
export interface QuotaRuleInput {
  purpose: AiPurpose;
  targetType?: AiQuotaTargetType;
  targetId?: string | null;
  period: AiQuotaPeriod;
  tokenBudget: number;
  callBudget?: number | null;
  enabled?: boolean;
}

/** 看板单 provider 聚合行。 */
export interface ProviderUsageSummary {
  providerId: string;
  totalCalls: number;
  succeeded: number;
  failed: number;
  quotaRejected: number;
  avgTokens: number;
  avgLatencyMs: number;
}

const TARGET_TYPES: readonly AiQuotaTargetType[] = [
  "purpose",
  "user",
  "provider",
];
const PERIODS: readonly AiQuotaPeriod[] = ["day", "month"];

/**
 * W3-2：配额闸 + 消耗台账。
 *
 * 零行为兼容：无规则匹配时 `preflight` 直接返回 null（零 DB 开销放行）；
 * 规则命中后才走 PG 条件 UPDATE 原子预占（不依赖 Redis 持久性，重启不丢桶）。
 * DB 读规则失败按 fail-open 放行（无法判断是否配了规则）；命中规则后的预占
 * / 结算失败不吞——按 fail-closed 语义上抛，由调用方记失败台账。
 */
@Injectable()
export class AiQuotaService {
  private readonly logger = new Logger(AiQuotaService.name);

  constructor(
    @InjectRepository(AiQuotaRule)
    private readonly ruleRepo: Repository<AiQuotaRule>,
    @InjectRepository(AiQuotaBucket)
    private readonly bucketRepo: Repository<AiQuotaBucket>,
    @InjectRepository(AiUsageLedger)
    private readonly ledgerRepo: Repository<AiUsageLedger>,
  ) {}

  // ── 规则 CRUD ────────────────────────────────────────────────────────

  async listRules(): Promise<AiQuotaRule[]> {
    const rows = await this.ruleRepo.find({
      order: { purpose: "ASC", targetType: "ASC", targetId: "ASC" },
    });
    return rows;
  }

  async createRule(input: QuotaRuleInput): Promise<AiQuotaRule> {
    const normalized = this.validate(input);
    const rule = this.ruleRepo.create({
      purpose: normalized.purpose,
      targetType: normalized.targetType,
      targetId: normalized.targetId,
      period: normalized.period,
      tokenBudget: String(normalized.tokenBudget),
      callBudget:
        normalized.callBudget == null ? null : String(normalized.callBudget),
      enabled: normalized.enabled,
    });
    // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
    return this.ruleRepo.save(rule);
  }

  async updateRule(id: string, input: QuotaRuleInput): Promise<AiQuotaRule> {
    const existing = await this.ruleRepo.findOneBy({ id });
    if (!existing) {
      throw new AiOpsError("AI_QUOTA_RULE_NOT_FOUND", { id });
    }
    const normalized = this.validate(input);
    Object.assign(existing, normalized);
    // adr-026-exempt: ADMIN 配额规则参数编辑保存，无并发状态机谓词，按规则主键更新预算配置
    return this.ruleRepo.save(existing);
  }

  async deleteRule(id: string): Promise<void> {
    const existing = await this.ruleRepo.findOneBy({ id });
    if (!existing) {
      throw new AiOpsError("AI_QUOTA_RULE_NOT_FOUND", { id });
    }
    await this.ruleRepo.remove(existing);
  }

  private validate(input: QuotaRuleInput): QuotaRuleInput {
    if (!AI_PURPOSES.includes(input.purpose)) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `purpose 必须为 ${AI_PURPOSES.join("/")}`,
      });
    }
    const targetType = input.targetType ?? "purpose";
    if (!TARGET_TYPES.includes(targetType)) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `targetType 必须为 ${TARGET_TYPES.join("/")}`,
      });
    }
    const targetId =
      targetType === "purpose" ? null : (input.targetId ?? "").trim();
    if (targetType !== "purpose" && !targetId) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `targetType=${targetType} 时 targetId 必填`,
      });
    }
    if (!PERIODS.includes(input.period)) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: `period 必须为 ${PERIODS.join("/")}`,
      });
    }
    if (!Number.isFinite(input.tokenBudget) || input.tokenBudget <= 0) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: "tokenBudget 必须为正整数",
      });
    }
    if (
      input.callBudget != null &&
      (!Number.isFinite(input.callBudget) || input.callBudget <= 0)
    ) {
      throw new AiOpsError("AI_QUOTA_RULE_INVALID", {
        detail: "callBudget 必须为正整数或空",
      });
    }
    return {
      purpose: input.purpose,
      targetType,
      targetId: targetId || null,
      period: input.period,
      tokenBudget: Math.floor(input.tokenBudget),
      callBudget:
        input.callBudget == null ? null : Math.floor(input.callBudget),
      enabled: input.enabled !== false,
    };
  }

  // ── 调用前闸（原子预占）─────────────────────────────────────────────

  /**
   * 调用前预占。无规则命中返回 null（调用方照常走原路径）；命中则对每条匹配
   * 规则做条件 UPDATE 预占，任一桶超预算即整体回滚已预占项并抛 AI_QUOTA_EXCEEDED。
   */
  async preflight(ctx: QuotaContext): Promise<QuotaHold | null> {
    let rules: AiQuotaRule[];
    try {
      rules = await this.ruleRepo.find({ where: { enabled: true } });
    } catch (err) {
      // 读规则失败：无法判断是否配了规则——fail-open 放行，记 warn 不打挂调用。
      this.logger.warn(
        `配额规则读取失败，本次放行：${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    const matched = rules
      .filter((rule) => ruleMatchesScope(rule, ctx))
      .sort(
        (a, b) => scopePriority(a.targetType) - scopePriority(b.targetType),
      );
    if (matched.length === 0) return null;

    const entries: QuotaHoldEntry[] = [];
    for (const rule of matched) {
      const periodBucket = periodBucketKey(rule.period);
      const estTokens = Math.max(1, Math.floor(ctx.estTokens));
      const estCalls = Math.max(1, ctx.estCalls ?? 1);
      const tokenBudget = Number(rule.tokenBudget);
      const callBudget =
        rule.callBudget == null ? null : Number(rule.callBudget);

      const reserved = await this.reserveBucket(
        rule.id,
        periodBucket,
        estTokens,
        estCalls,
        tokenBudget,
        callBudget,
      );
      if (!reserved) {
        await this.releaseEntries(entries);
        const usage = await this.currentUsage(rule.id, periodBucket);
        await this.recordLedger(
          { purpose: ctx.purpose, providerId: ctx.providerId, model: "" },
          {
            status: "quota_rejected",
            latencyMs: 0,
            errorKind: "quota_exceeded",
          },
          {
            callerUserId: ctx.callerUserId,
            callerRef: ctx.callerRef,
            sessionId: ctx.sessionId,
          },
          { stepSeq: ctx.stepSeq ?? null },
        );
        throw new AiOpsError("AI_QUOTA_EXCEEDED", {
          purpose: ctx.purpose,
          period: rule.period,
          used: usage.usedTokens,
          budget: tokenBudget,
        });
      }
      entries.push({ rule, periodBucket, estTokens, estCalls });
    }
    return { entries, ctx };
  }

  /** 条件 UPDATE 原子预占；未返回行 = 超预算（不扣减）。 */
  private async reserveBucket(
    ruleId: string,
    periodBucket: string,
    estTokens: number,
    estCalls: number,
    tokenBudget: number,
    callBudget: number | null,
  ): Promise<boolean> {
    const rows = await this.bucketRepo.query(
      `INSERT INTO "ai_quota_buckets"
         ("ruleId", "periodBucket", "usedTokens", "usedCalls", "updatedAt")
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT ("ruleId", "periodBucket") DO UPDATE SET
         "usedTokens" = "ai_quota_buckets"."usedTokens" + $3,
         "usedCalls" = "ai_quota_buckets"."usedCalls" + $4,
         "updatedAt" = now()
       WHERE "ai_quota_buckets"."usedTokens" + $3 <= $5
         AND ($6::bigint IS NULL OR "ai_quota_buckets"."usedCalls" + $4 <= $6)
       RETURNING "id"`,
      [ruleId, periodBucket, estTokens, estCalls, tokenBudget, callBudget],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /** 成功结算：按实际用量修正预占桶，并写成功台账。 */
  async settleSuccess(
    hold: QuotaHold | null,
    usage: LedgerUsage,
    meta: LedgerMeta,
  ): Promise<void> {
    // W38-4：会话键以 meta 为准，缺省回落到过闸时留下的 hold 上下文。
    const sessionId = meta.sessionId ?? hold?.ctx.sessionId ?? null;
    const stepSeq = meta.stepSeq ?? hold?.ctx.stepSeq ?? null;
    if (hold) {
      const actualTokens = Math.max(0, usage.tokensIn + usage.tokensOut);
      for (const entry of hold.entries) {
        const deltaTokens = actualTokens - entry.estTokens;
        const deltaCalls = 1 - entry.estCalls;
        await this.adjustBucket(
          entry.rule.id,
          entry.periodBucket,
          deltaTokens,
          deltaCalls,
        );
      }
    }
    await this.recordLedger(
      {
        purpose: hold?.ctx.purpose ?? "agent",
        providerId: meta.providerId,
        model: meta.model,
      },
      {
        status: "succeeded",
        tokensIn: usage.tokensIn,
        tokensOut: usage.tokensOut,
        cachedTokens: usage.cachedTokens ?? 0,
        latencyMs: meta.latencyMs,
      },
      {
        callerUserId: meta.callerUserId,
        callerRef: meta.callerRef,
        sessionId,
      },
      {
        stepSeq,
        ttftMs: meta.ttftMs,
        generationDurationMs: meta.generationDurationMs,
        attemptCount: meta.attemptCount,
        fallbackHops: meta.fallbackHops,
        keyFingerprint: meta.keyFingerprint,
      },
    );
  }

  /** 失败结算：释放预占，写失败台账。 */
  async settleFailure(
    hold: QuotaHold | null,
    meta: LedgerMeta & { errorKind: string },
  ): Promise<void> {
    const sessionId = meta.sessionId ?? hold?.ctx.sessionId ?? null;
    const stepSeq = meta.stepSeq ?? hold?.ctx.stepSeq ?? null;
    if (hold) await this.releaseEntries(hold.entries);
    await this.recordLedger(
      {
        purpose: hold?.ctx.purpose ?? "agent",
        providerId: meta.providerId,
        model: meta.model,
      },
      {
        status: "failed",
        latencyMs: meta.latencyMs,
        errorKind: meta.errorKind,
      },
      {
        callerUserId: meta.callerUserId,
        callerRef: meta.callerRef,
        sessionId,
      },
      {
        stepSeq,
        ttftMs: meta.ttftMs,
        generationDurationMs: meta.generationDurationMs,
        attemptCount: meta.attemptCount,
        fallbackHops: meta.fallbackHops,
        keyFingerprint: meta.keyFingerprint,
      },
    );
  }

  private async releaseEntries(entries: QuotaHoldEntry[]): Promise<void> {
    for (const entry of entries) {
      await this.adjustBucket(
        entry.rule.id,
        entry.periodBucket,
        -entry.estTokens,
        -entry.estCalls,
      );
    }
  }

  private async adjustBucket(
    ruleId: string,
    periodBucket: string,
    deltaTokens: number,
    deltaCalls: number,
  ): Promise<void> {
    await this.bucketRepo.query(
      `UPDATE "ai_quota_buckets"
       SET "usedTokens" = GREATEST("usedTokens" + $3, 0),
           "usedCalls" = GREATEST("usedCalls" + $4, 0),
           "updatedAt" = now()
       WHERE "ruleId" = $1 AND "periodBucket" = $2`,
      [ruleId, periodBucket, Math.floor(deltaTokens), Math.floor(deltaCalls)],
    );
  }

  private async currentUsage(
    ruleId: string,
    periodBucket: string,
  ): Promise<{ usedTokens: number; usedCalls: number }> {
    const row = await this.bucketRepo.findOneBy({ ruleId, periodBucket });
    return {
      usedTokens: row ? Number(row.usedTokens) : 0,
      usedCalls: row ? Number(row.usedCalls) : 0,
    };
  }

  private async recordLedger(
    base: { purpose: AiPurpose; providerId: string; model: string },
    usage: {
      status: AiUsageStatus;
      tokensIn?: number;
      tokensOut?: number;
      cachedTokens?: number;
      latencyMs: number;
      errorKind?: string | null;
    },
    caller: {
      callerUserId?: string | null;
      callerRef?: string | null;
      /** W38-4：归属会话（裸 uuid；非会话调用为 null）。 */
      sessionId?: string | null;
    },
    trace?: LedgerTrace,
  ): Promise<void> {
    const stepSeq =
      typeof trace?.stepSeq === "number" &&
      Number.isFinite(trace.stepSeq) &&
      trace.stepSeq > 0
        ? Math.floor(trace.stepSeq)
        : null;
    const ttftMs =
      typeof trace?.ttftMs === "number" &&
      Number.isFinite(trace.ttftMs) &&
      trace.ttftMs >= 0
        ? Math.floor(trace.ttftMs)
        : null;
    const generationDurationMs =
      typeof trace?.generationDurationMs === "number" &&
      Number.isFinite(trace.generationDurationMs) &&
      trace.generationDurationMs >= 0
        ? Math.floor(trace.generationDurationMs)
        : null;
    const attemptCount =
      typeof trace?.attemptCount === "number" &&
      Number.isFinite(trace.attemptCount)
        ? Math.min(32767, Math.max(1, Math.floor(trace.attemptCount)))
        : 1;
    const fallbackHops =
      typeof trace?.fallbackHops === "number" &&
      Number.isFinite(trace.fallbackHops)
        ? Math.min(32767, Math.max(0, Math.floor(trace.fallbackHops)))
        : 0;
    const rawFp =
      typeof trace?.keyFingerprint === "string"
        ? trace.keyFingerprint.trim()
        : "";
    const keyFingerprint = rawFp ? rawFp.slice(0, 16) : null;

    try {
      await this.ledgerRepo.insert({
        purpose: base.purpose,
        providerId: base.providerId,
        model: base.model,
        status: usage.status,
        tokensIn: String(Math.max(0, Math.floor(usage.tokensIn ?? 0))),
        tokensOut: String(Math.max(0, Math.floor(usage.tokensOut ?? 0))),
        cachedTokens: String(Math.max(0, Math.floor(usage.cachedTokens ?? 0))),
        callCount: 1,
        latencyMs: Math.max(0, Math.floor(usage.latencyMs)),
        errorKind: usage.errorKind ?? null,
        callerUserId: caller.callerUserId ?? null,
        callerRef: caller.callerRef ?? null,
        sessionId: caller.sessionId ?? null,
        stepSeq,
        ttftMs,
        generationDurationMs,
        attemptCount,
        fallbackHops,
        keyFingerprint,
      });
    } catch (err) {
      // 台账写入失败不回滚主调用——只记 warn，归因缺失不影响业务路径。
      this.logger.warn(
        `台账写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── 看板读面 ─────────────────────────────────────────────────────────

  /** 规则 + 当前周期已用量 / 剩余量。 */
  async ruleUsageView(): Promise<
    Array<
      AiQuotaRule & {
        periodBucket: string;
        usedTokens: number;
        usedCalls: number;
        remainingTokens: number | null;
        remainingCalls: number | null;
      }
    >
  > {
    const rules = await this.listRules();
    return Promise.all(
      rules.map(async (rule) => {
        const periodBucket = periodBucketKey(rule.period);
        const usage = await this.currentUsage(rule.id, periodBucket);
        const tokenBudget = Number(rule.tokenBudget);
        const callBudget =
          rule.callBudget == null ? null : Number(rule.callBudget);
        return {
          ...rule,
          periodBucket,
          usedTokens: usage.usedTokens,
          usedCalls: usage.usedCalls,
          remainingTokens: Math.max(0, tokenBudget - usage.usedTokens),
          remainingCalls:
            callBudget == null
              ? null
              : Math.max(0, callBudget - usage.usedCalls),
        };
      }),
    );
  }

  /** 近 N 小时各 provider 聚合（SQL 分组，不全表拉内存）。 */
  async usageSummary(windowHours: number): Promise<ProviderUsageSummary[]> {
    const rows = (await this.ledgerRepo.query(
      `SELECT "providerId",
              COUNT(*)::bigint AS "totalCalls",
              COUNT(*) FILTER (WHERE status = 'succeeded')::bigint AS succeeded,
              COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
              COUNT(*) FILTER (WHERE status = 'quota_rejected')::bigint AS "quotaRejected",
              COALESCE(AVG("tokensIn"::bigint + "tokensOut"::bigint), 0)::bigint AS "avgTokens",
              COALESCE(AVG("latencyMs"), 0)::numeric AS "avgLatencyMs"
       FROM "ai_usage_ledger"
       WHERE "createdAt" >= now() - ($1::numeric) * interval '1 hour'
       GROUP BY "providerId"
       ORDER BY "totalCalls" DESC`,
      [windowHours],
    )) as Array<{
      providerId: string;
      totalCalls: string;
      succeeded: string;
      failed: string;
      quotaRejected: string;
      avgTokens: string;
      avgLatencyMs: string;
    }>;
    return rows.map((r) => ({
      providerId: r.providerId,
      totalCalls: Number(r.totalCalls),
      succeeded: Number(r.succeeded),
      failed: Number(r.failed),
      quotaRejected: Number(r.quotaRejected),
      avgTokens: Number(r.avgTokens),
      avgLatencyMs: Math.round(Number(r.avgLatencyMs)),
    }));
  }

  /** 最近台账记录（可按 provider 过滤）。 */
  async recentLedger(
    limit: number,
    providerId?: string | null,
  ): Promise<AiUsageLedger[]> {
    const take = Math.min(200, Math.max(1, Math.floor(limit)));
    return this.ledgerRepo.find({
      where: providerId ? { providerId } : undefined,
      order: { createdAt: "DESC" },
      take,
    });
  }
}
