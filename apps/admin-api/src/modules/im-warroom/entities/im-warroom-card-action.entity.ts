import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { ImWarRoomPlatform } from "./im-warroom-channel-binding.entity";

/** 交互式审批卡片动作状态枚举。 */
export const IM_WARROOM_CARD_DECISIONS = [
  "pending",
  "approved",
  "rejected",
  "expired",
] as const;

export type ImWarRoomCardDecision = (typeof IM_WARROOM_CARD_DECISIONS)[number];

/** 交互式审批卡片允许提交的终态裁决。 */
export const IM_WARROOM_SUBMITTABLE_DECISIONS = [
  "approved",
  "rejected",
] as const;

export type ImWarRoomSubmittableDecision =
  (typeof IM_WARROOM_SUBMITTABLE_DECISIONS)[number];

/**
 * IM War-Room 交互式审批卡片动作审计与单次防重放账本（`im_warroom_card_actions`，迁移 448）。
 *
 * 约定与不变量：
 *  - `actorUserId` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - `actionNonce` 唯一索引由迁移 448 DDL 声明，本实体不挂 `@Index`/`@Unique`；
 *  - `bindingId` 外键 `ON DELETE SET NULL`，确保删除通道绑定后审批卡片动作审计账本不断链。
 */
@Entity("im_warroom_card_actions")
export class ImWarRoomCardAction {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 可选来源通道绑定 UUID（外键 ON DELETE SET NULL）。 */
  @Column({ name: "binding_id", type: "uuid", nullable: true })
  bindingId: string | null;

  /** 可选关联审批单 UUID。 */
  @Column({ name: "approval_id", type: "uuid", nullable: true })
  approvalId: string | null;

  /** 卡片投递平台标识。 */
  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: ImWarRoomPlatform;

  /** 卡片投递频道/群聊 ID。 */
  @Column({ name: "channel_id", type: "varchar", length: 160 })
  channelId: string;

  /** 可选线程关联键。 */
  @Column({ name: "thread_key", type: "varchar", length: 160, nullable: true })
  threadKey: string | null;

  /** 单次交互卡片防重放随机凭证（全局唯一）。 */
  @Column({ name: "action_nonce", type: "varchar", length: 96 })
  actionNonce: string;

  /** 当前裁决状态（pending | approved | rejected | expired）。 */
  @Column({
    name: "decision",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  decision: ImWarRoomCardDecision;

  /** 外部 IM 操作人标识（可选，入库前经脱敏清洗）。 */
  @Column({
    name: "actor_im_user_id",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  actorImUserId: string | null;

  /** 内部操作人用户 ID（对齐 `users.id` integer）。 */
  @Column({ name: "actor_user_id", type: "integer", nullable: true })
  actorUserId: number | null;

  /** 交互卡片规范化 JSON 载荷的确定性 SHA-256 十六进制摘要（64 字符）。 */
  @Column({ name: "payload_sha256", type: "varchar", length: 64 })
  payloadSha256: string;

  /** 卡片签名与动作过期时间。 */
  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  /** 裁决落定时间（pending 阶段为 null）。 */
  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
