import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource, In, IsNull, Not, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AuditService } from "../../audit/audit.service";
import { EmployeeDutyCharter } from "../../employee-duty/entities/employee-duty-charter.entity";
import {
  EmployeeDelegation,
  type DelegationStatus,
} from "../../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "../../employee-delegation/entities/employee-delegation-event.entity";
import { EmployeeQuotaLayer } from "../quota-layers/entities/employee-quota-layer.entity";
import { EmployeeDecision } from "../entities/employee-decision.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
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
 * 停机要迁过去的源状态 = 在办集合去掉 `blocked` 自己。
 *
 * `blocked` 不能再迁 `blocked`（状态机 `blocked → running | cancelled`），把它留在
 * 源集合里会让重复归档每次都对同一行发一次条件写、命中 0 行——除了多一次往返什么
 * 也不会坏，但「零写」的语义会被读成「试过」，所以直接排除。
 */
export const WORK_ITEM_STATES_TO_BLOCK: readonly WorkItemState[] =
  OPEN_WORK_ITEM_STATES.filter((state) => state !== "blocked");

/**
 * 归档停机的机器原因值。委派表借既有 reason 列承载、授权表没有理由列（理由落
 * 审计 detail），两处共用同一个字面量，避免出现第二份「归档原因」拼写。
 */
export const EMPLOYEE_ARCHIVED_REASON = "employee_archived";

/**
 * 停机时工作项落的机器事件动作名（append-only 写 `audit_logs`）。
 *
 * 工作项域只有一个领域事件 `work_item.terminal`，且**没有 work_item 事件表**（加
 * 表要迁移、要 lead 分配时间戳）；`blocked` 也不是终态，混进 terminal 会让订阅方
 * 误判「这单完了」。所以「这单需要人接手」这条事实落在审计表：
 * `action = work_item.handoff_required`、`resource = work_item`、`resourceId = 工作项 id`。
 */
export const WORK_ITEM_HANDOFF_REQUIRED_ACTION = "work_item.handoff_required";

/** 一次归档停机的汇总痕迹（同样是 append-only；只在这轮真的改到了行时才写）。 */
export const EMPLOYEE_OFFBOARD_AUDIT_ACTION = "employee.offboard";

/**
 * 归档停机时写进 employee_delegations **既有** reason 列的痕迹值。
 *
 * 本表没有 cancelled_reason 列，加列属于别人的迁移，所以借用既有
 * reject_reason（text，可空）承载机器原因；交接正文 handoff_note 一律
 * 保持原样不覆盖——停机只改状态，不销毁上下文。同一份痕迹也会写进
 * employee_delegation_events.note（append-only 时间线才是状态的权威留痕）。
 */
export const DELEGATION_ARCHIVE_CANCEL_REASON = EMPLOYEE_ARCHIVED_REASON;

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
 *
 * 这条 SQL 同时是停机第 ⑤ 步的**读面镜像**：`OffboardingChecklistDto.liveLeases`
 * 与 `onArchive` 的置过期谓词必须描述同一批行，否则盘点说「0 条」而停机真的改了
 * 3 条（或反过来），读面就开始骗人。
 */
export const COUNT_EMPLOYEE_ACTIVE_LEASES_SQL = `
  SELECT count(*)::int AS "n"
    FROM "resource_lease" lease
    JOIN "orchestration_node_run" node_run
      ON node_run."id"::text = lease."holder_run_id"
   WHERE node_run."assigned_employee_id" = $1::uuid
     AND lease."expires_at" > $2
`;

/**
 * 第 ⑤ 步：把该员工名下（归属口径与 COUNT_EMPLOYEE_ACTIVE_LEASES_SQL 逐字一致）
 * 仍未过期的租约置过期。
 *
 * `resource_lease` **没有 status 列**：过期就是这个实体的真实语义——读面
 * `("expires_at" <= now()) AS "expired"`、续租/校验都只认这一列。所以停机写
 * `expires_at`，不删行：删行会抹掉「谁占过这个资源」的事实（fencing_token 的
 * 审计链也断在这里）。
 *
 * `LEAST($2, now())`：$2 是本次归档时刻（调用方传进来的应用时钟）。若应用时钟比
 * PG 慢一点点，直接写 $2 会让行在 PG 眼里仍然「没过期」，停机就白做一次；取两者
 * 较小值保证写完之后 `expired` 恒为真，代价只是时刻精确到两边较慢的那个钟。
 */
