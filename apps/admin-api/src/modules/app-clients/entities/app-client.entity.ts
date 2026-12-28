import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";

/**
 * 接入客户端（**不是**平台里被部署的「应用」，见命名口径）。
 *
 * ## 为什么叫 app_client 而不是 application / app
 *
 * `applications` 表已经被「被部署的业务应用」占用（`modules/application/`）。
 * 本实体是**第三方接入方**（外部系统拿 client_id + client_secret 代表平台做事），
 * 两概念混名会让管理界面出现两个「应用」。故全链路统一：
 *   · 实体 / 表 / 路由 / 错误码 / 审计资源名 = `app_client` / `app_clients` / `app-clients`；
 *   · 中文界面名 = **「接入客户端」**（`docs/plan/r38/gap-app-authorization.md` §4.3 P2-3）。
 *
 * ## 安全不变量
 *
 * - `secretHash` = sha256(client_secret 明文)，复用 `api-keys/api-key.util.hashApiKey`；
 *   明文**只在创建响应里出现一次**，库里没有任何列能还原它。
 * - `secretPrefix` 只够显示/对账（8 字符），不足以反推。
 * - `redirectUris` 存**规范化后的精确字符串**，匹配规则是逐字节相等
 *   （见 `app-client-redirect.util.ts`）——不做前缀 / 通配 / 子域放宽。
 * - 撤销是**终态**（`status='revoked'` + `revokedAt` 非空，由 DDL CHECK 成对约束），
 *   没有「恢复」路径：要重新接入就再注册一个客户端。
 */
export const APP_CLIENT_STATUSES = ["active", "revoked"] as const;

/** 接入客户端状态机：只有两个状态，`revoked` 是终态。 */
export type AppClientStatus = (typeof APP_CLIENT_STATUSES)[number];

/**
 * 这道闸是「撤销即拒绝」的**单一判据**：任何入口（回调白名单判定、client_secret
 * 校验、管理面变更）都必须先过它，不许各自写一份 `status === "active"`。
 * 两个条件同时成立才算可用——只看 `status` 会漏掉「`revokedAt` 已写但 `status`
 * 因故未改」的脏行，只看 `revokedAt` 会漏掉将来可能新增的非 active 常态。
 */
export function isAppClientUsable(
  row: Pick<AppClient, "status" | "revokedAt">,
): boolean {
  return row.status === "active" && row.revokedAt === null;
}

@Entity("app_clients")
@Index("idx_app_clients_status", ["status"])
@Index("idx_app_clients_owner", ["ownerUserId"])
export class AppClient {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 人类可读名（全局限唯一，DDL 约束 `uq_app_clients_name`）。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** 对外的 client_id（公开标识，非密钥；全局唯一，DDL 约束 `uq_app_clients_clientId`）。 */
  @Column({ type: "varchar", length: 64 })
  clientId: string;

  /**
   * sha256 hex of the client_secret plaintext. Never leaves the service.
   *
   * `select: false` 是刻意的：默认任何 `find`/`findOne` 都取不到它，唯一需要它的
   * 路径是 `verifySecret`（显式列 select）。这样「把实体直接返回给调用方」这类
   * 将来可能出现的写法不会顺手把哈希带出去（与 api_keys.keyHash 同一纪律）。
   */
  @Column({ type: "varchar", length: 64, select: false })
  secretHash: string;

  /** 明文 secret 的前 8 字符——仅展示/对账，反推不出完整值。 */
  @Column({ type: "varchar", length: 16 })
  secretPrefix: string;

  /** 精确回调白名单（规范化 https 绝对 URL，逐字节匹配）。 */
  @Column({ type: "text", array: true, default: () => "'{}'" })
  redirectUris: string[];

  /** 归属人（谁为这个接入方负责；users.id，DDL 外键 CASCADE）。 */
  @Column({ type: "integer" })
  ownerUserId: number;

  @Column({ type: "varchar", length: 16, default: "active" })
  status: AppClientStatus;

  /** 创建者（可与 ownerUserId 不同：管理员代注册）。 */
  @Column({ type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  /** 撤销时刻；与 `status='revoked'` 成对（DDL CHECK `chk_app_clients_revoked_pair`）。 */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt: Date | null;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
