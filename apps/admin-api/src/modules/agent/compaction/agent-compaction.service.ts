import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { AgentSessionService } from "../runtime/agent-session.service";
import { compactionError } from "./compaction.errors";
import {
  planCompaction,
  type CompactionPlan,
  type CompactionSkipReason,
} from "./compaction-planner";
import { buildFallbackCompactionSummary } from "./compaction-summary";
import { AgentSessionCompaction } from "./entities/agent-session-compaction.entity";

export interface RunCompactionInput {
  /** 调用方（LLM）生成的摘要文本；缺省时用确定性 fallback 摘要。 */
  summaryText?: string;
  /** 实际生成摘要所用的模型标识；可空。 */
  model?: string;
  /** 覆盖默认阈值比例 0.8。 */
  thresholdRatio?: number;
  /** 覆盖默认保留尾部 8 条。 */
  retainTail?: number;
  /** 只算计划、不写账本。 */
  dryRun?: boolean;
  /** 触发者标识（`user:<username>` 等）。 */
  createdBy?: string;
  /** 可选：显式指定上下文窗口估算上限（缺省 24_000）。 */
  contextWindow?: number;
}

export type CompactionRunStatus = "compacted" | "skipped" | "dry_run";

export interface CompactionRunResult {
  status: CompactionRunStatus;
  /** 未写账本（未达阈值 / 无安全切点 / dryRun 的 skipped 分支）。 */
  skipped: boolean;
  reason: CompactionSkipReason | "dry-run" | null;
  plan: CompactionPlan;
  /** 新写入（或被 dryRun 预示为 null）的账本行。 */
  compaction: AgentSessionCompaction | null;
  dryRun: boolean;
}

export interface ListCompactionsOptions {
  limit?: number;
  offset?: number;
}

/**
 * W19-compaction：模型摘要式上下文压缩的账本服务。
 *
 * 账本 `agent_session_compactions` 是 append-only 的事实记录：一行 = 一次
 * 压缩（哪些 seq 被哪条摘要 shadow）。本服务只负责「读 steps → 算计划 →
 * 写一行」，不直接改 `agent_steps`，也不发模型请求（summaryText 由调用方
 * 传入；没有就用确定性 fallback 摘要）。
 */
@Injectable()
export class AgentCompactionService {
  constructor(
    @InjectRepository(AgentSessionCompaction)
    private readonly compactions: Repository<AgentSessionCompaction>,
    private readonly sessions: AgentSessionService,
  ) {}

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

  /**
   * 触发一次压缩判定。
   *
   * 读 `AgentSessionService.listSteps(sessionId)`（唯一数据源）；未达阈值
   * （tokenBefore <= contextWindow * thresholdRatio）返回 `skipped` 且
   * **不写账本**；达到阈值则写一行 `agent_session_compactions` 并返回。
   */
  async runCompaction(
    sessionId: string,
    input: RunCompactionInput = {},
  ): Promise<CompactionRunResult> {
    const steps = await this.sessions.listSteps(sessionId);
    const options = {
      contextWindow: input.contextWindow,
      thresholdRatio: input.thresholdRatio,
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
        dryRun: input.dryRun === true,
      };
    }

    const summaryText =
      (typeof input.summaryText === "string" ? input.summaryText.trim() : "") ||
      buildFallbackCompactionSummary(steps, plan.shadowedSeqs);
    const finalPlan = planCompaction(steps, { ...options, summaryText });

    if (input.dryRun === true) {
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
      model: input.model ?? null,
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
  }
}
