import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import { chatGroupBigIntTransformer } from "./chat-group-member.entity";

export const CHAT_GROUP_SENDER_TYPES = ["human", "employee", "system"] as const;
export type ChatGroupSenderType = (typeof CHAT_GROUP_SENDER_TYPES)[number];

export const CHAT_GROUP_MESSAGE_MODES = ["request", "notice"] as const;
export type ChatGroupMessageMode = (typeof CHAT_GROUP_MESSAGE_MODES)[number];

/**
 * 群消息（`chat_group_messages`，迁移 1790000000461）。
 * `seq` 为群内单调递增序号（从 1 起）；`mode='notice'` 为系统告知，不唤醒任何成员。
 */
@Entity("chat_group_messages")
export class ChatGroupMessage {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "group_id", type: "uuid" })
  groupId: string;

  @Column({
    name: "seq",
    type: "bigint",
    transformer: chatGroupBigIntTransformer,
  })
  seq: number;

  @Column({ name: "sender_type", type: "varchar", length: 16 })
  senderType: ChatGroupSenderType;

  @Column({ name: "sender_key", type: "varchar", length: 120 })
  senderKey: string;

  @Column({ name: "sender_label", type: "varchar", length: 120 })
  senderLabel: string;

  @Column({ name: "content", type: "text" })
  content: string;

  @Column({ name: "mode", type: "varchar", length: 16, default: "request" })
  mode: ChatGroupMessageMode;

  @Column({
    name: "mentioned_member_keys",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  mentionedMemberKeys: string[];

  @Column({ name: "mention_all", type: "boolean", default: false })
  mentionAll: boolean;

  @Column({
    name: "whisper_to_member_keys",
    type: "jsonb",
    nullable: true,
  })
  whisperToMemberKeys: string[] | null;

  @Column({ name: "to_member_keys", type: "jsonb", nullable: true })
  toMemberKeys: string[] | null;

  @Column({ name: "reply_to_message_id", type: "uuid", nullable: true })
  replyToMessageId: string | null;

  /**
   * 客户端幂等键（Wave 64 / R79 S1）：同一 (group, sender, key) 只落一行。
   * 只在部分唯一索引 `uq_chat_group_messages_group_sender_client_id` 下生效；
   * 历史/系统消息为 NULL。
   */
  @Column({
    name: "client_message_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  clientMessageId: string | null;

  @Column({ name: "important", type: "boolean", default: false })
  important: boolean;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
