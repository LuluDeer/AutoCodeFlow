import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 节点设备配对请求状态枚举。 */
export const NODE_PAIRING_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "superseded",
  "expired",
] as const;

export type NodePairingStatus = (typeof NODE_PAIRING_STATUSES)[number];

/**
 * `node_pairing_requests` 表：个人节点两阶段配对审批请求（迁移 `1790000000426`）。
 *
 * 索引统一在迁移 DDL 中声明（实体类不挂 `@Index`，避免 snake_case 物理列与
 * camelCase 属性触发 index-drift 误报）。
 * `ownerUserId` / `reviewedByUserId` 为 `integer`，对齐全仓 `users.id`。
 */
@Entity("node_pairing_requests")
export class NodePairingRequest {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 发起配对的设备归属用户 ID（`users.id`）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** 稳定硬件设备指纹（与 `node.device_fingerprint` 同口径）。 */
  @Column({ name: "device_fingerprint", type: "varchar", length: 128 })
  deviceFingerprint: string;

  /** 人类可读设备名（用于审批界面核对，如 `Alice's MacBook Pro`）。 */
  @Column({ name: "device_name", type: "varchar", length: 160 })
  deviceName: string;

  /** 设备操作系统平台（如 `darwin` / `win32` / `linux`）。 */
  @Column({ name: "platform", type: "varchar", length: 32 })
  platform: string;

  /** 客户端设备公钥 SHA-256 十六进制摘要（变更时取代旧 pending 请求）。 */
  @Column({
    name: "public_key_sha256",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  publicKeySha256: string | null;

  /** 本次配对声明请求的初始命令面集合。 */
  @Column({
    name: "requested_commands_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  requestedCommandsJson: string[];

  /** 配对状态：`pending` | `approved` | `rejected` | `superseded` | `expired`。 */
  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: NodePairingStatus;

  /** 滑动过期时间（默认每次重连刷新为当前时间 + 5 分钟）。 */
  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  /** 审批/拒绝操作人 ID（`users.id`）。 */
  @Column({ name: "reviewed_by_user_id", type: "integer", nullable: true })
  reviewedByUserId: number | null;

  /** 审批/拒绝/被取代的时间戳。 */
  @Column({ name: "reviewed_at", type: "timestamptz", nullable: true })
  reviewedAt: Date | null;

  /** 审批备注或取代原因。 */
  @Column({ name: "review_note", type: "text", nullable: true })
  reviewNote: string | null;

  /** 审批通过后关联的 `node.id`。 */
  @Column({ name: "node_id", type: "uuid", nullable: true })
  nodeId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
