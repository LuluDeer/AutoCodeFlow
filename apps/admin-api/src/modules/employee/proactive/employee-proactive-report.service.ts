import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, MoreThanOrEqual, Repository } from "typeorm";
import { randomUUID } from "node:crypto";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../../common/utils/pg-unique-violation.util";
import { sanitizeNotificationText } from "../../notification/sanitize-notification-text.util";
import { UserNotificationService } from "../../user-notification/user-notification.service";
import { Employee } from "../entities/employee.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import {
  EmployeeProactiveMuteDto,
  EmployeeProactiveReportListDto,
  toProactiveReportItemDto,
} from "./dto/employee-proactive.dto";
import { EmployeeProactiveMute } from "./entities/employee-proactive-mute.entity";
import { EmployeeProactiveReport } from "./entities/employee-proactive-report.entity";
import {
  PROACTIVE_DEFAULT_LIMITS,
  PROACTIVE_SIGNAL_LABELS,
  buildReportBody,
  buildReportTitle,
  classifySignal,
  decideDispatch,
  isProactiveSignal,
  isSuppressed,
  windowStart,
  type ProactiveLimits,
  type ProactiveReportStatus,
  type ProactiveSignal,
} from "./proactive-signal";

/** 收件人上限：一次信号最多覆盖这么多授权用户，防「一个大员工把库打爆」。 */
const MAX_RECIPIENTS = 50;
/** 摘要入参上限（超出按显式标记截断，不静默丢）。 */
const MAX_SUMMARY_CHARS = 500;
/** 汇报列表默认页大小 / 上限（与收件箱同口径）。 */
const REPORT_DEFAULT_PAGE_SIZE = 20;
/** 站内收件箱的 kind 值（前端按它本地化，不加渠道）。 */
export const PROACTIVE_NOTIFICATION_KIND = "employee.proactive.report";

/** 一次信号摄入的入参。 */
export interface ProactiveSignalInput {
  employeeId: string;
  /** 信号词表值；**未登记即不触发**（白名单，不兜底放行）。 */
  signal: ProactiveSignal | string;
  /** 主体标识（工作项 / 决策单 id）；空 = 信号级汇总。 */
  subjectId?: string | null;
  /** 一句话摘要（原文会过出站脱敏闸）。 */
  summary: string;
}

/** 一次信号摄入的结果（供扫描器与单测断言）。 */
export interface ProactiveIngestResult {
  /** disabled = 总开关关；ignored = 信号不在白名单；processed = 已逐用户处理。 */
  status: "disabled" | "ignored" | "processed";
  sent: number;
  suppressedRateLimited: number;
  suppressedMuted: number;
  /** 同一主体已汇报过（被部分唯一索引仲裁，不重复落行）。 */
  duplicates: number;
  /** 本轮命中的收件人数。 */
  recipients: number;
}

/**
 * 员工主动汇报服务（Phase 3 最小主动闭环：事件 → 频率上限 → 静音 → 通知）。
 *
 * ## 三层闸门的顺序，以及为什么是这个顺序
 *
 *   1. **白名单**：信号不在 `PROACTIVE_SIGNALS` 里 ⇒ 直接返回 ignored，
 *      不落任何行（未登记的事件不该在记录表里制造噪音）；
 *   2. **静音**：用户显式关过开关 ⇒ 落 `suppressed_muted` 行，**不推送**。
 *      静音优先于频率判定——静音是用户的长期意志，不该因为「今天还没发过」
 *      就漏发一次；
 *   3. **频率上限**：窗口内已发送条数达到上限 ⇒ 落 `suppressed_rate_limited` 行，
 *      不推送。抑制**不是静默丢弃**：行照样落，`suppressReason` 写明原因。
 *
 * 三层都只影响「推不推送」，**不影响落行**：任何一次尝试都有可查记录。
 *
 * ## 收件人从哪来
 *
 * 员工的**有效授权人**（`employee_grant` 中 `active` 且未到期、主体为 user 的
 * 行）。不引入新的「订阅人」概念——否则同一件事就有两套「谁应该收到」的事实源。
 *
 * ## 已知残余（不隐瞒）
 *
 * 频率判定的「计数 → 落行」不是同一个事务：两个**不同主体**的信号在毫秒级并发
 * 时都可能看到「窗口内 0 条」而各落一条 `sent`（多发一条）。同一主体则由部分
 * 唯一索引 `uq_employee_proactive_report_subject` 仲裁（23505 ⇒ 记为 duplicate），
 * 不会重复。主动汇报是尽力而为的打扰，多一条的代价远小于为此上分布式锁的成本；
 * 这一取舍与既有 `AgentEventAggregator`（内存窗口、重启重累积）同款。
 */
