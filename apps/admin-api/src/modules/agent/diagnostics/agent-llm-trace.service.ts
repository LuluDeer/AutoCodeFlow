import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentStep } from "../entities/agent-step.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  computeCacheHitRate,
  computeOutputTps,
  estimateCostMicroUsdFromBook,
  loadDiagnosticsPriceBook,
  roundTo,
  toNonNegativeInt,
  toNullableNonNegativeInt,
  toTraceStepSummary,
} from "./agent-diagnostics.metrics.util";
import type {
  LlmTraceCallItemDto,
  LlmTraceSummaryDto,
  SessionLlmTraceResponseDto,
  TraceStepSummaryDto,
} from "./dto/agent-diagnostics.dto";

interface LedgerTraceRawRow {
  id: string;
  purpose: string;
  providerId: string;
  model: string;
  status: string;
  tokensIn: unknown;
  tokensOut: unknown;
  cachedTokens: unknown;
  callCount: unknown;
  latencyMs: unknown;
  errorKind: string | null;
  createdAt: Date | string;
  stepSeq?: unknown;
  ttftMs?: unknown;
  generationDurationMs?: unknown;
  attemptCount?: unknown;
  fallbackHops?: unknown;
  keyFingerprint?: string | null;
}

const SQL_LEDGER_WITH_TRACE_COLUMNS = `
  SELECT
    "id",
    "purpose",
    "providerId",
    "model",
    "status",
    "tokensIn",
    "tokensOut",
    "cachedTokens",
    "callCount",
    "latencyMs",
    "errorKind",
    "createdAt",
    "stepSeq",
    "ttftMs",
    "generationDurationMs",
    "attemptCount",
    "fallbackHops",
    "keyFingerprint"
  FROM "ai_usage_ledger"
  WHERE "sessionId" = $1
  ORDER BY "createdAt" ASC, "id" ASC
`;

const SQL_LEDGER_BASE_COLUMNS = `
  SELECT
    "id",
    "purpose",
    "providerId",
    "model",
    "status",
    "tokensIn",
    "tokensOut",
    "cachedTokens",
    "callCount",
    "latencyMs",
    "errorKind",
    "createdAt"
  FROM "ai_usage_ledger"
  WHERE "sessionId" = $1
  ORDER BY "createdAt" ASC, "id" ASC
`;

const STEP_MATCH_TIME_WINDOW_MS = 60_000;

function isUndefinedColumnError(err: unknown): boolean {
  const e = err as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  return (e?.code ?? e?.driverError?.code) === "42703";
}

