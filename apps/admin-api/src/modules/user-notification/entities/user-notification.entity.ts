import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";

/**
 * `user_notification` 表：站内通知收件箱行（R359 切片 A，契约
 * `docs/plan/notification-inbox-v1.md` §2.1 A-1）。
 *
 * 一行 = 送达给某用户的一条通知。通知是审批结果的送达副本（best-effort），
 * 不是授权/审计事实源；DB 只存机器字段，正文由前端按 kind + payload 本地化。
 *
 * 迁移 `1790000000227-CreateUserNotification` 是唯一 DDL 事实源；实体不挂
 * `@Index`（DDL 用物理列名、@Index 用属性路径，两套声明会给 index-drift
 * 守卫制造假漂移）。
 */
@Entity("user_notification")
export class UserNotification {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** `users.id` 是 integer（ADR-047 §6 C-1）。 */
  @Column({ name: "user_id", type: "int" })
  userId: number;

  @Column({ name: "kind", type: "varchar", length: 64 })
  kind: string;

  /** DB CHECK 保证是 JSON object（不是数组/标量）。 */
  @Column({ name: "payload", type: "jsonb", default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  @Column({ name: "read_at", type: "timestamptz", nullable: true })
  readAt: Date | null;

  @Column({ name: "created_at", type: "timestamptz", default: () => "now()" })
  createdAt: Date;
}
