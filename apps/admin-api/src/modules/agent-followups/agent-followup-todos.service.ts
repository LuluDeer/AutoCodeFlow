import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";

import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { canAccessAgentSession } from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import { followupError } from "./agent-followups.errors";
import {
  buildHandoverPrefillPrompt,
  DEFAULT_TODO_GROUP_TITLE,
  DISMISSAL_DEDUPE_WINDOW_MS,
  FOLLOWUP_TODO_WRITE_GUARD_RESOURCE,
  HANDOVER_DEDUPE_WINDOW_MS,
  isOwnerOrAdmin,
  MAX_TODO_DEDUPE_KEY_LENGTH,
  MAX_TODO_DETAIL_LENGTH,
  MAX_TODO_GROUP_TITLE_LENGTH,
  MAX_TODO_HANDOVER_PROMPT_LENGTH,
  MAX_TODO_TITLE_LENGTH,
  normalizeHttpsLinkUrl,
  normalizeOptionalMultiline,
  normalizeOptionalSingleLine,
  normalizeOptionalUuid,
  normalizeRequiredSingleLine,
  resolveTargetOwnerUserId,
  toIsoOrNull,
} from "./agent-followups.util";
import type {
  AgentFollowupSkipReason,
  AgentFollowupTodoCountsDto,
  AgentFollowupTodoGroupDto,
  AgentFollowupTodoListResponseDto,
  AgentFollowupTodoViewDto,
  CreateAgentFollowupTodoDto,
  CreateAgentFollowupTodoResponseDto,
  DeleteAgentFollowupTodoResponseDto,
  HandoverAgentFollowupTodoDto,
  HandoverAgentFollowupTodoResponseDto,
  ListAgentFollowupTodosQueryDto,
  UpdateAgentFollowupTodoStatusDto,
} from "./dto/agent-followup-todo.dto";
import {
  AGENT_FOLLOWUP_ASSIGNEE_KINDS,
  AGENT_FOLLOWUP_TODO_STATUSES,
  AgentFollowupTodo,
  type AgentFollowupAssigneeKind,
  type AgentFollowupTodoStatus,
} from "./entities/agent-followup-todo.entity";
import {
  AgentFollowupTodoDismissal,
  type AgentFollowupDismissalReason,
} from "./entities/agent-followup-todo-dismissal.entity";

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 200;

function hasTransactionalManager(
  repo: Repository<AgentFollowupTodo>,
): repo is Repository<AgentFollowupTodo> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

function dismissalMatchesTrigger(
  recordTriggerId: string | null | undefined,
  incomingTriggerId: string | null,
): boolean {
  if (!recordTriggerId || !incomingTriggerId) return true;
  return recordTriggerId === incomingTriggerId;
}

function mapDismissalReasonToSkipReason(
  reason: AgentFollowupDismissalReason,
): AgentFollowupSkipReason {
  if (reason === "handed_over") return "suppressed_handed_over";
  if (reason === "completed") return "suppressed_completed";
  return "suppressed_dismissed";
}

function timestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 跨会话可操作跟进待办服务（Follow-Up Todos with Patrol Dismissal Deduplication）。
 *
 * 核心能力与安全边界：
 *  1. 严格属主隔离：普通用户仅能查看与操作自己的待办（跨用户访问统一返回 404 不泄露存在性）；
 *     仅 ADMIN 可按需跨用户管理；
 *  2. 写面闭环：全部写操作经属主/ADMIN 校验后写入
 *     `recordOwnershipAssertion("agent_followup_todo", "write")` 证据；
 *  3. 巡检去重抑制：携带 `dedupeKey` 创建时，若已有同键 `open` 待办或命中未过期的
 *     交接（14 天）/ 忽略或完成（30 天）抑制窗口，静默返回 `{ created: false, skippedReason }`，
 *     避免定时巡检反复重提同一事项；
 *  4. 一键交接（Hand Over）：仅更新状态、写 14 天抑制窗口并返回工作台预填载荷
 *     `{ employeeId, sessionId, prefillPrompt }`，绝不自动发送消息或隐式创建会话；
 *  5. 外链安全：`linkUrl` 强制 `https://` 协议校验，拒绝非安全协议与内嵌凭据。
 */
@Injectable()
export class AgentFollowupTodosService {
  private readonly logger = new Logger(AgentFollowupTodosService.name);

