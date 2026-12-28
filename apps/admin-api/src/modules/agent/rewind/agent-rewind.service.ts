import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Not, type Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService } from "../../audit/audit.service";
import {
  AGENT_TERMINAL_STATUSES,
  AgentSession,
} from "../entities/agent-session.entity";
import type { AgentStep, AgentStepRole } from "../entities/agent-step.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
  resolveViewerUserId,
} from "../runtime/agent-session-ownership";
import {
  AgentSessionService,
  AppendStepRejectedError,
  redactContextForStorage,
} from "../runtime/agent-session.service";
import {
  buildRewindMarkerPayload,
  buildRewindMarkerSummary,
  buildRewindWarning,
  buildStepLookupMaps,
  collectArtifactsForRange,
  hasSingleLineUnsafeChars,
  hasToolCallSideEffectWarning,
  hasUnsafeControlChars,
  isPlainRecord,
  resolveToolCallStepSeq,
  sanitizeMetadataRecord,
  synthesizeCheckpointSummary,
} from "./agent-rewind.util";
import {
  AGENT_REWIND_MAX_LABEL_LENGTH,
  AGENT_REWIND_MAX_REASON_LENGTH,
  AGENT_REWIND_MAX_SUMMARY_LENGTH,
  AGENT_REWIND_MODES,
  type AgentRewindCheckpointDto,
  type AgentRewindCheckpointListResponseDto,
  type AgentRewindMode,
  type CreateRewindCheckpointDto,
  type ExecuteRewindDto,
  type ExecuteRewindResponseDto,
  type RewindImpactPreviewResponseDto,
  type RewindPreviewDto,
  type RewindToolCallImpactDto,
} from "./dto/agent-rewind.dto";
import {
  AGENT_REWIND_CHECKPOINT_KINDS,
  AgentRewindCheckpoint,
  type AgentRewindCheckpointKind,
} from "./entities/agent-rewind-checkpoint.entity";

export const AGENT_REWIND_AUDIT_ACTIONS = {
  createCheckpoint: "agent.rewind.checkpoint.create",
  execute: "agent.rewind.execute",
} as const;

const MAX_REWIND_HISTORY_ENTRIES = 20;

/**
 * 会话检查点回溯与影响预览引擎。
 *
 * 核心保障：
 *  - 读面（`listCheckpoints` / `previewRewind`）：校验会话读归属（ADMIN、发起人或交接只读人）；
 *  - 写面（`createCheckpoint` / `executeRewind`）：校验会话写归属（仅 ADMIN 或原发起人），
 *    校验通过后落 `recordOwnershipAssertion("agent-session", "write")` 运行时证据；
 *  - 两种回溯模式均**绝不物理删除**任何历史 `agent_steps` / `agent_tool_calls` 审计行：
 *      · `fork_clean`（默认，最安全）：非破坏性克隆截至 `targetStepSeq` 的步骤至新会话，
 *        并在新会话 `contextJson` 记录 `rewoundFromSessionId` / `rewoundToStepSeq`；
 *      · `mark_rewind`：在原会话追加结构化 `rewind_marker` 系统步并推进 `contextJson`
 *        回溯游标，历史步骤与工具调用台账完好保留。
 */
@Injectable()
export class AgentRewindService {
  private readonly logger = new Logger(AgentRewindService.name);