export const EXPIRE_EMPLOYEE_LEASES_SQL = `
  UPDATE "resource_lease" lease
     SET "expires_at" = LEAST($2::timestamptz, now()),
         "updated_at" = LEAST($2::timestamptz, now())
   WHERE lease."expires_at" > $2
     AND EXISTS (
       SELECT 1
         FROM "orchestration_node_run" node_run
        WHERE node_run."id"::text = lease."holder_run_id"
          AND node_run."assigned_employee_id" = $1::uuid
     )
  RETURNING lease."id"
`;

/**
 * 第 ⑦ 步：归档该员工名下仍 active 的 role / team 共享记忆。
 *
 * private / task 记忆归属具体使用者（owner_user_id / 线程 user_id），随人保留；
 * 这里只收口员工级共享记忆，与 privacy 匿名化的清理政策同一口径：共享知识只
 * 归档（status=archived，召回面已排除），不物理销毁。
 */
export const ARCHIVE_EMPLOYEE_MEMORIES_SQL = `
  UPDATE "memory"
     SET "status" = 'archived', "updated_at" = now()
   WHERE "employee_id" = $1::uuid
     AND "scope" IN ('role', 'team')
     AND "status" = 'active'
  RETURNING "id"
`;

/**
 * TypeORM postgres 的两种返回形状：SELECT / RETURNING 回行数组，其余写语句回
 * `[rows, affected]` 元组。租约那条 SQL 带 RETURNING，两种都要吃得下。
 */
function returnedRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray((result as unknown[])[0])) {
    return (result as unknown[])[0] as T[];
  }
  return (Array.isArray(result) ? result : []) as T[];
}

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
  /** 本次从在办迁到 blocked 的工作项行数（**没有改派**，只标「需要人接手」）。 */
  workItemsBlocked: number;
  /** 本次被置过期（expires_at 落到「已过期」）的租约行数。 */
  leasesReleased: number;
  /** 本次从 active 改成 revoked 的授权行数。 */
  grantsRevoked: number;
  /** 本次归档（active → archived）的该员工 role / team 共享记忆条数。 */
  memoriesArchived: number;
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
 * ## 七步（与 OffboardingChecklistDto 一一对应）
 * ① 值守章程 enabled → false；② 未决请示 needs_human → true；③ 委派
 * pending/accepted → cancelled（交接正文保留）；④ 在办工作项 → blocked
 * （**不自动改派**）；⑤ 名下租约 expires_at 置过期；⑥ active 授权 → revoked；
 * ⑦ 该员工 active 的 role / team 共享记忆归档（不 purge）。
 * 盘点面每个数字都能回指其中一步（`quotaLayers` 例外：停机**不删**配额层，只报数
 * 提示人工清理）。
 *
 * 文件边界（lead 收口）：delegation.service.ts / employee-decision.service.ts /
 * work-item.service.ts 归别人，本服务**不 import 它们**，直接对表做条件写——理由
 * 是停机是「批处理语义」，逐条走状态机反而会在「已 accepted」上被既有 CAS 拒掉；
 * 工作项那边更直接：状态机压根不允许 created / assigned / escalated / failed 一步
 * 跳到 blocked，只有停机这种批量语义要这么写。
 *
 * ## 依赖取法
 * EmployeeModule 的 TypeOrmModule.forFeature 是 lead 收口的文件，本切片不改
 * 它；跨域表（charter / decision / delegation / delegation_events / work_item /
 * employee_grant / employee_quota_layer）全部经 DataSource.getRepository 现取，
 * 与 employee-desk-read.service.ts 的既有口径一致（那里跨域读也是 raw SQL /
 * DataSource）。租约那张表连实体都不用：读面已经是 COUNT_EMPLOYEE_ACTIVE_LEASES_SQL
 * 的 raw SQL，置过期沿用同一套 join 口径才能保证「盘点说什么、停机就改什么」。
 * 代价：装配点只需要把本服务注册进 EmployeeModule.providers，不需要动 forFeature。
 * 审计走 `@Optional` 注入（EmployeeService 的先例），缺席或写失败只 warn。
 *
 * ## 幂等
 * 七步全部是**条件写**（谓词里带旧值），重复归档命中 0 行、不追加事件：
 *   ① enabled = true → false（并 version + 1，不与 PATCH 的 CAS 打架）；
 *   ② status = 'proposed' AND needs_human = false → needs_human = true；
 *   ③ status IN (pending, accepted) → cancelled，逐行带 version CAS，只有真正
 *      迁移成功的那行才追一条 cancel 事件；
 *   ④ 在办（去掉 blocked 自己）→ blocked，逐行 CAS；
 *   ⑤ expires_at > now → 置到「已过期」，已经过期的行不再命中；
 *   ⑥ status = 'active' → revoked；
 *   ⑦ scope IN (role, team) AND status = 'active' → archived。
 * 交接痕迹（审计行）只在这轮**真的改到了行**时才写，全 0 的一轮一个字节都不写。
 *
 * ## 原子性
 * 七步在一个事务里：要么全部停机，要么全不生效。事务失败时 archive 会 warn
 * 并继续——此时「归档员工不再跑值守」由 EmployeeDutyRunnerService 的
 * e.status = 'published' 过滤兜住（防御性双保险，见那里的注释）。
 * 审计在**事务提交之后**写：回滚的停机不该留下「交接已发生」的既成事实。
 */
