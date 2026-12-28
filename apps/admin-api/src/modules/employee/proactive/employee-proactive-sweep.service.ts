import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { In, LessThanOrEqual, MoreThanOrEqual, Not, Repository } from "typeorm";

import { guardedCron } from "../../../common/utils/cron-guard.util";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { EmployeeDecisionService } from "../decision/employee-decision.service";
import { AgentThread } from "../entities/agent-thread.entity";
import { EmployeeDecision } from "../entities/employee-decision.entity";
import { WorkItem } from "../objects/entities/work-item.entity";
import {
  EmployeeProactiveReportService,
  type ProactiveSignalInput,
} from "./employee-proactive-report.service";
import { PROACTIVE_SIGNALS } from "./proactive-signal";

/** 单轮每类信号最多拾取多少条（防积压时一轮打爆通知面）。 */
const SWEEP_LIMIT = 50;
/** 只回看这么久内变化的工作项（更早的失败已由历史轮次覆盖或被去重索引拦下）。 */
const WORK_ITEM_LOOKBACK_HOURS = 24;
/** 工作项已到终态、不再报「超时」的状态集合。 */
const TERMINAL_WORK_ITEM_STATES = ["done", "cancelled", "failed"];

/** 员工主动汇报的信号来源（扫描结果的一行）。 */
type DerivedSignal = ProactiveSignalInput;

/**
 * 员工主动汇报的信号扫描器（Phase 3 最小主动闭环的**触发侧**）。
 *
 * ## 为什么不新建第二套事件引擎
 *
 * 本仓的「事件 → 员工动作」有两个既有底座：
 *   · `AgentEventAggregator` + `AgentTriggerService`：面向**领域事件总线**（执行
 *     失败、执行器离线……），产出 `incident` 会话；
 *   · `EmployeeTriggerService`：面向**cron 表达式**（岗位定时作业），产出
 *     `employee_run` 会话。
 *
 * 「工作项失败 / 预算超限 / 服务时限超时 / 审批逾期」这四类在既有总线上**没有**
 * 对应事件（总线白名单只有执行与执行器域），而它们都是**员工域自身的表事实**。
 * 所以本切片走第二条底座的形态：`@Cron` + `guardedCron` + leader 门禁，从既有
 * 表里**推导**信号，再把信号交给 `EmployeeProactiveReportService`。这既不新增
 * 总线，也不在 employee 模块里造第二份聚合器。
 *
 * ## 为什么扫描器可以反复扫同一批行
 *
 * 主动汇报表在 `(employee_id, user_id, signal, subject_id)` 上有**部分唯一索引**
 * （`subject_id` 非空时生效）。于是「同一个失败工作项在下一轮又被扫到」会命中
 * 23505，服务层记为去重（不落新行、不推送），扫描器因此**不需要**自己维护
 * 「已汇报」游标——状态只有一处。
 *
 * ## 预算信号为什么走一行裸 SQL
 *
 * 它的事实源是 `agent_sessions.status = budget_exceeded` 与 `agent_thread.employee_id`
 * 的**跨模块 join**（会话在 agent 域、线程锚点在 employee 域）。为一条只读派生
 * 查询给 employee 模块再注册一份 `AgentSession` 实体，会让「谁拥有 agent_sessions
 * 的映射」出现两个声明点。裸 SQL 在这里是**更窄**的耦合面：只依赖两个物理表名
 * 与两个列名，且失败时按空结果降级（本方法永不抛）。
 */
@Injectable()
export class EmployeeProactiveSweepService {
  private readonly logger = new Logger(EmployeeProactiveSweepService.name);

