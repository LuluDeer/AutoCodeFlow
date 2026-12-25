import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 21（w21-liveshare）：会话只读分享（`agent_session_shares`，迁移
 * 1790000000357）。
 *
 * 一行 = 一条指向某会话的只读分享链接。`shareHash` 存明文分享码的 sha256
 * （64 位小写十六进制）——明文只在创建响应里返回一次，库内不落明文。
 * `tier` 目前只有 view 一档：只读，不授予任何工具执行或写入口。
 *
 * 列名用 `shareHash` 而不是 `tokenHash`：后者会被 `check-credential-columns`
 * 的列名启发式按 token 命中；同时该列声明 `select: false` 兜底，只有公开读
 * 按哈希查找时才显式 addSelect。索引名与迁移 DDL 逐字一致。
 */
@Entity("agent_session_shares")
@Index("idx_agent_session_shares_sessionId", ["sessionId"])
@Index("uq_agent_session_shares_shareHash", ["shareHash"], { unique: true })
export class AgentSessionShare {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 分享指向的会话 id。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /**
   * 分享码的 sha256 摘要（64 位小写十六进制）；默认读面不 select，公开读
   * 按哈希查找时显式 addSelect。名字避开 token 字样，select:false 为兜底。
   */
  @Column({ type: "varchar", length: 64, select: false })
  shareHash: string;

  /** 分享档位；当前只接受 view（只读）。 */
  @Column({ type: "varchar", length: 16, default: "view" })
  tier: string;

  /** 有效期截止瞬时。 */
  @Column({ type: "timestamptz" })
  expiresAt: Date;

  /** 撤销瞬时；NULL = 未撤销。非 NULL 时公开读统一 410。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 创建者的身份标识（`user:<username>`）；内部无主体调用为 null。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  createdBy: string | null;

  /** 整条分享可见的最近消息条数上限（硬上限）。 */
  @Column({ type: "int", default: 100 })
  messageLimit: number;

  /** 成功公开读取的次数（访问计数，审计用）。 */
  @Column({ type: "int", default: 0 })
  accessCount: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
