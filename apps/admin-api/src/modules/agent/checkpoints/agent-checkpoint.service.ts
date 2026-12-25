import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import type { AgentSession } from "../entities/agent-session.entity";
import type { AgentStepRole } from "../entities/agent-step.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  buildAgentSessionCheckpointSnapshot,
  type AgentCheckpointStepSnapshot,
  type AgentSessionCheckpointSnapshot,
} from "./agent-checkpoint-snapshot";
import { CheckpointErrors } from "./checkpoint.errors";
import { AgentSessionCheckpoint } from "./entities/agent-session-checkpoint.entity";

export const AGENT_CHECKPOINT_MAX_LABEL_LENGTH = 200;

export const AGENT_CHECKPOINT_AUDIT_ACTIONS = {
  create: "agent.session_checkpoint.create",
  rewind: "agent.session_checkpoint.rewind",
  fork: "agent.session_checkpoint.fork",
} as const;

export interface AgentCheckpointCreateOptions {
  label?: string | null;
}

export interface AgentCheckpointRewindOptions {
  checkpointId: string;
  label?: string | null;
}

export interface AgentCheckpointForkOptions {
  checkpointId?: string | null;
  label?: string | null;
}

export interface AgentCheckpointBranchResult {
  newSessionId: string;
  sourceSessionId: string;
  kind: "rewind" | "fork";
  checkpointId: string | null;
  checkpointSeq: number;
  copiedSteps: number;
  messageCount: number;
  truncated: boolean;
}

/**
 * W19 checkpoint slice：会话检查点的创建 / 列表 / 详情 / rewind / fork。
 *
 * 硬约束：**原会话零改动**。所有写操作只落 `agent_session_checkpoints` 与本
 * service 用 `AgentSessionService.create` 新建的会话；源会话的 session 行与
 * steps 行一条都不 update/delete。回放快照走 `appendStep(newSessionId, …)`，
 * 它只会写入新会话。
 */
@Injectable()
export class AgentCheckpointService {
  private readonly logger = new Logger(AgentCheckpointService.name);

