import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 事故等级（与迁移 333 `chk_incident_postmortems_severity` 同值域）。 */
export const INCIDENT_POSTMORTEM_SEVERITIES = ["sev1", "sev2", "sev3"] as const;
export type IncidentPostmortemSeverity =
  (typeof INCIDENT_POSTMORTEM_SEVERITIES)[number];

/** 复盘状态（与迁移 333 `chk_incident_postmortems_status` 同值域）。 */
export const INCIDENT_POSTMORTEM_STATUSES = [
  "draft",
  "review",
  "published",
] as const;
export type IncidentPostmortemStatus =
  (typeof INCIDENT_POSTMORTEM_STATUSES)[number];

/** 行动项状态（在 `actionItems` jsonb 内自约束，不新建任务系统）。 */
export const INCIDENT_POSTMORTEM_ACTION_ITEM_STATUSES = [
  "open",
  "in_progress",
  "done",
  "cancelled",
] as const;
export type IncidentActionItemStatus =
  (typeof INCIDENT_POSTMORTEM_ACTION_ITEM_STATUSES)[number];

/** 时间线条目：证据按时间顺序回答「发生了什么」。 */
export interface IncidentTimelineEntry {
  at: string;
  event: string;
  evidence?: string | null;
}

/** 根因条目：机制 + 安全网为何失效（R13 复盘口径的结构化投影）。 */
export interface IncidentRootCause {
  mechanism: string;
  whyGuardrailsFailed: string;
  category?: string | null;
}

/** 新增护栏条目：确保同类问题下次明确报错或被拦住。 */
export interface IncidentGuardrail {
  title: string;
  detail?: string | null;
  kind?: string | null;
}

/** 行动项：仅在复盘内流转，`linkedTaskId` 可挂既有任务 id。 */
export interface IncidentActionItem {
  itemId: string;
  title: string;
  owner: string;
  dueAt: string | null;
  status: IncidentActionItemStatus;
  linkedTaskId?: string | null;
}

/**
 * `incident_postmortems` 表：事故复盘正文与行动项。
 *
 * 列口径：camelCase 直落 PG；索引同时在实体与迁移 333 声明，两处逐字一致。
 * `createdByUserId` 是 varchar(64) 快照（兼容内部用户 id / 值班账号标识），
 * 不建外键，历史复盘在用户清理后仍可读。
 */
@Entity("incident_postmortems")
@Index("idx_incident_postmortems_status_createdAt", ["status", "createdAt"])
@Index("idx_incident_postmortems_severity_createdAt", ["severity", "createdAt"])
export class IncidentPostmortem {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "varchar", length: 16 })
  severity: IncidentPostmortemSeverity;

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: IncidentPostmortemStatus;

  @Column({ type: "text", nullable: true })
  summary: string | null;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  timeline: IncidentTimelineEntry[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  rootCauses: IncidentRootCause[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  guardrails: IncidentGuardrail[];

  /** 既有任务 id 快照列表；不建任务、不校验任务表存在性。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  linkedTaskIds: string[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  actionItems: IncidentActionItem[];

  @Column({
    name: "createdByUserId",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  createdByUserId: string | null;

  @Column({ name: "publishedAt", type: "timestamptz", nullable: true })
  publishedAt: Date | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
