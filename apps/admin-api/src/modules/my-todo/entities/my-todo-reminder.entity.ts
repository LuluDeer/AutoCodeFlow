import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W4-2：凭据临期提醒去重账本（迁移 1790000000283）。
 *
 * 一行 = 「某凭据在某个到期日、某提醒日期」已发过一次站内通知。唯一约束
 * `(credentialId, expiresAt, remindedOn)` 保证同一凭据同一到期日每天最多提醒
 * 一次；重复扫描 / 多副本并发撞唯一键即跳过，绝不重复轰炸。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与仓内既有实体同款取舍，避免
 * TypeORM 属性路径名与物理列名双份漂移）。
 */
@Entity("my_todo_reminders")
export class MyTodoReminder {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  /** 被提醒凭据的 `user_credentials.id`。 */
  @Column({ name: "credential_id", type: "uuid" })
  credentialId: string;

  /** 凭据到期时刻（随账本行快照，区分同一凭据轮换后的新到期日）。 */
  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  /** 提醒归属日期（`YYYY-MM-DD`，按服务端时区当天桶去重）。 */
  @Column({ name: "reminded_on", type: "date" })
  remindedOn: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
