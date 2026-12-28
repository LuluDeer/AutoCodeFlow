import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { UserRole } from "../users/entities/user.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import type { NotificationSeverity } from "../notification-prefs/entities/notification-deferred-item.entity";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { MyTodoError } from "./my-todo.errors";
import {
  ACTION_URLS,
  CREDENTIAL_CRITICAL_DAYS,
  CREDENTIAL_HIGH_DAYS,
  CREDENTIAL_EXPIRY_WINDOW_DAYS,
  CREDENTIAL_REMINDER_CRON,
  CREDENTIAL_REMINDER_KIND,
  MY_TODO_KINDS,
  SEVERITY_WEIGHT,
  type MyTodoKind,
  type MyTodoSeverity,
} from "./my-todo.constants";

/** 单条待办视图（聚合出参，字段与前端页面一一对应）。 */
export interface MyTodoItem {
  kind: MyTodoKind;
  id: string;
  title: string;
  severity: MyTodoSeverity;
  dueAt: string | null;
  sourceId: string;
  actionUrl: string;
  meta: Record<string, unknown>;
}

/** 聚合列表出参。 */
export interface MyTodoListResult {
  items: MyTodoItem[];
  total: number;
  counts: Partial<Record<MyTodoKind, number>>;
  degradedSources: string[];
  partialErrors: Array<{ source: string; message: string }>;
}

/** 凭据临期扫描结果。 */
export interface CredentialReminderScanResult {
  scanned: number;
  reminded: number;
  skipped: number;
  dryRun: boolean;
}

/** 工作项未关闭状态（与 work_item 状态机终态对齐）。 */
const WORK_ITEM_OPEN_STATES = [
  "created",
  "assigned",
  "running",
  "blocked",
  "escalated",
];

/** 委派未关闭状态。 */
const DELEGATION_OPEN_STATUSES = ["pending", "accepted"];

/** 把字符串数组拼成 `($1, $2, ...)` 占位符清单，返回 SQL 片段与位置参数。 */
function buildInClause(
  values: string[],
  startIndex: number,
  cast?: string,
): {
  clause: string;
  params: string[];
} {
  const placeholders = values.map(
    (_, i) => `$${startIndex + i}${cast ? `::${cast}` : ""}`,
  );
  return { clause: `(${placeholders.join(", ")})`, params: values };
}

/**
 * 「我的待办」聚合服务（W4-2）。
 *
 * 权限口径：所有数据源只认 `@CurrentUser()` 注入的当前用户身份，查询条件一律
 * 带当前用户归属；绝不接受调用方传入的 userId 去查他人数据。单源异常隔离降级：
 * 某个可选数据源失败只记 `degradedSources` / `partialErrors`，不把整个聚合打成 500。
 */
@Injectable()
export class MyTodoService {
  private readonly logger = new Logger(MyTodoService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly notifications?: UserNotificationService | null,
    @Optional()
    private readonly leaderGate?: LeaderGateService | null,
  ) {}

  // ── 聚合查询 ──────────────────────────────────────────────────────────────

  /**
   * 聚合当前用户各类待办：分类过滤 → 跨源合并 → 严重度 / 临期排序 → 分页。
   *
   * `kinds` 已由控制器归一化为合法分类数组；空数组表示不过滤。
   */
  async listTodo(
    user: AuthUser,
    opts: { kinds: MyTodoKind[]; limit: number; offset: number },
  ): Promise<MyTodoListResult> {
    const sources: Array<{
      kind: MyTodoKind;
      load: () => Promise<MyTodoItem[]>;
    }> = [
      { kind: "approval", load: () => this.loadApproval(user) },
      { kind: "delegation", load: () => this.loadDelegations(user) },
      { kind: "work_item", load: () => this.loadWorkItems(user) },
      {
        kind: "credential_expiry",
        load: () => this.loadCredentialExpiry(user),
      },
      {
        kind: "subscription_dead_letter",
        load: () => this.loadSubscriptionDeadLetters(user),
      },
      { kind: "transfer", load: () => this.loadTransferConfirmations(user) },
    ];

    const degradedSources: string[] = [];
    const partialErrors: Array<{ source: string; message: string }> = [];
    const all: MyTodoItem[] = [];

    for (const source of sources) {
      if (opts.kinds.length > 0 && !opts.kinds.includes(source.kind)) continue;
      try {
        const rows = await source.load();
        all.push(...rows);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        degradedSources.push(source.kind);
        partialErrors.push({ source: source.kind, message });
        this.logger.warn(`my-todo source ${source.kind} degraded: ${message}`);
      }
    }

    const counts = all.reduce(
      (acc, item) => {
        acc[item.kind] = (acc[item.kind] ?? 0) + 1;
        return acc;
      },
      {} as Partial<Record<MyTodoKind, number>>,
    );

    all.sort((a, b) => this.compareBySeverity(a, b));

    const total = all.length;
    const items = all.slice(opts.offset, opts.offset + opts.limit);

    return { items, total, counts, degradedSources, partialErrors };
  }

