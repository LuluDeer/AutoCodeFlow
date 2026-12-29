import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { AiService } from "../../ai/ai.service";
import { parseProviderModelVariant } from "../../ai/provider-ref";
import { AgentSessionService } from "../runtime/agent-session.service";
import { compactionError } from "./compaction.errors";
import {
  planCompaction,
  shouldTriggerCompaction as shouldTriggerCompactionPlan,
  type CompactionPlan,
  type CompactionPlannerStep,
  type CompactionSkipReason,
} from "./compaction-planner";
import {
  IdleCompactionGate,
  resolveIdleSweepLimit,
  type IdleCompactionCandidate,
  type IdleCompactionDecision,
  type IdleCompactionInput,
  type IdleCompactionSweepOptions,
} from "./idle-compaction";
import {
  buildFallbackCompactionSummary,
  buildLlmCompactionPrompt,
  COMPACTION_SUMMARY_SYSTEM_PROMPT,
  formatCompactionSummaryPrefix,
  LLM_SUMMARY_MAX_TOKENS,
  normalizeLlmCompactionSummary,
} from "./compaction-summary";
import { AgentSessionCompaction } from "./entities/agent-session-compaction.entity";

export interface RunCompactionInput {
  /** 调用方显式传入的摘要文本；缺省时优先调用快速 LLM 生成结构化摘要，失败则降级确定性摘要。 */
  summaryText?: string;
  /** 生成摘要所用的模型标识（也可传 `provider/model` 形式覆写本次路由）；可空。 */
  model?: string;
  /** 可选：显式覆盖摘要调用的 AI provider（支持 `provider` 或 `provider/model#variant`）。 */
  provider?: string;
  /** 覆盖默认阈值比例 0.8。 */
  thresholdRatio?: number;
  /** 可选：按窗口余量触发压缩的预留 token（不盲扣输出上限）。 */
  headroomTokens?: number;
  /** 覆盖默认保留尾部 8 条。 */
  retainTail?: number;
  /** 只算计划、不写账本（不触发 LLM 调用）。 */
  dryRun?: boolean;
  /** 触发者标识（`user:<username>` / `runtime:auto` 等）。 */
  createdBy?: string;
  /** 可选：显式指定上下文窗口估算上限（缺省 24_000）。 */
  contextWindow?: number;
}

export type CompactionRunStatus = "compacted" | "skipped" | "dry_run";

export interface CompactionRunResult {
  status: CompactionRunStatus;
  /** 未写账本（未达阈值 / 无安全切点 / 同会话压缩在途 / dryRun 的 skipped 分支）。 */
  skipped: boolean;
  reason: CompactionSkipReason | "dry-run" | "in-flight" | null;
  plan: CompactionPlan;
  /** 新写入（或被 dryRun 预示为 null）的账本行。 */
  compaction: AgentSessionCompaction | null;
  dryRun: boolean;
}

export interface ListCompactionsOptions {
  limit?: number;
  offset?: number;
}

/** R16：空闲压缩入口的输入 = 纯调度输入 + 透传给 runCompaction 的摘要选项。 */
export interface IdleCompactionRunInput extends IdleCompactionInput {
  contextWindow?: number;
  thresholdRatio?: number;
  headroomTokens?: number;
  retainTail?: number;
  summaryText?: string;
  model?: string;
  provider?: string;
  createdBy?: string;
}

export interface IdleCompactionRunOutcome {
  sessionId: string;
  decision: IdleCompactionDecision;
  /** 仅 decision.fire=true 时有值；否则 null。 */
  result: CompactionRunResult | null;
}

/**
 * W19 / W45-2：持久化 LLM 摘要式上下文压缩账本服务。
 *
 * - 账本 `agent_session_compactions` 是 append-only 的事实记录：一行 = 一次
 *   压缩（哪些 seq 被哪条摘要 shadow），不修改 `agent_steps` 原文；
 * - 未显式传入 `summaryText` 且 `AiService` 可用时，默认走快速路由（`purpose: "analysis"`）
 *   生成结构化 6 节摘要；若 `AiService` 缺席、返回空内容或报错，无缝降级为确定性
 *   `buildFallbackCompactionSummary`；
 * - 会话级内存互斥锁 `inFlightCompactions` 防止同一会话并发触发重复写账本；
 * - `applyLatestCompactionToSteps` 供 `rebuildMessages` 直接消费：将最新已提交锚点覆盖
 *   的旧步骤替换为稳定单条摘要前缀，最大化后续轮次 KV Cache 命中率。
 */
