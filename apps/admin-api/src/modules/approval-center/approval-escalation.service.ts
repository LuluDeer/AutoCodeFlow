import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { guardedCron } from "../../common/utils/cron-guard.util";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AlertLevel } from "../notification/notification.service";
import { SchedulerService } from "../scheduler/scheduler.service";
import { NotificationService } from "../notification/notification.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { ApprovalDelegationService } from "../approval-delegation/approval-delegation.service";
import type { ApprovalDelegationSource } from "../approval-delegation/entities/approval-delegation.entity";
import {
  APPROVAL_CENTER_SOURCES,
  type ApprovalCenterSource,
} from "./approval-center.constants";
import {
  deliverUserNotificationsFailOpen,
  resolveActiveAdminUserIds,
  resolveActiveDelegateeUserIds,
  resolveSessionCreatorUserId,
} from "./approval-recipient.util";
import { ApprovalEscalationEvent } from "./entities/approval-escalation-event.entity";
import { ApprovalSlaRule } from "./entities/approval-sla-rule.entity";

/** 单轮单来源最多拾取多少条（防积压一轮打爆通知面）。 */
const ESCALATION_SCAN_LIMIT = 100;

/** 部署审批单个执行器最多解析多少名绑定责任人。 */
const DEPLOYMENT_RECIPIENT_QUERY_LIMIT = 200;

/**
 * 渠道广播降噪阈值：`bucketIndex >= 1`（第二次及以后的重复催办）才叠加渠道广播；
 * 首次催办仅投递站内待办通知（收件箱优先）。收件箱无任何可投递责任人时仍保留
 * 渠道广播兜底，避免催办丢失。
 */
const ESCALATION_BROADCAST_MIN_BUCKET = 1;

/** 来源 → 通知内可读标签。 */
const SOURCE_LABELS: Record<
  ApprovalDelegationSource | ApprovalCenterSource,
  string
> = {
  all: "全部审批",
  agent_approval: "Agent 工具审批",
  employee_grant_request: "员工授权申请",
  employee_decision: "员工裁决请示",
  app_deployment: "应用部署审批",
};

/** scanPending 统一返回行（额外字段仅用于责任人解析）。 */
interface EscalationCandidateRow {
  targetId: string;
  title: string;
  summary: string;
  createdAt: Date;
  /** 仅 `agent_approval`：`agent_sessions.createdBy`（解析会话创建人收件人）。 */
  sessionCreatedBy?: string | null;
  /** 仅 `app_deployment`：`app_deployments.executorId`（解析设备绑定用户收件人）。 */
  executorId?: string | null;
}

/**
 * SLA 催办升级扫描器（R40-W2）。
 *
 * ## 边界（任务书 §4）
 *
 * 本服务**只做催办通知**：不批准 / 拒绝 / 过期任何待办，不改业务状态。待办终态
 * 收口仍归各来源原有 service（agent_approvals TTL 扫描、员工申请状态机）。
 *
 * ## 去重账本防轰炸
 *
 * 每条待办 × 规则 × 轮次（bucketIndex）在 `approval_escalation_events` 有唯一索引；
 * 先 `orIgnore()` 落账本，**只有真正插入新行成功才发通知**。多副本并发 / 重复扫描下
 * 同一轮催办天然只发一次。通知发送失败只记 warn：本轮账本已落，下一轮按周期配置再试。
 */
@Injectable()
export class ApprovalEscalationService {
  private readonly logger = new Logger(ApprovalEscalationService.name);

