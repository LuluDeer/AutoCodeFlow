import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** `employee_decision.kind`（迁移 1790000000232 的 `chk_employee_decision_kind`）。 */
export type EmployeeDecisionKind = "fact" | "strategy";

/** `employee_decision.status`（`chk_employee_decision_status`）。 */
export type EmployeeDecisionStatus =
  "proposed" | "decided" | "applied" | "superseded";

/**
 * `employee_decision.decided_by`（`chk_employee_decision_decided_by`）。
 *
 * P3-B：`manager` = L2 主管替直接下属 L1 裁决（与 brain 主脑 / human 人工
 * 三态互不混译）。
 */
export type EmployeeDecisionDecidedBy = "brain" | "human" | "manager";

/** 裁决候选项（任务书 §2.2：`[{key,label,impact}]`，至少 2 项、key 唯一）。 */
export interface EmployeeDecisionOption {
  key: string;
  label: string;
  impact: string;
}

/**
 * `options` jsonb 列的内部信封。
 *
 * 任务书 §2.2 的 DDL 冻结为 16 列，**没有 evidence 列**，但 §3.3 的
 * `raise_decision` 工具接受 `evidence?`、§4.2 的响应契约含 `evidence`，且 §5.3
 * 要求主脑把 evidence 一起送进模型。为不新增第二列/第二个迁移，evidence 与
 * options 一起存进这一列：
 *
 * - 无 evidence ⇒ 仍写**纯数组**（与 §2.2 文档形状逐字一致）；
 * - 有 evidence ⇒ 写 `{v:1, options:[...], evidence:[...]}`。
 *
 * 读面由 `normalizeDecisionPayload()` 统一归一，**API 永远返回纯数组**
 * （`options` / `evidence` 两个字段），前端不必感知信封。
 */
export interface EmployeeDecisionPayload {
  v: 1;
  options: EmployeeDecisionOption[];
  evidence: string[];
}

/**
 * `employee_decision` 表：主脑对事实/策略冲突的判定（P1 S2）。
 *
 * 一行 = 一次「待裁决 → 裁决」的事实。`clone_id` / `thread_id` 可空且
 * `ON DELETE SET NULL`：删分身/会话不应删掉裁决历史。`needs_human` 是
 * fail-closed 标记：AI 置信不足、JSON 不合法或红档时保持 `proposed` 并置 true，
 * 只能由人工 resolve/override 收敛。
 *
 * 索引只在迁移 1790000000232 的 DDL 声明，实体不挂 `@Index`——与
 * `employee.entity.ts` / `agent-thread.entity.ts` 同款取舍，避免 index-drift
 * 守卫把「属性路径 vs 物理列名」误判成漂移。
 */
@Entity("employee_decision")
export class EmployeeDecision {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "thread_id", type: "uuid", nullable: true })
  threadId: string | null;

  @Column({ name: "kind", type: "varchar", length: 16 })
  kind: EmployeeDecisionKind;

  @Column({ name: "subject_type", type: "varchar", length: 32 })
  subjectType: string;

  @Column({ name: "subject_id", type: "varchar", length: 128 })
  subjectId: string;

  @Column({ name: "question", type: "text" })
  question: string;

  /** 见 `EmployeeDecisionPayload`：纯数组或 `{v,options,evidence}` 信封。 */
  @Column({
    name: "options",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  options: EmployeeDecisionOption[] | EmployeeDecisionPayload;

  @Column({ name: "chosen", type: "varchar", length: 128, nullable: true })
  chosen: string | null;

  @Column({ name: "rationale", type: "text", nullable: true })
  rationale: string | null;

  @Column({
    name: "policy_version",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  policyVersion: string | null;

  @Column({ name: "status", type: "varchar", length: 16, default: "proposed" })
  status: EmployeeDecisionStatus;

  @Column({ name: "decided_by", type: "varchar", length: 16, nullable: true })
  decidedBy: EmployeeDecisionDecidedBy | null;

  @Column({ name: "needs_human", type: "boolean", default: false })
  needsHuman: boolean;

  @Column({ name: "sla_at", type: "timestamptz", nullable: true })
  slaAt: Date | null;

  /**
   * 升级链：接管人的员工 id（迁移 1790000000365）。
   *
   * `null` 有两种含义，靠 `escalatedAt` 区分：
   *  - `escalatedAt === null` ⇒ 尚未升级（自动裁决链仍然有效）；
   *  - `escalatedAt !== null && escalatedTo === null` ⇒ 已升级但**没有主管**
   *    （走 `needsHuman`，人工接管）。
   */
  @Column({ name: "escalated_to_employee_id", type: "uuid", nullable: true })
  escalatedToEmployeeId: string | null;

  /**
   * 升级动作发生的时刻；**同时是幂等闸**——超时扫描与条件写都带
   * `escalated_at IS NULL`，重复 sweep 不会重复建单。
   */
  @Column({ name: "escalated_at", type: "timestamptz", nullable: true })
  escalatedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;
}
