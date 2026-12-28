import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：IM 审批交互卡片投递记录。
 *
 * `actionNonce` 为不透明随机串（uuid），绑定具体审批单 `source` + `approvalId`；
 * 回调凭 nonce 反查卡片，不暴露可猜测的自增 id。卡片状态机：
 * `pending` → `approved` / `denied` / `failed`；过期置 `expired`。
 */
@Entity("approval_im_cards")
@Index("uq_approval_im_cards_nonce", ["actionNonce"], { unique: true })
@Index("idx_approval_im_cards_source_approval", ["source", "approvalId"])
export class ApprovalImCard {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 审批来源（agent_approval / employee_grant_request，与审批中心白名单对齐）。 */
  @Column({ type: "varchar", length: 32 })
  source: string;

  /** 审批决策键（agent_approval = approvalKey；其余 = 行 id）。 */
  @Column({ type: "varchar", length: 64 })
  approvalId: string;

  /** 不透明回调 nonce（uuid，唯一），回调携带并校验。 */
  @Column({ type: "varchar", length: 64 })
  actionNonce: string;

  /** 投递渠道：dingtalk / feishu / webhook 等。 */
  @Column({ type: "varchar", length: 16 })
  channel: string;

  /** 收件人标识（外部 id / 群备注，可空；不落明文密钥）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  recipient: string | null;

  /** 卡片标题。 */
  @Column({ type: "varchar", length: 255 })
  title: string;

  /** 卡片摘要（可空）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  summary: string | null;

  /** 状态：pending / approved / denied / failed / expired。 */
  @Column({ type: "varchar", length: 16, default: "pending" })
  status: string;

  /** 决策结果备注（审批中心透传的 reason / 失败原因）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  decisionReason: string | null;

  /** 渠道投递结果快照：`{ [channel]: "sent" | "failed" | "skipped" | "blocked" }`。 */
  @Column({ type: "jsonb", default: () => "'{}'" })
  delivery: Record<string, string>;

  /** 卡片过期时刻（可空；过期后拒绝决策回调）。 */
  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
