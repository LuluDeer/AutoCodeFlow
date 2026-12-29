import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * R40-S4 内部委派状态机（DB CHECK 同值，迁移 1790000000261）：
 *
 * ```text
 * pending ──accept──▶ accepted ──complete──▶ completed
 *   │                   │
 *   ├──reject──▶ rejected
 *   └──cancel──▶ cancelled
 * ```
 *
 * 精简五态；`returned`（退回）不在第一批开放，`returnReason` 列预留。
 */
export type DelegationStatus =
  "pending" | "accepted" | "completed" | "rejected" | "cancelled";

/** 冻结的委派状态值域（与迁移 CHECK 同值）。 */
export const DELEGATION_STATUSES = [
  "pending",
  "accepted",
  "completed",
  "rejected",
  "cancelled",
] as const satisfies readonly DelegationStatus[];

/**
 * 在办（未收尾）委派状态：`pending` / `accepted`；`completed` / `rejected` /
 * `cancelled` 为终态，不计入在办背压计数。
 *
 * 与 `employee-offboarding.service.ts` 导出的 `OPEN_DELEGATION_STATUSES` 同源同值；
 * 两侧都只判「非终态」，改动状态机时必须同步。
 */
export const OPEN_DELEGATION_STATUSES = [
  "pending",
  "accepted",
] as const satisfies readonly DelegationStatus[];

/**
 * 显式派发链路状态（W3-4，与迁移 1790000000274 CHECK 同值）：
 *  - `pending_dispatch`：已 accepted，等待派发（初始态）；
 *  - `dispatching`：CAS 抢占中，另一请求正在派发；
 *  - `dispatched`：编排 run + 根 node_run 已落库并移交编排引擎；
 *  - `dispatch_failed`：派发失败（可重试），错误摘要见 `dispatchLastError`。
 */
export type DelegationDispatchStatus =
  "pending_dispatch" | "dispatching" | "dispatched" | "dispatch_failed";

/** 冻结的派发状态值域（与迁移 CHECK 同值）。 */
export const DELEGATION_DISPATCH_STATUSES = [
  "pending_dispatch",
  "dispatching",
  "dispatched",
  "dispatch_failed",
] as const satisfies readonly DelegationDispatchStatus[];

/**
 * `employee_delegation` 表：租户内 / 平台内员工间的内部委派记录（S6）。
 *
 * 与对外 A2A 协议（`a2a/`）完全解耦：本表只记录「委派方员工 → 接收方员工 +
 * 交接上下文 + 状态留痕」，执行仍落到既有 `work_item`；委派本身不授予新权限。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与 `work-item.entity.ts` 同款取舍，
 * 避免 TypeORM 属性路径名与物理列名双份漂移）。
 */
@Entity("employee_delegations")
export class EmployeeDelegation {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 委派方员工（事从谁手里交出去）。 */
  @Column({ name: "from_employee_id", type: "uuid" })
  fromEmployeeId: string;

  /** 接收方员工（交给谁跟进）。 */
  @Column({ name: "to_employee_id", type: "uuid" })
  toEmployeeId: string;

  /** 发起人（对该 fromEmployee 持有效 grant 的使用者；ADMIN 亦可）。users.id 为 int。 */
  @Column({ name: "from_user_id", type: "int" })
  fromUserId: number;

  /**
   * 链根委派单 id（迁移 1790000000363 回填 `root_id = id`）；链根行等于自身 id。
   *
   * 链内回环判重的**范围键**：判「同一段交接是否在链里重复出现」必须以一条链为
   * 范围，否则跨链的合法重复会被误杀。列可空是 DDL 事实（回填前无值），
   * 新写入恒有值。
   */
  @Column({ name: "root_id", type: "uuid", nullable: true })
  rootId: string | null;

  /**
   * 链内层级（含链根为 1）。业务上限 `MAX_DELEGATION_DEPTH`=3；
   * DB CHECK 放宽到 1..8 作外层栅栏（见迁移 1790000000363 的注释）。
   */
  @Column({ name: "depth", type: "int", default: 1 })
  depth: number;

  /** 链上直接前驱委派单 id；链根为 NULL（自引用外键，RESTRICT）。 */
  @Column({ name: "parent_delegation_id", type: "uuid", nullable: true })
  parentDelegationId: string | null;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** 交接上下文 / 背景说明，必填，上限 4000 字符。 */
  @Column({ name: "handoff_note", type: "text" })
  handoffNote: string;

