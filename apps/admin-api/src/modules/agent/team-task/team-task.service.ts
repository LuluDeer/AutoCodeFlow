import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  AGENT_TEAM_TASK_MAX_PER_ROOT,
  AgentTeamTask,
  type AgentTeamTaskStatus,
} from "./entities/agent-team-task.entity";
import { teamTaskError } from "./team-task.errors";
import { Repository } from "typeorm";

export interface CreateTeamTaskInput {
  rootSessionId: string;
  subject: string;
  description?: string | null;
  blockedBy?: string[];
  writeScopes?: string[];
  createdBy?: string | null;
}

export interface TeamTaskActionInput {
  sessionId: string;
  expectedRevision: number;
}

export interface TeamTaskListFilters {
  status?: AgentTeamTaskStatus | AgentTeamTaskStatus[];
  ownerSessionId?: string;
  includeDeleted?: boolean;
}

/** 含派生字段的 团队任务读视图。 */
export interface TeamTaskView {
  id: string;
  rootSessionId: string;
  subject: string;
  description: string | null;
  status: AgentTeamTaskStatus;
  ownerSessionId: string | null;
  blockedBy: string[];
  writeScopes: string[];
  revision: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** 仅 pending 且全部 blockedBy 已 completed 时为 true。 */
  ready: boolean;
  /** 与其它 in_progress 任务的 writeScopes 重叠的告警（建议性，不拦）。 */
  writeScopeWarnings: string[];
  /** writeScopeWarnings 的别名，便于调用方直接读 warnings。 */
  warnings: string[];
}

/** 两个规范化后的写作用域（路径前缀）是否重叠：相等或一方在另一方目录下。 */
export function writeScopesOverlap(left: string, right: string): boolean {
  if (!left || !right) return false;
  return (
    left === right ||
    left.startsWith(`${right}/`) ||
    right.startsWith(`${left}/`)
  );
}

