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
  "webhook",
] as const;
export type PersonalAutomationTriggerType =
  (typeof PERSONAL_AUTOMATION_TRIGGER_TYPES)[number];

/** 动作类型封闭枚举（与迁移 CHECK 约束、服务白名单同口径）。 */
export const PERSONAL_AUTOMATION_ACTION_TYPES = [
  "notify",
  "record",
  "run_employee",
  "run_task",
] as const;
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
 * - `webhook`：无必填字段（入站令牌经 `POST /:id/webhook-token/rotate` 单独轮换）；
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
  /**
   * 员工会话定时（迁移 1790000000456）：到期回流到原会话的 prompt。
   * 仅 `employeeSessionId` 非空的规则使用；人建规则不会写入。
   */
  prompt?: string;
  /**
   * 创建时冻结的会话/项目归属快照（展示与审计用，不参与调度判据）。
   */
  employeeScheduleSnapshot?: {
    sessionId: string;
    sessionKind: string | null;
    employeeId: string | null;
    projectId: string | null;
    capturedAt: string;
  };
}

/**
 * 动作配置：
 * - `notify`：`title` / `body`；
 * - `record`：空对象；
 * - `run_employee`：`employeeId` + `promptTemplate`（≤4000 字，支持
 *   `{{event.*}}` 事件变量）+ 可选 `notifySummary`；
 * - `run_task`：`taskId`。
 */
export interface PersonalAutomationActionConfig {
  title?: string;
  body?: string;
  employeeId?: string;
  promptTemplate?: string;
  taskId?: string;
  notifySummary?: boolean;
}

/**
 * 个人自动化规则（`personal_automations`，迁移 1790000000313，
 * 1790000000381 扩展动作 / 触发值域与入站 Webhook 令牌列）。
 *
 * 一行 = 某用户的一条「当…则…」规则。归属强约束在 `ownerUserId`
 * （varchar(64)，与 JWT 用户 id 的字符串形态比较）；全部读 / 写按 owner
 * 过滤，越权访问他人规则一律 404（不泄露存在性）。
 *
 * `triggerConfig` / `actionConfig` 为 jsonb；`runCount` 与 `lastRunAt` 在每次
 * 执行后以原子条件写更新（`runCount = runCount + 1`）。
 *
 * `webhookTokenHash` 存 sha256 十六进制（64 字符），`webhookTokenPrefix` 只存
 * 令牌前缀用于展示；明文令牌仅在轮换响应返回一次，不落库。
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

  /**
   * 员工会话回流绑定（迁移 1790000000456）：非 NULL = 该规则由员工在其会话内
   * 创建，到期把 `triggerConfig.prompt` 送回同一会话而不新建会话；NULL = 现有
   * 人建/简报自动化语义不变。列名 snake_case 与迁移 DDL 一致；索引只在 DDL
   * 声明（不挂 @Index，避免属性名与物理列名在 index-drift 守卫里错配）。
   */
  @Column({ name: "employee_session_id", type: "uuid", nullable: true })
  employeeSessionId: string | null;

  @Column({ type: "varchar", length: 32 })
  triggerType: PersonalAutomationTriggerType;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  triggerConfig: PersonalAutomationTriggerConfig;

  @Column({ type: "varchar", length: 32 })
  actionType: PersonalAutomationActionType;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  actionConfig: PersonalAutomationActionConfig;

  @Column({ type: "varchar", length: 64, nullable: true })
  webhookTokenHash: string | null;

  @Column({ type: "varchar", length: 16, nullable: true })
  webhookTokenPrefix: string | null;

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