  constructor(
    @InjectRepository(ApprovalSlaRule)
    private readonly ruleRepo: Repository<ApprovalSlaRule>,
    @InjectRepository(ApprovalEscalationEvent)
    private readonly eventRepo: Repository<ApprovalEscalationEvent>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  /** 每分钟一轮：leader 门禁 + 异常闸，轮次内不抛未处理 rejection。 */
  @Cron("*/1 * * * * *")
  async escalationTick(): Promise<void> {
    if (!this.isLeader()) {
      this.logger.debug(
        "approval escalation skipped: not the scheduler leader",
      );
      return;
    }
    await guardedCron("approval-center.escalation", this.logger, () =>
      this.runEscalation(new Date()),
    );
  }

  /** 扫描主体（抽离便于单测；永不向上抛业务异常）。 */
  async runEscalation(now: Date = new Date()): Promise<void> {
    const rules = await this.ruleRepo.find({ where: { enabled: true } });
    for (const rule of rules) {
      const sources: ApprovalCenterSource[] =
        rule.source === "all"
          ? [...APPROVAL_CENTER_SOURCES]
          : ([rule.source] as ApprovalCenterSource[]);
      for (const source of sources) {
        await this.escalateSource(rule, source, now);
      }
    }
  }

  /** 单条规则 × 单个来源：扫超期 pending 单 → 落账本 → 新行才通知。 */
  private async escalateSource(
    rule: ApprovalSlaRule,
    source: ApprovalCenterSource,
    now: Date,
  ): Promise<void> {
    const cutoff = new Date(now.getTime() - rule.minAgeMinutes * 60_000);
    const rows = await this.scanPending(source, cutoff);

    for (const row of rows) {
      const createdAt =
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt);
      const ageMs = now.getTime() - createdAt.getTime();
      const bucketIndex =
        rule.remindAgainMinutes <= 0
          ? 0
          : Math.max(0, Math.floor(ageMs / (rule.remindAgainMinutes * 60_000)));

      const inserted = await this.recordLedger({
        ruleId: rule.id,
        source,
        targetId: row.targetId,
        bucketIndex,
      });
      if (!inserted) continue;

      await this.notify(rule, source, {
        targetId: row.targetId,
        title: row.title,
        summary: row.summary,
        waitedMinutes: Math.max(0, Math.floor(ageMs / 60_000)),
        bucketIndex,
        sessionCreatedBy: row.sessionCreatedBy ?? null,
        executorId: row.executorId ?? null,
      });
    }
  }

  /**
   * 按来源取超期 pending 单（参数化 SQL；查询失败降级为空桶，不阻断其他来源）。
   *
   * W41 A-4：显式 switch 穷举每个来源；未知来源**抛错**（`APPROVAL_CENTER_INVALID_SOURCE`），
   * 绝不静默落入 else 去查 `employee_grant_request` 表。
   */
  private async scanPending(
    source: ApprovalCenterSource,
    cutoff: Date,
  ): Promise<EscalationCandidateRow[]> {
    switch (source) {
      case "agent_approval":
        return this.scanWithDegrade(source, async () => {
          const rows = await this.dataSource.query(
            `SELECT a."approvalKey" AS "targetId",
                    a."toolName" AS title,
                    left(coalesce(a."reason", ''), 200) AS summary,
                    a."createdAt" AS "createdAt",
                    s."createdBy" AS "sessionCreatedBy"
             FROM agent_approvals a
             LEFT JOIN agent_sessions s ON s.id = a."sessionId"
             WHERE a.status = 'pending' AND a."createdAt" <= $1
             LIMIT $2`,
            [cutoff, ESCALATION_SCAN_LIMIT],
          );
          return rows as EscalationCandidateRow[];
        });
      case "employee_grant_request":
        return this.scanWithDegrade(source, async () => {
          const rows = await this.dataSource.query(
            `SELECT r.id AS "targetId",
                    coalesce(e.name, r.employee_id::varchar) AS title,
                    left(coalesce(r.reason, ''), 200) AS summary,
                    r.requested_at AS "createdAt"
             FROM employee_grant_request r
             LEFT JOIN employee e ON e.id = r.employee_id
             WHERE r.status = 'pending' AND r.requested_at <= $1
             LIMIT $2`,
            [cutoff, ESCALATION_SCAN_LIMIT],
          );
          return rows as EscalationCandidateRow[];
        });
      case "employee_decision":
        return this.scanWithDegrade(source, async () => {
          const rows = await this.dataSource.query(
            `SELECT d.id::varchar AS "targetId",
                    left(coalesce(d.question, ''), 200) AS title,
                    left(coalesce(d.rationale, ''), 200) AS summary,
                    d.created_at AS "createdAt"
             FROM employee_decision d
             WHERE d.status = 'proposed' AND d.needs_human = true AND d.created_at <= $1
             LIMIT $2`,
            [cutoff, ESCALATION_SCAN_LIMIT],
          );
          return rows as EscalationCandidateRow[];
        });
      case "app_deployment":
        return this.scanWithDegrade(source, async () => {
          const rows = await this.dataSource.query(
            `SELECT ad.id::varchar AS "targetId",
                    concat_ws(' · ', coalesce(app.name, ad."applicationId"::varchar),
                      nullif(ad."executorAddress", '')) AS title,
                    left(coalesce(ad."approvalMeta"->>'reason', ''), 200) AS summary,
                    ad."createdAt" AS "createdAt",
                    ad."executorId" AS "executorId"
             FROM app_deployments ad
             LEFT JOIN applications app ON app.id = ad."applicationId"
             WHERE ad."approvalStatus" = 'pending_approval' AND ad."createdAt" <= $1
             ORDER BY ad."createdAt" ASC
             LIMIT $2`,
            [cutoff, ESCALATION_SCAN_LIMIT],
          );
          return rows as EscalationCandidateRow[];
        });
      default: {
        const unsupported: never = source;
        throw new AppError(ErrorCode.APPROVAL_CENTER_INVALID_SOURCE, {
          source: String(unsupported),
        });
      }
    }
  }

