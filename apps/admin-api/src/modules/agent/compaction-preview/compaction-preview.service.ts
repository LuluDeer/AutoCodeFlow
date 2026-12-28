import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "crypto";
import { In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import {
  AGENT_TERMINAL_STATUSES,
  AgentSession,
} from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../runtime/agent-session-ownership";
import {
  buildCompactionPreviewPlan,
  CONTEXT_JSON_LAST_COMPACTION_KEY,
  CONTEXT_JSON_PINNED_STEPS_KEY,
  extractPinnedStepIds,
  hasUnresolvedTrailingToolCalls,
  scrubAndClipSingleLine,
} from "./compaction-preview.planner";
import {
  type ApplyCompactionDto,
  type ApplyCompactionResponseDto,
  type CompactionPreviewQueryDto,
  type CompactionPreviewResponseDto,
  DEFAULT_KEEP_RECENT_STEPS,
  MAX_COMPACTION_PINNED_STEPS,
  MAX_KEEP_RECENT_STEPS,
  MAX_TARGET_RATIO,
  MIN_KEEP_RECENT_STEPS,
  MIN_TARGET_RATIO,
  type UpdateCompactionPinsDto,
  type UpdateCompactionPinsResponseDto,
} from "./dto/compaction-preview.dto";

/** 插入摘要检查点步骤遇 `(sessionId, seq)` 并发冲突时的最大重试次数。 */
const SUMMARY_STEP_INSERT_MAX_RETRIES = 4;

/** 写入 `contextJson.lastManualCompaction` 的结构化压缩元数据。 */
export interface LastManualCompactionMetadata {
  appliedAt: string;
  appliedBy: string | null;
  keepRecentSteps: number;
  pinnedStepIds: string[];
  compactedUpToSeq: number | null;
  checkpointSeq: number | null;
  summarizedStepCount: number;
  droppedStepCount: number;
  keptStepCount: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  estimatedSavedTokens: number;
  summaryStepId: string | null;
  summaryPreview: string | null;
}

function isUniqueViolation(err: unknown): boolean {
  const code =
    (err as { code?: unknown; driverError?: { code?: unknown } })?.code ??
    (err as { driverError?: { code?: unknown } })?.driverError?.code;
  return code === "23505";
}

function formatActorLabel(viewer: AuthUser | null | undefined): string | null {
  if (!viewer) return null;
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) return `user:${username}`;
  if (viewer.id !== undefined && viewer.id !== null) {
    return `user:${String(viewer.id)}`;
  }
  return null;
}

/**
 * 上下文压缩干跑预览与选择性置顶保留服务（零迁移）。
 *
 * 存储策略：
 *  - 置顶步骤列表持久化在 `agent_sessions."contextJson".compactionPinnedStepIds`；
 *  - 手动压缩元数据持久化在 `agent_sessions."contextJson".lastManualCompaction`；
 *  - 写入一律采用 Postgres 单语句原子 JSONB 顶层合并（`|| $2::jsonb`），
 *    绝不覆盖 `contextJson` 中其它键（如 goal / employeeId / scope），也不做整行 save。
 *
 * 权限策略：
 *  - `preview` 走读面归属校验 `assertAgentSessionAccess(viewer, session, { mode: "read" })`
 *    （ADMIN、发起人、交接接收人可读；他人与不存在同形 404）；
 *  - `updatePins` 与 `applyCompaction` 走写面归属校验
 *    `assertAgentSessionOperate(viewer, session)`（仅 ADMIN 或原发起人），
 *    通过后立即落 `recordOwnershipAssertion("agent-session", "write")` 证据。
 */
