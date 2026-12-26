import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import {
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRoutePlatform,
} from "./channel-route-rule.entity";

/**
 * 自服务配对码支持的 IM 平台集合（复用 `CHANNEL_ROUTE_PLATFORMS`，
 * 避免手抄字面量数组触发 enum-consumers 误报）。
 */
export const IM_PAIRING_PLATFORMS = CHANNEL_ROUTE_PLATFORMS;
export type ImPairingPlatform = ChannelRoutePlatform;

/** 配对请求状态枚举。 */
export const IM_PAIRING_STATUSES = [
  "pending",
  "approved",
  "denied",
  "expired",
] as const;
export type ImPairingStatus = (typeof IM_PAIRING_STATUSES)[number];

/**
 * `im_pairing_requests` 表：自服务 IM 发送方 10 分钟一次性配对码（迁移 `1790000000417`）。
 *
 * 索引统一在迁移 DDL 声明（实体不挂 `@Index`，避免 snake_case 物理列与 camelCase 属性
 * 触发 index-drift 假漂移）。
 * `targetUserId` / `reviewedByUserId` 为 `integer`（对齐全仓 `users.id` SERIAL 主键）。
 */
@Entity("im_pairing_requests")
export class ImPairingRequest {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 8 位无歧义一次性配对码（格式 `XXXX-XXXX`，全表唯一）。 */
  @Column({ name: "code", type: "varchar", length: 16 })
  code: string;

  /** IM 平台标识（feishu / wecom / dingtalk / slack）。 */
  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: ImPairingPlatform;

  /** 外部 IM 发送方 ID（审批通过后原子绑定至 `im_identities.imSenderId`）。 */
  @Column({ name: "external_sender_id", type: "varchar", length: 255 })
  externalSenderId: string;

  /** 可选发送方展示名（便于管理员核对身份）。 */
  @Column({
    name: "sender_display",
    type: "varchar",
    length: 255,
    nullable: true,
  })
  senderDisplay: string | null;

  /** 可选来源群聊/私聊通道 ID。 */
  @Column({ name: "channel_id", type: "varchar", length: 255, nullable: true })
  channelId: string | null;

  /** 当前状态：`pending` | `approved` | `denied` | `expired`。 */
  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: ImPairingStatus;

  /** 过期时间（默认签发后 10 分钟）。 */
  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  /** 审批绑定的平台用户主键（`users.id`）。 */
  @Column({ name: "target_user_id", type: "integer", nullable: true })
  targetUserId: number | null;

  /** 审批/拒绝操作人主键（`users.id`）。 */
  @Column({ name: "reviewed_by_user_id", type: "integer", nullable: true })
  reviewedByUserId: number | null;

  /** 审批/拒绝时间戳。 */
  @Column({ name: "reviewed_at", type: "timestamptz", nullable: true })
  reviewedAt: Date | null;

  /** 审批/拒绝备注。 */
  @Column({ name: "review_note", type: "text", nullable: true })
  reviewNote: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
