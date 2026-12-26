import type { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import type { NotificationSeverity } from "../notification-prefs/entities/notification-deferred-item.entity";
import type { CreateUserNotificationInput } from "../user-notification/user-notification.service";
import type { ApprovalDelegationSource } from "../approval-delegation/entities/approval-delegation.entity";
import type { EffectiveDelegationRecord } from "../approval-delegation/approval-delegation.service";

/** 单次收件人解析上限，防异常数据放大通知扇出。 */
const RECIPIENT_QUERY_LIMIT = 200;

/** `UserNotificationService` 的最小写入端口（避免跨模块强耦合）。 */
export interface UserNotificationWriter {
  create(input: CreateUserNotificationInput): Promise<unknown>;
}

/** `ApprovalDelegationService` 的最小读面端口（用于解析生效受托人）。 */
export interface ActiveDelegationReader {
  findActiveForSource(
    source: ApprovalDelegationSource,
    at?: Date,
  ): Promise<EffectiveDelegationRecord[]>;
}

function toPositiveInt(value: unknown): number | null {
  const num = typeof value === "number" ? value : Number(String(value ?? ""));
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

/** 查询所有启用中的 ADMIN 用户 id（fail-open，失败返回空数组并 warn）。 */
export async function resolveActiveAdminUserIds(
  dataSource: DataSource | null | undefined,
  logger?: Logger,
): Promise<number[]> {
  if (!dataSource) return [];
  try {
    const rows = await dataSource.query(
      `SELECT id FROM users WHERE role = 'admin' AND "isActive" = true ORDER BY id ASC LIMIT $1`,
      [RECIPIENT_QUERY_LIMIT],
    );
    if (!Array.isArray(rows)) return [];
    const ids = new Set<number>();
    for (const row of rows as Array<{ id?: unknown }>) {
      const parsed = toPositiveInt(row?.id);
      if (parsed !== null) ids.add(parsed);
    }
    return [...ids];
  } catch (err: unknown) {
    logger?.warn(
      `resolve active admin recipients failed (fail-open): ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return [];
  }
}

/**
 * 根据 `agent_sessions.createdBy`（或 `sessionId` 回查）解析会话创建者的启用用户 id。
 * 支持 `user:<id>` / `<id>` / `user:<username>` / `<username>` 四种历史/当前格式。
 */
export async function resolveSessionCreatorUserId(
  dataSource: DataSource | null | undefined,
  sessionId: string | null | undefined,
  knownCreatedBy?: string | null,
  logger?: Logger,
): Promise<number | null> {
  if (!dataSource) return null;
  try {
    let createdBy = knownCreatedBy ?? null;
    if (!createdBy && sessionId) {
      const sRows = await dataSource.query(
        `SELECT "createdBy" FROM "agent_sessions" WHERE id = $1 LIMIT 1`,
        [sessionId],
      );
      const raw = Array.isArray(sRows)
        ? (sRows[0] as { createdBy?: unknown } | undefined)?.createdBy
        : undefined;
      createdBy = typeof raw === "string" ? raw : null;
    }
    if (!createdBy) return null;
    const rawIdent = createdBy.startsWith("user:")
      ? createdBy.slice("user:".length).trim()
      : createdBy.trim();
    if (!rawIdent) return null;

    if (/^[1-9]\d*$/.test(rawIdent)) {
      const numericId = Number(rawIdent);
      const uRows = await dataSource.query(
        `SELECT id FROM users WHERE id = $1 AND "isActive" = true LIMIT 1`,
        [numericId],
      );
      const found = Array.isArray(uRows)
        ? (uRows[0] as { id?: unknown } | undefined)?.id
        : undefined;
      return toPositiveInt(found);
    }

    const uRows = await dataSource.query(
      `SELECT id FROM users WHERE username = $1 AND "isActive" = true LIMIT 1`,
      [rawIdent],
    );
    const found = Array.isArray(uRows)
      ? (uRows[0] as { id?: unknown } | undefined)?.id
      : undefined;
    return toPositiveInt(found);
  } catch (err: unknown) {
    logger?.warn(
      `resolve session creator recipient failed (fail-open): ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return null;
  }
}

/**
 * 解析当前覆盖指定来源的生效受托人用户 id 列表。
 *
 * 优先走 `ApprovalDelegationService.findActiveForSource`；服务未注入时回退
 * `DataSource` 参数化 SQL（仅取启用中受托人）。若传入 `delegatorUserIds`，则只
 * 展开这些责任审批人委派出去的受托人。
 */
export async function resolveActiveDelegateeUserIds(opts: {
  source: ApprovalDelegationSource;
  dataSource?: DataSource | null;
  delegationService?: ActiveDelegationReader | null;
  delegatorUserIds?: readonly number[];
  at?: Date;
  logger?: Logger;
}): Promise<number[]> {
  const {
    source,
    dataSource,
    delegationService,
    delegatorUserIds,
    at = new Date(),
    logger,
  } = opts;
  const delegatorSet =
    delegatorUserIds && delegatorUserIds.length > 0
      ? new Set(delegatorUserIds.map((id) => String(id)))
      : null;

  try {
    if (delegationService) {
      const rows = await delegationService.findActiveForSource(source, at);
      const ids = new Set<number>();
      for (const row of rows) {
        if (delegatorSet && !delegatorSet.has(String(row.delegatorUserId))) {
          continue;
        }
        const parsed = toPositiveInt(row.delegateUserId);
        if (parsed !== null) ids.add(parsed);
      }
      return [...ids];
    }

    if (!dataSource) return [];
    const rows = await dataSource.query(
      `SELECT d."delegateUserId" AS "delegateUserId",
              d."delegatorUserId" AS "delegatorUserId"
       FROM "approval_delegations" d
       INNER JOIN "users" u ON u.id::varchar = d."delegateUserId" AND u."isActive" = true
       WHERE d."enabled" = true
         AND d."startsAt" <= $1
         AND d."endsAt" > $1
         AND (d."sourceScope" = 'all' OR d."sourceScope" = $2)
       LIMIT $3`,
      [at, source, RECIPIENT_QUERY_LIMIT],
    );
    if (!Array.isArray(rows)) return [];
    const ids = new Set<number>();
    for (const row of rows as Array<{
      delegateUserId?: unknown;
      delegatorUserId?: unknown;
    }>) {
      if (
        delegatorSet &&
        !delegatorSet.has(String(row?.delegatorUserId ?? ""))
      ) {
        continue;
      }
      const parsed = toPositiveInt(row?.delegateUserId);
      if (parsed !== null) ids.add(parsed);
    }
    return [...ids];
  } catch (err: unknown) {
    logger?.warn(
      `resolve active delegatees failed for ${source} (fail-open): ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return [];
  }
}

/**
 * 按去重后的用户 id 逐条写入站内通知（fail-open：单人失败只 warn，不阻断其余收件人与主链）。
 * 返回成功投递人数。
 */
export async function deliverUserNotificationsFailOpen(opts: {
  notifications?: UserNotificationWriter | null;
  userIds: readonly number[];
  kind: string;
  severity?: NotificationSeverity;
  summary?: string | null;
  payload: Record<string, unknown>;
  logger?: Logger;
}): Promise<number> {
  const { notifications, userIds, kind, severity, summary, payload, logger } =
    opts;
  if (!notifications) return 0;
  const uniqueIds = [
    ...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0)),
  ];
  let delivered = 0;
  for (const userId of uniqueIds) {
    try {
      await notifications.create({
        userId,
        kind,
        severity,
        summary,
        payload,
      });
      delivered += 1;
    } catch (err: unknown) {
      logger?.warn(
        `user notification delivery failed (fail-open) kind=${kind} userId=${userId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  return delivered;
}

/**
 * W41 A-3：`agent_approvals` 新建（或过期复活）pending 审批单时向会话创建人 + 启用 ADMIN
 * （及对应生效受托人）写入站内通知 `agent.approval.pending`。始终 fail-open。
 */
export async function notifyPendingAgentApproval(opts: {
  notifications?: UserNotificationWriter | null;
  dataSource?: DataSource | null;
  delegationService?: ActiveDelegationReader | null;
  approval: {
    approvalKey: string;
    sessionId: string;
    toolName: string;
    reason?: string | null;
  };
  logger?: Logger;
}): Promise<number> {
  const { notifications, dataSource, delegationService, approval, logger } =
    opts;
  if (!notifications) return 0;
  try {
    const [adminIds, creatorId] = await Promise.all([
      resolveActiveAdminUserIds(dataSource, logger),
      resolveSessionCreatorUserId(dataSource, approval.sessionId, null, logger),
    ]);
    const responsible = [
      ...new Set([...adminIds, ...(creatorId !== null ? [creatorId] : [])]),
    ];
    const delegateeIds =
      responsible.length > 0
        ? await resolveActiveDelegateeUserIds({
            source: "agent_approval",
            dataSource,
            delegationService,
            delegatorUserIds: responsible,
            logger,
          })
        : [];
    return await deliverUserNotificationsFailOpen({
      notifications,
      userIds: [...responsible, ...delegateeIds],
      kind: "agent.approval.pending",
      severity: "warning",
      summary: `Agent 工具审批待处理：${approval.toolName}`,
      payload: {
        approvalKey: approval.approvalKey,
        sessionId: approval.sessionId,
        toolName: approval.toolName,
        reason: approval.reason ? approval.reason.slice(0, 200) : null,
        path: "/approval-center",
      },
      logger,
    });
  } catch (err: unknown) {
    logger?.warn(
      `notifyPendingAgentApproval failed (fail-open) key=${approval.approvalKey}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return 0;
  }
}

/**
 * W41 A-3：`employee_grant_request` 创建 pending 申请时向启用 ADMIN + 生效受托人写入
 * 站内通知 `employee.grant.request.pending`。始终 fail-open。
 */
export async function notifyPendingGrantRequest(opts: {
  notifications?: UserNotificationWriter | null;
  dataSource?: DataSource | null;
  delegationService?: ActiveDelegationReader | null;
  requestId: string;
  employeeId: string;
  employeeName: string;
  requesterUserId: number;
  requesterUsername: string;
  reason?: string | null;
  logger?: Logger;
}): Promise<number> {
  const {
    notifications,
    dataSource,
    delegationService,
    requestId,
    employeeId,
    employeeName,
    requesterUserId,
    requesterUsername,
    reason,
    logger,
  } = opts;
  if (!notifications) return 0;
  try {
    const adminIds = await resolveActiveAdminUserIds(dataSource, logger);
    const delegateeIds =
      adminIds.length > 0
        ? await resolveActiveDelegateeUserIds({
            source: "employee_grant_request",
            dataSource,
            delegationService,
            delegatorUserIds: adminIds,
            logger,
          })
        : [];
    return await deliverUserNotificationsFailOpen({
      notifications,
      userIds: [...adminIds, ...delegateeIds],
      kind: "employee.grant.request.pending",
      severity: "info",
      summary: `员工授权申请待审批：${employeeName}`,
      payload: {
        requestId,
        employeeId,
        employeeName,
        requesterUserId,
        requesterUsername,
        reason: reason ? reason.slice(0, 200) : null,
        path: "/approval-center",
      },
      logger,
    });
  } catch (err: unknown) {
    logger?.warn(
      `notifyPendingGrantRequest failed (fail-open) requestId=${requestId}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return 0;
  }
}
