import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type {
  EvidencePackBundle,
  EvidencePackScopeType,
  EvidencePackStatus,
  EvidencePackSummaryCounts,
} from "../evidence-pack.types";

/**
 * W44-14（r78 K5）：`evidence_packs` 实体（迁移 `1790000000390-AddEvidencePacks`）。
 *
 * 物理列名使用 snake_case，TS 属性使用 camelCase；索引只在迁移 DDL 中声明，
 * 实体不挂 `@Index`（与 `employee.entity.ts` / `agent-thread.entity.ts` 同款取舍，
 * 避免 index-drift 守卫把属性路径与物理列名误判为漂移）。
 */
@Entity("evidence_packs")
export class EvidencePack {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "title", type: "varchar", length: 160 })
  title: string;

  @Column({ name: "scope_type", type: "varchar", length: 16 })
  scopeType: EvidencePackScopeType;

  @Column({ name: "scope_id", type: "varchar", length: 128 })
  scopeId: string;

  @Column({ name: "period_start", type: "timestamptz" })
  periodStart: Date;

  @Column({ name: "period_end", type: "timestamptz" })
  periodEnd: Date;

  @Column({ name: "status", type: "varchar", length: 16, default: "ready" })
  status: EvidencePackStatus;

  @Column({ name: "sha256", type: "varchar", length: 64 })
  sha256: string;

  @Column({ name: "size_bytes", type: "integer", default: 0 })
  sizeBytes: number;

  @Column({
    name: "summary_counts",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  summaryCounts: EvidencePackSummaryCounts;

  @Column({ name: "bundle_json", type: "jsonb" })
  bundleJson: EvidencePackBundle;

  @Column({ name: "markdown_summary", type: "text" })
  markdownSummary: string;

  @Column({ name: "retention_until", type: "timestamptz", nullable: true })
  retentionUntil: Date | null;

  @Column({ name: "sealed_at", type: "timestamptz", nullable: true })
  sealedAt: Date | null;

  @Column({ name: "sealed_by", type: "varchar", length: 64, nullable: true })
  sealedBy: string | null;

  @Column({ name: "created_by", type: "varchar", length: 64 })
  createdBy: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