@Injectable()
export class EmployeeProactiveReportService {
  private readonly logger = new Logger(EmployeeProactiveReportService.name);

  constructor(
    @InjectRepository(EmployeeProactiveReport)
    private readonly reports: Repository<EmployeeProactiveReport>,
    @InjectRepository(EmployeeProactiveMute)
    private readonly mutes: Repository<EmployeeProactiveMute>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly config: ConfigService,
    /**
     * 站内收件箱（既有通知渠道，不新增渠道）。
     *
     * `@Optional` 尾参：单测与未装配通知模块的部署路径保持零破坏，
     * 与 `EmployeeGrantRequestService` 的先例同口径。
     */
    @Optional()
    private readonly notifications?: UserNotificationService | null,
  ) {}

  // ── 配置 ────────────────────────────────────────────────────────

  /** 从 `employee.proactive.*` 解析上限；非法值回落默认（默认写进文档）。 */
  resolveLimits(): ProactiveLimits {
    const enabled = this.readBool(
      "employee.proactive.enabled",
      PROACTIVE_DEFAULT_LIMITS.enabled,
    );
    return {
      enabled,
      windowHours: this.readPositiveNumber(
        "employee.proactive.windowHours",
        PROACTIVE_DEFAULT_LIMITS.windowHours,
      ),
      maxPerWindow: this.readPositiveNumber(
        "employee.proactive.maxPerWindow",
        PROACTIVE_DEFAULT_LIMITS.maxPerWindow,
      ),
      urgentBypass: this.readBool(
        "employee.proactive.urgentBypass",
        PROACTIVE_DEFAULT_LIMITS.urgentBypass,
      ),
    };
  }

  // ── 摄入 ────────────────────────────────────────────────────────

