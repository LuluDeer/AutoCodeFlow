import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  type ValueTransformer,
} from "typeorm";

export const CHAT_GROUP_MEMBER_TYPES = ["human", "employee"] as const;
export type ChatGroupMemberType = (typeof CHAT_GROUP_MEMBER_TYPES)[number];

export const CHAT_GROUP_LISTEN_MODES = ["active", "passive"] as const;
export type ChatGroupListenMode = (typeof CHAT_GROUP_LISTEN_MODES)[number];

export const CHAT_GROUP_NOTIFICATION_LEVELS = [
  "all",
  "important",
  "none",
] as const;
export type ChatGroupNotificationLevel =
  (typeof CHAT_GROUP_NOTIFICATION_LEVELS)[number];

/** bigint ↔ 安全非负整数（PG 的 bigint 走字符串返回）。 */
export const chatGroupBigIntTransformer: ValueTransformer = {
  to: (value: number | string | bigint | null | undefined) => {
    if (value === null || value === undefined) return value;
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "0";
      return BigInt(Math.trunc(value)).toString();
    }
    const trimmed = String(value).trim();
    return trimmed ? BigInt(trimmed).toString() : "0";
  },
  from: (value: string | number | bigint | null | undefined) => {
    if (value === null || value === undefined) return 0;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  },
};

/**
 * 群席位（`chat_group_members`，迁移 1790000000461）。
 * `member_key` = `user:<id>`（human）或 `employee:<employeeUuid>`（employee），
 * 与唤醒谓词 roster 的 `memberId` 同口径。
 */
@Entity("chat_group_members")
export class ChatGroupMember {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "group_id", type: "uuid" })
  groupId: string;

  @Column({ name: "member_type", type: "varchar", length: 16 })
  memberType: ChatGroupMemberType;

  @Column({ name: "member_key", type: "varchar", length: 120 })
  memberKey: string;

  @Column({ name: "member_ref", type: "varchar", length: 80 })
  memberRef: string;

  @Column({ name: "display_name", type: "varchar", length: 120 })
  displayName: string;

  @Column({ name: "role_label", type: "varchar", length: 64, nullable: true })
  roleLabel: string | null;

  @Column({
    name: "listen_mode",
    type: "varchar",
    length: 16,
    default: "active",
  })
  listenMode: ChatGroupListenMode;

  @Column({
    name: "notification_level",
    type: "varchar",
    length: 16,
    default: "all",
  })
  notificationLevel: ChatGroupNotificationLevel;

  @Column({ name: "active", type: "boolean", default: true })
  active: boolean;

  @Column({
    name: "last_read_seq",
    type: "bigint",
    default: 0,
    transformer: chatGroupBigIntTransformer,
  })
  lastReadSeq: number;

  @CreateDateColumn({ name: "joined_at", type: "timestamptz" })
  joinedAt: Date;
}
