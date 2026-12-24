import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 会议纪要状态封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const MEETING_NOTE_STATUSES = ["draft", "final"] as const;
export type MeetingNoteStatus = (typeof MEETING_NOTE_STATUSES)[number];

/** 决议条目：一句话决议 + 可选负责人。 */
export interface MeetingDecision {
  text: string;
  ownerUserId?: string | null;
}

/**
 * 行动项：待办标题 + 可选负责人 / 截止时间 / 已生成任务 id。
 *
 * `taskId` 只由 `POST /meeting-notes/:id/action-items/:index/task` 回填；
 * 内容编辑提交的同名字段不会被采信（见 service 的 mergeActionItems）。
 */
export interface MeetingActionItem {
  title: string;
  ownerUserId?: string | null;
  dueAt?: string | null;
  taskId?: string | null;
}

/**
 * 会议纪要与行动项（`meeting_notes`，迁移 1790000000303）。
 *
 * 一行 = 一场会议的纪要。归属口径：
 *  - `organizerUserId` / `createdByUserId` 为 varchar(64)，与 JWT 用户 id 的
 *    字符串形态比较（沿用任务域历史 id 口径）；
 *  - `attendeeUserIds` 为 jsonb 字符串数组，读面用 `@>` 包含判定过滤。
 *
 * 可见性：ADMIN 全量；其余用户仅自己组织或参与（organizer / attendee）。
 * 管理权：organizer / createdBy / ADMIN。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("meeting_notes")
@Index("idx_meeting_notes_organizer_meeting", ["organizerUserId", "meetingAt"])
@Index("idx_meeting_notes_meeting_at", ["meetingAt"])
export class MeetingNote {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "timestamptz" })
  meetingAt: Date;

  @Column({ type: "varchar", length: 64 })
  organizerUserId: string;

  /** 参与人 JWT 用户 id 集合（字符串数组，jsonb）。 */
  @Column({ type: "jsonb" })
  attendeeUserIds: string[];

  @Column({ type: "text", nullable: true })
  agenda: string | null;

  @Column({ type: "text", nullable: true })
  content: string | null;

  @Column({ type: "jsonb" })
  decisions: MeetingDecision[];

  @Column({ type: "jsonb" })
  actionItems: MeetingActionItem[];

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: MeetingNoteStatus;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
