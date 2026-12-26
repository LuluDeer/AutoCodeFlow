import { Injectable, Logger } from "@nestjs/common";
import { DataSource, In, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { EmployeeDutyCharter } from "../../employee-duty/entities/employee-duty-charter.entity";
import {
  EmployeeDelegation,
  type DelegationStatus,
} from "../../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "../../employee-delegation/entities/employee-delegation-event.entity";
import { EmployeeDecision } from "../entities/employee-decision.entity";
import { Employee } from "../entities/employee.entity";
import {
  WorkItem,
  type WorkItemState,
} from "../objects/entities/work-item.entity";
import type { OffboardingChecklistDto } from "./dto/employee-offboarding.dto";

/**
 * 未收尾委派状态：pending / accepted 之外的三态（completed / rejected /
 * cancelled）都是终态，归档不再碰。值域与实体 DelegationStatus 同源。
 */
export const OPEN_DELEGATION_STATUSES = [
  "pending",
  "accepted",
] as const satisfies readonly DelegationStatus[];

/**
 * 在办工作项状态 = work-item-state-machine 里**非终态**的那六项。
 *
 * 注意 `failed` 也算在办：状态机允许 failed → assigned 重派，只有 `done` /
 * `cancelled` 才是终态。漏掉它会低报「这个人手上还剩多少活」。
 *
 * 为什么不复用 isTerminalWorkItemState：repository.count() 只能表达
 * 「列 IN (...)」，没有「NOT 函数」。互补性由
 * employee-offboarding.spec.ts 的不变量用例守住（两集合必须拼成全状态集）。
 */
export const OPEN_WORK_ITEM_STATES = [
  "created",
  "assigned",
  "running",
  "blocked",
  "escalated",
  "failed",
] as const satisfies readonly WorkItemState[];

/**
 * 归档停机时写进 employee_delegations **既有** reason 列的痕迹值。
 *
 * 本表没有 cancelled_reason 列，加列属于别人的迁移，所以借用既有
 * reject_reason（text，可空）承载机器原因；交接正文 handoff_note 一律
 * 保持原样不覆盖——停机只改状态，不销毁上下文。同一份痕迹也会写进
 * employee_delegation_events.note（append-only 时间线才是状态的权威留痕）。
 */
export const DELEGATION_ARCHIVE_CANCEL_REASON = "employee_archived";

/**
 * 该员工名下「仍有效」的租约行数。
 *
 * resource_lease.holder_run_id 装的是持有者运行标识：编排派发侧恒为
 * orchestration_node_run.id（见 node-runtime.service.ts 的约定），所以按
 * assigned_employee_id 反查即可归属到员工；holder_run_id 是 varchar、目标列
 * 是 uuid，比较必须显式 ::text 转换（否则 PG 直接报类型错）。
 *
 * **口径边界**：工具层 acquire 的租约 holder_run_id 是 agent 会话 id，会话与
 * 员工没有物理外键，这类租约无法归属到员工，因此**不计入**本数（它们受 TTL
 * 上限一天约束，不构成停机障碍）。
 */
export const COUNT_EMPLOYEE_ACTIVE_LEASES_SQL = `
  SELECT count(*)::int AS "n"
    FROM "resource_lease" lease
    JOIN "orchestration_node_run" node_run
      ON node_run."id"::text = lease."holder_run_id"
   WHERE node_run."assigned_employee_id" = $1::uuid
     AND lease."expires_at" > $2
`;

/** onArchive 的停机回执：每个数字都是**本次真的改到的行数**（幂等重跑为 0）。 */
export interface OffboardingResult {
  employeeId: string;
  /** 停机时刻（ISO 8601，UTC）。 */
  archivedAt: string;
  /** 本次从 enabled=true 改成 false 的值守章程行数。 */
  chartersDisabled: number;
  /** 本次从 needs_human=false 改成 true 的未决请示行数。 */
  decisionsMarkedNeedsHuman: number;
  /** 本次从 pending/accepted 改成 cancelled 的委派行数。 */
  delegationsCancelled: number;
  /** 本次追加的 employee_delegation_events 行数（与被取消的委派一一对应）。 */
  delegationEventsAppended: number;
}

/**
 * 员工归档停机（offboarding）执行面。
 *
 * ## 为什么单独一个 service
 * 归档原来只改 employee.status + 关 employee_trigger，值守章程 / 委派 /
 * 请示 / 租约全不受影响——**归档的员工照样按 cron 起值守、发通知、建工作项**。
 * 本服务把「停机」的残留收口到一处，EmployeeService.archive 只负责调一次，
 * 不把跨域写入塞进员工 CRUD。
 *
 * 文件边界（lead 收口）：delegation.service.ts / employee-decision.service.ts
 * 归别人，本服务**不 import 它们**，直接对表做条件写——理由是停机是「批处理
 * 语义」，逐条走状态机反而会在「已 accepted」上被既有 CAS 拒掉。
 *
 * ## 依赖取法
 * EmployeeModule 的 TypeOrmModule.forFeature 是 lead 收口的文件，本切片不改
 * 它；跨域表（charter / decision / delegation / delegation_events / work_item）
 * 全部经 DataSource.getRepository 现取，与 employee-desk-read.service.ts 的
 * 既有口径一致（那里跨域读也是 raw SQL / DataSource）。代价：装配点只需要把
 * 本服务注册进 EmployeeModule.providers，不需要动 forFeature。
 *
 * ## 幂等
 * 三步全部是**条件写**（谓词里带旧值），重复归档命中 0 行、不追加事件：
 *   ① enabled = true → false（并 version + 1，不与 PATCH 的 CAS 打架）；
 *   ② status = 'proposed' AND needs_human = false → needs_human = true；
 *   ③ status IN (pending, accepted) → cancelled，逐行带 version CAS，只有真正
 *      迁移成功的那行才追一条 cancel 事件。
 *
 * ## 原子性
 * 三步在一个事务里：要么全部停机，要么全不生效。事务失败时 archive 会 warn
 * 并继续——此时「归档员工不再跑值守」由 EmployeeDutyRunnerService 的
 * e.status = 'published' 过滤兜住（防御性双保险，见那里的注释）。
 */
@Injectable()
export class EmployeeOffboardingService {
  private readonly logger = new Logger(EmployeeOffboardingService.name);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * 归档停机：关值守章程 → 请示转人工 → 委派全部取消（交接正文保留）。
   *
   * 员工不存在抛既有 EMPLOYEE_NOT_FOUND（与 EmployeeService.findById 同码同
   * 参数），避免调用方拿一个错 id 得到「全 0 成功」的假象。
   */
  async onArchive(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<OffboardingResult> {
    await this.requireEmployee(employeeId);

    return this.dataSource.transaction(async (manager) => {
      // ── ① 值守章程：enabled → false（version + 1 保持 CAS 语义） ────────────
      const charters = await manager
        .getRepository(EmployeeDutyCharter)
        .update(
          { employeeId, enabled: true },
          { enabled: false, version: () => "version + 1" },
        );

      // ── ② 未决请示：needs_human → true（只能人工收敛，与既有 fail-closed 同义） ──
      const decisions = await manager.getRepository(EmployeeDecision).update(
        {
          employeeId,
          status: "proposed",
          needsHuman: false,
        },
        { needsHuman: true },
      );

      // ── ③ 委派：pending / accepted → cancelled，正文原样保留 ────────────────
      const delegations = await this.cancelOpenDelegations(
        manager.getRepository(EmployeeDelegation),
        manager.getRepository(EmployeeDelegationEvent),
        employeeId,
        now,
      );

      return {
        employeeId,
        archivedAt: now.toISOString(),
        chartersDisabled: charters.affected ?? 0,
        decisionsMarkedNeedsHuman: decisions.affected ?? 0,
        delegationsCancelled: delegations.cancelled,
        delegationEventsAppended: delegations.events,
      };
    });
  }

  /**
   * 只读盘点：归档前「这个人身上还挂着什么」。
   *
   * 五个数字与 onArchive 的三步副作用同口径（字段说明见
   * OffboardingChecklistDto）。不做任何写：读面被运营反复点也不产生副作用。
   */
  async checklist(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<OffboardingChecklistDto> {
    const employee = await this.requireEmployee(employeeId);

    const [openWorkItems, openDelegations, pendingDecisions, enabledCharters] =
      await Promise.all([
        this.dataSource.getRepository(WorkItem).count({
          where: {
            employeeId,
            state: In([...OPEN_WORK_ITEM_STATES]),
          },
        }),
        this.dataSource.getRepository(EmployeeDelegation).count({
          where: [
            {
              fromEmployeeId: employeeId,
              status: In([...OPEN_DELEGATION_STATUSES]),
            },
            {
              toEmployeeId: employeeId,
              status: In([...OPEN_DELEGATION_STATUSES]),
            },
          ],
        }),
        this.dataSource.getRepository(EmployeeDecision).count({
          where: { employeeId, status: "proposed" },
        }),
        this.dataSource.getRepository(EmployeeDutyCharter).count({
          where: { employeeId, enabled: true },
        }),
      ]);

    return {
      employeeId,
      status: employee.status,
      openWorkItems,
      openDelegations,
      pendingDecisions,
      enabledCharters,
      activeLeases: await this.countActiveLeases(employeeId, now),
    };
  }

  // ── 内部 ────────────────────────────────────────────────────────────────────

  /**
   * 取消该员工的未收尾委派（**接收方身份也计入**：人已归档，收下的活同样
   * 不可能再履约，留着就是一条永远 pending 的假在办）。
   *
   * 逐行 CAS 而不是一次 update(IN (...))：只有「谓词命中」的那行才算真的迁移，
   * 才能配对写一条 append-only 事件——这正是「重复归档不重复写事件」的实现方式。
   */
  private async cancelOpenDelegations(
    delegations: Repository<EmployeeDelegation>,
    events: Repository<EmployeeDelegationEvent>,
    employeeId: string,
    now: Date,
  ): Promise<{ cancelled: number; events: number }> {
    const open = await delegations.find({
      where: [
        {
          fromEmployeeId: employeeId,
          status: In([...OPEN_DELEGATION_STATUSES]),
        },
        {
          toEmployeeId: employeeId,
          status: In([...OPEN_DELEGATION_STATUSES]),
        },
      ],
      order: { createdAt: "ASC", id: "ASC" },
    });

    let cancelled = 0;
    let appended = 0;
    for (const row of open) {
      // 条件写：id + 旧 status + 旧 version 三者同时命中才推进；并发里被别人
      // 改过（accept / reject / 另一次归档）就整行让位。
      // ⚠️ patch 里**不含** handoffNote：交接正文必须留在原行。
      const cas = await delegations.update(
        { id: row.id, status: row.status, version: row.version },
        {
          status: "cancelled",
          decidedAt: now,
          rejectReason: DELEGATION_ARCHIVE_CANCEL_REASON,
          version: () => "version + 1",
        },
      );
      if (!cas.affected) continue;
      cancelled += 1;

      await events.insert({
        delegationId: row.id,
        // 归档由 ADMIN 触发，但 onArchive 拿不到真人 id：机器动作留 null，不
        // 信手写一个假的 users.id。
        actorUserId: null,
        action: "cancel",
        fromStatus: row.status,
        toStatus: "cancelled",
        note: DELEGATION_ARCHIVE_CANCEL_REASON,
      });
      appended += 1;
    }

    return { cancelled, events: appended };
  }

  /** 有效租约数（口径与边界见 COUNT_EMPLOYEE_ACTIVE_LEASES_SQL 的注释）。 */
  private async countActiveLeases(
    employeeId: string,
    now: Date,
  ): Promise<number> {
    const result = (await this.dataSource.query(
      COUNT_EMPLOYEE_ACTIVE_LEASES_SQL,
      [employeeId, now],
    )) as
      Array<{ n: number | string }> | [Array<{ n: number | string }>, number];
    // TypeORM postgres：SELECT 直接回行数组，写语句回 [rows, affected] 元组。
    const rows = Array.isArray(result[0])
      ? (result[0] as Array<{ n: number | string }>)
      : (result as Array<{ n: number | string }>);
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * 员工存在性校验：不存在抛既有 EMPLOYEE_NOT_FOUND（参数形状同
   * EmployeeService.findById）。
   */
  private async requireEmployee(employeeId: string): Promise<Employee> {
    const employee = await this.dataSource
      .getRepository(Employee)
      .findOne({ where: { id: employeeId } });
    if (!employee) {
      this.logger.warn(
        `employee ${employeeId} offboarding skipped: employee not found`,
      );
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    return employee;
  }
}