function normalizeWriteScopes(scopes: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of scopes ?? []) {
    const normalized = String(raw)
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "")
      .replace(/\/+$/, "");
    if (normalized && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/**
 * Wave 19（w19-team-task）：多 Agent 共享任务板服务。
 *
 * 并发安全的关键：claim / complete / release / reopen 全部走
 * `repo.update({ id, revision: expectedRevision, status: <期望状态> }, ...)`
 * 的条件 UPDATE 并检查 `affected === 1`；0 行 = 别人先改了（409
 * TEAM_TASK_REVISION_CONFLICT），绝不做无条件读后 save。
 */
@Injectable()
export class AgentTeamTaskService {
  constructor(
    @InjectRepository(AgentTeamTask)
    private readonly tasks: Repository<AgentTeamTask>,
    private readonly sessions: AgentSessionService,
  ) {}

  async create(
    input: CreateTeamTaskInput,
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView> {
    await this.assertRootAccess(input.rootSessionId, viewer);
    const subject = this.requireSubject(input.subject);
    if (
      input.description !== undefined &&
      input.description !== null &&
      input.description.length > 16384
    ) {
      throw teamTaskError("TEAM_TASK_INVALID_ARGUMENT", {
        detail: "description 超过 16384 字",
      });
    }

    const existing = await this.tasks.find({
      where: { rootSessionId: input.rootSessionId },
    });
    const activeCount = existing.filter((t) => t.status !== "deleted").length;
    if (activeCount >= AGENT_TEAM_TASK_MAX_PER_ROOT) {
      throw teamTaskError("TEAM_TASK_LIMIT", {
        limit: AGENT_TEAM_TASK_MAX_PER_ROOT,
      });
    }

    const blockedBy = [...new Set(input.blockedBy ?? [])];
    if (blockedBy.length > 0) {
      const byId = new Map(existing.map((t) => [t.id, t]));
      for (const blockerId of blockedBy) {
        const blocker = byId.get(blockerId);
        if (!blocker || blocker.status === "deleted") {
          throw teamTaskError("TEAM_TASK_NOT_FOUND", { taskId: blockerId });
        }
      }
    }

    const now = new Date();
    const createdBy =
      input.createdBy ??
      (viewer && viewer.username ? `user:${viewer.username}` : null);
    const created = this.tasks.create({
      id: randomUUID(),
      rootSessionId: input.rootSessionId,
      subject,
      description: input.description ?? null,
      status: "pending",
      ownerSessionId: null,
      blockedBy,
      writeScopes: normalizeWriteScopes(input.writeScopes),
      revision: 1,
      createdBy,
      createdAt: now,
      updatedAt: now,
    });
    const saved = await this.tasks.save(created);
    return this.toView(saved, [...existing, saved]);
  }

  async list(
    rootSessionId: string,
    filters: TeamTaskListFilters = {},
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView[]> {
    await this.assertRootAccess(rootSessionId, viewer);
    const all = await this.tasks.find({ where: { rootSessionId } });
    const allowedStatuses =
      filters.status === undefined
        ? null
        : new Set(
            Array.isArray(filters.status) ? filters.status : [filters.status],
          );
    const filtered = all.filter((task) => {
      if (allowedStatuses) {
        if (!allowedStatuses.has(task.status)) return false;
      } else if (!filters.includeDeleted && task.status === "deleted") {
        return false;
      }
      if (
        filters.ownerSessionId !== undefined &&
        task.ownerSessionId !== filters.ownerSessionId
      ) {
        return false;
      }
      return true;
    });
    filtered.sort((a, b) => this.timeOf(a) - this.timeOf(b));
    return filtered.map((task) => this.toView(task, all));
  }

  async get(taskId: string, viewer?: AuthUser | null): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    await this.assertRootAccess(task.rootSessionId, viewer);
    const all = await this.tasks.find({
      where: { rootSessionId: task.rootSessionId },
    });
    return this.toView(task, all);
  }

  /**
   * 原子认领：revision 相符、状态 pending 且所有 blockedBy 已 completed。
   * 条件 UPDATE 的 WHERE 同时带 id/revision/status，affected!==1 即 409。
   */
  async claim(
    taskId: string,
    input: TeamTaskActionInput,
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    await this.assertRootAccess(task.rootSessionId, viewer);
    this.assertRevisionNumber(input.expectedRevision);
    if (task.revision !== input.expectedRevision) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    if (task.status !== "pending") {
      throw teamTaskError("TEAM_TASK_BLOCKED", {
        reason: `任务状态为 ${task.status}，认领要求 pending`,
      });
    }
    const all = await this.tasks.find({
      where: { rootSessionId: task.rootSessionId },
    });
    const byId = new Map(all.map((t) => [t.id, t]));
    const unfinished = (task.blockedBy ?? []).filter(
      (id) => byId.get(id)?.status !== "completed",
    );
    if (unfinished.length > 0) {
      throw teamTaskError("TEAM_TASK_BLOCKED", {
        reason: `blockedBy 未完成：${unfinished.join(", ")}`,
      });
    }

    const result = await this.tasks.update(
      { id: taskId, revision: input.expectedRevision, status: "pending" },
      {
        status: "in_progress",
        ownerSessionId: input.sessionId,
        revision: input.expectedRevision + 1,
      },
    );
    if ((result?.affected ?? 0) !== 1) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    return this.viewOf(taskId);
  }

  /** 仅 in_progress 的 owner session 可 complete，成功 → completed。 */
  async complete(
    taskId: string,
    input: TeamTaskActionInput,
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    await this.assertRootAccess(task.rootSessionId, viewer);
    this.assertRevisionNumber(input.expectedRevision);
    if (task.revision !== input.expectedRevision) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    if (task.status !== "in_progress") {
      throw teamTaskError("TEAM_TASK_INVALID_TRANSITION", {
        status: task.status,
      });
    }
    if (task.ownerSessionId !== input.sessionId) {
      throw teamTaskError("TEAM_TASK_NOT_OWNER", { taskId });
    }
    const result = await this.tasks.update(
      {
        id: taskId,
        revision: input.expectedRevision,
        status: "in_progress",
        ownerSessionId: input.sessionId,
      },
      { status: "completed", revision: input.expectedRevision + 1 },
    );
    if ((result?.affected ?? 0) !== 1) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    return this.viewOf(taskId);
  }

  /** release：in_progress → pending，清 ownerSessionId。 */
  async release(
    taskId: string,
    input: TeamTaskActionInput,
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    await this.assertRootAccess(task.rootSessionId, viewer);
    this.assertRevisionNumber(input.expectedRevision);
    if (task.revision !== input.expectedRevision) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    if (task.status !== "in_progress") {
      throw teamTaskError("TEAM_TASK_INVALID_TRANSITION", {
        status: task.status,
      });
    }
    if (task.ownerSessionId !== input.sessionId) {
      throw teamTaskError("TEAM_TASK_NOT_OWNER", { taskId });
    }
    const result = await this.tasks.update(
      {
        id: taskId,
        revision: input.expectedRevision,
        status: "in_progress",
        ownerSessionId: input.sessionId,
      },
      {
        status: "pending",
        ownerSessionId: null,
        revision: input.expectedRevision + 1,
      },
    );
    if ((result?.affected ?? 0) !== 1) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    return this.viewOf(taskId);
  }

  /** reopen：completed → pending（清 ownerSessionId），仅原 owner 可调用。 */
  async reopen(
    taskId: string,
    input: TeamTaskActionInput,
    viewer?: AuthUser | null,
  ): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    await this.assertRootAccess(task.rootSessionId, viewer);
    this.assertRevisionNumber(input.expectedRevision);
    if (task.revision !== input.expectedRevision) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    if (task.status !== "completed") {
      throw teamTaskError("TEAM_TASK_INVALID_TRANSITION", {
        status: task.status,
      });
    }
    if (task.ownerSessionId !== input.sessionId) {
      throw teamTaskError("TEAM_TASK_NOT_OWNER", { taskId });
    }
    const result = await this.tasks.update(
      {
        id: taskId,
        revision: input.expectedRevision,
        status: "completed",
        ownerSessionId: input.sessionId,
      },
      {
        status: "pending",
        ownerSessionId: null,
        revision: input.expectedRevision + 1,
      },
    );
    if ((result?.affected ?? 0) !== 1) {
      throw teamTaskError("TEAM_TASK_REVISION_CONFLICT", {
        expectedRevision: input.expectedRevision,
        currentRevision: task.revision,
      });
    }
    return this.viewOf(taskId);
  }

  /** viewer 必须能访问 rootSessionId 对应的 AgentSession（ADMIN 全量，USER 本人）。 */
  private async assertRootAccess(
    rootSessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(rootSessionId);
    assertAgentSessionAccess(viewer, session);
  }

  private async requireTask(taskId: string): Promise<AgentTeamTask> {
    const task = await this.tasks.findOne({ where: { id: taskId } });
    if (!task) throw teamTaskError("TEAM_TASK_NOT_FOUND", { taskId });
    return task;
  }

  private async viewOf(taskId: string): Promise<TeamTaskView> {
    const task = await this.requireTask(taskId);
    const all = await this.tasks.find({
      where: { rootSessionId: task.rootSessionId },
    });
    return this.toView(task, all);
  }

  private toView(task: AgentTeamTask, siblings: AgentTeamTask[]): TeamTaskView {
    const blockedBy = task.blockedBy ?? [];
    const writeScopes = task.writeScopes ?? [];
    const byId = new Map(siblings.map((t) => [t.id, t]));
    const ready =
      task.status === "pending" &&
      blockedBy.every((id) => byId.get(id)?.status === "completed");

    const warnings: string[] = [];
    if (task.status === "pending" || task.status === "in_progress") {
      for (const other of siblings) {
        if (other.id === task.id || other.status !== "in_progress") continue;
        const overlap = writeScopes.some((left) =>
          (other.writeScopes ?? []).some((right) =>
            writeScopesOverlap(left, right),
          ),
        );
        if (!overlap) continue;
        const message = `write scopes overlap with ${other.id}`;
        if (!warnings.includes(message)) warnings.push(message);
      }
    }

    return {
      id: task.id,
      rootSessionId: task.rootSessionId,
      subject: task.subject,
      description: task.description ?? null,
      status: task.status,
      ownerSessionId: task.ownerSessionId ?? null,
      blockedBy: [...blockedBy],
      writeScopes: [...writeScopes],
      revision: task.revision,
      createdBy: task.createdBy ?? null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ready,
      writeScopeWarnings: warnings,
      warnings,
    };
  }

  private requireSubject(value: string): string {
    const subject = typeof value === "string" ? value.trim() : "";
    if (!subject || subject.length > 200) {
      throw teamTaskError("TEAM_TASK_INVALID_ARGUMENT", {
        detail: "subject 必须为 1..200 字",
      });
    }
    return subject;
  }

  private assertRevisionNumber(expectedRevision: number): void {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw teamTaskError("TEAM_TASK_INVALID_ARGUMENT", {
        detail: "expectedRevision 必须为正整数",
      });
    }
  }

  private timeOf(task: AgentTeamTask): number {
    return task.createdAt instanceof Date
      ? task.createdAt.getTime()
      : new Date(task.createdAt).getTime();
  }
}