  constructor(
    @InjectRepository(WorkItem)
    private readonly workItems: Repository<WorkItem>,
    @InjectRepository(EmployeeDecision)
    private readonly decisions: Repository<EmployeeDecision>,
    @InjectRepository(AgentThread)
    private readonly threads: Repository<AgentThread>,
    private readonly reports: EmployeeProactiveReportService,
    private readonly scheduler: SchedulerService,
    /**
     * 升级链（无人值守侧）：请示超时后的接管动作由裁决服务提供。
     *
     * `@Optional()` 与同模块的既有取舍一致：两个既有单测按位置构造本服务（5 个
     * 参数），未装配时这一小步整体跳过并记 warn——它不该让「主动汇报」这条既有
     * 链路因为升级链缺件而整轮失败。
     */
    @Optional()
    private readonly decisionEscalation: EmployeeDecisionService | null = null,
  ) {}

  /**
   * 每 10 分钟扫一轮。
   *
   * 周期与既有 `AgentTriggerService.sweepAggregator` 同款：主动汇报是「迟早要
   * 知道」的事，10 分钟的延迟远小于打扰成本；而更密的扫描只会让去重索引空转。
   */
  @Cron("0 */10 * * * *")
  async sweep(): Promise<void> {
    // leader 门禁放在 @Cron 方法体**开头**（check-cron-leader-gate 的静态判据）：
    // 多副本下每台实例都会跑 cron，没有门禁就是 N 倍的汇报尝试。
    if (!this.isLeader()) {
      this.logger.debug("proactive sweep skipped: not the scheduler leader");
      return;
    }
    await guardedCron("employee.proactive.sweep", this.logger, () =>
      this.sweepBody(),
    );
  }

  /** sweep 的函数体（与 @Cron 分开：可测 + 被异常闸包裹）。 */
  async sweepBody(now: Date = new Date()): Promise<void> {
    for (const signal of await this.collectSignals(now)) {
      await this.reports.ingest(signal);
    }
    await this.escalateOverdueDecisions(now);
  }

