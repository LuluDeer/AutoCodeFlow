import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const KB_WATCH_AUDIT_RESOURCE = "kb_freshness_policy" as const;

export const KB_WATCH_AUDIT_ACTIONS = {
  POLICY_UPSERT: "kb_watch.policy_upsert",
  VERIFY_FRESH: "kb_watch.verify_fresh",
  REQUEST_REINDEX: "kb_watch.request_reindex",
} as const;

export const KB_WATCH_REINDEX_REQUESTED_EVENT =
  "kb_watch.reindex_requested" as const;

/**
 * 知识库文档新鲜度策略与巡检状态实体（`kb_freshness_policies`）。
 *
 * 所有索引与唯一约束统一声明在迁移 `1790000000441-AddKnowledgeWatchSources.ts` 的 DDL 中，
 * 本实体不声明任何 `@Index` 装饰器，避免索引漂移。
 */
@Entity("kb_freshness_policies")
export class KbFreshnessPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 对应 `kb_docs.id`（唯一约束在迁移 DDL `uq_kb_freshness_policies_doc_id` 声明）。 */
  @Column({ name: "doc_id", type: "uuid" })
  docId: string;

  /** 最大新鲜期（天，默认 90，范围 1..3650）。 */
  @Column({ name: "max_age_days", type: "integer", default: 90 })
  maxAgeDays: number;

  /** 外部来源地址（如 Wiki / Git / 文档系统 URI，可空）。 */
  @Column({ name: "source_uri", type: "varchar", length: 512, nullable: true })
  sourceUri: string | null;

  /** 文档内容 SHA-256 摘要（64 位十六进制，可空）。 */
  @Column({
    name: "content_sha256",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  contentSha256: string | null;

  /** 负责维护该文档新鲜度的用户 ID（对应 `users.id` 整型主键，严禁 UUID）。 */
  @Column({ name: "owner_user_id", type: "integer", nullable: true })
  ownerUserId: number | null;

  /** 最近一次人工核验「仍有效/新鲜」的时间。 */
  @Column({ name: "last_verified_at", type: "timestamptz", nullable: true })
  lastVerifiedAt: Date | null;

  /** 最近一次人工核验的操作人 ID（对应 `users.id` 整型主键，严禁 UUID）。 */
  @Column({ name: "last_verified_by", type: "integer", nullable: true })
  lastVerifiedBy: number | null;

  /** 最近一次请求重建分块索引的时间（供后台索引器消费）。 */
  @Column({ name: "reindex_requested_at", type: "timestamptz", nullable: true })
  reindexRequestedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