@Injectable()
export class CompactionPreviewService {
  private readonly logger = new Logger(CompactionPreviewService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  /** 计算指定会话的上下文压缩干跑预览（纯只读）。 */
  async preview(
    sessionId: string,
    query: CompactionPreviewQueryDto = {},
    viewer: AuthUser | null = null,
  ): Promise<CompactionPreviewResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    const targetRatio = this.normalizeTargetRatio(query?.targetRatio);
    const keepRecentSteps = this.normalizeKeepRecentSteps(
      query?.keepRecentSteps,
    );

    const steps = await this.listSessionSteps(sessionId);
    const pinnedFromContext = extractPinnedStepIds(session.contextJson);
    const plan = buildCompactionPreviewPlan(
      sessionId,
      steps,
      pinnedFromContext,
      { targetRatio, keepRecentSteps },
    );

    return plan.preview;
  }

  /** 更新会话的置顶保留步骤列表（上限 50 个且必须属于当前会话）。 */
  async updatePins(
    sessionId: string,
    dto: UpdateCompactionPinsDto,
    viewer: AuthUser | null = null,
  ): Promise<UpdateCompactionPinsResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);
    recordOwnershipAssertion("agent-session", "write");

    if (!dto || !Array.isArray(dto.pinnedStepIds)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "pinnedStepIds 必须是 UUID 字符串数组",
      });
    }
    if (dto.pinnedStepIds.length > MAX_COMPACTION_PINNED_STEPS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `pinnedStepIds 最多允许置顶 ${MAX_COMPACTION_PINNED_STEPS} 个步骤`,
      });
    }

    const dedupedInput: string[] = [];
    const seenLower = new Set<string>();
    for (const raw of dto.pinnedStepIds) {
      if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "pinnedStepIds 包含非法 UUID 格式",
        });
      }
      const trimmed = raw.trim();
      const lower = trimmed.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      dedupedInput.push(trimmed);
    }

    let validatedIds: string[] = [];
    if (dedupedInput.length > 0) {
      const matchedSteps = await this.stepsRepo.find({
        where: {
          sessionId,
          id: In(dedupedInput),
        },
        select: { id: true },
      });
      const canonicalByLower = new Map<string, string>();
      for (const row of matchedSteps) {
        canonicalByLower.set(row.id.toLowerCase(), row.id);
      }

      const missingCount = dedupedInput.filter(
        (id) => !canonicalByLower.has(id.toLowerCase()),
      ).length;
      if (missingCount > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `存在 ${missingCount} 个步骤不属于当前会话或不存在，无法置顶`,
        });
      }

      validatedIds = dedupedInput.map((id) =>
        canonicalByLower.get(id.toLowerCase())!,
      );
    }

    await this.mergeSessionContextJson(sessionId, {
      [CONTEXT_JSON_PINNED_STEPS_KEY]: validatedIds,
    });

    return {
      sessionId,
      pinnedStepIds: validatedIds,
    };
  }

  /**
   * 执行上下文压缩（默认 `dryRun: true` 仅预览；`dryRun: false` 时生成脱敏结构化
   * 压缩摘要检查点、写入 `contextJson.lastManualCompaction` 并记录审计日志）。
   */
  async applyCompaction(
    sessionId: string,
    dto: ApplyCompactionDto = {},
    viewer: AuthUser | null = null,
  ): Promise<ApplyCompactionResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);
    recordOwnershipAssertion("agent-session", "write");

    const keepRecentSteps = this.normalizeKeepRecentSteps(dto?.keepRecentSteps);
    const dryRun = dto?.dryRun !== undefined ? Boolean(dto.dryRun) : true;

    if (!dryRun && AGENT_TERMINAL_STATUSES.includes(session.status)) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `终态会话（${session.status}）不允许执行上下文压缩`,
      });
    }

    const steps = await this.listSessionSteps(sessionId);
    if (!dryRun && hasUnresolvedTrailingToolCalls(steps)) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "当前会话末尾存在尚未完成应答的工具调用，暂不可执行上下文压缩",
      });
    }

    const pinnedFromContext = extractPinnedStepIds(session.contextJson);
    const plan = buildCompactionPreviewPlan(
      sessionId,
      steps,
      pinnedFromContext,
      { keepRecentSteps },
    );

    const summarizedStepCount = plan.summarizedSteps.length;
    const droppedStepCount = plan.droppedSteps.length;
    const keptStepCount = plan.keptSteps.length;

    if (dryRun) {
      return {
        sessionId,
        dryRun: true,
        summarizedStepCount,
        keptStepCount,
        estimatedSavedTokens: plan.preview.estimatedSavedTokens,
        summaryStepId: null,
      };
    }

    const compactedSteps = [...plan.summarizedSteps, ...plan.droppedSteps];
    const compactedUpToSeq =
      compactedSteps.length > 0
        ? compactedSteps.reduce((max, s) => (s.seq > max ? s.seq : max), 0)
        : null;

    let summaryStepId: string | null = null;
    let checkpointSeq: number | null = null;
    if (summarizedStepCount > 0 && plan.summaryText) {
      const inserted = await this.insertSummaryCheckpointStep(
        sessionId,
        plan.summaryText,
      );
      summaryStepId = inserted.stepId;
      checkpointSeq = inserted.seq;
    }

    const metadata: LastManualCompactionMetadata = {
      appliedAt: new Date().toISOString(),
      appliedBy: formatActorLabel(viewer),
      keepRecentSteps,
      pinnedStepIds: plan.preview.pinnedStepIds,
      compactedUpToSeq,
      checkpointSeq,
      summarizedStepCount,
      droppedStepCount,
      keptStepCount,
      estimatedTokensBefore: plan.preview.estimatedTokensBefore,
      estimatedTokensAfter: plan.preview.estimatedTokensAfter,
      estimatedSavedTokens: plan.preview.estimatedSavedTokens,
      summaryStepId,
      summaryPreview: plan.summaryText
        ? scrubAndClipSingleLine(plan.summaryText, 240)
        : null,
    };

    await this.mergeSessionContextJson(
      sessionId,
      {
        [CONTEXT_JSON_LAST_COMPACTION_KEY]: metadata,
      },
      checkpointSeq ?? undefined,
    );

    await this.recordApplyAudit(sessionId, viewer, metadata);

    return {
      sessionId,
      dryRun: false,
      summarizedStepCount,
      keptStepCount,
      estimatedSavedTokens: plan.preview.estimatedSavedTokens,
      summaryStepId,
    };
  }

  private async requireSession(sessionId: string): Promise<AgentSession> {
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return session;
  }

  private async listSessionSteps(sessionId: string): Promise<AgentStep[]> {
    return this.stepsRepo.find({
      where: { sessionId },
      order: { seq: "ASC" },
    });
  }

  private normalizeKeepRecentSteps(raw: number | undefined): number {
    if (raw === undefined) return DEFAULT_KEEP_RECENT_STEPS;
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < MIN_KEEP_RECENT_STEPS ||
      raw > MAX_KEEP_RECENT_STEPS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `keepRecentSteps 必须是 ${MIN_KEEP_RECENT_STEPS}–${MAX_KEEP_RECENT_STEPS} 之间的整数`,
      });
    }
    return raw;
  }

  private normalizeTargetRatio(raw: number | undefined): number | undefined {
    if (raw === undefined) return undefined;
    if (
      typeof raw !== "number" ||
      !Number.isFinite(raw) ||
      raw < MIN_TARGET_RATIO ||
      raw > MAX_TARGET_RATIO
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `targetRatio 必须是 ${MIN_TARGET_RATIO}–${MAX_TARGET_RATIO} 之间的有限数值`,
      });
    }
    return raw;
  }

  /**
   * 原子合并 `agent_sessions."contextJson"` 的指定命名空间键，
   * 保证不覆盖同 JSONB 对象中的其它既有业务字段，也不触发整行回写。
   */
  private async mergeSessionContextJson(
    sessionId: string,
    patch: Record<string, unknown>,
    syncTotalSteps?: number,
  ): Promise<void> {
    const serialized = JSON.stringify(patch);
    if (
      typeof syncTotalSteps === "number" &&
      Number.isInteger(syncTotalSteps)
    ) {
      // adr-026-exempt: 仅原子合并 contextJson 顶层命名空间键并同步新追加检查点步的 totalSteps/updatedAt，不修改状态列
      await this.sessionsRepo.query(
        `UPDATE "agent_sessions"
         SET "contextJson" = (
           CASE
             WHEN jsonb_typeof("contextJson") = 'object' THEN "contextJson"
             ELSE '{}'::jsonb
           END
         ) || $2::jsonb,
             "totalSteps" = GREATEST(COALESCE("totalSteps", 0), $3),
             "updatedAt" = NOW()
         WHERE "id" = $1`,
        [sessionId, serialized, syncTotalSteps],
      );
      return;
    }
    // adr-026-exempt: 仅原子合并 contextJson 顶层命名空间键与 updatedAt，不修改任何状态或生命周期列
    await this.sessionsRepo.query(
      `UPDATE "agent_sessions"
       SET "contextJson" = (
         CASE
           WHEN jsonb_typeof("contextJson") = 'object' THEN "contextJson"
           ELSE '{}'::jsonb
         END
       ) || $2::jsonb,
           "updatedAt" = NOW()
       WHERE "id" = $1`,
      [sessionId, serialized],
    );
  }

  /**
   * 在 `agent_steps` 中追加一条确定性、已脱敏的压缩摘要检查点步骤。
   * 在事务内按 `MAX(seq) + 1` 分配序号，遇 `(sessionId, seq)` 并发冲突自动重试。
   */
  private async insertSummaryCheckpointStep(
    sessionId: string,
    scrubbedSummaryText: string,
  ): Promise<{ stepId: string; seq: number }> {
    for (
      let attempt = 0;
      attempt < SUMMARY_STEP_INSERT_MAX_RETRIES;
      attempt++
    ) {
      const stepId = randomUUID();
      try {
        const assignedSeq = await this.stepsRepo.manager.transaction(
          async (em) => {
            const row = await em
              .createQueryBuilder(AgentStep, "s")
              .select("COALESCE(MAX(s.seq), 0)", "maxSeq")
              .where("s.sessionId = :sessionId", { sessionId })
              .getRawOne<{ maxSeq: number | string }>();
            const nextSeq = Number(row?.maxSeq ?? 0) + 1;

            await em
              .createQueryBuilder()
              .insert()
              .into(AgentStep)
              .values({
                id: stepId,
                sessionId,
                seq: nextSeq,
                role: "user",
                content: scrubbedSummaryText,
                reasoning: null,
                toolCallsJson: null,
                toolCallId: null,
                tokensIn: 0,
                tokensOut: 0,
                latencyMs: 0,
                provider: null,
                model: null,
                costMicroUsd: null,
                promptVersion: null,
                summary: scrubbedSummaryText,
                clientMessageId: null,
              })
              .execute();
            return nextSeq;
          },
        );
        return { stepId, seq: assignedSeq };
      } catch (err: unknown) {
        if (
          attempt + 1 >= SUMMARY_STEP_INSERT_MAX_RETRIES ||
          !isUniqueViolation(err)
        ) {
          throw err;
        }
        this.logger.warn(
          `写入压缩摘要检查点步骤遇 seq 冲突，准备重试（${attempt + 1}/${SUMMARY_STEP_INSERT_MAX_RETRIES}，session=${sessionId}）`,
        );
      }
    }
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "写入压缩摘要检查点步骤失败",
    });
  }

  private async recordApplyAudit(
    sessionId: string,
    viewer: AuthUser | null,
    metadata: LastManualCompactionMetadata,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent.compaction.apply",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail: {
          keepRecentSteps: metadata.keepRecentSteps,
          pinnedStepCount: metadata.pinnedStepIds.length,
          summarizedStepCount: metadata.summarizedStepCount,
          droppedStepCount: metadata.droppedStepCount,
          keptStepCount: metadata.keptStepCount,
          estimatedTokensBefore: metadata.estimatedTokensBefore,
          estimatedTokensAfter: metadata.estimatedTokensAfter,
          estimatedSavedTokens: metadata.estimatedSavedTokens,
          summaryStepId: metadata.summaryStepId,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录上下文压缩审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