  /**
   * 升级链（无人值守侧）：`collectOverdueApprovals` 只**报告**超时请示，不改变
   * 谁该管它——报告发给老板以后，请示仍然停在「等自动裁决」的状态里，而无人值守
   * 会话根本拿不到 `raise_decision` 的后续动作。这一段接上就断掉的那一环：把
   * 超时请示移交给主管（无主管则落人工），并给主管落一条「待裁决」工作项。
   *
   * 顺序：先在信号摄入之后，保证「报告」与「接管」在同一条链路上、同一批行。
   * 幂等由 `escalateOverdue` 内部三道闸保证（扫描谓词 / 条件写 / 工作项
   * dedupeKey），所以每 10 分钟一轮重复调用是安全的。
   *
   * 失败只降级：升级链坏掉不该让报告也不发（catch 后记 warn，本轮照常结束）。
   */
  private async escalateOverdueDecisions(now: Date): Promise<void> {
    if (!this.decisionEscalation) {
      this.logger.warn(
        "proactive sweep: 裁决服务未装配，本轮跳过升级（超时请示不会有人接管）",
      );
      return;
    }
    try {
      const { escalated, needsHuman } =
        await this.decisionEscalation.escalateOverdue(now);
      if (escalated > 0 || needsHuman > 0) {
        this.logger.log(
          `decision escalation: manager=${escalated} human=${needsHuman}`,
        );
      }
    } catch (err: unknown) {
      this.logger.warn(
        "proactive sweep degraded for decision_escalation: " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 四类信号的统一收集入口（每一类都用 catch 降级成空数组）。 */
  async collectSignals(now: Date = new Date()): Promise<DerivedSignal[]> {
    const buckets = await Promise.all([
      this.collectFailedWorkItems(now),
      this.collectTimedOutWorkItems(now),
      this.collectOverdueApprovals(now),
      this.collectBudgetExceeded(now),
    ]);
    return buckets.flat();
  }

  /** 工作项进入失败终态。 */
  private async collectFailedWorkItems(now: Date): Promise<DerivedSignal[]> {
    try {
      const since = new Date(
        now.getTime() - WORK_ITEM_LOOKBACK_HOURS * 3600 * 1000,
      );
      const rows = await this.workItems.find({
        where: { state: "failed", updatedAt: MoreThanOrEqual(since) },
        order: { updatedAt: "DESC" },
        take: SWEEP_LIMIT,
      });
      return rows.map((row) => ({
        employeeId: row.employeeId,
        signal: PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
        subjectId: row.id,
        summary: "该工作项已进入失败终态，需要人工判断是重试还是改需求",
      }));
    } catch (err: unknown) {
      this.warnCollect("work_item_failed", err);
      return [];
    }
  }

  /** 工作项超过服务时限仍未到终态。 */
  private async collectTimedOutWorkItems(now: Date): Promise<DerivedSignal[]> {
    try {
      const rows = await this.workItems.find({
        where: {
          slaAt: LessThanOrEqual(now),
          state: Not(In(TERMINAL_WORK_ITEM_STATES)),
        },
        order: { slaAt: "ASC" },
        take: SWEEP_LIMIT,
      });
      return rows.map((row) => ({
        employeeId: row.employeeId,
        signal: PROACTIVE_SIGNALS.SLA_TIMEOUT,
        subjectId: row.id,
        summary: "该工作项已超过约定的服务时限且尚未收尾",
      }));
    } catch (err: unknown) {
      this.warnCollect("sla_timeout", err);
      return [];
    }
  }

  /** 待人工决策单超过约定时限仍挂着。 */
  private async collectOverdueApprovals(now: Date): Promise<DerivedSignal[]> {
    try {
      const rows = await this.decisions.find({
        where: { status: "proposed", slaAt: LessThanOrEqual(now) },
        order: { slaAt: "ASC" },
        take: SWEEP_LIMIT,
      });
      return rows.map((row) => ({
        employeeId: row.employeeId,
        signal: PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
        subjectId: row.id,
        summary: "该决策单等待人工处理已超过约定时限",
      }));
    } catch (err: unknown) {
      this.warnCollect("approval_overdue", err);
      return [];
    }
  }

  /** 员工无人值守会话因预算触顶收敛。 */
  private async collectBudgetExceeded(now: Date): Promise<DerivedSignal[]> {
    try {
      const since = new Date(
        now.getTime() - WORK_ITEM_LOOKBACK_HOURS * 3600 * 1000,
      );
      const rows: Array<{ employeeId: string; subjectId: string }> =
        await this.threads.query(
          'SELECT t.employee_id AS "employeeId", s.id AS "subjectId" ' +
            "FROM agent_thread t " +
            "JOIN agent_sessions s ON s.id = t.session_id " +
            // ⚠️ agent_sessions 的时间列是**带引号的驼峰**（实体上是裸
            // `@UpdateDateColumn()`，没有 name），而 agent_thread 是显式 snake_case。
            // 两者混写会得到 `column does not exist`——而本方法的 catch 会把它降级成
            // 空桶（预算信号静默消失）。故这里的引号与大小写是**契约**，由
            // employee-proactive.real-pg.spec 的真 PG 用例钉住。
            'WHERE s.status = $1 AND s."updatedAt" >= $2 ' +
            'ORDER BY s."updatedAt" DESC LIMIT $3',
          ["budget_exceeded", since, SWEEP_LIMIT],
        );
      return rows.map((row) => ({
        employeeId: row.employeeId,
        signal: PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
        subjectId: row.subjectId,
        summary: "该次无人值守运行因预算触顶提前收敛，需要重新评估预算",
      }));
    } catch (err: unknown) {
      this.warnCollect("budget_exceeded", err);
      return [];
    }
  }

  private warnCollect(signal: string, err: unknown): void {
    this.logger.warn(
      `proactive sweep degraded for ${signal} (empty bucket): ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  /** 是否本实例是 leader（复用 SchedulerService 状态，不另造选举）。 */
  private isLeader(): boolean {
    try {
      return this.scheduler.getStats().isLeader === true;
    } catch {
      return false;
    }
  }
}
