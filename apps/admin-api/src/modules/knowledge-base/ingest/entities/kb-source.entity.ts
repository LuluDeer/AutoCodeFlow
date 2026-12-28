import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 网页导入来源状态（与迁移 `chk_kb_sources_status` 同值域）。 */
export type KbSourceStatus = "pending" | "ready" | "failed";

/** 状态值域（DTO 白名单 / CHECK 约束同口径）。 */
export const KB_SOURCE_STATUSES: readonly KbSourceStatus[] = [
  "pending",
  "ready",
  "failed",
];

/**
 * 知识库网页导入来源（`kb_sources`，迁移 1790000000300）。
 *
 * 一行 = 某个 URL 的一次导入登记：
 *  - `url` 全局唯一（同一 URL 只保留一条来源），重复导入复用同一行并重同步；
 *  - `status` 三态：pending（已登记未抓取）/ ready（已入库）/ failed（抓取或
 *    解析失败，原因写在 `errorMessage`）；
 *  - `contentHash` 是"标题 + 正文"的 sha256；重同步时 hash 未变 ⇒ 只更新
 *    `lastFetchedAt`，不动知识文档（避免每次同步都产生一个历史版本）；
 *  - `docId` 指向生成的 `kb_docs.id`（删除来源不删文档，除非显式归档）；
 *  - `createdByUserId` 存 `users.id` 的字符串形态（列口径 varchar(64)），
 *    读 / 改 / 删一律按它过滤隔离，越权访问统一 404。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）。
 */
@Entity("kb_sources")
@Index("uq_kb_sources_url", ["url"], { unique: true })
@Index("idx_kb_sources_owner", ["createdByUserId", "createdAt"])
export class KbSource {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 2048 })
  url: string;

  /** 展示标题：抓到的 `<title>` 或调用方显式指定；失败时可能为空。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  title: string | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: KbSourceStatus;

  /** 最近一次抓取尝试时间（成功与失败都会写，便于运维判断"多久没同步"）。 */
  @Column({ type: "timestamptz", nullable: true })
  lastFetchedAt: Date | null;

  /** "标题 + 正文"的 sha256（64 hex）；pending 阶段为 NULL。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  contentHash: string | null;

  /** 关联知识文档 id（`kb_docs.id`）；未入库为 NULL。 */
  @Column({ type: "uuid", nullable: true })
  docId: string | null;

  /** 失败原因（截断到 500 字符，与列宽同口径）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  errorMessage: string | null;

  /** 归属用户 id（`users.id` 的字符串形态）。 */
  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