  constructor(
    @InjectRepository(AgentRewindCheckpoint)
    private readonly checkpoints: Repository<AgentRewindCheckpoint>,
    @InjectRepository(AgentSession)
    private readonly sessionRepo: Repository<AgentSession>,
    private readonly sessions: AgentSessionService,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async listCheckpoints(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentRewindCheckpointListResponseDto> {
    await this.requireReadableSession(sessionId, viewer);
    const rows = await this.checkpoints.find({
      where: { sessionId },
      order: { createdAt: "DESC", stepSeq: "DESC" },
    });
    return {
      items: rows.map((row) => this.toCheckpointView(row)),
      total: rows.length,
    };
  }

  async createCheckpoint(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    dto: CreateRewindCheckpointDto,
  ): Promise<AgentRewindCheckpointDto> {
    await this.requireOperableSession(sessionId, viewer);
    recordOwnershipAssertion("agent-session", "write");

    const label = this.normalizeLabel(dto?.label);
    const kind = this.normalizeKind(dto?.kind);
    const customSummary = this.normalizeSummary(dto?.summary);
    const userMetadata = this.normalizeMetadata(dto?.metadata);

    const [steps, toolCalls] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.sessions.listToolCalls(sessionId),
    ]);
    const orderedSteps = [...steps].sort((a, b) => a.seq - b.seq);
    const currentMaxSeq = orderedSteps.reduce(
      (max, step) => Math.max(max, step.seq),
      0,
    );

    const stepSeq =
      dto?.stepSeq === undefined || dto?.stepSeq === null
        ? currentMaxSeq
        : this.validateTargetStepSeq(dto.stepSeq, orderedSteps, currentMaxSeq);

    const { stepSeqByStepId, stepSeqByToolCallId } =
      buildStepLookupMaps(orderedSteps);
    const stepsUpTo = orderedSteps.filter((step) => step.seq <= stepSeq);
    const toolCallsUpTo = toolCalls.filter((tc) => {
      const seq = resolveToolCallStepSeq(
        tc,
        stepSeqByStepId,
        stepSeqByToolCallId,
        orderedSteps,
      );
      return seq !== null && seq <= stepSeq;
    });

    const affectedArtifacts = collectArtifactsForRange(
      stepsUpTo,
      toolCallsUpTo,
    );
    const summary =
      customSummary ??
      synthesizeCheckpointSummary(stepsUpTo, stepSeq, affectedArtifacts);
    const lastStep =
      stepsUpTo.length > 0 ? stepsUpTo[stepsUpTo.length - 1] : null;
    const metadata: Record<string, unknown> = {
      ...userMetadata,
      stepCount: stepsUpTo.length,
      toolCallCount: toolCallsUpTo.length,
      lastStepRole: lastStep?.role ?? null,
      capturedAt: new Date().toISOString(),
    };

    const row = this.checkpoints.create({
      sessionId,
      stepSeq,
      label,
      kind,
      summary,
      affectedArtifacts,
      metadata,
      createdBy: resolveViewerUserId(viewer),
    });
    // adr-026-exempt: 新建检查点行首次插入，不存在并发覆写既有状态的风险
    const saved = await this.checkpoints.save(row);

    await this.writeAudit(
      viewer,
      AGENT_REWIND_AUDIT_ACTIONS.createCheckpoint,
      saved.id,
      {
        sessionId,
        checkpointId: saved.id,
        stepSeq: saved.stepSeq,
        kind: saved.kind,
        label: saved.label,
        affectedArtifactCount: saved.affectedArtifacts.length,
      },
    );

    return this.toCheckpointView(saved);
  }

