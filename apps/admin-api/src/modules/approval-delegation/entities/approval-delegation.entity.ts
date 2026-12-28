import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 统一审批具体来源（不含 `all` 通配符）。
 *
 * 审批中心（`APPROVAL_CENTER_SOURCES`）、SLA 规则（`APPROVAL_RULE_SOURCES`）与
 * 外出委托（`APPROVAL_DELEGATION_SOURCES`）共用本事实源，防止三处清单漂移。
 *
 * `employee_decision` = 员工裁决请示（迁移 1790000000366 把它追加进
 * `chk_approval_delegations_source`）：请示超时升级到主管后，主管可以按
 * 这一类来源把代办委托出去，与 `agent_approval` / `employee_grant_request`
 * 并列。新增值必须同时改**迁移里的 CHECK**，否则写入时是 23514 而不是
 * 校验错误。
 */
export const APPROVAL_SOURCES = [
  "agent_approval",
  "employee_grant_request",
  "employee_decision",
] as const;

export type ApprovalSource = (typeof APPROVAL_SOURCES)[number];

/** 委托来源：`all` = 覆盖全部已接入审批来源。 */
export const APPROVAL_DELEGATION_SOURCES = [
  "all",
  ...APPROVAL_SOURCES,
] as const;

export type ApprovalDelegationSource =
  (typeof APPROVAL_DELEGATION_SOURCES)[number];

/** 前端展示用的派生状态（不落库，按当前时刻计算）。 */
export type ApprovalDelegationStatus =
  "active" | "scheduled" | "expired" | "disabled";

/**
 * 审批外出委托（`approval_delegations`，迁移 1790000000295）。
 *
 * 一行 = 委托人在 [`startsAt`, `endsAt`) 内把 `sourceScope` 范围的审批待办
 * 委托给受托人。办理口径：
 *  - `delegatorUserId` / `delegateUserId` 与 `users.id`（integer）同值但按
 *    varchar(64) 存（兼容未来机器主体 / 外部目录 id）；
 *  - 读 / 改 / 删只认 JWT 当前用户（或 ADMIN），越权一律 404；
 *  - `lastNotifiedAt` 是提醒节流锚点，由 cron 与手动 notify 共同刷新。
 */
@Entity("approval_delegations")
@Index("idx_approval_delegations_delegate_window", [
  "delegateUserId",
  "startsAt",
  "endsAt",
])
@Index("idx_approval_delegations_delegator", ["delegatorUserId"])
export class ApprovalDelegation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 委托人（审批人）用户 id。 */
  @Column({ type: "varchar", length: 64 })
  delegatorUserId: string;

  /** 受托人（代办人）用户 id。 */
  @Column({ type: "varchar", length: 64 })
  delegateUserId: string;

  /** 委托来源范围（CHECK 约束与 `APPROVAL_DELEGATION_SOURCES` 同口径）。 */
  @Column({ type: "varchar", length: 32, default: "all" })
  sourceScope: ApprovalDelegationSource;

  @Column({ type: "timestamptz" })
  startsAt: Date;

  @Column({ type: "timestamptz" })
  endsAt: Date;

  /** 委托说明（请假 / 出差事由，可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  reason: string | null;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 最近一次自动 / 手动提醒受托人的时刻。 */
  @Column({ type: "timestamptz", nullable: true })
  lastNotifiedAt: Date | null;

  /** 创建人（ADMIN 代建时与 `delegatorUserId` 可能不同）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