  /** 期望产出（可空）。 */
  @Column({ name: "expected_outcome", type: "text", nullable: true })
  expectedOutcome: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: DelegationStatus;

  /** 接受后创建的 `work_item.id`；pending/rejected/cancelled 阶段为 NULL。 */
  @Column({ name: "work_item_id", type: "uuid", nullable: true })
  workItemId: string | null;

  /** 最后一次裁决（accept/reject/complete）的使用者 id。 */
  @Column({ name: "decided_by_user_id", type: "int", nullable: true })
  decidedByUserId: number | null;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  /** 拒绝原因（status=rejected 时必填）。 */
  @Column({ name: "reject_reason", type: "text", nullable: true })
  rejectReason: string | null;

  /** 退回原因（预留；第一批不开放 returned 态）。 */
  @Column({ name: "return_reason", type: "text", nullable: true })
  returnReason: string | null;

  /** 期望截止时间（可空；透传到接受后创建的 work_item.dueAt）。 */
  @Column({ name: "due_at", type: "timestamptz", nullable: true })
  dueAt: Date | null;

  /** 显式派发链路状态（W3-4）。 */
  @Column({
    name: "dispatch_status",
    type: "varchar",
    length: 32,
    default: "pending_dispatch",
  })
  dispatchStatus: DelegationDispatchStatus;

  /** 委派工作项启动的编排 `orchestration_run.id`；未派发为 NULL。 */
  @Column({ name: "orchestration_run_id", type: "uuid", nullable: true })
  orchestrationRunId: string | null;

  /** 根节点实例 `orchestration_node_run.id`；未派发为 NULL。 */
  @Column({ name: "node_run_id", type: "uuid", nullable: true })
  nodeRunId: string | null;

  /** 最近一次成功派发时刻；未派发为 NULL。 */
  @Column({ name: "dispatched_at", type: "timestamptz", nullable: true })
  dispatchedAt: Date | null;

  /** 最近一次派发失败的脱敏摘要（截断 500 字符）；成功为 NULL。 */
  @Column({
    name: "dispatch_last_error",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  dispatchLastError: string | null;

  /** 委派交接附带的交付物 id 列表（W46-6；默认空数组）。 */
  @Column({
    name: "deliverable_ids",
    type: "jsonb",
    nullable: true,
    default: () => "'[]'::jsonb",
  })
  deliverableIds: string[] | null;

  /** 委派交接结构化 JSON 上下文（W46-6；默认空对象）。 */
  @Column({
    name: "structured_context",
    type: "jsonb",
    nullable: true,
    default: () => "'{}'::jsonb",
  })
  structuredContext: Record<string, unknown> | null;

  /** 发起本次委派的源会话 id（W46-6；可空）。 */
  @Column({ name: "source_session_id", type: "uuid", nullable: true })
  sourceSessionId: string | null;

  /** 委派链一键固化生成的编排图 id（W46-6；防重复固化并便于跳转）。 */
  @Column({ name: "saved_graph_id", type: "uuid", nullable: true })
  savedGraphId: string | null;

  /**
   * 圆桌决议行动项来源（迁移 1790000000455；仅「圆桌转为委派」写入，可空）。
   * 项目 + 房间 + 行动项三元组由部分唯一索引保证幂等（见迁移 DDL）。
   */
  @Column({ name: "roundtable_project_id", type: "uuid", nullable: true })
  roundtableProjectId: string | null;

  /** 来源圆桌房间 id（可空；外键 ON DELETE SET NULL）。 */
  @Column({ name: "roundtable_room_id", type: "uuid", nullable: true })
  roundtableRoomId: string | null;

  /** 行动项来源发言 id（可空；外键 ON DELETE SET NULL）。 */
  @Column({ name: "roundtable_turn_id", type: "uuid", nullable: true })
  roundtableTurnId: string | null;

  /** Decision Minutes 内的行动项 id（如 `act-1`；可空）。 */
  @Column({
    name: "roundtable_action_item_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  roundtableActionItemId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  /** 乐观锁：每次条件写 version+1，CAS 谓词带旧 version。 */
  @Column({ name: "version", type: "int", default: 1 })
  version: number;
}
