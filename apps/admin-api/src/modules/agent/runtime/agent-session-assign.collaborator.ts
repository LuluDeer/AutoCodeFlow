import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { UserNotificationService } from "../../user-notification/user-notification.service";
import { UsersService } from "../../users/users.service";
import type {
  AssignAgentSessionDto,
  AssignAgentSessionResponseDto,
} from "../dto/agent-session-assign.dto";
import { AgentSession } from "../entities/agent-session.entity";
import { assertAgentSessionOperate } from "./agent-session-ownership";

/** 站内通知 kind：会话只读归属被交接给某位同事。 */
export const AGENT_SESSION_ASSIGNED_NOTIFICATION_KIND =
  "agent.session.assigned";

/**
 * Wave 41（r77 B-1/B-3）：Agent 会话只读归属交接协作者。
 *
 * 独立 provider 而不塞进 `AgentSessionService` / `AgentController`：
 * 两份大文件均在 size-caps 棘轮线上，交接只依赖 `AgentSession` 仓储、
 * `UsersService`（经 `ModuleRef` 惰性解析，避免 AgentModule ↔ UsersModule 环）、
 * `AuditService` 与全局 `UserNotificationService`。
 *
 * 不变量：
 *   1. 鉴权：仅管理员或会话原发起人（`createdBy`）可执行交接或清空；
 *      当前交接接收人与其他用户同形返回 `AGENT_SESSION_NOT_FOUND`。
 *   2. 目标校验（B-3）：非 null 时必须查库确认用户存在且 `isActive === true`，
 *      防止把会话交接给已停用或已离职账号；用户服务不可用时 fail-closed 抛 503。
 *   3. 条件更新（ADR-026）：按 `(id, assignedToUserId IS NOT DISTINCT FROM prev)`
 *      条件写，并发改派不静默覆盖。
 *   4. 旁路审计与通知（fail-open）：写库成功后记 `agent.session.assign` 审计与
 *      站内通知；两者失败只记日志，不回滚已生效的交接。
 */
@Injectable()
export class AgentSessionAssignCollaborator {
  private readonly logger = new Logger(AgentSessionAssignCollaborator.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly notifications?: UserNotificationService | null,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  private resolveUsersService(): Pick<UsersService, "findByIdOrNull"> | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(UsersService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  async assign(
    sessionId: string,
    dto: AssignAgentSessionDto,
    actor: AuthUser | null | undefined,
  ): Promise<AssignAgentSessionResponseDto> {
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session) {
      throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, { sessionId });
    }
    // 仅管理员或原发起人可交接/清空，交接接收人与其他人同形 404。
    assertAgentSessionOperate(actor ?? null, session);

    const nextAssignedToUserId = this.normalizeTargetId(dto?.assignedToUserId);
    let targetUsername: string | null = null;

    if (nextAssignedToUserId !== null) {
      const users = this.resolveUsersService();
      if (!users) {
        // fail-closed：无法校验用户是否存在及是否启用时绝不放行。
        throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
      }
      const targetUser = await users.findByIdOrNull(nextAssignedToUserId);
      if (!targetUser) {
        throw new AppError(ErrorCode.USER_ID_NOT_FOUND, {
          id: nextAssignedToUserId,
        });
      }
      if (!targetUser.isActive) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "目标用户已停用，不能作为会话交接接收人",
        });
      }
      targetUsername = targetUser.username ?? null;
    }

    const previousAssignedToUserId = session.assignedToUserId ?? null;
    if (previousAssignedToUserId === nextAssignedToUserId) {
      return {
        id: session.id,
        assignedToUserId: nextAssignedToUserId,
        previousAssignedToUserId,
      };
    }

    const updated = await this.sessions
      .createQueryBuilder()
      .update(AgentSession)
      .set({ assignedToUserId: nextAssignedToUserId })
      .where("id = :id", { id: session.id })
      .andWhere('"assignedToUserId" IS NOT DISTINCT FROM :prev', {
        prev: previousAssignedToUserId,
      })
      .execute();

    if (!updated.affected) {
      const latest = await this.sessions.findOne({ where: { id: sessionId } });
      if (!latest) {
        throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, { sessionId });
      }
      if ((latest.assignedToUserId ?? null) === nextAssignedToUserId) {
        return {
          id: latest.id,
          assignedToUserId: nextAssignedToUserId,
          previousAssignedToUserId,
        };
      }
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "会话交接状态已被其他请求更新，请刷新后重试",
      });
    }

    await this.recordAudit(
      session,
      actor ?? null,
      previousAssignedToUserId,
      nextAssignedToUserId,
      targetUsername,
    );
    if (nextAssignedToUserId !== null) {
      await this.notifyAssignee(session, actor ?? null, nextAssignedToUserId);
    }

    return {
      id: session.id,
      assignedToUserId: nextAssignedToUserId,
      previousAssignedToUserId,
    };
  }

  private normalizeTargetId(raw: number | null | undefined): number | null {
    if (raw === null) return null;
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "assignedToUserId 必须为正整数或 null",
      });
    }
    return raw;
  }

  private async recordAudit(
    session: AgentSession,
    actor: AuthUser | null,
    previousAssignedToUserId: number | null,
    assignedToUserId: number | null,
    assignedToUsername: string | null,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action: "agent.session.assign",
        resource: "agent_session",
        resourceId: session.id,
        detail: {
          sessionId: session.id,
          previousAssignedToUserId,
          assignedToUserId,
          assignedToUsername,
        },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Agent session assign audit failed (fail-open): session=${session.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async notifyAssignee(
    session: AgentSession,
    actor: AuthUser | null,
    assigneeUserId: number,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.create({
        userId: assigneeUserId,
        kind: AGENT_SESSION_ASSIGNED_NOTIFICATION_KIND,
        severity: "info",
        summary: session.title ?? session.kind,
        payload: {
          sessionId: session.id,
          sessionTitle: session.title ?? null,
          sessionKind: session.kind,
          assignedByUserId: actor?.id ?? null,
          assignedByUsername: actor?.username ?? null,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Agent session assign notification failed (fail-open): session=${session.id} target=${assigneeUserId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
