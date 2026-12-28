import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import type {
  NotificationTemplateChannel,
  NotificationTemplateFormat,
} from "./notification-template.types";

/**
 * `notification_templates` 表：企业通知模板持久化行（迁移 `1790000000388-AddNotificationTemplates`）。
 *
 * 一行 = 某个事件类型在某个渠道（或 `'all'` 全局默认）下的定制模板。
 * 索引（`uq_notification_templates_event_channel`、`idx_notification_templates_event_enabled`）
 * 由迁移 DDL 唯一声明，实体不挂 `@Index`——与仓内 snake_case 实体约定一致（DDL 用物理列名、
 * `@Index` 用属性路径，双声明会导致 `check-index-drift` 守卫产生假漂移）。
 */
@Entity("notification_templates")
export class NotificationTemplate {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "event_type", type: "varchar", length: 80 })
  eventType: string;

  @Column({ name: "channel", type: "varchar", length: 32 })
  channel: NotificationTemplateChannel;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "title_template", type: "varchar", length: 300 })
  titleTemplate: string;

  @Column({ name: "body_template", type: "text" })
  bodyTemplate: string;

  @Column({ name: "format", type: "varchar", length: 16, default: "markdown" })
  format: NotificationTemplateFormat;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "is_default", type: "boolean", default: false })
  isDefault: boolean;

  /** 最近修改操作人标识（username / userId / UUID 快照，可空）。 */
  @Column({ name: "updated_by", type: "varchar", length: 64, nullable: true })
  updatedBy: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