  // ── 数据源 ──────────────────────────────────────────────────────────────

  /** 待我审批：审批中心底层口径（待处置审批单 + 待裁决授权申请）。 */
  private async loadApproval(user: AuthUser): Promise<MyTodoItem[]> {
    const isAdmin = user.role === UserRole.ADMIN;
    const sql = isAdmin
      ? `
        SELECT 'agent_approval' AS source, a.id, a."approvalKey" AS "approvalKey",
               a."toolName" AS title, left(coalesce(a.reason, ''), 200) AS summary,
               s."createdBy" AS "requesterId", a."createdAt", a."expiresAt"
        FROM agent_approvals a
        LEFT JOIN agent_sessions s ON s.id = a."sessionId"
        WHERE a.status = 'pending'
        UNION ALL
        SELECT 'employee_grant_request' AS source, r.id, r.id::varchar AS "approvalKey",
               coalesce(e.name, r.employee_id::varchar) AS title,
               left(coalesce(r.reason, ''), 200) AS summary, u.username AS "requesterId",
               r.requested_at AS "createdAt", CAST(NULL AS timestamptz) AS "expiresAt"
        FROM employee_grant_request r
        LEFT JOIN employee e ON e.id = r.employee_id
        LEFT JOIN users u ON u.id = r.user_id
        WHERE r.status = 'pending'
      `
      : `
        SELECT 'employee_grant_request' AS source, r.id, r.id::varchar AS "approvalKey",
               coalesce(e.name, r.employee_id::varchar) AS title,
               left(coalesce(r.reason, ''), 200) AS summary, u.username AS "requesterId",
               r.requested_at AS "createdAt", CAST(NULL AS timestamptz) AS "expiresAt"
        FROM employee_grant_request r
        LEFT JOIN employee e ON e.id = r.employee_id
        LEFT JOIN users u ON u.id = r.user_id
        WHERE r.status = 'pending' AND r.user_id = $1
      `;
    const rows = (await this.dataSource.query(
      sql,
      isAdmin ? [] : [user.id],
    )) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      kind: "approval",
      id: String(row.id),
      title: String(row.title ?? "未命名审批单"),
      severity: "high" as MyTodoSeverity,
      dueAt: row.expiresAt
        ? new Date(String(row.expiresAt)).toISOString()
        : null,
      sourceId: String(row.id),
      actionUrl: ACTION_URLS.approval,
      meta: {
        source: row.source,
        requesterId: row.requesterId ?? null,
        summary: row.summary ?? null,
      },
    }));
  }

  /** 待我处理委派：未关闭且接收方在我有效授权范围内（或我是发起人）。 */
  private async loadDelegations(user: AuthUser): Promise<MyTodoItem[]> {
    const granted = await this.grantedEmployeeIds(user);
    const statusClause = buildInClause(DELEGATION_OPEN_STATUSES, 1);
    const params: unknown[] = [];
    let scope = "";
    if (user.role !== UserRole.ADMIN) {
      if (granted.length === 0) return [];
      const grantedClause = buildInClause(
        granted,
        statusClause.params.length + 1,
        "uuid",
      );
      const fromUserIdIndex = statusClause.params.length + 1 + granted.length;
      params.push(...grantedClause.params, user.id);
      scope = ` AND (d.to_employee_id IN ${grantedClause.clause} OR d.from_user_id = $${fromUserIdIndex})`;
    }
    const rows = (await this.dataSource.query(
      `
        SELECT d.id, d.title, d.due_at AS "dueAt", d.status, d.created_at AS "createdAt",
               e.name AS "toEmployeeName"
        FROM employee_delegations d
        LEFT JOIN employee e ON e.id = d.to_employee_id
        WHERE d.status IN ${statusClause.clause}${scope}
        ORDER BY d.created_at DESC
      `,
      [...statusClause.params, ...params],
    )) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      kind: "delegation",
      id: String(row.id),
      title: String(row.title ?? "未命名委派"),
      severity:
        row.status === "pending"
          ? ("high" as MyTodoSeverity)
          : ("medium" as MyTodoSeverity),
      dueAt: row.dueAt ? new Date(String(row.dueAt)).toISOString() : null,
      sourceId: String(row.id),
      actionUrl: ACTION_URLS.delegation,
      meta: { status: row.status, toEmployeeName: row.toEmployeeName ?? null },
    }));
  }

  /** 分配给我的未关闭工作项。 */
  private async loadWorkItems(user: AuthUser): Promise<MyTodoItem[]> {
    const granted = await this.grantedEmployeeIds(user);
    const statusClause = buildInClause(WORK_ITEM_OPEN_STATES, 1);
    const params: unknown[] = [];
    let scope = "";
    if (user.role !== UserRole.ADMIN) {
      if (granted.length === 0) return [];
      const grantedClause = buildInClause(
        granted,
        statusClause.params.length + 1,
        "uuid",
      );
      params.push(...grantedClause.params);
      scope = ` AND wi.employee_id IN ${grantedClause.clause}`;
    }
    const rows = (await this.dataSource.query(
      `
        SELECT wi.id, bo.name AS title, wi.due_at AS "dueAt", wi.state,
               wi.created_at AS "createdAt", wi.employee_id AS "employeeId"
        FROM work_item wi
        LEFT JOIN business_object bo ON bo.id = wi.business_object_id
        WHERE wi.state IN ${statusClause.clause}${scope}
        ORDER BY wi.updated_at DESC
      `,
      [...statusClause.params, ...params],
    )) as Array<Record<string, unknown>>;

    return rows.map((row) => {
      const blocked = row.state === "blocked" || row.state === "escalated";
      return {
        kind: "work_item",
        id: String(row.id),
        title: String(row.title ?? "未命名工作项"),
        severity: (blocked ? "high" : "medium") as MyTodoSeverity,
        dueAt: row.dueAt ? new Date(String(row.dueAt)).toISOString() : null,
        sourceId: String(row.id),
        actionUrl: ACTION_URLS.work_item,
        meta: { state: row.state, employeeId: row.employeeId ?? null },
      };
    });
  }

  /** 本人即将过期（30 天内）且未撤销的凭据。 */
  private async loadCredentialExpiry(user: AuthUser): Promise<MyTodoItem[]> {
    const rows = (await this.dataSource.query(
      `
        SELECT c.id, c."providerKey", c.label, c."expiresAt"
        FROM user_credentials c
        WHERE c."userId" = $1 AND c."revokedAt" IS NULL
          AND c."expiresAt" IS NOT NULL
          AND c."expiresAt" >= now()
          AND c."expiresAt" <= now() + ($2 || ' days')::interval
        ORDER BY c."expiresAt" ASC
      `,
      [user.id, String(CREDENTIAL_EXPIRY_WINDOW_DAYS)],
    )) as Array<Record<string, unknown>>;

    const now = Date.now();
    return rows.map((row) => {
      const expiresAt = new Date(String(row.expiresAt));
      const daysLeft = Math.max(
        0,
        Math.ceil((expiresAt.getTime() - now) / 86_400_000),
      );
      return {
        kind: "credential_expiry",
        id: String(row.id),
        title: `${String(row.label ?? row.providerKey ?? "凭据")}（${String(row.providerKey ?? "")}）`,
        severity: this.severityByDaysLeft(daysLeft),
        dueAt: expiresAt.toISOString(),
        sourceId: String(row.id),
        actionUrl: ACTION_URLS.credential_expiry,
        meta: { providerKey: row.providerKey ?? null, daysLeft },
      };
    });
  }

  /** 本人订阅的事件投递死信。 */
  private async loadSubscriptionDeadLetters(
    user: AuthUser,
  ): Promise<MyTodoItem[]> {
    const rows = (await this.dataSource.query(
      `
        SELECT dl.id, dl."eventType", dl."createdAt", dl."subscriptionId", sub.url
        FROM event_subscription_dead_letters dl
        JOIN event_subscriptions sub ON sub.id = dl."subscriptionId"
        WHERE sub."userId" = $1
        ORDER BY dl."createdAt" DESC
      `,
      [user.id],
    )) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      kind: "subscription_dead_letter",
      id: String(row.id),
      title: `事件死信：${String(row.eventType ?? "未知事件")}`,
      severity: "high" as MyTodoSeverity,
      dueAt: row.createdAt
        ? new Date(String(row.createdAt)).toISOString()
        : null,
      sourceId: String(row.id),
      actionUrl: ACTION_URLS.subscription_dead_letter,
      meta: {
        subscriptionId: row.subscriptionId ?? null,
        url: row.url ?? null,
      },
    }));
  }

  /**
   * 转岗移交确认（加分项，零并行模块耦合）：先探测表是否存在，不存在直接返回空；
   * 不 import 任何 W4-4 实体 / 模块。
   */
  private async loadTransferConfirmations(
    user: AuthUser,
  ): Promise<MyTodoItem[]> {
    const probe = (await this.dataSource.query(
      `SELECT to_regclass('public.asset_transfer_reports') AS "regClass"`,
    )) as Array<{ regClass: string | null }>;
    if (!probe[0]?.regClass) return [];

    const rows = (await this.dataSource.query(
      `
        SELECT id, title, "createdAt"
        FROM asset_transfer_reports
        WHERE to_user_id = $1 AND status = 'pending_confirmation'
        ORDER BY "createdAt" DESC
      `,
      [user.id],
    )) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      kind: "transfer",
      id: String(row.id),
      title: String(row.title ?? "待确认移交"),
      severity: "medium" as MyTodoSeverity,
      dueAt: row.createdAt
        ? new Date(String(row.createdAt)).toISOString()
        : null,
      sourceId: String(row.id),
      actionUrl: ACTION_URLS.transfer,
      meta: {},
    }));
  }

  // ── 凭据临期每日提醒扫描 ──────────────────────────────────────────────────

  /**
   * 扫描 30 天内临期凭据，按账本去重后写站内通知。
   *
   * 去重：账本唯一约束 `(credentialId, expiresAt, remindedOn)`，INSERT ... ON
   * CONFLICT DO NOTHING 原子认领；并发 / 重复扫描撞键即跳过，通知只发一次。
   * `dryRun` 只计算命中清单，不插账本、不发通知。
   */
  async runCredentialReminderScan(
    now: Date = new Date(),
    opts: { dryRun?: boolean } = {},
  ): Promise<CredentialReminderScanResult> {
    const dryRun = opts.dryRun === true;
    const rows = (await this.dataSource.query(
      `
        SELECT c.id, c."userId", c."providerKey", c.label, c."expiresAt"
        FROM user_credentials c
        WHERE c."revokedAt" IS NULL
          AND c."expiresAt" IS NOT NULL
          AND c."expiresAt" >= now()
          AND c."expiresAt" <= now() + ($1 || ' days')::interval
        ORDER BY c."expiresAt" ASC
      `,
      [String(CREDENTIAL_EXPIRY_WINDOW_DAYS)],
    )) as Array<Record<string, unknown>>;

    const result: CredentialReminderScanResult = {
      scanned: rows.length,
      reminded: 0,
      skipped: 0,
      dryRun,
    };
    if (dryRun) return result;

    const remindedOn = now.toISOString().slice(0, 10);

    for (const row of rows) {
      const userId = Number(row.userId);
      const credentialId = String(row.id);
      const expiresAt = new Date(String(row.expiresAt));
      const daysLeft = Math.max(
        0,
        Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000),
      );
      const severity = this.severityByDaysLeft(daysLeft);

      const inserted = await this.dataSource.query(
        `
          INSERT INTO my_todo_reminders ("userId", "credentialId", "expiresAt", "remindedOn")
          VALUES ($1, $2, $3, $4)
          ON CONFLICT ("credentialId", "expiresAt", "remindedOn") DO NOTHING
          RETURNING id
        `,
        [userId, credentialId, expiresAt.toISOString(), remindedOn],
      );
      if (inserted.length === 0) {
        result.skipped += 1;
        continue;
      }

      await this.pushCredentialReminder(userId, {
        credentialId,
        providerKey: String(row.providerKey ?? ""),
        label: String(row.label ?? ""),
        expiresAt: expiresAt.toISOString(),
        daysLeft,
        severity,
      });
      result.reminded += 1;
    }

    return result;
  }

  /** 每日临期凭据提醒扫描（Leader 门禁 + 异常闸；多副本只跑一轮）。 */
  @Cron(CREDENTIAL_REMINDER_CRON)
  async runDailyCredentialReminders(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("myTodo.credentialReminderScan", this.logger, () =>
      this.runCredentialReminderScan(),
    );
  }

  /** 临期通知 best-effort 落库；通知服务缺席 / 写入失败只 warn，不回滚账本认领。 */
  private async pushCredentialReminder(
    userId: number,
    input: {
      credentialId: string;
      providerKey: string;
      label: string;
      expiresAt: string;
      daysLeft: number;
      severity: MyTodoSeverity;
    },
  ): Promise<void> {
    if (!this.notifications) return;
    const notificationSeverity: NotificationSeverity =
      input.severity === "critical"
        ? "critical"
        : input.severity === "high"
          ? "warning"
          : "info";
    const summary = `凭据「${input.label || input.providerKey}」将在 ${input.daysLeft} 天后到期`;
    try {
      await this.notifications.create({
        userId,
        kind: CREDENTIAL_REMINDER_KIND,
        severity: notificationSeverity,
        summary,
        payload: {
          credentialId: input.credentialId,
          providerKey: input.providerKey,
          label: input.label,
          expiresAt: input.expiresAt,
          daysLeft: input.daysLeft,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `credential reminder notify failed (fail-open): credentialId=${input.credentialId} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── 内部谓词 ──────────────────────────────────────────────────────────────

  /** 当前用户持有的有效授权员工 id（非 ADMIN）；ADMIN 返回空数组表示不约束。 */
  private async grantedEmployeeIds(user: AuthUser): Promise<string[]> {
    if (user.role === UserRole.ADMIN) return [];
    const rows = (await this.dataSource.query(
      `
        SELECT employee_id AS "employeeId"
        FROM employee_grant
        WHERE user_id = $1 AND principal_kind = 'user' AND status = 'active'
          AND (expiry_at IS NULL OR expiry_at > now())
      `,
      [user.id],
    )) as Array<{ employeeId: string }>;
    return rows.map((r) => r.employeeId);
  }

  /** 按剩余天数分档严重度。 */
  private severityByDaysLeft(daysLeft: number): MyTodoSeverity {
    if (daysLeft <= CREDENTIAL_CRITICAL_DAYS) return "critical";
    if (daysLeft <= CREDENTIAL_HIGH_DAYS) return "high";
    return "medium";
  }

  /** 排序：严重度权重升序，临期时刻早的在前，无截止时刻排后，最后按 id 倒序。 */
  private compareBySeverity(a: MyTodoItem, b: MyTodoItem): number {
    const weightDiff =
      SEVERITY_WEIGHT[a.severity] - SEVERITY_WEIGHT[b.severity];
    if (weightDiff !== 0) return weightDiff;
    const aDue = a.dueAt
      ? new Date(a.dueAt).getTime()
      : Number.POSITIVE_INFINITY;
    const bDue = b.dueAt
      ? new Date(b.dueAt).getTime()
      : Number.POSITIVE_INFINITY;
    if (aDue !== bDue) return aDue - bDue;
    return a.id < b.id ? 1 : -1;
  }

  /** 校验并归一化分类过滤参数（控制器调用）。 */
  static parseKinds(raw: string | string[] | undefined): MyTodoKind[] {
    if (raw === undefined || raw === null || raw === "") return [];
    const parts = Array.isArray(raw) ? raw.join(",") : raw;
    const kinds = parts
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    for (const kind of kinds) {
      if (!MY_TODO_KINDS.includes(kind as MyTodoKind)) {
        throw new MyTodoError("MY_TODO_INVALID_KIND", { kind });
      }
    }
    return kinds as MyTodoKind[];
  }
}
