import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { isApiKeyUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { SchedulerService } from "../scheduler/scheduler.service";
import {
  AlertLevel,
  NotificationService,
} from "../notification/notification.service";
import {
  DigestMetrics,
  EmployeeDigest,
} from "./entities/employee-digest.entity";
import { EmployeeDigestSubscription } from "./entities/employee-digest-subscription.entity";
import {
  matchesSubscriptionWindow,
  resolvePeriod,
  type PeriodBounds,
} from "./period.util";
import {
  AccessibleEmployeeListDto,
  DigestPageDto,
  DigestViewDto,
  ListDigestsQueryDto,
  SubscriptionListDto,
  SubscriptionViewDto,
  type GenerateDigestDto,
  type UpdateSubscriptionDto,
} from "./dto/digest.dto";

/** 亮点 / 阻塞清单条数上限。 */
const LIST_TOP_N = 5;
/** 阻塞摘要截断字数。 */
const BLOCKER_MAX_LEN = 120;
/** 扫描间隔：与既有 proactive sweep 同款每 5 分钟一轮。 */
const SWEEP_CRON = "0 */5 * * * *";

const STATE_LABELS: Record<string, string> = {
  created: "待处理",
  assigned: "已分派",
  running: "进行中",
  blocked: "受阻",
  escalated: "已升级",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

/**
 * 员工周期汇总服务（R40-W2）。
 *
 * 口径与边界：
 *  · 汇总只聚合既有 `work_item` / `employee_proactive_report` 事实，不新建统计原始表；
 *  · 正文由规则模板渲染（零 token 成本、可预期），不把模型生成塞进链路；
 *  · 权限：ADMIN 全量；普通 USER 必须对员工持有有效 `EmployeeGrant`（active、未过期、
 *    user 主体）；订阅计划另外约束「仅创建者本人管理，ADMIN 全部」；
 *  · 通知投递走既有 `NotificationService`（ModuleRef 惰性解析，避免模块环依赖）；
 *    只有投递真正 resolve 成功才回写 `deliveredAt`。
 */
@Injectable()
export class EmployeeDigestService {
  private readonly logger = new Logger(EmployeeDigestService.name);

  constructor(
    @InjectRepository(EmployeeDigest)
    private readonly digestRepo: Repository<EmployeeDigest>,
    @InjectRepository(EmployeeDigestSubscription)
    private readonly subscriptionRepo: Repository<EmployeeDigestSubscription>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    private readonly dataSource: DataSource,
    private readonly scheduler: SchedulerService,
    // ModuleRef 惰性解析 NotificationService：模块实例化期 provider 可能仍是空壳，
    // 调用时再 get；@Optional 同既有 convert-to-sop 先例，测试 / 裁剪装配缺席时回落 null。
    @Optional()
    @Inject(ModuleRef)
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  // ── 定时扫描 ─────────────────────────────────────────────────────────────

  /**
   * 每 5 分钟扫一轮启用的订阅；leader 门禁 + 异常闸口径与既有 proactive sweep 同款。
   */
  @Cron(SWEEP_CRON)
  async sweep(): Promise<void> {
    if (!this.isLeader()) {
      this.logger.debug(
        "employee digest sweep skipped: not the scheduler leader",
      );
      return;
    }
    await guardedCron("employee.digest.sweep", this.logger, () =>
      this.sweepBody(),
    );
  }

  /** sweep 函数体（与 @Cron 分开：可测 + 被异常闸包裹）。 */
  async sweepBody(now: Date = new Date()): Promise<void> {
    const subscriptions = await this.subscriptionRepo.find({
      where: { enabled: true },
    });
    for (const subscription of subscriptions) {
      try {
        await this.processSubscription(subscription, now);
      } catch (err: unknown) {
        this.logger.warn(
          `digest subscription ${subscription.id} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /** 命中窗口 → CAS 抢占 → 生成上一完整周期汇总 → 投递通知。 */
  private async processSubscription(
    subscription: EmployeeDigestSubscription,
    now: Date,
  ): Promise<void> {
    const checkWeekday = subscription.periodType === "weekly";
    if (!matchesSubscriptionWindow(subscription, now, checkWeekday)) return;

    const bounds = resolvePeriod(
      subscription.periodType,
      now,
      subscription.timezone,
    );
    if (subscription.lastDeliveredPeriodLabel === bounds.label) return;

    // CAS 抢占：多副本只有一个赢家把 lastDeliveredPeriodLabel 改成当前期次。
    const cas = await this.subscriptionRepo
      .createQueryBuilder()
      .update(EmployeeDigestSubscription)
      .set({
        lastDeliveredPeriodLabel: bounds.label,
        updatedAt: () => "now()",
      })
      .where("id = :id", { id: subscription.id })
      .andWhere(
        '"lastDeliveredPeriodLabel" IS NULL OR "lastDeliveredPeriodLabel" <> :label',
        { label: bounds.label },
      )
      .execute();
    const affected = cas.affected ?? 0;
    if (affected === 0) return;

    try {
      const digest = await this.generateInternal(
        subscription.employeeId,
        subscription.periodType,
        bounds,
        "cron",
        "system",
      );
      if (subscription.notifyEnabled) {
        await this.deliver(digest);
      }
    } catch (err: unknown) {
      // 生成失败：回滚期次占用，下一拍重试；不静默吞掉。
      await this.subscriptionRepo
        .createQueryBuilder()
        .update(EmployeeDigestSubscription)
        .set({
          lastDeliveredPeriodLabel: null,
          updatedAt: () => "now()",
        })
        .where("id = :id", { id: subscription.id })
        .execute();
      throw err;
    }
  }

  // ── 汇总生成 ──────────────────────────────────────────────────────────────

  /** 手动立即生成（HTTP 面入口）。 */
  async generate(
    actor: AuthUser,
    dto: GenerateDigestDto,
  ): Promise<DigestViewDto> {
    this.requireHuman(actor);
    if (!dto.employeeId) {
      throw new AppError(ErrorCode.EMPLOYEE_DIGEST_EMPLOYEE_REQUIRED);
    }
    await this.assertAccessible(actor, dto.employeeId);

    let bounds: PeriodBounds;
    try {
      bounds = resolvePeriod(
        dto.periodType,
        new Date(),
        "Asia/Shanghai",
        dto.periodLabel,
      );
    } catch {
      throw new AppError(ErrorCode.EMPLOYEE_DIGEST_INVALID_PERIOD, {
        periodType: dto.periodType,
        periodLabel: dto.periodLabel ?? "",
      });
    }

    const digest = await this.generateInternal(
      dto.employeeId,
      dto.periodType,
      bounds,
      "manual",
      String(actor.id),
    );
    return this.toView(digest);
  }

  /** 聚合 + 渲染 + upsert；同员工同周期只保留一份正式汇总。 */
  private async generateInternal(
    employeeId: string,
    periodType: GenerateDigestDto["periodType"],
    bounds: PeriodBounds,
    triggerSource: "cron" | "manual",
    generatedBy: string,
  ): Promise<EmployeeDigest> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    const metrics = await this.aggregate(employeeId, bounds);
    const contentMarkdown = renderMarkdown(
      employee.name,
      periodType,
      bounds.label,
      metrics,
    );

    const existing = await this.digestRepo.findOne({
      where: { employeeId, periodType, periodLabel: bounds.label },
    });

    let digest: EmployeeDigest;
    if (existing) {
      existing.periodStart = bounds.start;
      existing.periodEnd = bounds.end;
      existing.triggerSource = triggerSource;
      existing.status = "ready";
      existing.contentMarkdown = contentMarkdown;
      existing.metrics = metrics;
      existing.generatedBy = generatedBy;
      existing.error = null;
      // adr-026-exempt: 同周期简报行重生成 ready 内容（唯一周期约束幂等覆盖内容快照，非状态机并发迁移）
      digest = await this.digestRepo.save(existing);
    } else {
      const row = this.digestRepo.create({
        employeeId,
        periodType,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        periodLabel: bounds.label,
        triggerSource,
        status: "ready",
        contentMarkdown,
        metrics,
        generatedBy,
        deliveredAt: null,
        error: null,
      });
      try {
        digest = await this.digestRepo.save(row);
      } catch (err: unknown) {
        // 并发 INSERT 撞 23505：回读胜者，更新内容后返回最新（手动重生成幂等）。
        if (isUniqueViolation(err)) {
          const winner = await this.digestRepo.findOne({
            where: { employeeId, periodType, periodLabel: bounds.label },
          });
          if (!winner) throw err;
          winner.periodStart = bounds.start;
          winner.periodEnd = bounds.end;
          winner.triggerSource = triggerSource;
          winner.status = "ready";
          winner.contentMarkdown = contentMarkdown;
          winner.metrics = metrics;
          winner.generatedBy = generatedBy;
          winner.error = null;
          // adr-026-exempt: 并发唯一键冲突后同周期赢家行重写 ready 内容快照（周期唯一幂等收敛）
          digest = await this.digestRepo.save(winner);
        } else {
          throw err;
        }
      }
    }
    return digest;
  }

  /** 并发执行聚合 SQL（参数化；列名严格按既有实体 / DDL 物理列名）。 */
  private async aggregate(
    employeeId: string,
    bounds: PeriodBounds,
  ): Promise<DigestMetrics> {
    const [counts, reports, highlights, blockers] = await Promise.all([
      this.dataSource.query(
        "SELECT " +
          'COUNT(*) FILTER (WHERE wi.created_at >= $2 AND wi.created_at < $3) AS "createdCount", ' +
          "COUNT(*) FILTER (WHERE wi.state = 'done' AND wi.updated_at >= $2 AND wi.updated_at < $3) AS \"completedCount\", " +
          "COUNT(*) FILTER (WHERE wi.state = 'failed' AND wi.updated_at >= $2 AND wi.updated_at < $3) AS \"failedCount\", " +
          "COUNT(*) FILTER (WHERE wi.created_at >= $2 AND wi.created_at < $3 AND wi.state NOT IN ('done','failed','cancelled')) AS \"activeCount\" " +
          "FROM work_item wi WHERE wi.employee_id = $1",
        [employeeId, bounds.start, bounds.end],
      ),
      this.dataSource.query(
        'SELECT COUNT(*) AS "reportCount", ' +
          "COUNT(*) FILTER (WHERE rp.report_class = 'urgent') AS \"urgentCount\" " +
          "FROM employee_proactive_report rp " +
          "WHERE rp.employee_id = $1 AND rp.created_at >= $2 AND rp.created_at < $3",
        [employeeId, bounds.start, bounds.end],
      ),
      this.dataSource.query(
        "SELECT bo.name AS name FROM work_item wi " +
          "JOIN business_object bo ON bo.id = wi.business_object_id " +
          "WHERE wi.employee_id = $1 AND wi.state = 'done' AND wi.updated_at >= $2 AND wi.updated_at < $3 " +
          "ORDER BY wi.updated_at DESC LIMIT $4",
        [employeeId, bounds.start, bounds.end, LIST_TOP_N],
      ),
      this.dataSource.query(
        "SELECT bo.name AS name, wi.state AS state FROM work_item wi " +
          "JOIN business_object bo ON bo.id = wi.business_object_id " +
          "WHERE wi.employee_id = $1 AND wi.state IN ('failed','blocked','escalated') " +
          "AND wi.updated_at >= $2 AND wi.updated_at < $3 " +
          "ORDER BY wi.updated_at DESC LIMIT $4",
        [employeeId, bounds.start, bounds.end, LIST_TOP_N],
      ),
    ]);

    const countRow = counts[0] ?? {};
    const reportRow = reports[0] ?? {};
    const createdCount = Number(countRow.createdCount ?? 0);
    const completedCount = Number(countRow.completedCount ?? 0);
    const failedCount = Number(countRow.failedCount ?? 0);
    const activeCount = Number(countRow.activeCount ?? 0);
    const terminal = completedCount + failedCount;
    const successRate =
      terminal === 0
        ? null
        : Math.round((completedCount / terminal) * 1000) / 10;

    const highlightTitles = (highlights as Array<{ name: string | null }>)
      .map((r) => r.name ?? "")
      .filter(Boolean)
      .slice(0, LIST_TOP_N);
    const blockerSummaries = (
      blockers as Array<{ name: string | null; state: string | null }>
    )
      .map((r) => summarizeBlocker(r.name, r.state))
      .filter(Boolean)
      .slice(0, LIST_TOP_N);

    return {
      createdCount,
      completedCount,
      failedCount,
      activeCount,
      successRate,
      proactiveReportCount: Number(reportRow.reportCount ?? 0),
      urgentReportCount: Number(reportRow.urgentCount ?? 0),
      highlightTitles,
      blockerSummaries,
    };
  }

  /** 通知投递：resolve 成功才回写 deliveredAt；失败只记 warn，不造假。 */
  private async deliver(digest: EmployeeDigest): Promise<void> {
    const notifier = this.notifierRef();
    if (!notifier) {
      this.logger.warn("NotificationService unavailable; digest not delivered");
      return;
    }
    const employee = await this.employeeRepo.findOne({
      where: { id: digest.employeeId },
    });
    const employeeName = employee?.name ?? digest.employeeId;
    const periodText = digest.periodType === "daily" ? "日报" : "周报";
    const title = `员工${periodText}：${employeeName}（${digest.periodLabel}）`;
    const content = `${digest.contentMarkdown ?? ""}\n\n查看详情：/employee-digests`;
    try {
      await notifier.notify(title, content, AlertLevel.INFO, digest.id);
      await this.digestRepo.update(digest.id, { deliveredAt: new Date() });
    } catch (err: unknown) {
      this.logger.warn(
        `digest ${digest.id} notification failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private notifierRef(): NotificationService | null {
    try {
      return (
        this.moduleRef?.get(NotificationService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  // ── 查询 ──────────────────────────────────────────────────────────────────

  /** 分页汇总列表（可见范围收口：ADMIN 全量，USER 仅名下有有效 grant 的员工）。 */
  async listDigests(
    user: AuthUser,
    query: ListDigestsQueryDto,
  ): Promise<DigestPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const accessible = await this.accessibleEmployeeIds(user);

    if (accessible !== null && accessible.length === 0) {
      return { data: [], total: 0, page, pageSize };
    }

    const qb = this.digestRepo.createQueryBuilder("d");
    if (accessible !== null) {
      qb.andWhere("d.employeeId IN (:...accessible)", { accessible });
    }
    if (query.employeeId) {
      if (accessible !== null && !accessible.includes(query.employeeId)) {
        return { data: [], total: 0, page, pageSize };
      }
      qb.andWhere("d.employeeId = :employeeId", {
        employeeId: query.employeeId,
      });
    }
    if (query.periodType) {
      qb.andWhere("d.periodType = :periodType", {
        periodType: query.periodType,
      });
    }
    qb.orderBy("d.periodStart", "DESC").addOrderBy("d.id", "DESC");
    qb.skip((page - 1) * pageSize).take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return { data: rows.map((r) => this.toView(r)), total, page, pageSize };
  }

  /** 汇总详情（不可见 / 不存在统一 404）。 */
  async getDigest(user: AuthUser, id: string): Promise<DigestViewDto> {
    const row = await this.digestRepo.findOne({ where: { id } });
    if (!row || !(await this.isVisible(user, row.employeeId))) {
      throw new AppError(ErrorCode.EMPLOYEE_DIGEST_NOT_FOUND, { digestId: id });
    }
    return this.toView(row);
  }

  /** 当前用户可访问的员工（选择器用）：ADMIN 全部非归档，USER 名下有效 grant。 */
  async listAccessibleEmployees(
    user: AuthUser,
  ): Promise<AccessibleEmployeeListDto> {
    const accessible = await this.accessibleEmployeeIds(user);
    const employees =
      accessible === null
        ? await this.employeeRepo.find({
            where: { status: In(["draft", "published"]) },
            order: { name: "ASC" },
          })
        : await this.employeeRepo.find({
            where: { id: In(accessible), status: In(["draft", "published"]) },
            order: { name: "ASC" },
          });
    return {
      data: employees.map((e) => ({ id: e.id, name: e.name, title: e.title })),
    };
  }

  // ── 订阅计划 ─────────────────────────────────────────────────────────────

  /** 订阅列表：USER 强制只看自己创建的；ADMIN 全部。 */
  async listSubscriptions(user: AuthUser): Promise<SubscriptionListDto> {
    const where: { createdByUserId?: number } = {};
    if (user.role !== UserRole.ADMIN) {
      where.createdByUserId = user.id;
    }
    const rows = await this.subscriptionRepo.find({
      where,
      order: { createdAt: "DESC" },
    });
    return { data: rows.map((r) => this.toSubscriptionView(r)) };
  }

  async createSubscription(
    user: AuthUser,
    dto: {
      employeeId: string;
      periodType: "daily" | "weekly";
      hour?: number;
      minute?: number;
      weekday?: number;
      timezone?: string;
      notifyEnabled?: boolean;
    },
  ): Promise<SubscriptionViewDto> {
    this.requireHuman(user);
    await this.assertAccessible(user, dto.employeeId);

    const hour = dto.hour ?? (dto.periodType === "weekly" ? 17 : 18);
    const minute = dto.minute ?? 0;
    const weekday = dto.weekday ?? 1;
    const row = this.subscriptionRepo.create({
      employeeId: dto.employeeId,
      periodType: dto.periodType,
      enabled: true,
      hour,
      minute,
      weekday,
      timezone: dto.timezone?.trim() || "Asia/Shanghai",
      notifyEnabled: dto.notifyEnabled ?? true,
      createdByUserId: user.id,
      lastDeliveredPeriodLabel: null,
    });
    const saved = await this.subscriptionRepo.save(row);
    return this.toSubscriptionView(saved);
  }

  async updateSubscription(
    user: AuthUser,
    id: string,
    dto: UpdateSubscriptionDto,
  ): Promise<SubscriptionViewDto> {
    this.requireHuman(user);
    const row = await this.requireOwnedSubscription(user, id);
    const patch: Partial<EmployeeDigestSubscription> = {};
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (dto.hour !== undefined) patch.hour = dto.hour;
    if (dto.minute !== undefined) patch.minute = dto.minute;
    if (dto.weekday !== undefined) patch.weekday = dto.weekday;
    if (dto.notifyEnabled !== undefined)
      patch.notifyEnabled = dto.notifyEnabled;
    Object.assign(row, patch);
    const saved = await this.subscriptionRepo.save(row);
    return this.toSubscriptionView(saved);
  }

  async removeSubscription(user: AuthUser, id: string): Promise<void> {
    this.requireHuman(user);
    const row = await this.requireOwnedSubscription(user, id);
    await this.subscriptionRepo.delete(row.id);
  }

  // ── 权限谓词 ─────────────────────────────────────────────────────────────

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  /** 有效授权：principal_kind=user、status=active、未过期。 */
  private async accessibleEmployeeIds(
    user: AuthUser,
  ): Promise<string[] | null> {
    if (this.isAdmin(user)) return null;
    const grants = await this.grantRepo.find({
      where: { userId: user.id, principalKind: "user", status: "active" },
    });
    const now = Date.now();
    return grants
      .filter((g) => !g.expiryAt || g.expiryAt.getTime() > now)
      .map((g) => g.employeeId);
  }

  private async isVisible(
    user: AuthUser,
    employeeId: string,
  ): Promise<boolean> {
    if (this.isAdmin(user)) return true;
    const accessible = await this.accessibleEmployeeIds(user);
    return accessible.includes(employeeId);
  }

  private async assertAccessible(
    user: AuthUser,
    employeeId: string,
  ): Promise<void> {
    if (this.isAdmin(user)) return;
    const accessible = await this.accessibleEmployeeIds(user);
    if (!accessible.includes(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_DIGEST_FORBIDDEN);
    }
  }

  private async requireOwnedSubscription(
    user: AuthUser,
    id: string,
  ): Promise<EmployeeDigestSubscription> {
    const row = await this.subscriptionRepo.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.EMPLOYEE_SUBSCRIPTION_NOT_FOUND, {
        subscriptionId: id,
      });
    }
    if (!this.isAdmin(user) && row.createdByUserId !== user.id) {
      throw new AppError(ErrorCode.EMPLOYEE_SUBSCRIPTION_FORBIDDEN);
    }
    return row;
  }

  private isLeader(): boolean {
    try {
      return this.scheduler.getStats().isLeader === true;
    } catch {
      return false;
    }
  }

  /** 机器主体（API Key）不开放本面：控制器层先拦截。 */
  private requireHuman(user: AuthUser): void {
    if (isApiKeyUser(user)) {
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
  }

  // ── 组装 ──────────────────────────────────────────────────────────────────

  private toView(row: EmployeeDigest): DigestViewDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      periodType: row.periodType,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      periodLabel: row.periodLabel,
      triggerSource: row.triggerSource,
      status: row.status,
      contentMarkdown: row.contentMarkdown,
      metrics: row.metrics,
      generatedBy: row.generatedBy,
      deliveredAt: row.deliveredAt,
      error: row.error,
      createdAt: row.createdAt,
    };
  }

  private toSubscriptionView(
    row: EmployeeDigestSubscription,
  ): SubscriptionViewDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      periodType: row.periodType,
      enabled: row.enabled,
      hour: row.hour,
      minute: row.minute,
      weekday: row.weekday,
      timezone: row.timezone,
      notifyEnabled: row.notifyEnabled,
      createdByUserId: row.createdByUserId,
      lastDeliveredPeriodLabel: row.lastDeliveredPeriodLabel,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

/** 阻塞摘要：对象名 + 状态，截断 120 字。 */
function summarizeBlocker(name: string | null, state: string | null): string {
  const label = state ? (STATE_LABELS[state] ?? state) : "未知状态";
  const text = `${name ?? "未命名事项"}（${label}）`;
  return text.length > BLOCKER_MAX_LEN
    ? `${text.slice(0, BLOCKER_MAX_LEN - 1)}…`
    : text;
}

/** 规则模板渲染中文 Markdown（不调用模型）。 */
function renderMarkdown(
  employeeName: string,
  periodType: "daily" | "weekly",
  label: string,
  metrics: DigestMetrics,
): string {
  const periodText = periodType === "daily" ? "日报" : "周报";
  const rateText =
    metrics.successRate === null ? "—" : `${metrics.successRate}%`;
  const lines: string[] = [
    `# 员工${periodText} · ${label}`,
    "",
    `**概览**：新建 ${metrics.createdCount} · 完成 ${metrics.completedCount} · 失败 ${metrics.failedCount} · 进行中 ${metrics.activeCount} · 成功率 ${rateText} · 主动汇报 ${metrics.proactiveReportCount}（紧急 ${metrics.urgentReportCount}）`,
    "",
  ];

  lines.push("## 亮点");
  if (metrics.highlightTitles.length === 0) {
    lines.push("- 本周期暂无已完成事项");
  } else {
    for (const title of metrics.highlightTitles) lines.push(`- ${title}`);
  }
  lines.push("");

  lines.push("## 风险与阻塞");
  if (metrics.blockerSummaries.length === 0) {
    lines.push("- 本周期暂无受阻 / 失败事项");
  } else {
    for (const summary of metrics.blockerSummaries) lines.push(`- ${summary}`);
  }
  lines.push("");

  lines.push("## 主动汇报");
  lines.push(
    `- 本周期共 ${metrics.proactiveReportCount} 条（紧急 ${metrics.urgentReportCount} 条）`,
  );

  return lines.join("\n");
}
