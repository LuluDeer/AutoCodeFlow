import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";
import type { PromptSnippetVariable } from "./prompt-snippet.entity";

/**
 * `prompt_snippet_versions` 表：指令片段的不可变历史版本快照。
 *
 * 物理列名采用 snake_case（与迁移 `1790000000421-AddPromptSnippetVersions` 逐字对齐），
 * 索引统一由迁移 DDL 声明，实体不挂 `@Index` 以避免 `check-index-drift` 误报。
 */
@Entity("prompt_snippet_versions")
export class PromptSnippetVersion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属指令片段主键（`prompt_snippets.id` uuid）。 */
  @Column({ name: "snippet_id", type: "uuid" })
  snippetId: string;

  /** 单片段内严格递增的正整数版本号（1, 2, 3...）。 */
  @Column({ name: "version", type: "integer" })
  version: number;

  @Column({ name: "title", type: "varchar", length: 160 })
  title: string;

  @Column({ name: "content", type: "text" })
  content: string;

  /** 该版本时刻固化下来的变量声明数组（jsonb）。 */
  @Column({
    name: "variables_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  variablesJson: PromptSnippetVariable[];

  @Column({
    name: "slash_command",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  slashCommand: string | null;

  @Column({
    name: "commit_message",
    type: "varchar",
    length: 300,
    nullable: true,
  })
  commitMessage: string | null;

  /** 提交/回滚该版本的用户 id（对齐 `users.id` integer / `AuthUser.id`）。 */
  @Column({ name: "author_user_id", type: "integer", nullable: true })
  authorUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
