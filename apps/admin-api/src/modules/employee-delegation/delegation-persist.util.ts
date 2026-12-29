import type { Logger } from "@nestjs/common";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import type { AuditService } from "../audit/audit.service";
import type { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";
import type { DelegationEventAction } from "./entities/employee-delegation-event.entity";

/**
 * 委派留痕的纯写入助手（W59 从 `EmployeeDelegationService` 抽出的等语义搬运，
 * 让既有状态机服务在棘轮基线内只保留可选交接上下文的增量调用）。
 */
export async function writeDelegationAudit(
  audit: AuditService,
  logger: Logger,
  action: string,
  delegationId: string,
  user: AuthUser,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await audit.log({
      userId: user.id,
      username: user.username,
      action,
      resource: "employee-delegation",
      resourceId: delegationId,
      detail,
      result: "success",
    });
  } catch (err) {
    logger.warn(
      `audit ${action} ${delegationId} failed: ${String((err as Error)?.message ?? err)}`,
    );
  }
}

export async function recordDelegationEventDirect(
  events: Repository<EmployeeDelegationEvent>,
  delegationId: string,
  actorUserId: number | null,
  action: DelegationEventAction,
  fromStatus: string | null,
  toStatus: string | null,
  note: string | null,
): Promise<void> {
  await events.save(
    events.create({
      delegationId,
      actorUserId,
      action,
      fromStatus,
      toStatus,
      note,
    }),
  );
}

/** `propose` 路径的事件留痕（pending 初始态），等价于原 recordEvent 调用。 */
export async function recordProposeEvent(
  events: Repository<EmployeeDelegationEvent>,
  delegationId: string,
  actorUserId: number,
): Promise<void> {
  await recordDelegationEventDirect(
    events,
    delegationId,
    actorUserId,
    "propose",
    null,
    "pending",
    null,
  );
}