  constructor(
    @InjectRepository(AgentFollowupTodo)
    private readonly todos: Repository<AgentFollowupTodo>,
    @InjectRepository(AgentFollowupTodoDismissal)
    private readonly dismissals: Repository<AgentFollowupTodoDismissal>,
    @Optional()
    @InjectRepository(AgentSession)
    private readonly sessions?: Repository<AgentSession> | null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /** 列出待办（支持按 status / employeeId / assigneeKind 过滤及分组视图）。 */
  async list(
    user: AuthUser,
    query: ListAgentFollowupTodosQueryDto = {},
  ): Promise<AgentFollowupTodoListResponseDto> {
    const ownerUserId = resolveTargetOwnerUserId(user, query.ownerUserId);
    const employeeId = normalizeOptionalUuid(query.employeeId, "employeeId");

    if (
      query.status !== undefined &&
      !AGENT_FOLLOWUP_TODO_STATUSES.includes(query.status)
    ) {
      throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
        reason: "invalid status filter",
      });
    }
    if (
      query.assigneeKind !== undefined &&
      !AGENT_FOLLOWUP_ASSIGNEE_KINDS.includes(query.assigneeKind)
    ) {
      throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
        reason: "invalid assigneeKind filter",
      });
    }

    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIST_LIMIT)),
    );

    const baseWhere: Partial<AgentFollowupTodo> = { ownerUserId };
    if (employeeId) baseWhere.employeeId = employeeId;
    if (query.assigneeKind) baseWhere.assigneeKind = query.assigneeKind;

    const allOwnedMatchingScope = await this.todos.find({
      where: baseWhere,
      order: { createdAt: "DESC", id: "DESC" },
    });

    const counts: AgentFollowupTodoCountsDto = {
      open: 0,
      done: 0,
      handed_over: 0,
      dismissed: 0,
    };
    for (const row of allOwnedMatchingScope) {
      if (row.status in counts) {
        counts[row.status] += 1;
      }
    }

    const filtered = query.status
      ? allOwnedMatchingScope.filter((row) => row.status === query.status)
      : allOwnedMatchingScope;

    const sliced = filtered.slice(0, limit);
    const items = sliced.map((row) => this.toView(row));
    const groups = this.buildGroups(items);

    return {
      grouped: query.grouped === true,
      items,
      groups,
      total: filtered.length,
      counts,
    };
  }

  /**
   * 创建跟进待办（携带 `dedupeKey` 时执行打开态去重与 14d 交接 / 30d 忽略抑制检查）。
   */
  async create(
    user: AuthUser,
    dto: CreateAgentFollowupTodoDto,
    now: Date = new Date(),
  ): Promise<CreateAgentFollowupTodoResponseDto> {
    const ownerUserId = resolveTargetOwnerUserId(user, dto.ownerUserId);

    const title = normalizeRequiredSingleLine(
      dto.title,
      "title",
      MAX_TODO_TITLE_LENGTH,
    );
    const groupTitle =
      normalizeOptionalSingleLine(
        dto.groupTitle,
        "groupTitle",
        MAX_TODO_GROUP_TITLE_LENGTH,
      ) ?? DEFAULT_TODO_GROUP_TITLE;

    const assigneeKind: AgentFollowupAssigneeKind = dto.assigneeKind ?? "user";
    if (!AGENT_FOLLOWUP_ASSIGNEE_KINDS.includes(assigneeKind)) {
      throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
        reason: "assigneeKind must be 'user' or 'employee'",
      });
    }

    const employeeId = normalizeOptionalUuid(dto.employeeId, "employeeId");
    const sessionId = normalizeOptionalUuid(dto.sessionId, "sessionId");
    const triggerId = normalizeOptionalUuid(dto.triggerId, "triggerId");
    const detail = normalizeOptionalMultiline(
      dto.detail,
      "detail",
      MAX_TODO_DETAIL_LENGTH,
    );
    const dedupeKey = normalizeOptionalSingleLine(
      dto.dedupeKey,
      "dedupeKey",
      MAX_TODO_DEDUPE_KEY_LENGTH,
    );
    const handoverPrompt = normalizeOptionalMultiline(
      dto.handoverPrompt,
      "handoverPrompt",
      MAX_TODO_HANDOVER_PROMPT_LENGTH,
    );
    const linkUrl = normalizeHttpsLinkUrl(dto.linkUrl);

    if (sessionId && this.sessions) {
      const session = await this.sessions.findOne({ where: { id: sessionId } });
      if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
        throw followupError("AGENT_WAKE_SESSION_NOT_FOUND");
      }
    }

    recordOwnershipAssertion("agent_followup_todo", "write");

    const run = async (
      todosRepo: Repository<AgentFollowupTodo>,
      dismissalsRepo: Repository<AgentFollowupTodoDismissal>,
    ): Promise<CreateAgentFollowupTodoResponseDto> => {
      if (dedupeKey) {
        const openCandidates = await todosRepo.find({
          where: {
            ownerUserId,
            dedupeKey,
            status: "open",
          },
          order: { createdAt: "DESC" },
        });
        const existingOpen = openCandidates.find((row) =>
          dismissalMatchesTrigger(row.triggerId, triggerId),
        );
        if (existingOpen) {
          return {
            created: false,
            skippedReason: "already_open",
            item: this.toView(existingOpen),
          };
        }

        const dismissalCandidates = await dismissalsRepo.find({
          where: {
            ownerUserId,
            dedupeKey,
          },
          order: { suppressUntil: "DESC" },
        });
        const nowMs = now.getTime();
        const activeDismissal = dismissalCandidates
          .filter(
            (row) =>
              dismissalMatchesTrigger(row.triggerId, triggerId) &&
              timestampMs(row.suppressUntil) > nowMs,
          )
          .sort(
            (a, b) =>
              timestampMs(b.suppressUntil) - timestampMs(a.suppressUntil),
          )[0];

        if (activeDismissal) {
          return {
            created: false,
            skippedReason: mapDismissalReasonToSkipReason(
              activeDismissal.reason,
            ),
            suppressUntil:
              toIsoOrNull(activeDismissal.suppressUntil) ?? undefined,
          };
        }
      }

      const entity = todosRepo.create({
        ownerUserId,
        employeeId,
        sessionId,
        triggerId,
        assigneeKind,
        groupTitle,
        title,
        detail,
        dedupeKey,
        handoverPrompt,
        linkUrl,
        status: "open",
        handedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const insertResult = await todosRepo.insert(entity);
      const insertedId = insertResult.identifiers?.[0]?.id as
        string | undefined;
      if (insertedId) {
        entity.id = insertedId;
      }

      return {
        created: true,
        item: this.toView(entity),
      };
    };

    const result = hasTransactionalManager(this.todos)
      ? await this.todos.manager.transaction((em) =>
          run(
            em.getRepository(AgentFollowupTodo),
            em.getRepository(AgentFollowupTodoDismissal),
          ),
        )
      : await run(this.todos, this.dismissals);

    if (result.created && result.item) {
      await this.writeAudit(
        user,
        "agent_followup_todo.create",
        result.item.id,
        {
          ownerUserId,
          employeeId,
          sessionId,
          triggerId,
          assigneeKind,
          hasDedupeKey: Boolean(dedupeKey),
          hasLinkUrl: Boolean(linkUrl),
        },
      );
    }

    return result;
  }

  /** 更新跟进待办状态（`open` / `done` / `handed_over` / `dismissed`），并按需写入抑制窗口。 */
  async updateStatus(
    user: AuthUser,
    id: string,
    dto: UpdateAgentFollowupTodoStatusDto,
    now: Date = new Date(),
  ): Promise<AgentFollowupTodoViewDto> {
    const targetStatus: AgentFollowupTodoStatus = dto.status;
    if (!AGENT_FOLLOWUP_TODO_STATUSES.includes(targetStatus)) {
      throw followupError("AGENT_FOLLOWUP_INVALID_INPUT", {
        reason: "invalid status value",
      });
    }

    const row = await this.requireOwnedTodo(user, id);
    recordOwnershipAssertion("agent_followup_todo", "write");

    let completedAt = row.completedAt;
    let handedAt = row.handedAt;
    let dismissalSpec: {
      reason: AgentFollowupDismissalReason;
      suppressUntil: Date;
    } | null = null;

    if (targetStatus === "done") {
      completedAt = now;
      dismissalSpec = {
        reason: "completed",
        suppressUntil: new Date(now.getTime() + DISMISSAL_DEDUPE_WINDOW_MS),
      };
    } else if (targetStatus === "dismissed") {
      completedAt = null;
      dismissalSpec = {
        reason: "dismissed",
        suppressUntil: new Date(now.getTime() + DISMISSAL_DEDUPE_WINDOW_MS),
      };
    } else if (targetStatus === "handed_over") {
      handedAt = now;
      dismissalSpec = {
        reason: "handed_over",
        suppressUntil: new Date(now.getTime() + HANDOVER_DEDUPE_WINDOW_MS),
      };
    } else {
      // open
      completedAt = null;
      handedAt = null;
    }

    const applyUpdate = async (
      todosRepo: Repository<AgentFollowupTodo>,
      dismissalsRepo: Repository<AgentFollowupTodoDismissal>,
    ): Promise<void> => {
      await todosRepo.update(
        { id: row.id },
        {
          status: targetStatus,
          completedAt,
          handedAt,
          updatedAt: now,
        },
      );
      if (dismissalSpec && row.dedupeKey) {
        const dismissal = dismissalsRepo.create({
          ownerUserId: row.ownerUserId,
          triggerId: row.triggerId ?? null,
          dedupeKey: row.dedupeKey,
          reason: dismissalSpec.reason,
          suppressUntil: dismissalSpec.suppressUntil,
          createdAt: now,
        });
        await dismissalsRepo.insert(dismissal);
      }
    };

    if (hasTransactionalManager(this.todos)) {
      await this.todos.manager.transaction((em) =>
        applyUpdate(
          em.getRepository(AgentFollowupTodo),
          em.getRepository(AgentFollowupTodoDismissal),
        ),
      );
    } else {
      await applyUpdate(this.todos, this.dismissals);
    }

    const updated: AgentFollowupTodo = {
      ...row,
      status: targetStatus,
      completedAt,
      handedAt,
      updatedAt: now,
    };

    await this.writeAudit(user, "agent_followup_todo.status", row.id, {
      previousStatus: row.status,
      status: targetStatus,
      recordedSuppression: Boolean(dismissalSpec && row.dedupeKey),
    });

    return this.toView(updated);
  }

  /**
   * 一键交接给数字员工：
   *  - 标记状态为 `handed_over` 并写入 `handed_at`；
   *  - 若存在 `dedupeKey`，记录 14 天去重抑制窗口；
   *  - 仅返回 `{ employeeId, sessionId, prefillPrompt }` 供工作台预填输入框，绝不自动发送。
   */
  async handover(
    user: AuthUser,
    id: string,
    dto: HandoverAgentFollowupTodoDto = {},
    now: Date = new Date(),
  ): Promise<HandoverAgentFollowupTodoResponseDto> {
    const row = await this.requireOwnedTodo(user, id);
    recordOwnershipAssertion("agent_followup_todo", "write");

    const overrideEmployeeId = normalizeOptionalUuid(
      dto.employeeId,
      "employeeId",
    );
    const customPrompt = normalizeOptionalMultiline(
      dto.customPrompt,
      "customPrompt",
      MAX_TODO_HANDOVER_PROMPT_LENGTH,
    );

    const targetEmployeeId = overrideEmployeeId ?? row.employeeId ?? null;
    const prefillPrompt = buildHandoverPrefillPrompt({
      title: row.title,
      detail: row.detail,
      handoverPrompt: row.handoverPrompt,
      linkUrl: row.linkUrl,
      customPrompt,
    });

    const suppressUntil = row.dedupeKey
      ? new Date(now.getTime() + HANDOVER_DEDUPE_WINDOW_MS)
      : null;

    const applyHandover = async (
      todosRepo: Repository<AgentFollowupTodo>,
      dismissalsRepo: Repository<AgentFollowupTodoDismissal>,
    ): Promise<void> => {
      await todosRepo.update(
        { id: row.id },
        {
          status: "handed_over",
          handedAt: now,
          employeeId: targetEmployeeId,
          updatedAt: now,
        },
      );
      if (row.dedupeKey && suppressUntil) {
        const dismissal = dismissalsRepo.create({
          ownerUserId: row.ownerUserId,
          triggerId: row.triggerId ?? null,
          dedupeKey: row.dedupeKey,
          reason: "handed_over",
          suppressUntil,
          createdAt: now,
        });
        await dismissalsRepo.insert(dismissal);
      }
    };

    if (hasTransactionalManager(this.todos)) {
      await this.todos.manager.transaction((em) =>
        applyHandover(
          em.getRepository(AgentFollowupTodo),
          em.getRepository(AgentFollowupTodoDismissal),
        ),
      );
    } else {
      await applyHandover(this.todos, this.dismissals);
    }

    const updated: AgentFollowupTodo = {
      ...row,
      status: "handed_over",
      handedAt: now,
      employeeId: targetEmployeeId,
      updatedAt: now,
    };

    await this.writeAudit(user, "agent_followup_todo.handover", row.id, {
      employeeId: targetEmployeeId,
      sessionId: row.sessionId ?? null,
      suppressUntil: toIsoOrNull(suppressUntil),
    });

    return {
      employeeId: targetEmployeeId,
      sessionId: row.sessionId ?? null,
      prefillPrompt,
      suppressUntil: toIsoOrNull(suppressUntil),
      item: this.toView(updated),
    };
  }

  /** 软忽略待办（`DELETE /todos/:id`）：置为 `dismissed` 并写入 30 天去重抑制窗口。 */
  async softDismiss(
    user: AuthUser,
    id: string,
    now: Date = new Date(),
  ): Promise<DeleteAgentFollowupTodoResponseDto> {
    const row = await this.requireOwnedTodo(user, id);
    recordOwnershipAssertion("agent_followup_todo", "write");

    const suppressUntil = row.dedupeKey
      ? new Date(now.getTime() + DISMISSAL_DEDUPE_WINDOW_MS)
      : null;

    const applyDismiss = async (
      todosRepo: Repository<AgentFollowupTodo>,
      dismissalsRepo: Repository<AgentFollowupTodoDismissal>,
    ): Promise<void> => {
      await todosRepo.update(
        { id: row.id },
        {
          status: "dismissed",
          updatedAt: now,
        },
      );
      if (row.dedupeKey && suppressUntil) {
        const dismissal = dismissalsRepo.create({
          ownerUserId: row.ownerUserId,
          triggerId: row.triggerId ?? null,
          dedupeKey: row.dedupeKey,
          reason: "dismissed",
          suppressUntil,
          createdAt: now,
        });
        await dismissalsRepo.insert(dismissal);
      }
    };

    if (hasTransactionalManager(this.todos)) {
      await this.todos.manager.transaction((em) =>
        applyDismiss(
          em.getRepository(AgentFollowupTodo),
          em.getRepository(AgentFollowupTodoDismissal),
        ),
      );
    } else {
      await applyDismiss(this.todos, this.dismissals);
    }

    const updated: AgentFollowupTodo = {
      ...row,
      status: "dismissed",
      updatedAt: now,
    };

    await this.writeAudit(user, "agent_followup_todo.dismiss", row.id, {
      suppressUntil: toIsoOrNull(suppressUntil),
    });

    return {
      deleted: true,
      id: row.id,
      status: "dismissed",
      suppressUntil: toIsoOrNull(suppressUntil),
      item: this.toView(updated),
    };
  }

  // ── 内部方法 ───────────────────────────────────────────────────────────────

  private async requireOwnedTodo(
    user: AuthUser,
    id: string,
  ): Promise<AgentFollowupTodo> {
    const cleanId = normalizeOptionalUuid(id, "id");
    if (!cleanId) {
      throw followupError("AGENT_FOLLOWUP_TODO_NOT_FOUND");
    }
    const row = await this.todos.findOne({ where: { id: cleanId } });
    if (!row || !isOwnerOrAdmin(user, row.ownerUserId)) {
      throw followupError("AGENT_FOLLOWUP_TODO_NOT_FOUND");
    }
    return row;
  }

  private buildGroups(
    items: readonly AgentFollowupTodoViewDto[],
  ): AgentFollowupTodoGroupDto[] {
    const byGroup = new Map<string, AgentFollowupTodoViewDto[]>();
    for (const item of items) {
      const key = item.groupTitle || DEFAULT_TODO_GROUP_TITLE;
      const list = byGroup.get(key);
      if (list) {
        list.push(item);
      } else {
        byGroup.set(key, [item]);
      }
    }
    return Array.from(byGroup.entries()).map(([groupTitle, groupItems]) => ({
      groupTitle,
      count: groupItems.length,
      items: groupItems,
    }));
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: FOLLOWUP_TODO_WRITE_GUARD_RESOURCE,
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: AgentFollowupTodo): AgentFollowupTodoViewDto {
    return {
      id: row.id,
      ownerUserId: row.ownerUserId,
      employeeId: row.employeeId ?? null,
      sessionId: row.sessionId ?? null,
      triggerId: row.triggerId ?? null,
      assigneeKind: row.assigneeKind,
      groupTitle: row.groupTitle || DEFAULT_TODO_GROUP_TITLE,
      title: row.title,
      detail: row.detail ?? null,
      dedupeKey: row.dedupeKey ?? null,
      handoverPrompt: row.handoverPrompt ?? null,
      linkUrl: row.linkUrl ?? null,
      status: row.status,
      handedAt: toIsoOrNull(row.handedAt),
      completedAt: toIsoOrNull(row.completedAt),
      createdAt: toIsoOrNull(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: toIsoOrNull(row.updatedAt) ?? new Date(0).toISOString(),
    };
  }
}
