import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 凭据的凭据形态。三值封闭在 CHECK 里（迁移 1790000000255），
 * 因为「一个口令 / 一个 API Key / 一份 OAuth2 令牌」决定了 payload 里
 * 必须有哪些叶子，服务层据此校验而不是收一个任意形状的 JSON。
 */
export type CredentialKind = "oauth2" | "api_key" | "basic";

export const CREDENTIAL_KINDS: readonly CredentialKind[] = [
  "oauth2",
  "api_key",
  "basic",
];

/**
 * 刷新状态位。`failed` 是**不许降级**的那一档：refresh 失败后旧的 access token
 * 仍在有效期内，但继续拿它打 provider 只会把「账号被踢下线」这个事实掩盖成
 * 一串 401（P0-3 安全边界，参考 R6 把 refresh_failed 与 expired 分开的做法）。
 */
export type CredentialRefreshState = "none" | "ok" | "failed";

/** 凭据的掩码读面（**永不**含明文或密文，只有掩码与元数据）。 */
export interface UserCredentialView {
  id: string;
  providerKey: string;
  label: string;
  kind: CredentialKind;
  /** 逐叶子掩码（`{ password: '******' }`），键名保留以便用户辨认填过哪几项。 */
  payloadMasked: Record<string, unknown>;
  scopes: string[] | null;
  expiresAt: Date | null;
  /** 服务端判定：`expiresAt` 已过（读面直接给结论，前端不自己比时钟）。 */
  expired: boolean;
  refreshState: CredentialRefreshState;
  version: number;
  revokedAt: Date | null;
  revokeReason: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * 用户级凭据（P0-3）。一行 = 「我的一个外部账号」。
 *
 * ## 为什么 payload 列 `select: false`
 *
 * 它是**密文**（`enc:v1:` 信封），仍不该出现在任何默认读面里：任何一次「顺手返回实体」
 * 都会把整列密文带进日志、导出、MCP 上下文（本仓凭据三省：实体列 `select: false`、
 * 响应 DTO 显式排除、掩码函数）。需要它的只有掩码读面（要键名）与解密入口（要密文），
 * 两处都显式 `addSelect`/`select`，不存在「默认带出」的路径。
 */
@Entity("user_credentials")
@Index(
  "ux_user_credentials_user_provider_label",
  ["userId", "providerKey", "label"],
  { unique: true },
)
@Index("idx_user_credentials_user", ["userId", "revokedAt"])
export class UserCredential {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 属主（`users.id` 是 integer，迁移 255 头注 ① 说明了为什么不是 uuid）。 */
  @Column({ type: "integer" })
  userId: number;

  /** 提供方键（`jira` / `smtp` / `openai`…），与 label 组成用户侧唯一名。 */
  @Column({ type: "varchar", length: 64 })
  providerKey: string;

  /** 用户自取的标签，用来在同一 provider 下区分「工作号 / 个人号」。 */
  @Column({ type: "varchar", length: 64 })
  label: string;

  @Column({ type: "varchar", length: 16 })
  kind: CredentialKind;

  /** 逐叶子 `enc:v1:` 信封。密文列，默认不读（见类头注）。 */
  @Column({ type: "jsonb", select: false })
  payloadEnc: Record<string, unknown>;

  @Column({ type: "text", array: true, nullable: true })
  scopes: string[] | null;

  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  @Column({ type: "varchar", length: 16, default: "none" })
  refreshState: CredentialRefreshState;

  /** 轮换/撤销各 `+1`；派生票据与缓存的失效判据（P0-4 对齐这一列）。 */
  @Column({ type: "integer", default: 1 })
  version: number;

  /**
   * 自动刷新租约截止时刻（NULL = 无人持有）。持有者崩溃后租约到期自动释放；
   * 并发刷新去重：同一凭据多并发只触发一次远端 refresh（迁移 269）。
   */
  @Column({ type: "timestamptz", nullable: true })
  refreshLeaseUntil: Date | null;

  /** 最近一次刷新尝试时刻（成功 / 失败都记；排障与退避用，迁移 269）。 */
  @Column({ type: "timestamptz", nullable: true })
  refreshAttemptedAt: Date | null;

  /** 最近失败原因（脱敏截断 200 字；不落令牌片段，迁移 269）。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  refreshLastError: string | null;

  /** 撤销是**终态**：只写不清，恢复能力不提供（与 `agent-grant-governance` 同语义）。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 写库前已脱敏：原因框最容易粘进敏感片段，而留痕面只增不删。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  revokeReason: string | null;

  /** 只由服务端写（解密路径成功后节流更新），客户端无法设置。 */
  @Column({ type: "timestamptz", nullable: true })
  lastUsedAt: Date | null;

  /** 创建者用户名留痕（用户被删后行随之 CASCADE，故这里存的是快照）。 */
  @Column({ type: "varchar", length: 64 })
  createdBy: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
