import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 授权码信封（R38 / P0-2）：一次性、5 分钟、只存哈希。
 *
 * ## 为什么单独一张表
 *
 * 授权码的生命周期是「签发 → 消费者恰好兑一次 → 过期或弃用」，与同意行的「长期存在、
 * 可撤销」没有共同字段语义。合成一张表就要在同一行上同时表达消费位、撤销位、过期位，
 * 任何一次条件写都得说清三者，等于把「码不能被重放」这条不变量稀释成三个分支。
 *
 * ## 三元绑定
 *
 * 一行同时钉住 `appClientId` + `redirectUri` + `userId`：兑换时必须三者都与请求一致
 * （redirect 逐字节相等）。少了任何一维，攻击者就能「用自己注册的回调用别人的码」
 * 或「拿 A 应用的码换 B 应用的令牌」。
 *
 * ## PKCE
 *
 * `codeChallengeMethod` 由 DDL CHECK 锁死为 `S256`；`plain` 在库这一层就写不进去。
 * `codeChallenge` 是 S256 摘要的 base64url 文本（43~128 位，RFC 7636），不是密钥本身，
 * 但仍是校验料，故整行不对读面开放。
 *
 * ## 凭据列
 *
 * `codeHash` = sha256(授权码明文)，`select: false`：唯一取用点是兑换时的按哈希定位，
 * 任何列表/详情读面都不该看见它。
 */
@Entity("app_authorization_codes")
@Index("idx_app_authorization_codes_expires", ["expiresAt"])
export class AppAuthorizationCode {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /**
   * 授权码明文的 sha256 hex（唯一约束 `uq_app_authorization_codes_hash`）。
   *
   * `select: false`：定位靠 WHERE 谓词即可（与 `api_keys.keyHash` 同口径），
   * 不需要把摘要带进任何返回对象。
   */
  @Column({ type: "varchar", length: 64, select: false })
  codeHash: string;

  /** 签发给哪个接入客户端（外键到 `app_clients.id`）。 */
  @Column({ type: "uuid" })
  appClientId: string;

  /** 同意人（外键到 `users.id`）：兑换出的访问权代表这个人。 */
  @Column({ type: "integer" })
  userId: number;

  /** 本次同意范围内的 scope 词表（非空，DDL CHECK）。 */
  @Column({ type: "text", array: true })
  scopes: string[];

  /** 签发时绑定的回跳地址（兑换时必须**逐字节**相等）。 */
  @Column({ type: "text" })
  redirectUri: string;

  /** PKCE S256 摘要（base64url 文本）。 */
  @Column({ type: "varchar", length: 128 })
  codeChallenge: string;

  /** 固定 `S256`（DDL CHECK 收口值域）。 */
  @Column({ type: "varchar", length: 8, default: "S256" })
  codeChallengeMethod: string;

  /** 过期时刻（签发 + 5 分钟）；过期行等价于无效。 */
  @Column({ type: "timestamptz" })
  expiresAt: Date;

  /** 被兑换的时刻；非空即「已用过」，重放必须被拒。 */
  @Column({ type: "timestamptz", nullable: true })
  consumedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
