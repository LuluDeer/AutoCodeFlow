import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/** 运行结果状态封闭枚举（与迁移 CHECK 约束、查询过滤白名单同口径）。 */
export const PERSONAL_AUTOMATION_RUN_STATUSES = [
  "ok",
  "failed",
  "skipped",
] as const;
export type PersonalAutomationRunStatus =
  (typeof PERSONAL_AUTOMATION_RUN_STATUSES)[number];

/**
 * 个人自动化运行记录（`personal_automation_runs`，迁移 1790000000313，
 * 1790000000381 新增 `sessionId`）。
 *
 * 一行 = 规则的一次执行（手动 run 或 dispatchEvent 命中）。归属冗余存
 * `ownerUserId`，便于「当前用户全部运行记录」分页按 owner 直接过滤。
 * `detail` 为简短结果说明（成功 `recorded` / `notified`，失败为原因摘要，
 * 上限 500 字符）；`payload` 为触发事件载荷（手动执行为 `{ source: "manual" }`）。
 * `sessionId` 仅 `run_employee` 动作成功创建数字员工会话时写入
 * （`agent_sessions.id` 同为 uuid，不建外键）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("personal_automation_runs")
@Index("idx_personal_automation_runs_automation_created", [
  "automationId",
  "createdAt",
])
@Index("idx_personal_automation_runs_owner_created", [
  "ownerUserId",
  "createdAt",
])
export class PersonalAutomationRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  automationId: string;

  @Column({ type: "varchar", length: 64 })
  ownerUserId: string;

  @Column({ type: "varchar", length: 32 })
  triggerType: string;

  @Column({ type: "varchar", length: 32 })
  actionType: string;

  @Column({ type: "varchar", length: 16 })
  status: PersonalAutomationRunStatus;

  @Column({ type: "varchar", length: 500, nullable: true })
  detail: string | null;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  /** `run_employee` 动作创建的数字员工会话 id（与 agent_sessions.id 同为 uuid）。 */
  @Column({ type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ type: "timestamptz", default: () => "now()" })
  startedAt: Date;

  @Column({ type: "timestamptz", default: () => "now()" })
  finishedAt: Date;

  @Column({ type: "timestamptz", default: () => "now()" })
  createdAt: Date;
}
