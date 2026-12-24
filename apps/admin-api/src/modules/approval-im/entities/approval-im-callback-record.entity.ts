import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W3-5：IM 回调防重放账本。
 *
 * 每张卡片（`actionNonce`）只落首条已处理记录：同一 nonce 第二次到达直接幂等返回
 * 已存结果，不再重复调用审批中心决策。`digest` 为请求体 sha256，供排障比对重放变体。
 */
@Entity("approval_im_callback_replays")
@Index("uq_approval_im_callback_nonce", ["actionNonce"], { unique: true })
export class ApprovalImCallbackRecord {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联卡片 id。 */
  @Column({ type: "uuid" })
  cardId: string;

  /** 卡片回调 nonce（与卡片一一对应，唯一防重放）。 */
  @Column({ type: "varchar", length: 64 })
  actionNonce: string;

  /** 回调来源平台（wecom / feishu / dingtalk 等）。 */
  @Column({ type: "varchar", length: 16, nullable: true })
  platform: string | null;

  /** 操作人外部 IM id。 */
  @Column({ type: "varchar", length: 128 })
  externalSenderId: string;

  /** 回调动作：approve / deny。 */
  @Column({ type: "varchar", length: 16 })
  action: string;

  /** 请求体摘要 sha256（排障比对重放变体）。 */
  @Column({ type: "varchar", length: 64 })
  digest: string;

  /** 决策结果：approved / denied / failed。 */
  @Column({ type: "varchar", length: 16 })
  decisionStatus: string;

  /** 失败错误码（审批中心透传，可空）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  errorCode: string | null;

  /** 失败可读原因（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  message: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
