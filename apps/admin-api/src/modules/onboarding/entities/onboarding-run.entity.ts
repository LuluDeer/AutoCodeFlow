import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { OnboardingRunStatus } from "../onboarding.constants";

/**
 * 实例清单项（onboarding_runs.items JSONB 元素）。
 *
 * 与模板项的区别：模板项只带 dueOffsetDays（相对偏移，模板可复用）；实例项
 * 在创建时把偏移算成**绝对时间** dueAt（ISO8601 字符串，缺省 null），并补
 * done / doneAt / note 三项进度字段。
 *
 * 时间一律存 ISO 字符串而不是 Date：jsonb 内的 Date 经 TypeORM 往返会退化成
 * 字符串，显式存字符串让读写两侧形状一致（前端也直接吃 ISO）。key 在单个
 * 实例内唯一，作为清单项的稳定定位锚点（PATCH /runs/:id/items/:key）。
 */
export interface OnboardingRunItem {
  key: string;
  title: string;
  description: string | null;
  ownerRole: string | null;
  /** 模板自 startedAt 起算的自然日偏移（保留原值，便于解释 dueAt 来源）。 */
  dueOffsetDays: number | null;
  /** startedAt + dueOffsetDays 算出的绝对截止时间（ISO8601 / null）。 */
  dueAt: string | null;
  done: boolean;
  /** 勾选完成时刻（ISO8601）；done=false 时恒为 null（取消勾选即清空）。 */
  doneAt: string | null;
  note: string | null;
}

/**
 * 入职清单实例（onboarding_runs，迁移 1790000000297）。
 *
 * 一行 = 给某位新员工实例化的一套入职清单：
 *  - employeeUserId / managerUserId 与 users.id 同值但按 varchar(64) 存
 *    （与 W6-1 委托同口径，兼容未来外部目录主体）；读写按当前 JWT 用户隔离；
 *  - status 值域 active | completed | cancelled（CHECK 约束同口径）；
 *    completed / cancelled 为终态，清单项不再可改；
 *  - dueAt = 清单项 dueAt 的最大值（整套入职的收口期限），无带期限项则 null。
 */
@Entity("onboarding_runs")
@Index("idx_onboarding_runs_employee_status", ["employeeUserId", "status"])
@Index("idx_onboarding_runs_manager_status", ["managerUserId", "status"])
export class OnboardingRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 来源模板（onboarding_templates.id，迁移内 ON DELETE RESTRICT）。 */
  @Column({ type: "uuid" })
  templateId: string;

  /** 入职员工用户 id（users.id 同值）。 */
  @Column({ type: "varchar", length: 64 })
  employeeUserId: string;

  /** 直属主管用户 id（可空 = 未指定主管）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  managerUserId: string | null;

  @Column({ type: "varchar", length: 16, default: "active" })
  status: OnboardingRunStatus;

  /** 清单起始时刻（dueOffsetDays 的起算锚点）。 */
  @Column({ type: "timestamptz" })
  startedAt: Date;

  /** 整套清单的收口期限（项 dueAt 的最大值，可空）。 */
  @Column({ type: "timestamptz", nullable: true })
  dueAt: Date | null;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  items: OnboardingRunItem[];

  @Column({ type: "timestamptz", nullable: true })
  completedAt: Date | null;

  /** 创建人用户 id（HR / 主管 / 管理员）。 */
  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
