import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import {
  DOMAIN_EVENTS,
  type OrchestrationRunFinishedEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { OrchestrationRun } from "../orchestration/entities/orchestration-run.entity";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { EmployeeDelegation } from "./entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";

/** 站内通知 kind（前端收件箱按它归类；无映射时回落「新通知」，不改前端）。 */
export const DELEGATION_COMPLETED_NOTIFICATION_KIND =
  "employee.delegation.completed";

/** 自动收口写进委派时间线的说明长度上限（note 是 text，这里只防超长句）。 */
const COMPLETION_NOTE_MAX_LENGTH = 200;

/** 编排快照里判定「这一单来自委派」的唯一标记（delegation.service.ts dispatch 写入）。 */
const DELEGATION_SNAPSHOT_SOURCE = "delegation";

/** 收口目标：委派单落成的编排 run 快照（只取本层要用的列）。 */
interface DelegationRunTarget {
  delegationId: string;
  runId: string;
  runState: string;
}

/**
 * W40-4（X-5）· 编排 run 终态 → 委派单收口 + 双通知。
 *
 * ## 补的是哪个洞
 *
 * 委派派发（`delegation.service.dispatch`）起一张编排图后，接收方那条链路
 * （graph → work item → agent run）跑完只发 `orchestration.run.finished`，
 * **没有任何一方回到 `employee_delegations`**：委派单永远停在 `accepted`，
 * 发起员工与发起人只能靠人肉问「你那单做完了吗」。本 listener 就是那个回流点。
 *
 * ## 判据（先看事件，再回查快照）
 *
 * 事件载荷（`OrchestrationRunFinishedEventPayload`）**刻意不带 contextSnapshot**
 * （A2A 事件面只放标识，正文不进事件），所以这里按 `runId` 回查
 * `orchestration_run.context_snapshot`，认 `source === 'delegation'` 才动手。
 * 为什么不直接查 `employee_delegations.orchestration_run_id`：那是**派发侧**的
 * 记忆，快照是**运行侧**的事实；只认派发侧等于「数据库说这单是委派的就算」，
 * 快照丢了/被改了就静默不回流。两者取更靠事实源的一侧。
 *
 * ## 动作与边界
 *
 * 1. `accepted → completed`：系统身份（`decided_by_user_id = NULL`），条件写
 *    `WHERE id = ? AND status = 'accepted'` + `version + 1`。**不加 version 谓词**
 *    ——系统侧没有读-改-写窗口，`status` 谓词本身就是幂等闸：重复事件第二次命中
 *    0 行，不写第二条时间线、不发第二条通知。
 * 2. 时间线写一行 `complete`，`actor_user_id = NULL`（机器主体）。与
 *    `cancelForArchivedEmployee` 同口径：**不写 audit_logs**——那层的发起人字段
 *    没有机器身份的位置，审计由归档/人工链路各自负责。
 * 3. 站内通知走既有 `UserNotificationService`（本仓唯一的按用户寻址收件箱），
 *    不新写一套通知面。
 * 4. **不回写 work_item**：工作项状态由它自己的链路收口，两套真值互不覆盖。
 *
 * ## 失败语义
 *
 * 整层 fail-open：任何异常只 warn，绝不冒泡。总线本身也吞 listener 异常
 * （`DomainEventBus.on` 的 wrap），这里是第二道保险，且异常**不得**影响 run
 * 终态处理——事件是终态落库之后的旁路，回滚不了也不该回滚。
 */
@Injectable()
export class DelegationRunFinishedListener implements OnModuleInit {
  private readonly logger = new Logger(DelegationRunFinishedListener.name);

  constructor(
    private readonly bus: DomainEventBus,
    @InjectRepository(OrchestrationRun)
    private readonly runs: Repository<OrchestrationRun>,
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
    @InjectRepository(EmployeeDelegationEvent)
    private readonly events: Repository<EmployeeDelegationEvent>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
    // 站内通知：UserNotificationModule 是 @Global，standalone 装配缺席时为 null，
    // 此时收口照做、只跳过通知（与 memory-promotion 同款降级）。
    @Optional()
    private readonly notifications?: UserNotificationService | null,
  ) {}

  onModuleInit(): void {
    this.bus.on<OrchestrationRunFinishedEventPayload>(
      DOMAIN_EVENTS.ORCH_RUN_FINISHED,
      // 返回 Promise 而不 `void`：总线对返回的 Promise 挂 .catch（fail-open），
      // 单测也能 await 到「这一拍真的跑完」，不必去碰私有方法。
      (payload) => this.handleRunFinished(payload),
    );
  }

  /** 事件入口：全程 fail-open（warn 留痕，不抛）。 */
  private async handleRunFinished(
    payload: OrchestrationRunFinishedEventPayload,
  ): Promise<void> {
    try {
      const target = await this.resolveTarget(payload);
      if (!target) return;
      const row = await this.completeDelegation(target);
      if (!row) return;
      await this.notifyStakeholders(row, target);
    } catch (err: unknown) {
      this.logger.warn(
        `delegation backflow skipped (fail-open): run=${
          typeof payload?.runId === "string" ? payload.runId : "<none>"
        } err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 事件 → 快照 → 委派单 id。非委派来源（`source` 缺席或值不同）直接返回 null：
   * 这条路必须**零动作**，否则每张编排图收束都会去动委派表。
   */
  private async resolveTarget(
    payload: OrchestrationRunFinishedEventPayload,
  ): Promise<DelegationRunTarget | null> {
    const runId =
      typeof payload?.runId === "string" ? payload.runId.trim() : "";
    if (!runId) return null;

    const run = await this.runs.findOne({ where: { id: runId } });
    const snapshot = run?.contextSnapshot;
    if (!snapshot || snapshot.source !== DELEGATION_SNAPSHOT_SOURCE)
      return null;

    const rawId = snapshot.delegationId;
    const delegationId =
      typeof rawId === "string" && rawId.trim() !== "" ? rawId.trim() : null;
    if (!delegationId) {
      // 快照自称来自委派却没有 id：脏快照，留痕即可（不猜、不回落到派发侧反查）。
      this.logger.warn(
        `delegation backflow: run=${runId} 快照 source=delegation 但缺 delegationId（0 写）`,
      );
      return null;
    }
    const state = typeof payload.state === "string" ? payload.state : "unknown";
    return { delegationId, runId, runState: state };
  }

  /**
   * `accepted → completed` 条件写 + 时间线一行；幂等（重复/已终态返回 null）。
   * 返回收口后的行，供通知侧取 from_user_id / from_employee_id。
   */
  private async completeDelegation(
    target: DelegationRunTarget,
  ): Promise<EmployeeDelegation | null> {
    // adr-026-exempt: 条件写带 status='accepted' 谓词，命中 0 行即「别人先收了口」，
    // 显式跳过，不覆盖任何既有终态（cancelled / rejected / completed 一律不动）。
    const cas = await this.delegations.update(
      { id: target.delegationId, status: "accepted" },
      {
        status: "completed",
        decidedByUserId: null,
        decidedAt: new Date(),
        version: () => "version + 1",
      },
    );
    if ((cas.affected ?? 0) === 0) return null;

    const row = await this.delegations.findOne({
      where: { id: target.delegationId },
    });
    if (!row) return null;

    const note = `编排运行 ${target.runId} 终态 ${target.runState}，系统自动收口`;
    await this.events.save(
      this.events.create({
        delegationId: row.id,
        actorUserId: null,
        action: "complete",
        fromStatus: "accepted",
        toStatus: "completed",
        note: note.slice(0, COMPLETION_NOTE_MAX_LENGTH),
      }),
    );
    return row;
  }

  /**
   * 双通知：委派方发起人（`from_user_id`）+ 委派方员工的操作者（该员工有效
   * `employee_grant` 的持有者）。
   *
   * 为什么员工侧落到「持有者」而不是员工本身：`user_notification.user_id` 是
   * `users.id`（int），`employee.id` 是 uuid，本仓没有任何员工维度的收件箱。
   * 员工是主体、不是收件人；能读到「这单回来了」的人就是它的操作者。与
   * `from_user_id` 重合的 id 去重，不写两条一模一样的行。
   *
   * payload 只放机器字段：`delegationId` 就是深链键（前端按 kind 归到委派页、
   * 凭它定位到这一单），本层不拼 URL——服务端拼路由等于把前端路由表抄成第二份。
   *
   * 逐条独立 try/catch：一条写失败不影响另一条，也不影响已提交的收口。
   */
  private async notifyStakeholders(
    row: EmployeeDelegation,
    target: DelegationRunTarget,
  ): Promise<void> {
    const notifier = this.notifications;
    if (!notifier) return;

    const recipients = await this.resolveRecipients(row);
    if (recipients.length === 0) return;

    const summary = `委派「${row.title}」的执行已收口（运行状态 ${target.runState}）`;
    for (const userId of recipients) {
      try {
        await notifier.create({
          userId,
          kind: DELEGATION_COMPLETED_NOTIFICATION_KIND,
          severity: "info",
          summary,
          payload: {
            delegationId: row.id,
            fromEmployeeId: row.fromEmployeeId,
            toEmployeeId: row.toEmployeeId,
            title: row.title,
            workItemId: row.workItemId,
            orchestrationRunId: target.runId,
            runState: target.runState,
          },
        });
      } catch (err: unknown) {
        this.logger.warn(
          `delegation notify failed (fail-open): delegation=${row.id} userId=${userId} err=${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /** 收件人集合：发起人 + 委派方员工的有效 grant 持有者（去重、保持稳定顺序）。 */
  private async resolveRecipients(row: EmployeeDelegation): Promise<number[]> {
    const recipients = new Set<number>();
    if (Number.isInteger(row.fromUserId) && row.fromUserId > 0) {
      recipients.add(row.fromUserId);
    }

    const grants = await this.grants.find({
      where: {
        employeeId: row.fromEmployeeId,
        principalKind: "user",
        status: "active",
      },
    });
    const now = Date.now();
    for (const grant of grants) {
      const userId = grant.userId;
      if (!Number.isInteger(userId) || (userId as number) <= 0) continue;
      if (grant.expiryAt && grant.expiryAt.getTime() <= now) continue;
      recipients.add(userId as number);
    }
    return [...recipients];
  }
}