  /** 单来源查询的降级壳：数据库异常只 warn 并返回空桶，不阻断其他来源。 */
  private async scanWithDegrade(
    source: ApprovalCenterSource,
    run: () => Promise<EscalationCandidateRow[]>,
  ): Promise<EscalationCandidateRow[]> {
    try {
      return await run();
    } catch (err: unknown) {
      this.logger.warn(
        `approval escalation scan degraded for ${source}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return [];
    }
  }

  /** 落去重账本；返回是否真正插入了新行（唯一冲突时 affected=0）。 */
  private async recordLedger(entry: {
    ruleId: string;
    source: ApprovalCenterSource;
    targetId: string;
    bucketIndex: number;
  }): Promise<boolean> {
    try {
      const res = await this.eventRepo
        .createQueryBuilder()
        .insert()
        .into(ApprovalEscalationEvent)
        .values(entry)
        .returning(["id"])
        .orIgnore()
        .execute();
      // PG：真插入时 raw 有一行，ON CONFLICT DO NOTHING 时 raw 为空（与 funnel-events 同口径）。
      return Array.isArray(res.raw)
        ? res.raw.length > 0
        : (res.identifiers?.length ?? 0) > 0;
    } catch (err: unknown) {
      this.logger.warn(
        `approval escalation ledger insert failed (dedup fallback): ` +
          (err instanceof Error ? err.message : String(err)),
      );
      // 落账本失败：本轮不发通知，避免异常把账本写穿；下一轮重试。
      return false;
    }
  }

  /**
   * 发送催办升级通知（best-effort；失败只 warn）。
   *
   * W41 A-3 收件箱优先：
   *  1. 先给解析出的责任审批人（启用 ADMIN + 会话创建人 + 生效委托受托人）写
   *     `user_notification`（kind=`approval.escalation`）；
   *  2. 渠道广播降噪：仅 `bucketIndex >= 1`（更高轮次重复催办）或收件箱无任何
   *     可投递责任人（保留既有兜底）时才走 `NotificationService.notify` 广播。
   */
  private async notify(
    rule: ApprovalSlaRule,
    source: ApprovalCenterSource,
    payload: {
      targetId: string;
      title: string;
      summary: string;
      waitedMinutes: number;
      bucketIndex: number;
      sessionCreatedBy?: string | null;
      executorId?: string | null;
    },
  ): Promise<void> {
    const sourceLabel = SOURCE_LABELS[source];
    const title = `审批超时催办 · ${rule.name}`;
    const lines = [
      `【${sourceLabel}】${payload.title}`,
      ...(payload.summary ? [payload.summary] : []),
      `已等待 ${payload.waitedMinutes} 分钟仍未处置，前往 /approval-center 处理`,
    ];
    const body = lines.join("\n");

    const inboxDelivered = await this.deliverInboxNotifications(
      rule,
      source,
      payload,
      title,
      body,
    );

    const shouldBroadcast =
      payload.bucketIndex >= ESCALATION_BROADCAST_MIN_BUCKET ||
      inboxDelivered === 0;
    if (!shouldBroadcast) return;

    const notification = this.moduleRef?.get(NotificationService, {
      strict: false,
    });
    if (!notification) {
      this.logger.debug(
        "NotificationService unavailable; escalation notice skipped",
      );
      return;
    }
    try {
      await notification.notify(title, body, AlertLevel.WARNING, rule.id);
    } catch (err: unknown) {
      this.logger.warn(
        `approval escalation notice failed (rule=${rule.id}, ${source}/${payload.title}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * 收件箱优先投递：解析责任审批人（ADMIN + Agent 会话创建人）并展开覆盖本来源的
   * 生效委托受托人，逐人写 user_notification。返回成功投递人数（0 表示无人可投）。
   */
  private async deliverInboxNotifications(
    rule: ApprovalSlaRule,
    source: ApprovalCenterSource,
    payload: {
      targetId: string;
      title: string;
      summary: string;
      waitedMinutes: number;
      bucketIndex: number;
      sessionCreatedBy?: string | null;
      executorId?: string | null;
    },
    title: string,
    body: string,
  ): Promise<number> {
    const notifications = this.resolveUserNotificationService();
    if (!notifications) return 0;

    const adminIds = await resolveActiveAdminUserIds(
      this.dataSource,
      this.logger,
    );
    const creatorId =
      source === "agent_approval"
        ? await resolveSessionCreatorUserId(
            this.dataSource,
            null,
            payload.sessionCreatedBy ?? null,
            this.logger,
          )
        : null;
    // 部署审批责任人 = 活跃 ADMIN ∪ 部署目标执行器的绑定用户（设备归属）。
    const deploymentOwnerIds =
      source === "app_deployment"
        ? await this.resolveDeploymentOwnerUserIds(payload.executorId)
        : [];
    const responsible = [
      ...new Set([
        ...adminIds,
        ...(creatorId !== null ? [creatorId] : []),
        ...deploymentOwnerIds,
      ]),
    ];
    let delegateeIds: number[] = [];
    if (source === "app_deployment") {
      // 委托代办不覆盖部署审批（设备归属 + 第二人规则），仅催办提醒覆盖。
      delegateeIds = [];
    } else if (responsible.length > 0) {
      delegateeIds = await resolveActiveDelegateeUserIds({
        source,
        dataSource: this.dataSource,
        delegationService: this.resolveApprovalDelegationService(),
        delegatorUserIds: responsible,
        logger: this.logger,
      });
    }
    const recipients = [...new Set([...responsible, ...delegateeIds])];
    if (recipients.length === 0) return 0;

    return await deliverUserNotificationsFailOpen({
      notifications,
      userIds: recipients,
      kind: "approval.escalation",
      severity: "warning",
      summary: title,
      payload: {
        ruleId: rule.id,
        ruleName: rule.name,
        source,
        targetId: payload.targetId,
        title: payload.title,
        summary: payload.summary.slice(0, 200),
        waitedMinutes: payload.waitedMinutes,
        bucketIndex: payload.bucketIndex,
        path: "/approval-center",
        message: body,
      },
      logger: this.logger,
    });
  }

  /**
   * 部署审批责任人：`app_deployments.executorId` 对应执行器的绑定用户。
   *
   * `app_deployments."executorId"` 为 varchar、`executor_user_bindings."executorId"` 为 uuid，
   * 比较显式 `::varchar`（与 approval-center-list.util 的可见性 SQL 同口径）。fail-open。
   */
  private async resolveDeploymentOwnerUserIds(
    executorId: string | null | undefined,
  ): Promise<number[]> {
    if (!executorId) return [];
    try {
      const rows = await this.dataSource.query(
        `SELECT b."userId" AS "userId"
           FROM "executor_user_bindings" b
           INNER JOIN "users" u ON u.id = b."userId" AND u."isActive" = true
          WHERE b."executorId"::varchar = $1::varchar
          ORDER BY b."userId" ASC
          LIMIT $2`,
        [executorId, DEPLOYMENT_RECIPIENT_QUERY_LIMIT],
      );
      if (!Array.isArray(rows)) return [];
      const ids = new Set<number>();
      for (const row of rows as Array<{ userId?: unknown }>) {
        const parsed =
          typeof row?.userId === "number"
            ? row.userId
            : Number(String(row?.userId ?? ""));
        if (Number.isInteger(parsed) && parsed > 0) ids.add(parsed);
      }
      return [...ids];
    } catch (err: unknown) {
      this.logger.warn(
        `resolve deployment owner recipients failed (fail-open): ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return [];
    }
  }

  private resolveUserNotificationService(): UserNotificationService | null {
    try {
      return (
        this.moduleRef?.get(UserNotificationService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  private resolveApprovalDelegationService(): ApprovalDelegationService | null {
    try {
      return (
        this.moduleRef?.get(ApprovalDelegationService, { strict: false }) ??
        null
      );
    } catch {
      return null;
    }
  }

  /** 是否 leader：复用 SchedulerService 选举状态；缺席时 fail-open（账本唯一索引兜底去重）。 */
  private isLeader(): boolean {
    try {
      const scheduler = this.moduleRef?.get(SchedulerService, {
        strict: false,
      });
      if (!scheduler) return true;
      return scheduler.getStats().isLeader === true;
    } catch {
      return true;
    }
  }
}
