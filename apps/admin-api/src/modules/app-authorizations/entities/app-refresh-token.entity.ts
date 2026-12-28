import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * OAuth 刷新令牌行（R40-S10）：一次一换（rotation）+ 重放族吊销（family revoke）。
 *
 * ## 一行代表什么
 *
 * 一把不透明刷新令牌的**服务端影子**：明文 `rt_<32 字节 base64url>` 只在一次
 * 令牌响应里出现，库里只存 sha256 hex（`tokenHash`，`select: false`）。一把
 * 刷新令牌被消费（轮换）后即置终态：`rotatedAt` + `revokedAt` 非空，并把后继
 * 令牌的哈希记进 `replacedByHash`，形成可追溯的轮换链。
 *
 * ## 家族（`familyId`）与绝对上限（`familyExpiresAt`）
 *
 * 同一条同意行的整串轮换共用一个 `familyId`（首次签发时生成的 uuid，轮换沿用
 * 不换）。`familyExpiresAt` 是这个家族的**绝对寿命上限**（首次签发 = now + 30 天，
 * 轮换时沿用、不随新令牌后延）：即使令牌一直被正常轮换，超过家族上限也必须重新
 * 走授权码流程——否则「一把泄漏的刷新令牌 + 持续轮换」就是一份永不失效的长期凭据。
 *
 * ## 重放检测口径
 *
 * `rotatedAt IS NOT NULL` 的行已是被消费过的旧令牌。再次提交这样的令牌 = 重放：
 * service 在事务外把整个 `familyId` 下未撤销的行全部吊销，并连带撤销同意行
 * （见 `app-authorizations.service.ts` 的轮换分支）。检测依据是 `rotatedAt`，
 * 不是 `revokedAt`：正常轮换的旧行两者都非空，而家族批量吊销只补 `revokedAt`。
 *
 * ## 凭据列口径
 *
 * `tokenHash` = sha256(刷新令牌明文)，`select: false`：唯一取用点是兑换时按
 * 哈希定位行，任何列表/详情读面都不该看见它（与 `app_authorization_codes.codeHash`
 * 同口径）。`replacedByHash` 存的是后继令牌的哈希（可追溯链），同样不进读面。
 */
@Entity("app_refresh_tokens")
@Index("uq_app_refresh_tokens_hash", ["tokenHash"], { unique: true })
@Index("idx_app_refresh_tokens_authorization", ["authorizationId"])
@Index("idx_app_refresh_tokens_family", ["familyId"])
export class AppRefreshToken {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属同意行（`app_authorizations.id`；普通列 + 索引，不建外键，同本仓既有惯例）。 */
  @Column({ type: "uuid" })
  authorizationId: string;

  /** 签发时绑定的客户端公开标识（`app_clients.clientId`，`acfc_` 前缀）。 */
  @Column({ type: "varchar", length: 64 })
  clientId: string;

  /**
   * 刷新令牌明文的 sha256 hex（唯一约束 `uq_app_refresh_tokens_hash`）。
   *
   * `select: false`：定位靠 WHERE 谓词即可（与 `codeHash` 同口径），不需要把
   * 摘要带进任何返回对象。
   */
  @Column({ type: "varchar", length: 64, select: false })
  tokenHash: string;

  /** 轮换家族标识（uuid）；同一条同意行的整串轮换共用，轮换沿用不换。 */
  @Column({ type: "varchar", length: 36 })
  familyId: string;

  /** 家族内代数（首次签发 = 1，轮换 +1；留作后续家族审计/限额使用）。 */
  @Column({ type: "integer", default: 1 })
  version: number;

  /** 签发时刻。 */
  @Column({ type: "timestamptz" })
  issuedAt: Date;

  /** 本把令牌的到期时刻（签发 + `OAUTH_REFRESH_TTL_DAYS`，默认 7 天）。 */
  @Column({ type: "timestamptz" })
  expiresAt: Date;

  /** 家族绝对到期时刻（首次签发 + 30 天；轮换沿用不后延）。 */
  @Column({ type: "timestamptz" })
  familyExpiresAt: Date;

  /** 被轮换消费的时刻；非空即「已用过」，再次提交按重放处置。 */
  @Column({ type: "timestamptz", nullable: true })
  rotatedAt: Date | null;

  /** 撤销时刻（家族批量吊销 / 同意行撤销联动写入）。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 后继轮换令牌的哈希（轮换链追溯）；未被轮换消费时为空。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  replacedByHash: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