  /**
   * 摄入一条信号：逐收件人过三层闸门，落记录，需要时推站内通知。
   *
   * 永不抛错：调用方是扫描器与业务旁路，主动汇报失败绝不能影响主链。
   */
  async ingest(input: ProactiveSignalInput): Promise<ProactiveIngestResult> {
    const result: ProactiveIngestResult = {
      status: "processed",
      sent: 0,
      suppressedRateLimited: 0,
      suppressedMuted: 0,
      duplicates: 0,
      recipients: 0,
    };

    const limits = this.resolveLimits();
    if (!limits.enabled) return { ...result, status: "disabled" };
    if (!isProactiveSignal(input.signal)) {
      this.logger.debug(`proactive signal ignored: ${String(input.signal)}`);
      return { ...result, status: "ignored" };
    }

    try {
      const employee = await this.employees.findOne({
        where: { id: input.employeeId },
      });
      if (!employee) {
        this.logger.debug(
          `proactive signal dropped: employee ${input.employeeId} not found`,
        );
        return { ...result, status: "ignored" };
      }

      const recipients = await this.listRecipients(input.employeeId);
      result.recipients = recipients.length;
      if (recipients.length === 0) return result;

      const signal = input.signal;
      const subjectId = input.subjectId?.trim() || null;
      const summary = truncateSummary(input.summary);
      const title = sanitizeNotificationText(
        buildReportTitle(signal, employee.name ?? ""),
      ).slice(0, 200);
      const body = sanitizeNotificationText(
        buildReportBody({ signal, subjectId, summary }),
      );
      const now = new Date();
      const startedAt = windowStart(now, limits.windowHours);

      for (const userId of recipients) {
        const outcome = await this.dispatchToUser({
          employeeId: input.employeeId,
          userId,
          signal,
          subjectId,
          title,
          body,
          now,
          startedAt,
          limits,
        });
        if (outcome === "sent") result.sent += 1;
        else if (outcome === "suppressed_muted") result.suppressedMuted += 1;
        else if (outcome === "suppressed_rate_limited") {
          result.suppressedRateLimited += 1;
        } else result.duplicates += 1;
      }
      return result;
    } catch (err: unknown) {
      this.logger.warn(
        `proactive ingest failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ...result, status: "ignored" };
    }
  }

  /** 单个收件人的一次派发：静音 → 频率 → 落行 → 通知。 */
  private async dispatchToUser(args: {
    employeeId: string;
    userId: number;
    signal: ProactiveSignal;
    subjectId: string | null;
    title: string;
    body: string;
    now: Date;
    startedAt: Date;
    limits: ProactiveLimits;
  }): Promise<ProactiveReportStatus | "duplicate"> {
    const muted = await this.isMuted(args.employeeId, args.userId);
    const urgent = classifySignal(args.signal) === "urgent";

    let status: ProactiveReportStatus = "sent";
    let reason: string | null = null;

    if (muted) {
      status = "suppressed_muted";
      reason = "用户已静音该员工的主动汇报";
    } else {
      const sentInWindow = await this.reports.count({
        where: {
          employeeId: args.employeeId,
          userId: args.userId,
          status: "sent",
          createdAt: MoreThanOrEqual(args.startedAt),
        },
      });
      const verdict = decideDispatch({
        sentInWindow,
        maxPerWindow: args.limits.maxPerWindow,
        urgent,
        urgentBypass: args.limits.urgentBypass,
      });
      if (isSuppressed(verdict)) {
        status = "suppressed_rate_limited";
        reason = verdict.reason;
      }
    }

    const saved = await this.insertReport({
      ...args,
      status,
      reason,
    });
    if (saved === "duplicate") return "duplicate";

    if (status === "sent") await this.notify(args.userId, args);
    return status;
  }

  /** 落一行记录；同一主体的重复汇报由部分唯一索引仲裁为 duplicate。 */
  private async insertReport(args: {
    employeeId: string;
    userId: number;
    signal: ProactiveSignal;
    subjectId: string | null;
    title: string;
    body: string;
    now: Date;
    startedAt: Date;
    status: ProactiveReportStatus;
    reason: string | null;
  }): Promise<"inserted" | "duplicate"> {
    const row: EmployeeProactiveReport = {
      id: randomUUID(),
      employeeId: args.employeeId,
      userId: args.userId,
      signal: args.signal,
      reportClass: classifySignal(args.signal),
      subjectId: args.subjectId,
      title: args.title,
      body: args.body,
      status: args.status,
      suppressReason: args.reason,
      windowStartedAt: args.startedAt,
      createdAt: args.now,
      updatedAt: args.now,
    };
    try {
      await this.reports.insert(row);
      return "inserted";
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        this.logger.debug(
          `proactive report deduped (${uniqueConstraintName(err) ?? "unique"}): ` +
            `${args.employeeId}/${args.signal}/${args.subjectId ?? "-"}`,
        );
        return "duplicate";
      }
      this.logger.warn(
        `proactive report insert failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return "duplicate";
    }
  }

  /** 推站内收件箱（既有渠道，best-effort；失败只 warn）。 */
  private async notify(
    userId: number,
    args: {
      employeeId: string;
      signal: ProactiveSignal;
      subjectId: string | null;
      title: string;
      body: string;
    },
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.create({
        userId,
        kind: PROACTIVE_NOTIFICATION_KIND,
        payload: {
          employeeId: args.employeeId,
          signal: args.signal,
          signalLabel: PROACTIVE_SIGNAL_LABELS[args.signal],
          subjectId: args.subjectId,
          title: args.title,
          body: args.body,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `proactive notify failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 有效授权人（user 主体、active、未到期）；去重后截断到上限。 */
  private async listRecipients(employeeId: string): Promise<number[]> {
    const now = new Date();
    const rows = await this.grants.find({
      where: { employeeId, status: "active" },
      select: { userId: true, expiryAt: true },
      take: MAX_RECIPIENTS * 4,
    });
    const seen = new Set<number>();
    for (const row of rows) {
      if (typeof row.userId !== "number") continue;
      if (row.expiryAt && row.expiryAt.getTime() <= now.getTime()) continue;
      seen.add(row.userId);
      if (seen.size >= MAX_RECIPIENTS) break;
    }
    return [...seen];
  }

  private async isMuted(employeeId: string, userId: number): Promise<boolean> {
    const row = await this.mutes.findOne({ where: { employeeId, userId } });
    return row?.muted === true;
  }

  // ── 读面 / 开关 ──────────────────────────────────────────────────

  /** 我的该员工汇报记录（含抑制行）；`status` 可选过滤。 */
  async listReports(
    user: AuthUser,
    employeeId: string,
    opts: {
      page?: number;
      pageSize?: number;
      status?: ProactiveReportStatus;
    } = {},
  ): Promise<EmployeeProactiveReportListDto> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize, REPORT_DEFAULT_PAGE_SIZE);
    const where: FindOptionsWhere<EmployeeProactiveReport> = {
      employeeId,
      userId: user.id,
    };
    if (opts.status) where.status = opts.status;
    const [rows, total] = await this.reports.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map((row) => toProactiveReportItemDto(row)),
      total,
      page,
      pageSize,
    };
  }

  /** 我的静音开关状态；没有行 = 未表态 = 不静音。 */
  async getMute(
    user: AuthUser,
    employeeId: string,
  ): Promise<EmployeeProactiveMuteDto> {
    await this.requireEmployee(employeeId);
    const row = await this.mutes.findOne({
      where: { employeeId, userId: user.id },
    });
    return {
      employeeId,
      muted: row?.muted === true,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** 设置静音开关（upsert；重复设置同一状态幂等返回）。 */
  async setMute(
    user: AuthUser,
    employeeId: string,
    muted: boolean,
  ): Promise<EmployeeProactiveMuteDto> {
    await this.requireEmployee(employeeId);
    const existing = await this.mutes.findOne({
      where: { employeeId, userId: user.id },
    });
    const updatedBy = user.username ?? null;
    if (!existing) {
      try {
        const inserted = await this.mutes.save({
          employeeId,
          userId: user.id,
          muted,
          updatedBy,
        } as EmployeeProactiveMute);
        return {
          employeeId,
          muted: inserted.muted === true,
          updatedAt: inserted.updatedAt ?? null,
        };
      } catch (err: unknown) {
        // 并发双建：唯一索引仲裁，随后按「已有行」路径更新一次即可。
        if (!isUniqueViolation(err)) throw err;
      }
    }
    await this.mutes.update(
      { employeeId, userId: user.id },
      { muted, updatedBy },
    );
    const row = await this.mutes.findOne({
      where: { employeeId, userId: user.id },
    });
    return {
      employeeId,
      muted: row?.muted === true,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private async requireEmployee(employeeId: string): Promise<void> {
    const found = await this.employees.findOne({
      where: { id: employeeId },
      select: { id: true },
    });
    if (!found) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
  }

  // ── 配置解析（非法值回落默认，不在本层抛错）─────────────────────

  private readBool(key: string, fallback: boolean): boolean {
    const raw = this.config.get<unknown>(key);
    if (raw === undefined || raw === null || raw === "") return fallback;
    if (typeof raw === "boolean") return raw;
    const text = String(raw).trim().toLowerCase();
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
    return fallback;
  }

  private readPositiveNumber(key: string, fallback: number): number {
    const raw = this.config.get<unknown>(key);
    if (raw === undefined || raw === null || raw === "") return fallback;
    const n = typeof raw === "number" ? raw : parseInt(String(raw), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }
}

/** 摘要截断：超出上限时**显式**留标记（不做静默截断）。 */
export function truncateSummary(summary: string): string {
  const text = (summary ?? "").trim();
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  return `${text.slice(0, MAX_SUMMARY_CHARS)}…（已截断）`;
}