  constructor(
    @InjectRepository(AgentSessionCheckpoint)
    private readonly checkpoints: Repository<AgentSessionCheckpoint>,
    private readonly sessions: AgentSessionService,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  async createCheckpoint(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    options: AgentCheckpointCreateOptions = {},
  ): Promise<AgentSessionCheckpoint> {
    await this.requireAccessibleSession(sessionId, viewer);
    const label = this.normalizeLabel(options.label);
    const steps = await this.sessions.listSteps(sessionId);
    const seq = steps.reduce((max, step) => Math.max(max, step.seq), 0);
    const snapshotJson = buildAgentSessionCheckpointSnapshot(steps);
    const row = this.checkpoints.create({
      sessionId,
      seq,
      label,
      snapshotJson,
      createdBy: this.actorOf(viewer),
    });
    const saved = await this.checkpoints.save(row);
    await this.writeAudit(
      viewer,
      AGENT_CHECKPOINT_AUDIT_ACTIONS.create,
      saved.id,
      {
        sessionId,
        checkpointId: saved.id,
        seq,
        messageCount: snapshotJson.messageCount,
        truncated: snapshotJson.truncated,
      },
    );
    return saved;
  }

  async list(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSessionCheckpoint[]> {
    await this.requireAccessibleSession(sessionId, viewer);
    return this.checkpoints.find({
      where: { sessionId },
      order: { createdAt: "DESC", id: "DESC" },
    });
  }

  async getCheckpoint(
    sessionId: string,
    checkpointId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSessionCheckpoint> {
    await this.requireAccessibleSession(sessionId, viewer);
    return this.requireCheckpoint(sessionId, checkpointId);
  }

  /**
   * 从 checkpoint 的时点开一个**新会话**（原会话零改动）：新会话通过
   * `AgentSessionService.create` 建立（triggerSource=`checkpoint:rewind`），
   * 再把 checkpoint 快照的 steps 逐条 append 进去作为其上下文前缀。
   */
  async rewind(
    sessionId: string,
    options: AgentCheckpointRewindOptions,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentCheckpointBranchResult> {
    const session = await this.requireAccessibleSession(sessionId, viewer);
    if (!options?.checkpointId) {
      throw CheckpointErrors.invalidInput("checkpointId is required");
    }
    const checkpoint = await this.requireCheckpoint(
      sessionId,
      options.checkpointId,
    );
    const snapshot = checkpoint.snapshotJson;
    const created = await this.sessions.create({
      kind: session.kind,
      triggerSource: "checkpoint:rewind",
      title: this.branchTitle(session, "rewind", checkpoint.seq, options.label),
      parentSessionId: session.id,
      context: this.branchContext(
        "rewind",
        sessionId,
        checkpoint,
        options.label,
      ),
      createdBy: session.createdBy ?? this.actorOf(viewer),
    });
    const copiedSteps = await this.replaySnapshot(
      created.id,
      checkpoint.id,
      snapshot,
    );
    await this.writeAudit(
      viewer,
      AGENT_CHECKPOINT_AUDIT_ACTIONS.rewind,
      created.id,
      {
        sourceSessionId: sessionId,
        checkpointId: checkpoint.id,
        newSessionId: created.id,
        checkpointSeq: checkpoint.seq,
        copiedSteps,
      },
    );
    return {
      newSessionId: created.id,
      sourceSessionId: sessionId,
      kind: "rewind",
      checkpointId: checkpoint.id,
      checkpointSeq: checkpoint.seq,
      copiedSteps,
      messageCount: snapshot?.messageCount ?? copiedSteps,
      truncated: snapshot?.truncated === true,
    };
  }

  /**
   * 从当前状态（无 checkpointId）或某个 checkpoint 复制前缀到新会话。
   * 新会话 triggerSource=`checkpoint:fork`，原会话零改动。
   */
  async fork(
    sessionId: string,
    options: AgentCheckpointForkOptions = {},
    viewer?: AuthUser | null,
  ): Promise<AgentCheckpointBranchResult> {
    const session = await this.requireAccessibleSession(sessionId, viewer);
    let checkpoint: AgentSessionCheckpoint | null = null;
    let snapshot: AgentSessionCheckpointSnapshot;
    let checkpointSeq: number;
    if (options?.checkpointId) {
      checkpoint = await this.requireCheckpoint(
        sessionId,
        options.checkpointId,
      );
      snapshot = checkpoint.snapshotJson;
      checkpointSeq = checkpoint.seq;
    } else {
      const steps = await this.sessions.listSteps(sessionId);
      snapshot = buildAgentSessionCheckpointSnapshot(steps);
      checkpointSeq = snapshot.lastSeq ?? 0;
    }
    const created = await this.sessions.create({
      kind: session.kind,
      triggerSource: "checkpoint:fork",
      title: this.branchTitle(session, "fork", checkpointSeq, options?.label),
      parentSessionId: session.id,
      context: this.branchContext(
        "fork",
        sessionId,
        checkpoint,
        options?.label,
      ),
      createdBy: session.createdBy ?? this.actorOf(viewer),
    });
    const copiedSteps = await this.replaySnapshot(
      created.id,
      checkpoint?.id ?? "current",
      snapshot,
    );
    await this.writeAudit(
      viewer,
      AGENT_CHECKPOINT_AUDIT_ACTIONS.fork,
      created.id,
      {
        sourceSessionId: sessionId,
        checkpointId: checkpoint?.id ?? null,
        newSessionId: created.id,
        checkpointSeq,
        copiedSteps,
      },
    );
    return {
      newSessionId: created.id,
      sourceSessionId: sessionId,
      kind: "fork",
      checkpointId: checkpoint?.id ?? null,
      checkpointSeq,
      copiedSteps,
      messageCount: snapshot.messageCount ?? copiedSteps,
      truncated: snapshot.truncated === true,
    };
  }

  private async requireAccessibleSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSession> {
    const session = await this.sessions.findById(sessionId);
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session);
    return session;
  }

  private async requireCheckpoint(
    sessionId: string,
    checkpointId: string,
  ): Promise<AgentSessionCheckpoint> {
    const checkpoint = await this.checkpoints.findOne({
      where: { id: checkpointId, sessionId },
    });
    if (!checkpoint) {
      throw CheckpointErrors.checkpointNotFound(checkpointId);
    }
    return checkpoint;
  }

  private normalizeLabel(label: string | null | undefined): string | null {
    if (label === null || label === undefined) return null;
    const trimmed = label.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > AGENT_CHECKPOINT_MAX_LABEL_LENGTH) {
      throw CheckpointErrors.invalidLabel(AGENT_CHECKPOINT_MAX_LABEL_LENGTH);
    }
    return trimmed;
  }

  private actorOf(viewer: AuthUser | null | undefined): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    if (username) return `user:${username}`;
    if (viewer.id !== undefined && viewer.id !== null) {
      return `user:${viewer.id}`;
    }
    return null;
  }

  private branchTitle(
    session: AgentSession,
    kind: "rewind" | "fork",
    seq: number,
    label?: string | null,
  ): string {
    const normalized = this.normalizeLabel(label);
    if (normalized) return normalized;
    const base = session.title?.trim() || session.kind;
    return `${base} · ${kind} @${seq}`;
  }

  private branchContext(
    kind: "rewind" | "fork",
    sourceSessionId: string,
    checkpoint: AgentSessionCheckpoint | null,
    label?: string | null,
  ): Record<string, unknown> {
    return {
      checkpointBranch: {
        kind,
        sourceSessionId,
        checkpointId: checkpoint?.id ?? null,
        checkpointSeq: checkpoint?.seq ?? null,
        checkpointLabel: checkpoint?.label ?? null,
        label: this.normalizeLabel(label),
      },
    };
  }

  private snapshotSteps(
    checkpointId: string,
    snapshot: AgentSessionCheckpointSnapshot | null | undefined,
  ): AgentCheckpointStepSnapshot[] {
    if (!snapshot || !Array.isArray(snapshot.steps)) {
      throw CheckpointErrors.snapshotInvalid(checkpointId);
    }
    return snapshot.steps;
  }

  private async replaySnapshot(
    newSessionId: string,
    checkpointId: string,
    snapshot: AgentSessionCheckpointSnapshot | null | undefined,
  ): Promise<number> {
    const steps = this.snapshotSteps(checkpointId, snapshot);
    let copied = 0;
    for (const step of steps) {
      await this.sessions.appendStep(newSessionId, {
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
      copied += 1;
    }
    return copied;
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
        userId: viewer?.id,
        username: viewer?.username,
        action,
        resource: "agent_session_checkpoint",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `checkpoint audit write failed (action=${action}, resourceId=${resourceId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
