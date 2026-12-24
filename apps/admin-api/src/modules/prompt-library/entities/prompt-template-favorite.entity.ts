import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 提示词模板收藏关系（`prompt_template_favorites`，迁移 1790000000299）。
 *
 * 唯一索引 `uq_prompt_template_favorites_template_user` 从库级保证同一用户对
 * 同一模板只有一条收藏：重复收藏由服务层吞掉 23505 后按幂等成功返回。
 *
 * 无 TypeORM 关系声明（不引入 `@ManyToOne`）：外键在迁移里，服务层按
 * `templateId` / `userId` 条件查询，避免实体图把整个模块的查询带成 join。
 */
@Entity("prompt_template_favorites")
@Index("uq_prompt_template_favorites_template_user", ["templateId", "userId"], {
  unique: true,
})
export class PromptTemplateFavorite {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  templateId: string;

  /** 收藏人（`users.id` 的字符串形态，与模板属主列同型）。 */
  @Column({ type: "varchar", length: 64 })
  userId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
