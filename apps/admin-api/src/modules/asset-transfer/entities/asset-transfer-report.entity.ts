import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W4-4：移交报告状态机封闭值域（与迁移 `chk_asset_transfer_reports_status` 同口径）。
 */
export const ASSET_TRANSFER_STATUSES = [
  "pending_confirmation",
  "confirmed",
  "cancelled",
] as const;
export type AssetTransferStatus = (typeof ASSET_TRANSFER_STATUSES)[number];

/**
 * 盘点快照条目：发起时点某类资产的归属清单。确认过户严格按这里冻结的 ids 逐项
 * 执行，发起后新创建 / 新归属的资产不会被卷入。
 */
export interface AssetTransferItem {
  /** 资产类别稳定标识（服务端白名单，见 `asset-transfer.registry.ts`）。 */
  kind: string;
  /** 归属原持有人的该类资产条数。 */
  count: number;
  /** 本次纳入移交的资产行 id（uuid）。 */
  ids: string[];
  /** 样例标题 / 标识（最多前 20 条，截断防超包）。 */
  labels: string[];
}

/**
 * 确认过户结果条目：对应 `AssetTransferItem.kind`，记录真实 UPDATE 影响行数。
 */
export interface AssetTransferResultEntry {
  kind: string;
  count: number;
  ids: string[];
  /** 事务内该类资产 UPDATE 真实影响行数（断言归属列确已改写）。 */
  affected: number;
}

/**
 * W4-4：转岗 / 离职资产移交报告。一行 = 一次「原持有人 → 接收人」的业务资产移交。
 *
 * 报告在接收人确认事务内完成过户：任一类资产 UPDATE 失败整事务回滚，报告保持
 * `pending_confirmation`、资产归属不变，不会留下「半截过户 + 已确认报告」的漂移。
 */
@Entity("asset_transfer_reports")
@Index("idx_asset_transfer_reports_from_status", ["fromUserId", "status"])
@Index("idx_asset_transfer_reports_to_status", ["toUserId", "status"])
@Index("uq_asset_transfer_reports_pending_from", ["fromUserId"], {
  unique: true,
  where: "\"status\" = 'pending_confirmation'",
})
export class AssetTransferReport {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 原持有人（`users.id`，CASCADE：用户删除后报告随之清除）。 */
  @Column({ type: "integer" })
  fromUserId: number;

  /** 接收人（`users.id`，CASCADE）。 */
  @Column({ type: "integer" })
  toUserId: number;

  /** 发起人（`users.id`；本人发起即等于 fromUserId，ADMIN 代发起则为管理员 id）。 */
  @Column({ type: "integer" })
  initiatorId: number;

  @Column({ type: "varchar", length: 32, default: "pending_confirmation" })
  status: AssetTransferStatus;

  /** 移交原因（可空，纯文本，不夹带凭据 / 密钥）。 */
  @Column({ type: "text", nullable: true })
  reason: string | null;

  /** 发起时点盘点快照（数组，元素见 `AssetTransferItem`）。 */
  @Column({ type: "jsonb" })
  items: AssetTransferItem[];

  /** 确认后逐项实际过户结果（元素见 `AssetTransferResultEntry`），未确认时为 NULL。 */
  @Column({ type: "jsonb", nullable: true })
  resultSummary: AssetTransferResultEntry[] | null;

  /** 确认接收人（`users.id`，SET NULL）。 */
  @Column({ type: "integer", nullable: true })
  confirmedBy: number | null;

  @Column({ type: "timestamptz", nullable: true })
  confirmedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
