import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type ValueTransformer,
} from "typeorm";

export const INBOUND_EMAIL_TARGET_KINDS = ["employee", "sop"] as const;
export type InboundEmailTargetKind =
  (typeof INBOUND_EMAIL_TARGET_KINDS)[number];

export const DEFAULT_IMAP_PORT = 993;
export const DEFAULT_IMAP_MAILBOX = "INBOX";
export const DEFAULT_EMAIL_COOLDOWN_SECONDS = 60;
export const MAX_EMAIL_COOLDOWN_SECONDS = 86_400;

/**
 * PG `bigint` ↔ JS integer `number` 安全转换器（用于 IMAP UID 高水位与投递 UID）。
 *
 * 写入时转十进制整数字符串（避免科学计数法或浮点漂移），读取时解析为安全非负整数。
 */
export const inboundEmailBigIntTransformer: ValueTransformer = {
  to: (value: number | string | bigint | null | undefined) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "0";
      return BigInt(Math.trunc(value)).toString();
    }
    const trimmed = String(value).trim();
    if (!trimmed) return "0";
    return BigInt(trimmed).toString();
  },
  from: (value: string | number | bigint | null | undefined) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return Math.trunc(value);
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  },
};

/**
 * 入站认证邮件（IMAP）触发器实体（`inbound_email_triggers`，迁移 1790000000447）。
 *
 * 安全与建模约定：
 *  - `enabled` 默认 `false`（创建后默认关闭，需管理员核验白名单与策略后显式开启）；
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，非 uuid）；
 *  - 不在表内明文存放 IMAP 密码/令牌，仅以 `credential_id` 引用凭据库；
 *  - 全部索引均声明在迁移 DDL 中，实体类不挂 `@Index` / `@Unique`（避免 index-drift）。
 */
@Entity("inbound_email_triggers")
export class InboundEmailTrigger {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 160 })
  name: string;

  @Column({ name: "enabled", type: "boolean", default: false })
  enabled: boolean;

  @Column({ name: "imap_host", type: "varchar", length: 255 })
  imapHost: string;

  @Column({ name: "imap_port", type: "integer", default: DEFAULT_IMAP_PORT })
  imapPort: number;

  @Column({ name: "use_tls", type: "boolean", default: true })
  useTls: boolean;

  @Column({ name: "allow_private_network", type: "boolean", default: false })
  allowPrivateNetwork: boolean;

  @Column({
    name: "mailbox",
    type: "varchar",
    length: 120,
    default: DEFAULT_IMAP_MAILBOX,
  })
  mailbox: string;

  @Column({ name: "credential_id", type: "uuid", nullable: true })
  credentialId: string | null;

  @Column({
    name: "sender_allowlist",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  senderAllowlist: string[];

  @Column({ name: "require_spf_dkim_pass", type: "boolean", default: true })
  requireSpfDkimPass: boolean;

  @Column({
    name: "subject_contains",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  subjectContains: string | null;

  @Column({
    name: "last_seen_uid",
    type: "bigint",
    default: 0,
    transformer: inboundEmailBigIntTransformer,
  })
  lastSeenUid: number;

  @Column({ name: "target_kind", type: "varchar", length: 24 })
  targetKind: InboundEmailTargetKind;

  @Column({ name: "target_id", type: "uuid" })
  targetId: string;

  @Column({
    name: "cooldown_seconds",
    type: "integer",
    default: DEFAULT_EMAIL_COOLDOWN_SECONDS,
  })
  cooldownSeconds: number;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 创建人 `users.id`（integer SERIAL，绝非 uuid）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