  async previewRewind(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    dto: RewindPreviewDto,
  ): Promise<RewindImpactPreviewResponseDto> {
    await this.requireReadableSession(sessionId, viewer);

    const [steps, toolCalls] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.sessions.listToolCalls(sessionId),
    ]);
    const orderedSteps = [...steps].sort((a, b) => a.seq - b.seq);
    const currentMaxSeq = orderedSteps.reduce(
      (max, step) => Math.max(max, step.seq),
      0,
    );
    const targetStepSeq = this.validateTargetStepSeq(
      dto?.targetStepSeq,
      orderedSteps,
      currentMaxSeq,
    );

    return this.computeImpactPreview(
      sessionId,
      orderedSteps,
      toolCalls,
      currentMaxSeq,
      targetStepSeq,
    );
  }

  async executeRewind(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    dto: ExecuteRewindDto,
  ): Promise<ExecuteRewindResponseDto> {
    const session = await this.requireOperableSession(sessionId, viewer);
    recordOwnershipAssertion("agent-session", "write");

    const mode = this.normalizeMode(dto?.mode);
    const reason = this.normalizeReason(dto?.reason);

    const [steps, toolCalls] = await Promise.all([
      this.sessions.listSteps(sessionId),
      this.sessions.listToolCalls(sessionId),
    ]);
    const orderedSteps = [...steps].sort((a, b) => a.seq - b.seq);
    const currentMaxSeq = orderedSteps.reduce(
      (max, step) => Math.max(max, step.seq),
      0,
    );
    const targetStepSeq = this.validateTargetStepSeq(
      dto?.targetStepSeq,
      orderedSteps,
      currentMaxSeq,
    );

    const preview = this.computeImpactPreview(
      sessionId,
      orderedSteps,
      toolCalls,
      currentMaxSeq,
      targetStepSeq,
    );
    const executedAt = new Date();
    const viewerUserId = resolveViewerUserId(viewer);
    const sideEffectWarningCount = preview.toolCallsAfterTarget.filter(
      (item) => item.sideEffectWarning,
    ).length;

    if (mode === "fork_clean") {
      const stepsToClone = orderedSteps.filter(
        (step) => step.seq <= targetStepSeq,
      );
      const baseContext = isPlainRecord(session.contextJson)
        ? { ...session.contextJson }
        : {};
      const nextContext: Record<string, unknown> = {
        ...baseContext,
        rewoundFromSessionId: session.id,
        rewoundToStepSeq: targetStepSeq,
        rewindMeta: {
          mode: "fork_clean",
          sourceSessionId: session.id,
          targetStepSeq,
          previousMaxSeq: currentMaxSeq,
          stepsToUndoCount: preview.stepsToUndoCount,
          reversible: preview.reversible,
          reason,
          rewoundByUserId: viewerUserId,
          rewoundAt: executedAt.toISOString(),
        },
        branchMeta: {
          forkedFromSessionId: session.id,
          forkedAtStepSeq: targetStepSeq,
          label: reason ?? `rewind @${targetStepSeq}`,
        },
      };

      const baseTitle = session.title?.trim() || session.kind;
      const suffix = ` · rewind @${targetStepSeq}`;
      const title =
        `${baseTitle.slice(0, Math.max(0, 255 - suffix.length))}${suffix}`.slice(
          0,
          255,
        );
      const created = await this.sessions.create({
        kind: session.kind,
        triggerSource: "rewind:fork_clean",
        title,
        parentSessionId: session.id,
        context: nextContext,
        scope: session.scopeJson ?? undefined,
        budget: session.budgetJson ?? undefined,
        createdBy: session.createdBy ?? this.actorStringOf(viewer),
      });

      let copiedSteps = 0;
      for (const step of stepsToClone) {
        await this.sessions.appendStep(created.id, {
          role: step.role as AgentStepRole,
          content: step.content ?? null,
          reasoning: step.reasoning ?? null,
          toolCallsJson: Array.isArray(step.toolCallsJson)
            ? step.toolCallsJson
            : null,
          toolCallId: step.toolCallId ?? null,
          tokensIn: step.tokensIn ?? 0,
          tokensOut: step.tokensOut ?? 0,
          latencyMs: step.latencyMs ?? 0,
          provider: step.provider ?? null,
          model: step.model ?? null,
          summary: step.summary ?? null,
        });
        copiedSteps += 1;
      }

      await this.writeAudit(
        viewer,
        AGENT_REWIND_AUDIT_ACTIONS.execute,
        session.id,
        {
          mode: "fork_clean",
          sourceSessionId: session.id,
          newSessionId: created.id,
          targetStepSeq,
          previousMaxSeq: currentMaxSeq,
          stepsToUndoCount: preview.stepsToUndoCount,
          copiedSteps,
          reversible: preview.reversible,
          sideEffectWarningCount,
          artifactsAfterTargetCount: preview.artifactsAfterTarget.length,
          reason,
        },
      );

      return {
        mode: "fork_clean",
        sourceSessionId: session.id,
        targetStepSeq,
        previousMaxSeq: currentMaxSeq,
        stepsToUndoCount: preview.stepsToUndoCount,
        reversible: preview.reversible,
        warning: preview.warning,
        newSessionId: created.id,
        copiedSteps,
        markerStepId: null,
        markerStepSeq: null,
        contextCursorStepSeq: targetStepSeq,
        reason,
        executedAt: executedAt.toISOString(),
      };
    }

    // mode === "mark_rewind"：仅追加结构化 rewind_marker 步骤并更新上下文游标，
    // 绝不物理删除任何既有 agent_steps / agent_tool_calls 审计行。
    const markerPayload = buildRewindMarkerPayload({
      sessionId: session.id,
      targetStepSeq,
      previousMaxSeq: currentMaxSeq,
      stepsToUndoCount: preview.stepsToUndoCount,
      reversible: preview.reversible,
      reason,
      rewoundByUserId: viewerUserId,
      rewoundAt: executedAt,
    });
    const markerSummary = buildRewindMarkerSummary(
      targetStepSeq,
      currentMaxSeq,
      reason,
    );

    let markerStep: AgentStep;
    try {
      markerStep = await this.sessions.appendStep(session.id, {
        role: "system",
        content: JSON.stringify(markerPayload),
        summary: markerSummary,
      });
    } catch (err: unknown) {
      if (err instanceof AppendStepRejectedError) {
        throw new AppError("VALIDATION_FAILED", {
          detail:
            "终态会话不允许追加 mark_rewind 标记步，请改用 fork_clean 模式从目标步骤创建新会话",
        });
      }
      throw err;
    }

    const baseContext = isPlainRecord(session.contextJson)
      ? { ...session.contextJson }
      : {};
    const existingHistory = Array.isArray(baseContext.rewindHistory)
      ? baseContext.rewindHistory.slice(-(MAX_REWIND_HISTORY_ENTRIES - 1))
      : [];
    const nextContext: Record<string, unknown> = {
      ...baseContext,
      rewindCursorStepSeq: targetStepSeq,
      rewoundToStepSeq: targetStepSeq,
      rewindMarkerStepSeq: markerStep.seq,
      rewindUpdatedAt: executedAt.toISOString(),
      rewindHistory: [
        ...existingHistory,
        {
          mode: "mark_rewind",
          targetStepSeq,
          previousMaxSeq: currentMaxSeq,
          markerStepId: markerStep.id,
          markerStepSeq: markerStep.seq,
          reason,
          rewoundByUserId: viewerUserId,
          rewoundAt: executedAt.toISOString(),
        },
      ],
    };

    const cursorUpdate = await this.sessionRepo.update(
      {
        id: session.id,
        status: Not(In([...AGENT_TERMINAL_STATUSES])),
      },
      { contextJson: redactContextForStorage(nextContext) },
    );
    if (!cursorUpdate.affected) {
      this.logger.warn(
        `mark_rewind context cursor skipped due to concurrent terminal transition: sessionId=${session.id}`,
      );
    }

    await this.writeAudit(
      viewer,
      AGENT_REWIND_AUDIT_ACTIONS.execute,
      session.id,
      {
        mode: "mark_rewind",
        sourceSessionId: session.id,
        newSessionId: null,
        markerStepId: markerStep.id,
        markerStepSeq: markerStep.seq,
        targetStepSeq,
        previousMaxSeq: currentMaxSeq,
        stepsToUndoCount: preview.stepsToUndoCount,
        reversible: preview.reversible,
        sideEffectWarningCount,
        artifactsAfterTargetCount: preview.artifactsAfterTarget.length,
        reason,
      },
    );

    return {
      mode: "mark_rewind",
      sourceSessionId: session.id,
      targetStepSeq,
      previousMaxSeq: currentMaxSeq,
      stepsToUndoCount: preview.stepsToUndoCount,
      reversible: preview.reversible,
      warning: preview.warning,
      newSessionId: null,
      copiedSteps: null,
      markerStepId: markerStep.id,
      markerStepSeq: markerStep.seq,
      contextCursorStepSeq: targetStepSeq,
      reason,
      executedAt: executedAt.toISOString(),
    };
  }

  // ── 内部校验与计算 ────────────────────────────────────────────────────

  private computeImpactPreview(
    sessionId: string,
    orderedSteps: readonly AgentStep[],
    toolCalls: readonly AgentToolCall[],
    currentMaxSeq: number,
    targetStepSeq: number,
  ): RewindImpactPreviewResponseDto {
    const stepsAfterTarget = orderedSteps.filter(
      (step) => step.seq > targetStepSeq,
    );
    const { stepSeqByStepId, stepSeqByToolCallId } =
      buildStepLookupMaps(orderedSteps);

    const rawToolCallsAfterTarget = toolCalls.filter((tc) => {
      const seq = resolveToolCallStepSeq(
        tc,
        stepSeqByStepId,
        stepSeqByToolCallId,
        orderedSteps,
      );
      return seq !== null && seq > targetStepSeq;
    });

    const toolCallsAfterTarget: RewindToolCallImpactDto[] =
      rawToolCallsAfterTarget.map((tc) => ({
        toolName: tc.toolName,
        status: tc.status,
        sideEffectWarning: hasToolCallSideEffectWarning(tc),
      }));

    const artifactsAfterTarget = collectArtifactsForRange(
      stepsAfterTarget,
      rawToolCallsAfterTarget,
    );
    const sideEffectTools = toolCallsAfterTarget
      .filter((tc) => tc.sideEffectWarning)
      .map((tc) => tc.toolName);
    const reversible = sideEffectTools.length === 0;
    const warning = buildRewindWarning(
      targetStepSeq,
      sideEffectTools,
      artifactsAfterTarget,
    );

    return {
      sessionId,
      currentMaxSeq,
      targetStepSeq,
      stepsToUndoCount: stepsAfterTarget.length,
      toolCallsAfterTarget,
      artifactsAfterTarget,
      reversible,
      warning,
    };
  }

  private async requireReadableSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSession> {
    const session = await this.sessions.findById(sessionId);
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session, { mode: "read" });
    return session;
  }

  private async requireOperableSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSession> {
    const session = await this.sessions.findById(sessionId);
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionOperate(viewer, session);
    return session;
  }

  private validateTargetStepSeq(
    raw: unknown,
    orderedSteps: readonly AgentStep[],
    currentMaxSeq: number,
  ): number {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "stepSeq 必须是非负整数",
      });
    }
    if (raw > currentMaxSeq) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `stepSeq (${raw}) 超出当前会话最大步序号 (${currentMaxSeq})`,
      });
    }
    if (raw > 0) {
      const exists = orderedSteps.some((step) => step.seq === raw);
      if (!exists) {
        throw new AppError("VALIDATION_FAILED", {
          detail: `目标步骤 seq=${raw} 在当前会话中不存在`,
        });
      }
    }
    return raw;
  }

  private normalizeLabel(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 label 必须为非空字符串",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 label 不能为空",
      });
    }
    if (trimmed.length > AGENT_REWIND_MAX_LABEL_LENGTH) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `检查点 label 长度不能超过 ${AGENT_REWIND_MAX_LABEL_LENGTH} 个字符`,
      });
    }
    if (hasSingleLineUnsafeChars(trimmed)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 label 不能包含换行或控制字符",
      });
    }
    return sanitizeSecrets(trimmed);
  }

  private normalizeKind(raw: unknown): AgentRewindCheckpointKind {
    if (raw === undefined || raw === null) return "manual";
    if (
      typeof raw !== "string" ||
      !(AGENT_REWIND_CHECKPOINT_KINDS as readonly string[]).includes(raw)
    ) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `检查点 kind 不合法，仅支持 ${AGENT_REWIND_CHECKPOINT_KINDS.join(", ")}`,
      });
    }
    return raw as AgentRewindCheckpointKind;
  }

  private normalizeSummary(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 summary 必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > AGENT_REWIND_MAX_SUMMARY_LENGTH) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `检查点 summary 长度不能超过 ${AGENT_REWIND_MAX_SUMMARY_LENGTH} 个字符`,
      });
    }
    if (hasUnsafeControlChars(trimmed)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 summary 包含非法控制字符",
      });
    }
    return sanitizeSecrets(trimmed);
  }

  private normalizeMetadata(raw: unknown): Record<string, unknown> {
    if (raw === undefined || raw === null) return {};
    if (!isPlainRecord(raw)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "检查点 metadata 必须是 JSON 对象",
      });
    }
    return sanitizeMetadataRecord(raw);
  }

  private normalizeMode(raw: unknown): AgentRewindMode {
    if (raw === undefined || raw === null) return "fork_clean";
    if (
      typeof raw !== "string" ||
      !(AGENT_REWIND_MODES as readonly string[]).includes(raw)
    ) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `回溯模式不合法，仅支持 ${AGENT_REWIND_MODES.join(", ")}`,
      });
    }
    return raw as AgentRewindMode;
  }

  private normalizeReason(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("VALIDATION_FAILED", {
        detail: "回溯原因 reason 必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > AGENT_REWIND_MAX_REASON_LENGTH) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `回溯原因 reason 长度不能超过 ${AGENT_REWIND_MAX_REASON_LENGTH} 个字符`,
      });
    }
    if (hasUnsafeControlChars(trimmed)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "回溯原因 reason 包含非法控制字符",
      });
    }
    return sanitizeSecrets(trimmed);
  }

  private actorStringOf(viewer: AuthUser | null | undefined): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    if (username) return `user:${username}`;
    const userId = resolveViewerUserId(viewer);
    return userId !== null ? `user:${userId}` : null;
  }

  private toCheckpointView(
    row: AgentRewindCheckpoint,
  ): AgentRewindCheckpointDto {
    return {
      id: row.id,
      sessionId: row.sessionId,
      stepSeq: row.stepSeq,
      label: row.label,
      kind: row.kind,
      summary: row.summary ?? null,
      affectedArtifacts: Array.isArray(row.affectedArtifacts)
        ? row.affectedArtifacts
        : [],
      metadata: isPlainRecord(row.metadata) ? row.metadata : {},
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(
    viewer: AuthUser | null | undefined,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: resolveViewerUserId(viewer) ?? undefined,
        username: viewer?.username,
        action,
        resource: "agent_session_rewind",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `rewind audit write failed (action=${action}, resourceId=${resourceId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
