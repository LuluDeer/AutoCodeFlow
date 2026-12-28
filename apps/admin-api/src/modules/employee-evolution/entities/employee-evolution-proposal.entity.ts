import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const EVOLUTION_PROPOSAL_STATUSES = [
  "draft",
  "approved",
  "rejected",
  "superseded",
] as const;
export type EvolutionProposalStatus =
  (typeof EVOLUTION_PROPOSAL_STATUSES)[number];

export const EVOLUTION_PROPOSAL_TYPES = [
  "append_lesson",
  "refine_constraint",
  "graduate_to_sop",
] as const;
export type EvolutionProposalType = (typeof EVOLUTION_PROPOSAL_TYPES)[number];

export const EVOLUTION_PROPOSAL_SOURCES = ["reflection", "manual"] as const;
export type EvolutionProposalSource =
  (typeof EVOLUTION_PROPOSAL_SOURCES)[number];

export const EVOLUTION_EVIDENCE_KINDS = [
  "trigger_run_failure",
  "work_item_failure",
  "audit_rejection",
  "negative_feedback",
  "memory_episode",
  "memory_experience",
  "manual_note",
] as const;
export type EvolutionEvidenceKind = (typeof EVOLUTION_EVIDENCE_KINDS)[number];

export interface EvolutionEvidenceItem {
  kind: EvolutionEvidenceKind;
  id: string;
  summary: string;
  occurredAt: string;
}

export interface EvolutionPatchPayload {
  /** 目标提示词章节标题（`append_lesson` / `refine_constraint`）。 */
  sectionHeading?: string;
  /** 目标员工版本字段，当前支持 `personaPrompt`。 */
  targetField?: "personaPrompt";
  /** `append_lesson` 追加的经验教训 Markdown 段落。 */
  lessonMarkdown?: string;
  /** `refine_constraint` 追加的硬性约束规则。 */
  constraintRule?: string;
  /** `refine_constraint` 关联的能力 key 列表。 */
  capabilityKeys?: string[];
  /** `refine_constraint` 要合并到 `employee_version.approval_policy` 的增量策略。 */
  approvalPolicyPatch?: Record<string, unknown>;
  /** `graduate_to_sop` 建议的 SOP slug。 */
  slug?: string;
  /** `graduate_to_sop` 建议的 SOP 标题。 */
  title?: string;
  /** `graduate_to_sop` 建议的 SOP Markdown 正文骨架。 */
  bodyMarkdown?: string;
  /** `graduate_to_sop` 建议的 SOP YAML front-matter。 */
  frontMatterYaml?: string;
  /** `graduate_to_sop` 建议的能力域声明。 */
  capabilities?: string[];
  /** `graduate_to_sop` 待管理员补齐的验收项提示。 */
  acceptanceHints?: string[];
  /** 反思聚类去重键，用于同主题新一轮反思自动取代过期草稿。 */
  clusterKey?: string;
  /** 生成草稿版本时写入的 changelog 摘要。 */
  changelogSummary?: string;
  /** 若目标草稿服务缺席时保留的受控暂存快照（只读留痕，不自动发布）。 */
  stagedDraftPayload?: Record<string, unknown>;
  /** 允许保留其他扩展键（如 diff 预览元数据）。 */
  [key: string]: unknown;
}

/**
 * 数字员工受控自进化提案表（`employee_evolution_proposals`，迁移 1790000000419）。
 *
 * 约定：
 * - 物理列名 snake_case，TS 属性 camelCase；
 * - 全部索引只在迁移 DDL 声明，实体不挂 `@Index`（避免 `check-index-drift` 假漂移）。
 */
@Entity("employee_evolution_proposals")
export class EmployeeEvolutionProposal {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "draft",
  })
  status: EvolutionProposalStatus;

  @Column({ name: "proposal_type", type: "varchar", length: 32 })
  proposalType: EvolutionProposalType;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  @Column({ name: "rationale", type: "text" })
  rationale: string;

  @Column({
    name: "patch_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  patchJson: EvolutionPatchPayload;

  @Column({
    name: "evidence_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  evidenceJson: EvolutionEvidenceItem[];

  @Column({
    name: "source",
    type: "varchar",
    length: 16,
    default: "reflection",
  })
  source: EvolutionProposalSource;

  @Column({ name: "staged_asset_id", type: "uuid", nullable: true })
  stagedAssetId: string | null;

  @Column({
    name: "resolved_by_user_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  resolvedByUserId: string | null;

  @Column({ name: "resolved_at", type: "timestamptz", nullable: true })
  resolvedAt: Date | null;

  @Column({ name: "resolution_note", type: "text", nullable: true })
  resolutionNote: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