function toIsoString(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function toTimestampMs(value: Date | string): number | null {
  const ms =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * W47-6（E7）：会话级底层 LLM 调用 Trace 检查器服务。
 *
 * 严格只读：
 *  - 复用 `assertAgentSessionAccess` 做会话归属校验，非属主与不存在同形 404；
 *  - 聚合 `ai_usage_ledger`（含迁移 1790000000407 扩展列）与 `agent_steps` 摘要；
 *  - `outputTps` 严格以 `generationDurationMs` 为分母，绝不混用端到端总延迟 `latencyMs`。
 */
@Injectable()
export class AgentLlmTraceService {
  private readonly logger = new Logger(AgentLlmTraceService.name);
  private warnedMissingTraceColumns = false;

  constructor(
    private readonly sessions: AgentSessionService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async getSessionLlmTrace(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<SessionLlmTraceResponseDto> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    const [steps, ledgerRows, priceBook] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.querySessionLedgerRows(sessionId),
      loadDiagnosticsPriceBook(this.dataSource, this.logger),
    ]);

    const stepSummaries = steps.map(toTraceStepSummary);
    const stepSummaryBySeq = new Map<number, TraceStepSummaryDto>();
    const stepEntityBySeq = new Map<number, AgentStep>();
    for (let i = 0; i < steps.length; i++) {
      stepSummaryBySeq.set(steps[i].seq, stepSummaries[i]);
      stepEntityBySeq.set(steps[i].seq, steps[i]);
    }

    const assistantSteps = steps.filter((s) => s.role === "assistant");
    const matchedAssistantSeqs = new Set<number>();

    // 先标记所有已显式携带 stepSeq 的调用，避免被启发式匹配重复消费
    for (const row of ledgerRows) {
      const explicitSeq = toNullableNonNegativeInt(row.stepSeq);
      if (explicitSeq !== null && explicitSeq > 0) {
        matchedAssistantSeqs.add(explicitSeq);
      }
    }

    const calls: LlmTraceCallItemDto[] = ledgerRows.map((row) => {
      const tokensIn = toNonNegativeInt(row.tokensIn);
      const tokensOut = toNonNegativeInt(row.tokensOut);
      const cachedTokens = toNonNegativeInt(row.cachedTokens);
      const callCount = Math.max(1, toNonNegativeInt(row.callCount, 1));
      const latencyMs = toNonNegativeInt(row.latencyMs);
      const ttftMs = toNullableNonNegativeInt(row.ttftMs);
      const generationDurationMs = toNullableNonNegativeInt(
        row.generationDurationMs,
      );
      const attemptCount = Math.max(1, toNonNegativeInt(row.attemptCount, 1));
      const retries = Math.max(0, attemptCount - 1);
      const fallbackHops = toNonNegativeInt(row.fallbackHops, 0);
      const keyFingerprint =
        typeof row.keyFingerprint === "string" && row.keyFingerprint.trim()
          ? row.keyFingerprint.trim()
          : null;

      const explicitSeq = toNullableNonNegativeInt(row.stepSeq);
      let resolvedStepSeq: number | null =
        explicitSeq !== null && explicitSeq > 0 ? explicitSeq : null;

      if (resolvedStepSeq === null && row.status === "succeeded") {
        const inferred = this.matchHistoricalAssistantStep(
          row,
          tokensIn,
          tokensOut,
          assistantSteps,
          matchedAssistantSeqs,
        );
        if (inferred !== null) {
          resolvedStepSeq = inferred;
          matchedAssistantSeqs.add(inferred);
        }
      }

      const matchedStepEntity =
        resolvedStepSeq !== null
          ? (stepEntityBySeq.get(resolvedStepSeq) ?? null)
          : null;
      const stepSummary =
        resolvedStepSeq !== null
          ? (stepSummaryBySeq.get(resolvedStepSeq) ?? null)
          : null;

      const outputTps = computeOutputTps(tokensOut, generationDurationMs);
      const cacheHitRate = computeCacheHitRate(cachedTokens, tokensIn);

      let estimatedCostMicroUsd = estimateCostMicroUsdFromBook(
        priceBook,
        row.providerId,
        row.model,
        tokensIn,
        tokensOut,
        row.createdAt,
      );
      if (
        estimatedCostMicroUsd === null &&
        row.status === "succeeded" &&
        matchedStepEntity &&
        matchedStepEntity.costMicroUsd !== null &&
        matchedStepEntity.costMicroUsd !== undefined
      ) {
        estimatedCostMicroUsd = toNullableNonNegativeInt(
          matchedStepEntity.costMicroUsd,
        );
      }

      return {
        id: row.id,
        stepSeq: resolvedStepSeq,
        purpose: row.purpose,
        providerId: row.providerId,
        model: row.model ?? "",
        status: row.status,
        tokensIn,
        tokensOut,
        cachedTokens,
        callCount,
        latencyMs,
        ttftMs,
        generationDurationMs,
        outputTps,
        cacheHitRate,
        attemptCount,
        retries,
        fallbackHops,
        keyFingerprint,
        errorKind: row.errorKind ?? null,
        estimatedCostMicroUsd,
        createdAt: toIsoString(row.createdAt),
        stepSummary,
      };
    });

    const summary = this.aggregateSummary(calls);

    return {
      sessionId: session.id,
      sessionKind: session.kind,
      sessionStatus: session.status,
      summary,
      calls,
      steps: stepSummaries,
    };
  }

  private async querySessionLedgerRows(
    sessionId: string,
  ): Promise<LedgerTraceRawRow[]> {
    try {
      const rows = (await this.dataSource.query(SQL_LEDGER_WITH_TRACE_COLUMNS, [
        sessionId,
      ])) as LedgerTraceRawRow[] | undefined;
      return Array.isArray(rows) ? rows : [];
    } catch (err: unknown) {
      if (!isUndefinedColumnError(err)) throw err;
      if (!this.warnedMissingTraceColumns) {
        this.warnedMissingTraceColumns = true;
        this.logger.warn(
          "ai_usage_ledger trace columns not yet migrated (42703); falling back to base columns",
        );
      }
      const rows = (await this.dataSource.query(SQL_LEDGER_BASE_COLUMNS, [
        sessionId,
      ])) as LedgerTraceRawRow[] | undefined;
      return Array.isArray(rows) ? rows : [];
    }
  }

  /**
   * 针对迁移 1790000000407 之前 `stepSeq IS NULL` 的存量成功台账行做保守关联：
   * 优先匹配 `(tokensIn, tokensOut, model)` 均一致的未占用 assistant 步；
   * 其次在时间差 <= 60s 内找唯一最近且 model 一致的未占用 assistant 步。
   */
  private matchHistoricalAssistantStep(
    row: LedgerTraceRawRow,
    tokensIn: number,
    tokensOut: number,
    assistantSteps: readonly AgentStep[],
    matchedSeqs: ReadonlySet<number>,
  ): number | null {
    const candidates = assistantSteps.filter((s) => !matchedSeqs.has(s.seq));
    if (candidates.length === 0) return null;

    const rowModel = (row.model ?? "").trim();
    const rowTs = toTimestampMs(row.createdAt);

    const exact = candidates.find(
      (s) =>
        s.tokensIn === tokensIn && // constant-time-exempt: LLM token 用量计数比较，非凭据
        s.tokensOut === tokensOut && // constant-time-exempt: LLM token 用量计数比较，非凭据
        (!rowModel || !s.model || s.model === rowModel),
    );
    if (exact) return exact.seq;

    if (rowTs === null) return null;

    let best: { seq: number; delta: number } | null = null;
    for (const step of candidates) {
      if (rowModel && step.model && step.model !== rowModel) continue;
      const stepTs = toTimestampMs(step.createdAt);
      if (stepTs === null) continue;
      const delta = Math.abs(stepTs - rowTs);
      if (delta > STEP_MATCH_TIME_WINDOW_MS) continue;
      if (!best || delta < best.delta) {
        best = { seq: step.seq, delta };
      }
    }
    return best ? best.seq : null;
  }

  private aggregateSummary(
    calls: readonly LlmTraceCallItemDto[],
  ): LlmTraceSummaryDto {
    const totalCalls = calls.length;
    let succeededCalls = 0;
    let failedCalls = 0;
    let quotaRejectedCalls = 0;
    let totalTokensIn = 0;
    let totalTokensOut = 0;
    let totalCachedTokens = 0;
    let totalLatencyMs = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let tpsSum = 0;
    let tpsCount = 0;
    let totalRetries = 0;
    let totalFallbackHops = 0;
    let costSum = 0;
    let pricedCallCount = 0;
    let unpricedCallCount = 0;

    for (const c of calls) {
      if (c.status === "succeeded") succeededCalls++;
      else if (c.status === "failed") failedCalls++;
      else if (c.status === "quota_rejected") quotaRejectedCalls++;

      totalTokensIn += c.tokensIn;
      totalTokensOut += c.tokensOut;
      totalCachedTokens += c.cachedTokens;
      totalLatencyMs += c.latencyMs;

      if (c.ttftMs !== null) {
        ttftSum += c.ttftMs;
        ttftCount++;
      }
      if (c.outputTps !== null) {
        tpsSum += c.outputTps;
        tpsCount++;
      }
      totalRetries += c.retries;
      totalFallbackHops += c.fallbackHops;

      if (c.estimatedCostMicroUsd !== null) {
        costSum += c.estimatedCostMicroUsd;
        pricedCallCount++;
      } else {
        unpricedCallCount++;
      }
    }

    return {
      totalCalls,
      succeededCalls,
      failedCalls,
      quotaRejectedCalls,
      totalTokensIn,
      totalTokensOut,
      totalCachedTokens,
      totalLatencyMs,
      avgLatencyMs:
        totalCalls > 0 ? roundTo(totalLatencyMs / totalCalls, 2) : null,
      avgTtftMs: ttftCount > 0 ? roundTo(ttftSum / ttftCount, 2) : null,
      avgOutputTps: tpsCount > 0 ? roundTo(tpsSum / tpsCount, 2) : null,
      overallCacheHitRate: computeCacheHitRate(
        totalCachedTokens,
        totalTokensIn,
      ),
      totalRetries,
      totalFallbackHops,
      totalCostMicroUsd:
        pricedCallCount > 0 ? costSum : totalCalls === 0 ? 0 : null,
      pricedCallCount,
      unpricedCallCount,
    };
  }
}
