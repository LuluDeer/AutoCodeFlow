import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import { MeetingNote } from "./meeting-note.entity";

/** 结构化结论条目（决议 / 风险 / 负责人 / 后续步骤共用）。 */
export interface MeetingConclusionItem {
  text: string;
  ownerUserId?: string | null;
  dueAt?: string | null;
}

/** 风险条目（可附严重度）。 */
export interface MeetingConclusionRisk extends MeetingConclusionItem {
  severity?: "low" | "medium" | "high";
}

/** 风险严重度白名单（与 DTO / 规则提取同口径）。 */
export const MEETING_CONCLUSION_SEVERITIES = ["low", "medium", "high"] as const;
export type MeetingConclusionSeverity =
  (typeof MEETING_CONCLUSION_SEVERITIES)[number];

/** 字段/条目长度上限（与 DTO 校验同口径）。 */
export const CONCLUSION_SUMMARY_MAX = 4000;
export const CONCLUSION_ITEM_TEXT_MAX = 1000;
export const CONCLUSION_ITEMS_MAX = 100;
export const CONCLUSION_DEGRADED_REASON = "未识别到结构化结论，请手动补充";

/**
 * 会议结构化结论（`meeting_conclusions`，迁移 1790000000319）。
 *
 * 一行 = 一场会议的结构化结论；按 `noteId` 与 `meeting_notes` 一对一，
 * 纪要删除时外键 ON DELETE CASCADE 级联清理。`finalized=true` 后只读。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("meeting_conclusions")
@Index("uq_meeting_conclusions_note", ["noteId"], { unique: true })
export class MeetingConclusion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  noteId: string;

  @OneToOne(() => MeetingNote, { onDelete: "CASCADE" })
  @JoinColumn({ name: "noteId" })
  note?: MeetingNote;

  @Column({ type: "text" })
  summary: string;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  decisions: MeetingConclusionItem[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  risks: MeetingConclusionRisk[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  owners: MeetingConclusionItem[];

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  nextSteps: MeetingConclusionItem[];

  @Column({ type: "boolean", default: false })
  degraded: boolean;

  @Column({ type: "varchar", length: 500, nullable: true })
  degradedReason: string | null;

  @Column({ type: "boolean", default: false })
  finalized: boolean;

  @Column({ type: "timestamptz", nullable: true })
  finalizedAt: Date | null;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
