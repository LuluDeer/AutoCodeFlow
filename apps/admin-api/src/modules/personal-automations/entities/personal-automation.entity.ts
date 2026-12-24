import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 触发类型封闭枚举（与迁移 CHECK 约束、DTO / 服务白名单同口径）。 */
export const PERSONAL_AUTOMATION_TRIGGER_TYPES = [
  "task_failed",
  "approval_pending",
  "mention",
  "schedule",
  "manual",
] as const;
export type PersonalAutomationTriggerType =
  (typeof PERSONAL_AUTOMATION_TRIGGER_TYPES)[number];

/** 动作类型封闭枚举（与迁移 CHECK 约束、服务白名单同口径）。 */
export const PERSONAL_AUTOMATION_ACTION_TYPES = ["notify", "record"] as const;
export type PersonalAutomationActionType =
  (typeof PERSONAL_AUTOMATION_ACTION_TYPES)[number];

/**
 * 触发配置（只存不调度）。
 *
 * - `task_failed`：可选 `taskId` / `projectId`；
 * - `approval_pending`：可选 `projectId`；
 * - `mention`：可选 `keyword`；
 * - `schedule`：必填严格 5 字段 cron（分 时 日 月 周，`computeNextCronRun`
 *   计算下次落点，`PersonalAutomationScheduleService` 每分钟认领执行）；
 * - `manual`：无必填字段。
 *
 * 所有触发类型均可配 `cooldownMs`（0–300000 毫秒）覆盖 `dispatchEvent` 的默认冷却。
 */
export interface PersonalAutomationTriggerConfig {
  taskId?: string;
  projectId?: string;
  cron?: string;
  keyword?: string;
  cooldownMs?: number;
}

/** 动作配置：`notify` 用 title/body；`record` 为空对象。 */
export interface PersonalAutomationActionConfig {
  title?: string;
  body?: string;
}

/**
 * 个人自动化规则（`personal_automations`，迁移 1790000000313）。
 *
 * 一行 = 某用户的一条「当…则…」规则。归属强约束在 `ownerUserId`
 * （varchar(64)，与 JWT 用户 id 的字符串形态比较）；全部读 / 写按 owner
 * 过滤，越权访问他人规则一律 404（不泄露存在性）。
 *
 * `triggerConfig` / `actionConfig` 为 jsonb，当前仅存配置不调度；`runCount`
 * 与 `lastRunAt` 在每次执行后以原子条件写更新（`runCount = runCount + 1`）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("personal_automations")
@Index("idx_personal_automations_owner_created", ["ownerUserId", "createdAt"])
@Index("idx_personal_automations_owner_enabled_trigger", [
  "ownerUserId",
  "enabled",
  "triggerType",
])
export class PersonalAutomation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 160 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  /** 规则所有者（JWT 用户 id 字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  ownerUserId: string;

  @Column({ type: "varchar", length: 32 })
  triggerType: PersonalAutomationTriggerType;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  triggerConfig: PersonalAutomationTriggerConfig;

  @Column({ type: "varchar", length: 32 })
  actionType: PersonalAutomationActionType;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  actionConfig: PersonalAutomationActionConfig;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @Column({ type: "timestamptz", nullable: true })
  lastRunAt: Date | null;

  @Column({ type: "int", default: 0 })
  runCount: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