@Injectable()
export class EmployeeOffboardingService {
  private readonly logger = new Logger(EmployeeOffboardingService.name);

  constructor(
    private readonly dataSource: DataSource,
    /**
     * 交接痕迹（`work_item.handoff_required` / `employee.offboard`）的写入口。
     *
     * `@Optional`：既有单测直装与裁剪装配缺席时降级为只打日志；EmployeeModule
     * 已经 import AuditModule（EmployeeService 就是这么拿的），所以装配点零改动。
     * 参数放在末位且带默认值——既有 `new EmployeeOffboardingService(dataSource)`
     * 调用点因此不用改。
     */
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 归档停机：关值守章程 → 请示转人工 → 委派全部取消（交接正文保留）
   * → 在办工作项停 blocked → 租约置过期 → 授权撤销。
   *
   * 员工不存在抛既有 EMPLOYEE_NOT_FOUND（与 EmployeeService.findById 同码同
   * 参数），避免调用方拿一个错 id 得到「全 0 成功」的假象。
   *
   * 交接痕迹（逐条 `work_item.handoff_required` + 一条 `employee.offboard` 汇总）
   * 在事务提交后写：与 DomainEventBus「落库之后再发」的时序契约同源。
   */
  async onArchive(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<OffboardingResult> {
    await this.requireEmployee(employeeId);

    const { result, handoff } = await this.dataSource.transaction(
      async (manager) => {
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

        // ── ④ 工作项：非终态 → blocked（只标「需要人接手」，不改派） ──────────
        const blocked = await this.blockOpenWorkItems(
          manager.getRepository(WorkItem),
          employeeId,
          now,
        );

        // ── ⑤ 租约：归属口径与盘点 SQL 同一批行，置过期不删行 ────────────────
        const leasesReleased = returnedRows<{ id: string }>(
          await manager.query(EXPIRE_EMPLOYEE_LEASES_SQL, [employeeId, now]),
        ).length;

        // ── ⑥ 授权：active → revoked（撤销时刻落 revoked_at） ────────────────
        const grantsRevoked = await this.revokeActiveGrants(
          manager.getRepository(EmployeeGrant),
          employeeId,
          now,
        );

        // ── ⑦ 共享记忆：active 的 role / team 记忆归档（不 purge） ───────────
        const memoriesArchived = returnedRows<{ id: string }>(
          await manager.query(ARCHIVE_EMPLOYEE_MEMORIES_SQL, [employeeId]),
        ).length;

        return {
          result: {
            employeeId,
            archivedAt: now.toISOString(),
            chartersDisabled: charters.affected ?? 0,
            decisionsMarkedNeedsHuman: decisions.affected ?? 0,
            delegationsCancelled: delegations.cancelled,
            delegationEventsAppended: delegations.events,
            workItemsBlocked: blocked.length,
            leasesReleased,
            grantsRevoked,
            memoriesArchived,
          },
          handoff: blocked,
        };
      },
    );

    // 事务已提交：这时的停机是既成事实，痕迹才允许落库（全 0 的一轮不写）。
    await this.recordHandoff(employeeId, result, handoff);
    return result;
  }

  /**
   * 只读盘点：归档前「这个人身上还挂着什么」。
   *
   * 每个数字与 onArchive 的七步副作用同口径（字段说明见
   * OffboardingChecklistDto）。不做任何写：读面被运营反复点也不产生副作用。
   *
   * `liveLeases` 与既有 `activeLeases` 同源同值（同一条 SQL）：前者是第 ⑤ 步的
   * 读面镜像，后者是既有五个数字里的那个名字，保留它只为不改动既有读面。
   * `quotaLayers` 只认 `scope='employee'` 这一层：user / node 层的 scope_id 是
   * 使用者与工位，跟员工没有物理外键，归不到这里（口径边界与租约那条一致）。
   */
  async checklist(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<OffboardingChecklistDto> {
    const employee = await this.requireEmployee(employeeId);

    const [
      openWorkItems,
      openDelegations,
      pendingDecisions,
      enabledCharters,
      activeGrants,
      quotaLayers,
    ] = await Promise.all([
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
      this.dataSource.getRepository(EmployeeGrant).count({
        where: { employeeId, status: "active" },
      }),
      this.dataSource.getRepository(EmployeeQuotaLayer).count({
        // scope_id 是 varchar，employee 层存小写 uuid（quota-layers.service 的
        // normalizeScopeId 就在 toLowerCase），这里必须跟着小写，否则永远 0。
        where: { scope: "employee", scopeId: employeeId.toLowerCase() },
      }),
    ]);

    const liveLeases = await this.countActiveLeases(employeeId, now);

    return {
      employeeId,
      status: employee.status,
      openWorkItems,
      openDelegations,
      pendingDecisions,
      enabledCharters,
      liveLeases,
      activeGrants,
      quotaLayers,
      activeLeases: liveLeases,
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

  /**
   * 第 ④ 步：在办工作项迁 `blocked`（**不自动改派**——改派是另一个决策，停机只负责
   * 把「这单没人了」标出来）。
   *
   * 三处非显然的口径：
   *  ① 逐行条件写而不是一次 `update(IN (...))`：只有谓词命中的行才算迁移，重复归档
   *     才不会给同一行再发一条 handoff 事件（与 cancelOpenDelegations 同款理由）。
   *  ② 源集合是 OPEN_WORK_ITEM_STATES 去掉 `blocked`（见 WORK_ITEM_STATES_TO_BLOCK）。
   *  ③ `blocked` 必须带 `sla_at`：迁移 1790000000233 的 CHECK 是
   *     `state NOT IN ('blocked','escalated') OR sla_at IS NOT NULL`，漏了它整条停机
   *     事务会被 DB 打回。已有 SLA 的行保持原值；没有的行把停机时刻当作「SLA 到此为止」
   *     （状态机 §3.3 明确允许已过期的 SLA）。
   *
   * 返回值带旧状态：事件里的 fromState 必须是真的那一格，不能一律写 running。
   */
  private async blockOpenWorkItems(
    workItems: Repository<WorkItem>,
    employeeId: string,
    now: Date,
  ): Promise<Array<{ id: string; fromState: WorkItemState }>> {
    const open = await workItems.find({
      where: { employeeId, state: In([...WORK_ITEM_STATES_TO_BLOCK]) },
      order: { id: "ASC" },
    });

    const blocked: Array<{ id: string; fromState: WorkItemState }> = [];
    for (const row of open) {
      // 旧状态与旧 SLA 在写之前取：事件里的 fromState 必须是**迁移前**那一格。
      const fromState = row.state;
      const slaAt = row.slaAt ?? now;
      const cas = await workItems.update(
        { id: row.id, state: fromState },
        { state: "blocked", slaAt },
      );
      if (!cas.affected) continue;
      blocked.push({ id: row.id, fromState });
    }
    return blocked;
  }

  /**
   * 第 ⑥ 步：active 授权 → revoked（只动 active，重复归档命中 0 行）。
   *
   * **分两趟**：先撤带 `parent_grant_id` 的子行，再撤根行。`employee_grant_narrowing_guard`
   * 是 BEFORE INSERT OR UPDATE 触发器，对带父行的那条要求「父行仍 active」；一次 UPDATE
   * 里若父行先被改到 revoked，子行那条就会以 ACF42 打回，整条停机事务回滚（UPDATE 的
   * 行顺序由执行计划决定，不能靠运气）。
   *
   * **已知边界（本轮不改别人的触发器）**：撤父行不会级联撤子行，所以库里可能存在「子行
   * active 而父行 revoked」的存量行；这类行**任何** UPDATE 都会被同一条触发器打回
   * （授权到期清扫那条路径也一样）。真撞上时按既有失败语义处理：整条停机事务回滚、
   * EmployeeService.archive 只 warn，员工状态照旧归档——问题会以「停机没生效」的形式
   * 暴露出来，而不是静默留下一张 active 授权。
   *
   * 理由 `employee_archived` **不落本表**：`employee_grant` 没有理由列（
   * `dto/employee-grant.dto.ts` 明确「审计 detail，不落库」），机器原因写进审计
   * （见 recordHandoff）。实体上能表达的就这两列——status 与 revoked_at。
   */
  private async revokeActiveGrants(
    grants: Repository<EmployeeGrant>,
    employeeId: string,
    now: Date,
  ): Promise<number> {
    const children = await grants.update(
      { employeeId, status: "active", parentGrantId: Not(IsNull()) },
      { status: "revoked", revokedAt: now },
    );
    const roots = await grants.update(
      { employeeId, status: "active", parentGrantId: IsNull() },
      { status: "revoked", revokedAt: now },
    );
    return (children.affected ?? 0) + (roots.affected ?? 0);
  }

  /**
   * 交接痕迹（事务提交后 best-effort 写）：
   *  · 每个真的从在办迁到 `blocked` 的工作项一条 `work_item.handoff_required`；
   *  · 这轮只要改到了行，再补一条 `employee.offboard` 汇总（机器原因在这里）。
   *
   * 全 0 的一轮**一个字节都不写**——「第二次零写」因此对整个库成立，而不只是三张
   * 业务表；「又归档了一次」这件事由 EmployeeService 的 `employee.archive` 记录，
   * 这里不重复记账。
   */
  private async recordHandoff(
    employeeId: string,
    result: OffboardingResult,
    handoff: Array<{ id: string; fromState: WorkItemState }>,
  ): Promise<void> {
    for (const item of handoff) {
      await this.writeAudit({
        action: WORK_ITEM_HANDOFF_REQUIRED_ACTION,
        resource: "work_item",
        resourceId: item.id,
        detail: {
          employeeId,
          fromState: item.fromState,
          toState: "blocked",
          reason: EMPLOYEE_ARCHIVED_REASON,
        },
      });
    }

    const changedRows =
      result.chartersDisabled +
      result.decisionsMarkedNeedsHuman +
      result.delegationsCancelled +
      result.workItemsBlocked +
      result.leasesReleased +
      result.grantsRevoked +
      result.memoriesArchived;
    if (changedRows === 0) return;

    await this.writeAudit({
      action: EMPLOYEE_OFFBOARD_AUDIT_ACTION,
      resource: "employee",
      resourceId: employeeId,
      detail: {
        reason: EMPLOYEE_ARCHIVED_REASON,
        archivedAt: result.archivedAt,
        chartersDisabled: result.chartersDisabled,
        decisionsMarkedNeedsHuman: result.decisionsMarkedNeedsHuman,
        delegationsCancelled: result.delegationsCancelled,
        delegationEventsAppended: result.delegationEventsAppended,
        workItemsBlocked: result.workItemsBlocked,
        leasesReleased: result.leasesReleased,
        grantsRevoked: result.grantsRevoked,
        memoriesArchived: result.memoriesArchived,
      },
    });
  }

  /** 审计 best-effort：缺席（单测直装 / 裁剪装配）或写失败都不回灌归档主链。 */
  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: payload.action,
        resource: payload.resource,
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `offboarding audit skipped (${payload.action} ${payload.resourceId}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 有效租约数（口径与边界见 COUNT_EMPLOYEE_ACTIVE_LEASES_SQL 的注释）。 */
  private async countActiveLeases(
    employeeId: string,
    now: Date,
  ): Promise<number> {
    const rows = returnedRows<{ n: number | string }>(
      await this.dataSource.query(COUNT_EMPLOYEE_ACTIVE_LEASES_SQL, [
        employeeId,
        now,
      ]),
    );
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
