import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 证据类型封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const COMPLIANCE_EVIDENCE_TYPES = [
  "policy_snapshot",
  "result_note",
  "drift_detected",
] as const;
export type ComplianceEvidenceType = (typeof COMPLIANCE_EVIDENCE_TYPES)[number];

/** 证据载荷：只追加，不覆盖；不同 evidenceType 的字段由服务层约定。 */
export type ComplianceEvidencePayload = Record<string, unknown>;

/**
 * 合规巡检证据链行（`compliance_check_evidence`，迁移 316）。
 *
 * 一行 = 一次巡检运行上的一条只追加证据。与 `compliance_check_results` 的
 * 逐项结果不同，这里记录的是「整个运行依据的模板策略指纹」与「结论备注 /
 * 漂移信号」，用于事后审计与跨运行核对。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；索引声明与 DDL 同名同列，
 * `scripts/check-index-drift.mjs` 静态对账。
 */
@Entity("compliance_check_evidence")
@Index("idx_compliance_check_evidence_run_created", ["runId", "createdAt"])
@Index("idx_compliance_check_evidence_hash_created", [
  "templateVersionHash",
  "createdAt",
])
export class ComplianceCheckEvidence {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  runId: string;

  @Column({ type: "uuid" })
  templateId: string;

  /** 当时模板 items + severity 的 canonical JSON sha256（64 位小写十六进制）。 */
  @Column({ type: "varchar", length: 64 })
  templateVersionHash: string;

  @Column({ type: "varchar", length: 32 })
  evidenceType: ComplianceEvidenceType;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  payload: ComplianceEvidencePayload;

  /** 写入证据的用户 id（users.id 同值，varchar 兼容未来外部目录主体）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  actorUserId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
