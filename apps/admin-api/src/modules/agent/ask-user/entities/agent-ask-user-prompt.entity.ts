import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { AskUserPromptStatus, AskUserQuestion } from "../ask-user.types";

/**
 * W47-5（UX-F5）：会话内 `ask_user` 结构化提问卡片实体。
 *
 * 索引统一声明在迁移 `1790000000406-AddEmployeeInputSchemaAndAskUser.ts` 的 DDL 中，
 * 实体不挂 `@Index`（对齐仓库避免 index-drift 假漂移的铁律）。
 * `answered_by` 为 `integer`（对齐本仓 `users.id` 物理类型）。
 */
@Entity("agent_ask_user_prompts")
export class AgentAskUserPrompt {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  @Column({
    name: "tool_call_id",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  toolCallId: string | null;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  @Column({
    name: "description",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  description: string | null;

  @Column({ name: "questions", type: "jsonb" })
  questions: AskUserQuestion[];

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: AskUserPromptStatus;

  @Column({ name: "answers", type: "jsonb", nullable: true })
  answers: Record<string, unknown> | null;

  @Column({ name: "answered_by", type: "int", nullable: true })
  answeredBy: number | null;

  @Column({ name: "answered_at", type: "timestamptz", nullable: true })
  answeredAt: Date | null;

  @Column({ name: "expires_at", type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
