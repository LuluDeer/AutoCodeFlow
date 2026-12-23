import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { guardedCron } from "../../common/utils/cron-guard.util";
import { AlertLevel } from "../notification/notification.service";
import { SchedulerService } from "../scheduler/scheduler.service";
import { NotificationService } from "../notification/notification.service";
import {
  APPROVAL_CENTER_SOURCES,
  type ApprovalCenterSource,
} from "./approval-center.constants";
import { ApprovalEscalationEvent } from "./entities/approval-escalation-event.entity";
import { ApprovalSlaRule } from "./entities/approval-sla-rule.entity";

/** 单轮单来源最多拾取多少条（防积压一轮打爆通知面）。 */
const ESCALATION_SCAN_LIMIT = 100;

/** 来源 → 通知内可读标签。 */
const SOURCE_LABELS: Record<ApprovalCenterSource, string> = {
  agent_approval: "Agent 工具审批",
  employee_grant_request: "员工授权申请",
};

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
        title: row.title,
        summary: row.summary,
        waitedMinutes: Math.max(0, Math.floor(ageMs / 60_000)),
      });
    }
  }

  /** 按来源取超期 pending 单（参数化 SQL；失败降级为空桶，不阻断其他来源）。 */
  private async scanPending(
    source: ApprovalCenterSource,
    cutoff: Date,
  ): Promise<
    Array<{ targetId: string; title: string; summary: string; createdAt: Date }>
  > {
    try {
      if (source === "agent_approval") {
        const rows = await this.dataSource.query(
          `SELECT a."approvalKey" AS "targetId",
                  a."toolName" AS title,
                  left(coalesce(a."reason", ''), 200) AS summary,
                  a."createdAt" AS "createdAt"
           FROM agent_approvals a
           WHERE a.status = 'pending' AND a."createdAt" <= $1
           LIMIT $2`,
          [cutoff, ESCALATION_SCAN_LIMIT],
        );
        return rows;
      }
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
      return rows;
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

  /** 发送催办升级通知（best-effort；失败只 warn）。 */
  private async notify(
    rule: ApprovalSlaRule,
    source: ApprovalCenterSource,
    payload: { title: string; summary: string; waitedMinutes: number },
  ): Promise<void> {
    const notification = this.moduleRef?.get(NotificationService, {
      strict: false,
    });
    if (!notification) {
      this.logger.debug(
        "NotificationService unavailable; escalation notice skipped",
      );
      return;
    }
    const sourceLabel = SOURCE_LABELS[source];
    const lines = [
      `【${sourceLabel}】${payload.title}`,
      ...(payload.summary ? [payload.summary] : []),
      `已等待 ${payload.waitedMinutes} 分钟仍未处置，前往 /approval-center 处理`,
    ];
    try {
      await notification.notify(
        `审批超时催办 · ${rule.name}`,
        lines.join("\n"),
        AlertLevel.WARNING,
        rule.id,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `approval escalation notice failed (rule=${rule.id}, ${source}/${payload.title}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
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