@Injectable()
export class AgentCompactionService {
  private readonly logger = new Logger(AgentCompactionService.name);
  private readonly inFlightCompactions = new Set<string>();
  /** R16：空闲压缩状态门（进程内、有界；记录每会话上次尝试的 revision）。 */
  private readonly idleCompactionGate = new IdleCompactionGate();

  constructor(
    @InjectRepository(AgentSessionCompaction)
    private readonly compactions: Repository<AgentSessionCompaction>,
    private readonly sessions: AgentSessionService,
    @Optional()
    private readonly aiService?: AiService,
  ) {}

  /** 检查指定会话当前是否有在途压缩写任务（观测/测试辅助）。 */
  isCompactionInFlight(sessionId: string): boolean {
    return this.inFlightCompactions.has(sessionId);
  }

  /**
   * 按窗口余量判断是否应触发持久化压缩（不盲扣输出上限，避免过早压缩）。
   * 边界：剩余可用余量严格小于 `headroomTokens`（默认 `min(16_000, floor(contextWindow * 0.2))`）时返回 true。
   */
  shouldTriggerCompaction(
    estimatedTokens: number,
    contextWindow: number,
    headroomTokens?: number,
  ): boolean {
    return shouldTriggerCompactionPlan(
      estimatedTokens,
      contextWindow,
      headroomTokens,
    );
  }

  /** 会话的压缩账本（按 createdAt 升序 = 时间线顺序）。 */
  async list(
    sessionId: string,
    options: ListCompactionsOptions = {},
  ): Promise<AgentSessionCompaction[]> {
    return this.compactions.find({
      where: { sessionId },
      order: { createdAt: "ASC", id: "ASC" },
      ...(options.limit !== undefined ? { take: options.limit } : {}),
      ...(options.offset !== undefined ? { skip: options.offset } : {}),
    });
  }

  /** 按 (sessionId, id) 取单行——带 sessionId 过滤，不泄漏别会话的账本。 */
  async getById(
    sessionId: string,
    id: string,
  ): Promise<AgentSessionCompaction | null> {
    return this.compactions.findOne({ where: { sessionId, id } });
  }

  /** 读取最新一条已提交（`status = "ok"`）的压缩锚点；无记录返回 null。 */
  async getLatest(sessionId: string): Promise<AgentSessionCompaction | null> {
    return this.compactions.findOne({
      where: { sessionId, status: "ok" },
      order: { createdAt: "DESC", id: "DESC" },
    });
  }

