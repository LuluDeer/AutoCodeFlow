import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 用户对某个接入客户端的**同意行**（R38 / P0-2）。
 *
 * ## 一行代表什么
 *
 * 「用户 U 同意客户端 C 以 U 的名义做 scopes 里列的事」——这是**长期**事实，令牌只是
 * 它当下的一种表达：令牌撤销（`accessTokenHash` 置空）不改变同意行存在过，撤销同意
 * （`revokedAt`）才让整份关系作废。分开这两件事，是为了让「这个应用还在我的授权列表里、
 * 只是当前没有可用令牌」与「我已经把这个应用撤掉了」在库里有区别。
 *
 * ## 为什么有 `scopeFingerprint`
 *
 * 同一条同意可能被**再次同意**（用户改了范围）。指纹 = 排序后 sha256(scopes)，于是
 * 「范围有没有变」是一次比较而不是一次语义 diff；变更时旧令牌必须失效（service 在
 * 覆盖范围时清空令牌列），否则「缩小了范围但旧令牌仍带大范围」就是一次静默越权。
 *
 * ## 凭据列
 *
 * `accessTokenHash` 与 `accessTokenExpiresAt` 都是 `select: false`：默认任何读面
 * （我的授权列表、审计详情、未来 A2A 校验除外的路径）都拿不到它们，唯一显式取用的
 * 是解析不透明令牌的那一条查询。库里存的是 sha256，明文只出现在一次令牌响应里。
 */
@Entity("app_authorizations")
@Index("ux_app_authorizations_client_user", ["appClientId", "userId"], {
  unique: true,
})
@Index("idx_app_authorizations_user", ["userId"])
export class AppAuthorization {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 接入客户端标识（`app_clients.id`，外键 CASCADE：客户端删了，同意随之消失）。 */
  @Column({ type: "uuid" })
  appClientId: string;

  /** 授权人（`users.id`，外键 CASCADE：用户删了，他给出的同意一并消失）。 */
  @Column({ type: "integer" })
  userId: number;

  /** 同意范围内的 scope 词表（规范顺序，非空——DDL 有 `cardinality > 0` 的 CHECK）。 */
  @Column({ type: "text", array: true, default: () => "'{}'" })
  scopes: string[];

  /** 排序后 scopes 的 sha256 hex；范围变更时作废旧访问权的判据。 */
  @Column({ type: "varchar", length: 64 })
  scopeFingerprint: string;

  /**
   * 当前有效不透明访问令牌的 sha256 hex；无可用令牌时为空。
   *
   * 刻意 `select: false`：它虽是不可逆摘要，但仍是「能对上一把锁的钥匙影子」——
   * 任何默认读面带上它都只会扩大泄露面（撤销时我们直接清空，不需要读旧值）。
   */
  @Column({ type: "varchar", length: 64, nullable: true, select: false })
  accessTokenHash: string | null;

  /**
   * 上述不透明访问令牌的到期时刻（签发时 now + 900s）。
   *
   * 与 `accessTokenHash` 成对 `select: false`：两者是同一份凭据的两半，只暴露一半
   * 没有意义，而默认读面带出到期时刻只会诱导调用方在没取到哈希的路径上误判「令牌有效」。
   */
  @Column({ type: "timestamptz", nullable: true, select: false })
  accessTokenExpiresAt: Date | null;

  /** 同意发生的时刻（再次同意会刷新它）；列表按它倒序。 */
  @Column({ type: "timestamptz" })
  grantedAt: Date;

  /** 整份同意的绝对到期时刻；空 = 不过期。 */
  @Column({ type: "timestamptz", nullable: true })
  expiresAt: Date | null;

  /** 撤销时刻（终态：撤销后不提供恢复，要恢复就再同意一次并产生新的范围指纹）。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  /** 最近一次被使用的时刻（服务端写，客户端不得传）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}

/** 读面视图（**不含**任何令牌列）：`GET /api/me/authorizations` 的元素形状。 */
export interface AppAuthorizationView {
  id: string;
  appName: string;
  clientId: string;
  scopes: string[];
  grantedAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}
