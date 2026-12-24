import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 可见性封闭枚举：private 仅属主；team 团队共享；org 组织内全员可见。 */
export const PROMPT_VISIBILITIES = ["private", "team", "org"] as const;
export type PromptVisibility = (typeof PROMPT_VISIBILITIES)[number];

/**
 * 团队提示词库模板（`prompt_templates`，迁移 1790000000299）。
 *
 * 一行 = 一份可复用的指令模板。`body` 支持 `{{var}}` 占位；`variables` 是
 * **服务端从 body 提取**的变量名数组（写入时重算，不接受调用方传入），供前端
 * 渲染表单与筛选直接消费。
 *
 * 可见性口径（本仓尚无团队体系）：
 *  - `private` 仅 `ownerUserId` 本人；
 *  - `team` 且 `teamKey` 为空 ⇒ 视为**全员可见**（无团队模型可归属）；
 *    `team` 且 `teamKey` 非空 ⇒ 暂按**仅属主可见**处理（fail-closed，等团队
 *    成员表落地后再放开，避免把 key 当成"知道就算有权"的弱凭据）；
 *  - `org` 全员可见；
 *  - 管理员另按治理口径全量可见（见 service 头注）。
 *
 * `ownerUserId` 是 varchar(64)：用户 id 当前为整数，落库统一转字符串，便于
 * 未来接入外部 subject 标识（与收藏表 `userId` 同型）。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。删除是软归档（`archivedAt`），
 * 归档行不进列表、不可再编辑 / 渲染 / 使用。
 */
@Entity("prompt_templates")
@Index("idx_prompt_templates_visibility_category", ["visibility", "category"])
@Index("idx_prompt_templates_owner", ["ownerUserId"])
@Index("idx_prompt_templates_team_key", ["teamKey"])
export class PromptTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 120 })
  title: string;

  @Column({ type: "varchar", length: 500, nullable: true })
  description: string | null;

  /** 模板正文，含 `{{var}}` 占位（不执行任何表达式求值）。 */
  @Column({ type: "text" })
  body: string;

  @Column({ type: "varchar", length: 64, nullable: true })
  category: string | null;

  /** 从 `body` 提取的变量名（去重、按出现顺序）；写入时由服务端重算。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  variables: string[];

  @Column({ type: "varchar", length: 16, default: "private" })
  visibility: PromptVisibility;

  /** `visibility='team'` 时的团队标识；其余可见性恒为 NULL。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  teamKey: string | null;

  /** 属主用户 id（`users.id` 的字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  ownerUserId: string;

  @Column({ type: "int", default: 0 })
  usageCount: number;

  @Column({ type: "int", default: 1 })
  version: number;

  /** 软归档时间；非空即已归档。 */
  @Column({ type: "timestamptz", nullable: true })
  archivedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