  /**
   * 供 `AgentRuntimeService.rebuildMessages` 直接消费：
   * 读取会话最新已提交压缩锚点，把被该锚点覆盖的旧步骤替换成**稳定单条摘要前缀**，
   * 其余未覆盖步骤（含 system 步与最新尾部）保持原样与原顺序，以最大化后续轮次
   * 的 KV Cache 前缀命中率。
   *
   * 安全性：
   *  - 无锚点、锚点摘要为空、或锚点未命中当前任何步骤 ⇒ 原样返回（零副作用）；
   *  - 查库异常 ⇒ warn 并 fail-open 原样返回，绝不中断主推理链；
   *  - 若某条被覆盖的 assistant 步带有 tool_calls，其关联的 tool 应答一并剔除，
   *    避免出现悬空 `role=tool` 消息导致上游 400。
   */
  async applyLatestCompactionToSteps<T extends CompactionPlannerStep>(
    sessionId: string,
    steps: readonly T[],
  ): Promise<T[]> {
    if (!sessionId || steps.length === 0) return [...steps];

    let latest: AgentSessionCompaction | null = null;
    try {
      latest = await this.getLatest(sessionId);
    } catch (err: unknown) {
      this.logger.warn(
        `读取会话最新压缩锚点失败，已 fail-open 跳过（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [...steps];
    }

    if (!latest || typeof latest.summaryText !== "string") {
      return [...steps];
    }
    if (!latest.summaryText.trim()) {
      return [...steps];
    }

    const shadowedSet = this.resolveShadowedSeqSet(latest, steps);
    if (shadowedSet.size === 0) return [...steps];

    const shadowedToolCallIds = new Set<string>();
    let hasCoveredStep = false;
    for (const step of steps) {
      if (step.role === "system") continue;
      if (!shadowedSet.has(step.seq)) continue;
      hasCoveredStep = true;
      if (step.role === "assistant" && Array.isArray(step.toolCallsJson)) {
        for (const raw of step.toolCallsJson) {
          if (raw === null || typeof raw !== "object") continue;
          const callId = (raw as { id?: unknown }).id;
          if (typeof callId === "string" && callId.length > 0) {
            shadowedToolCallIds.add(callId);
          }
        }
      }
    }
    if (!hasCoveredStep) return [...steps];

    const summaryStep = {
      id: `compaction:${latest.id}`,
      sessionId,
      seq: latest.endSeq,
      role: "user",
      content: formatCompactionSummaryPrefix(latest),
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: latest.model ?? null,
      costMicroUsd: null,
      promptVersion: null,
      summary: null,
      clientMessageId: null,
      createdAt: latest.createdAt,
    } as unknown as T;

    const compacted: T[] = [];
    let summaryInserted = false;
    for (const step of steps) {
      if (step.role === "system") {
        compacted.push(step);
        continue;
      }
      const isShadowed =
        shadowedSet.has(step.seq) ||
        (step.role === "tool" &&
          typeof step.toolCallId === "string" &&
          shadowedToolCallIds.has(step.toolCallId));
      if (isShadowed) {
        if (!summaryInserted) {
          compacted.push(summaryStep);
          summaryInserted = true;
        }
        continue;
      }
      compacted.push(step);
    }
    return compacted;
  }

  /**
   * 触发一次压缩判定。
   *
   * 读 `AgentSessionService.listSteps(sessionId)`（唯一数据源）；
   * 同会话若已有压缩在途直接返回 `skipped (reason="in-flight")` 防并发双写；
   * 未达阈值返回 `skipped` 且**不写账本**；达到阈值则生成摘要、写一行
   * `agent_session_compactions` 并返回。
   */
  async runCompaction(
    sessionId: string,
    input: RunCompactionInput = {},
  ): Promise<CompactionRunResult> {
    const isDryRun = input.dryRun === true;
    if (!isDryRun) {
      if (this.inFlightCompactions.has(sessionId)) {
        return {
          status: "skipped",
          skipped: true,
          reason: "in-flight",
          plan: {
            needed: false,
            startSeq: null,
            endSeq: null,
            shadowedSeqs: [],
            tokenBefore: 0,
            tokenAfter: 0,
            thresholdTokens: 0,
            retainedSeqs: [],
            reason: null,
          },
          compaction: null,
          dryRun: false,
        };
      }
      this.inFlightCompactions.add(sessionId);
    }

    try {
      const steps = await this.sessions.listSteps(sessionId);
      const options = {
        contextWindow: input.contextWindow,
        thresholdRatio: input.thresholdRatio,
        headroomTokens: input.headroomTokens,
        retainTail: input.retainTail,
      };

      let plan: CompactionPlan;
      try {
        plan = planCompaction(steps, options);
      } catch (err: unknown) {
        if (err instanceof RangeError) {
          throw compactionError("COMPACTION_INVALID_INPUT", {
            detail: err.message,
          });
        }
        throw err;
      }

      if (!plan.needed) {
        return {
          status: "skipped",
          skipped: true,
          reason: plan.reason,
          plan,
          compaction: null,
          dryRun: isDryRun,
        };
      }

      const explicitSummary =
        typeof input.summaryText === "string" ? input.summaryText.trim() : "";
      let summaryText: string;
      let resolvedModel: string | null;

      if (explicitSummary) {
        summaryText = explicitSummary;
        resolvedModel = input.model ?? null;
      } else if (isDryRun) {
        summaryText = buildFallbackCompactionSummary(steps, plan.shadowedSeqs);
        resolvedModel = input.model ?? null;
      } else {
        const generated = await this.generateSummaryWithFallback(
          sessionId,
          steps,
          plan.shadowedSeqs,
          input,
        );
        summaryText = generated.summaryText;
        resolvedModel = generated.model;
      }

      const finalPlan = planCompaction(steps, { ...options, summaryText });

      if (isDryRun) {
        return {
          status: "dry_run",
          skipped: false,
          reason: "dry-run",
          plan: finalPlan,
          compaction: null,
          dryRun: true,
        };
      }

      const row = this.compactions.create({
        sessionId,
        startSeq: plan.startSeq ?? 0,
        endSeq: plan.endSeq ?? 0,
        shadowedSeqs: [...plan.shadowedSeqs],
        summaryText,
        tokenBefore: finalPlan.tokenBefore,
        tokenAfter: finalPlan.tokenAfter,
        model: resolvedModel,
        status: "ok",
        createdBy: input.createdBy ?? null,
      });
      const saved = await this.compactions.save(row);
      return {
        status: "compacted",
        skipped: false,
        reason: null,
        plan: finalPlan,
        compaction: saved,
        dryRun: false,
      };
    } finally {
      if (!isDryRun) {
        this.inFlightCompactions.delete(sessionId);
      }
    }
  }

  /**
   * R16：只读预判此刻是否应触发空闲压缩（不执行 runCompaction、不记状态）。
   * 供调度器/诊断端点查询「下一次该等多久」。
   */
  previewIdleCompaction(
    sessionId: string,
    input: IdleCompactionInput,
  ): IdleCompactionDecision {
    return this.idleCompactionGate.decide(sessionId, input);
  }

  /**
   * R16：缓存窗口感知的主动空闲压缩入口。
   *
   * 仅当 planIdleCompaction 判定 fire=true（lastWork 锚点已空闲、缓存窗口仍热、
   * revision 未尝试过、未 late-fire）时复用既有 runCompaction 写账本；
   * 判定为 fire 后先记 attemptedRevision 再执行——并发/重复 tick 与失败都不会对
   * 同一 revision 空转（新输入使 revision 递增后才会再次尝试）。
   */
  async runIdleCompactionIfDue(
    sessionId: string,
    input: IdleCompactionRunInput,
  ): Promise<IdleCompactionRunOutcome> {
    const decision = this.idleCompactionGate.decide(sessionId, input);
    if (!decision.fire) {
      return { sessionId, decision, result: null };
    }
    this.idleCompactionGate.markAttempted(sessionId, input.revision);
    const result = await this.runCompaction(sessionId, {
      summaryText: input.summaryText,
      model: input.model,
      provider: input.provider,
      thresholdRatio: input.thresholdRatio,
      headroomTokens: input.headroomTokens,
      retainTail: input.retainTail,
      createdBy: input.createdBy ?? "runtime:idle",
      contextWindow: input.contextWindow,
    });
    return { sessionId, decision, result };
  }

  /**
   * R16：有界 sweep——按候选顺序逐个评估，最多 maxPerSweep 个（默认/硬上限见
   * resolveIdleSweepLimit）。候选的 lastWorkAt/revision 由调用方（运行时在每次
   * 真实模型循环结束处记录）提供。
   */
  async sweepIdleCompactionCandidates(
    candidates: readonly IdleCompactionCandidate[],
    now: number,
    options: IdleCompactionSweepOptions = {},
  ): Promise<IdleCompactionRunOutcome[]> {
    const limit = resolveIdleSweepLimit(options.maxPerSweep);
    const outcomes: IdleCompactionRunOutcome[] = [];
    for (const candidate of candidates.slice(0, limit)) {
      outcomes.push(
        await this.runIdleCompactionIfDue(candidate.sessionId, {
          now,
          lastWorkAt: candidate.lastWorkAt,
          revision: candidate.revision,
          lastRequestAt: candidate.lastRequestAt,
          scheduledAt: candidate.scheduledAt,
          estimatedTokens: candidate.estimatedTokens,
          enabled: options.enabled,
          idleMs: options.idleMs,
          cacheWindowMs: options.cacheWindowMs,
          lateFireGraceMs: options.lateFireGraceMs,
          minTokens: options.minTokens,
          contextWindow: candidate.contextWindow,
          thresholdRatio: candidate.thresholdRatio,
          headroomTokens: candidate.headroomTokens,
          retainTail: candidate.retainTail,
          summaryText: candidate.summaryText,
          model: candidate.model,
          provider: candidate.provider,
          createdBy: candidate.createdBy,
        }),
      );
    }
    return outcomes;
  }

  /** 观测/测试辅助：清空空闲压缩状态门（缺省清全部会话）。 */
  resetIdleCompactionState(sessionId?: string): void {
    this.idleCompactionGate.clear(sessionId);
  }

  private resolveShadowedSeqSet(
    compaction: AgentSessionCompaction,
    steps: readonly CompactionPlannerStep[],
  ): Set<number> {
    if (
      Array.isArray(compaction.shadowedSeqs) &&
      compaction.shadowedSeqs.length > 0
    ) {
      return new Set(
        compaction.shadowedSeqs.filter((seq) => Number.isInteger(seq)),
      );
    }
    const fallback = new Set<number>();
    if (
      Number.isInteger(compaction.startSeq) &&
      Number.isInteger(compaction.endSeq) &&
      compaction.startSeq <= compaction.endSeq
    ) {
      for (const step of steps) {
        if (
          step.role !== "system" &&
          step.seq >= compaction.startSeq &&
          step.seq <= compaction.endSeq
        ) {
          fallback.add(step.seq);
        }
      }
    }
    return fallback;
  }

  private async generateSummaryWithFallback(
    sessionId: string,
    steps: readonly CompactionPlannerStep[],
    shadowedSeqs: readonly number[],
    input: RunCompactionInput,
  ): Promise<{ summaryText: string; model: string | null }> {
    const fallback = () => ({
      summaryText: buildFallbackCompactionSummary(steps, shadowedSeqs),
      model: input.model ?? null,
    });

    if (
      !this.aiService ||
      typeof this.aiService.chatMultimodal !== "function"
    ) {
      return fallback();
    }

    let priorSummary: string | null = null;
    let promptSeqs: readonly number[] = shadowedSeqs;
    try {
      const prior = await this.getLatest(sessionId);
      if (
        prior &&
        typeof prior.summaryText === "string" &&
        prior.summaryText.trim() &&
        Array.isArray(prior.shadowedSeqs) &&
        prior.shadowedSeqs.length > 0
      ) {
        const shadowedSet = new Set(shadowedSeqs);
        if (prior.shadowedSeqs.every((seq) => shadowedSet.has(seq))) {
          const priorSet = new Set(prior.shadowedSeqs);
          const incremental = shadowedSeqs.filter((seq) => !priorSet.has(seq));
          if (incremental.length > 0) {
            priorSummary = prior.summaryText;
            promptSeqs = incremental;
          }
        }
      }
    } catch {
      // 读前序锚点失败不影响本次压缩，直接全量送审。
    }

    const providerOverride =
      typeof input.provider === "string" && input.provider.trim()
        ? input.provider.trim()
        : typeof input.model === "string" &&
            parseProviderModelVariant(input.model.trim()) !== null
          ? input.model.trim()
          : undefined;

    const userPrompt = buildLlmCompactionPrompt(steps, promptSeqs, {
      priorSummary,
    });

    try {
      const response = await this.aiService.chatMultimodal({
        purpose: "analysis",
        ...(providerOverride ? { provider: providerOverride } : {}),
        maxTokens: LLM_SUMMARY_MAX_TOKENS,
        sessionId,
        messages: [
          { role: "system", content: COMPACTION_SUMMARY_SYSTEM_PROMPT },
          { role: "user", content: userPrompt },
        ],
      });
      const normalized = normalizeLlmCompactionSummary(response?.content ?? "");
      if (!normalized) {
        this.logger.warn(
          `LLM 压缩摘要返回空内容，降级为确定性摘要（session=${sessionId}）`,
        );
        return fallback();
      }
      const responseModel =
        typeof response?.model === "string" && response.model.trim()
          ? response.model.trim().slice(0, 128)
          : null;
      return {
        summaryText: normalized,
        model: responseModel ?? input.model ?? null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `LLM 压缩摘要调用失败，降级为确定性摘要（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return fallback();
    }
  }
}
