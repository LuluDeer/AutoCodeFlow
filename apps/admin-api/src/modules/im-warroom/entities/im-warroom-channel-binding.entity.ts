import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 支持的 IM 协作通道平台枚举。 */
export const IM_WARROOM_PLATFORMS = [
  "slack",
  "lark",
  "feishu",
  "dingtalk",
  "wecom",
  "generic",
] as const;

export type ImWarRoomPlatform = (typeof IM_WARROOM_PLATFORMS)[number];

/** 默认防抖汇聚窗口（毫秒）：4 秒。 */
export const DEFAULT_DEBOUNCE_WINDOW_MS = 4000;
export const MIN_DEBOUNCE_WINDOW_MS = 0;
export const MAX_DEBOUNCE_WINDOW_MS = 60_000;

/** 默认单批最大消息数：12 条。 */
export const DEFAULT_MAX_BATCH_MESSAGES = 12;
export const MIN_MAX_BATCH_MESSAGES = 1;
export const MAX_BATCH_MESSAGES_CAP = 100;

/**
 * IM War-Room 通道防抖缓冲与线程关联绑定实体（`im_warroom_channel_bindings`，迁移 448）。
 *
 * 约定与不变量：
 *  - `createdBy` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - 全部索引均声明在迁移 448 DDL 中，本实体不挂 `@Index`/`@Unique`（避免 `check-index-drift` 告警）；
 *  - 本表不持久化任何密钥明文，HMAC 签名密钥统一从服务端运行期配置派生。
 */
@Entity("im_warroom_channel_bindings")
export class ImWarRoomChannelBinding {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** IM 平台标识（slack | lark | feishu | dingtalk | wecom | generic）。 */
  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: ImWarRoomPlatform;

  /** IM 平台群聊/频道唯一标识。 */
  @Column({ name: "channel_id", type: "varchar", length: 160 })
  channelId: string;

  /** 展示用频道名称（写入前经脱敏清洗）。 */
  @Column({ name: "channel_name", type: "varchar", length: 160 })
  channelName: string;

  /** 可选所属项目 UUID（用于非管理员成员可见性隔离）。 */
  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  /** 可选关联目标数字员工 UUID。 */
  @Column({ name: "target_employee_id", type: "uuid", nullable: true })
  targetEmployeeId: string | null;

  /** 可选关联事故作战室 UUID。 */
  @Column({ name: "war_room_id", type: "uuid", nullable: true })
  warRoomId: string | null;

  /** 通道缓冲与关联开关（缺省 false，安全优先）。 */
  @Column({ name: "enabled", type: "boolean", default: false })
  enabled: boolean;

  /** 突发消息防抖汇聚窗口（毫秒，默认 4000，范围 0..60000）。 */
  @Column({
    name: "debounce_window_ms",
    type: "integer",
    default: DEFAULT_DEBOUNCE_WINDOW_MS,
  })
  debounceWindowMs: number;

  /** 单批次最大消息数（默认 12，范围 1..100）。 */
  @Column({
    name: "max_batch_messages",
    type: "integer",
    default: DEFAULT_MAX_BATCH_MESSAGES,
  })
  maxBatchMessages: number;

  /** 群聊内是否要求显式 @提及 机器人方才入批（默认 true）。 */
  @Column({ name: "require_mention", type: "boolean", default: true })
  requireMention: boolean;

  /** 是否允许在该通道下发交互式审批卡片（默认 false，安全优先）。 */
  @Column({
    name: "allow_interactive_approvals",
    type: "boolean",
    default: false,
  })
  allowInteractiveApprovals: boolean;

  /** 创建人用户 ID（对齐 `users.id` integer）。 */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
