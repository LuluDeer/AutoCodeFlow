import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 工作台实时会话画布支持的产物类型集合。 */
export const SESSION_WORKSPACE_ARTIFACT_TYPES = [
  "markdown",
  "code",
  "json",
  "csv",
  "mermaid",
  "checklist",
  "html_preview",
] as const;

export type SessionWorkspaceArtifactType =
  (typeof SESSION_WORKSPACE_ARTIFACT_TYPES)[number];

/** 支持的企业资产沉淀目标类型。 */
export const SESSION_WORKSPACE_PROMOTE_TARGETS = [
  "kb_doc",
  "sop_draft",
  "task_draft",
] as const;

export type SessionWorkspacePromoteTarget =
  (typeof SESSION_WORKSPACE_PROMOTE_TARGETS)[number];

/** 单条不可变版本快照结构（存储在 `revisions_json` 内，按上限 20 版滚动保留）。 */
export interface WorkspaceArtifactRevision {
  version: number;
  title: string;
  artifactType: SessionWorkspaceArtifactType;
  language: string | null;
  content: string;
  summary: string | null;
  contentSha256: string;
  lineCount: number;
  charCount: number;
  changeNote: string | null;
  restoredFromVersion: number | null;
  createdAt: string;
  createdByUserId: number | null;
  createdByUsername: string | null;
}

/** 产物沉淀为企业资产的血缘记录（存储在 `promoted_assets_json` 内）。 */
export interface WorkspacePromotedAssetRecord {
  target: SessionWorkspacePromoteTarget;
  mode: "created" | "prefill";
  assetId: string | null;
  assetUrl: string | null;
  title: string;
  sourceVersion: number;
  promotedAt: string;
  promotedByUserId: number | null;
  promotedByUsername: string | null;
}

/** 根据产物类型提取的轻量结构化元数据（便于工作台前端实时呈现摘要与安全提示）。 */
export interface WorkspaceArtifactMetadata {
  lineCount: number;
  charCount: number;
  contentSha256: string;
  checklist?: {
    totalItems: number;
    checkedItems: number;
    uncheckedItems: number;
  };
  csv?: {
    rowCount: number;
    columnCount: number;
    headers: string[];
  };
  json?: {
    valid: boolean;
    topLevelKind: "object" | "array" | "primitive" | "invalid";
    keyCount?: number;
    itemCount?: number;
  };
  mermaid?: {
    diagramType: string | null;
  };
  htmlPreview?: {
    sandboxRecommended: true;
    hasScriptTag: boolean;
    hasInlineEventHandler: boolean;
  };
}

/**
 * 工作台实时会话画布与置顶产物实体（`session_workspace_items`，迁移 `1790000000416`）。
 *
 * 约定：
 *  - 所有索引均在迁移 DDL 中声明，实体侧不声明 `@Index`；
 *  - 每次正文/元数据更新递增 `version` 并追加一条不可变快照至 `revisionsJson`（上限 20 版）；
 *  - 置顶与排序变更不递增正文版本号，避免污染内容修订历史。
 */
@Entity("session_workspace_items")
export class SessionWorkspaceItem {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属 Agent 会话 ID（对齐 `agent_sessions.id`，uuid）。 */
  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 产物创建者用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "owner_user_id", type: "integer", nullable: true })
  ownerUserId: number | null;

  /** 产物标题（1..200 字符）。 */
  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** 产物类型（markdown / code / json / csv / mermaid / checklist / html_preview）。 */
  @Column({
    name: "artifact_type",
    type: "varchar",
    length: 32,
    default: "markdown",
  })
  artifactType: SessionWorkspaceArtifactType;

  /** 可选语言标识（如 sql / python / typescript / yaml / bash）。 */
  @Column({ name: "language", type: "varchar", length: 48, nullable: true })
  language: string | null;

  /** 产物最新正文内容。 */
  @Column({ name: "content", type: "text", default: "" })
  content: string;

  /** 可选简短说明（最长 500 字符）。 */
  @Column({ name: "summary", type: "varchar", length: 500, nullable: true })
  summary: string | null;

  /** 自定义标签数组。 */
  @Column({
    name: "tags",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  tags: string[];

  /** 来源消息步骤序号（关联 `agent_steps.seq`，便于回溯对话上下文）。 */
  @Column({ name: "source_step_seq", type: "integer", nullable: true })
  sourceStepSeq: number | null;

  /** 是否置顶在会话画布顶部。 */
  @Column({ name: "pinned", type: "boolean", default: false })
  pinned: boolean;

  /** 排序权重（数值越小排位越靠前）。 */
  @Column({ name: "pin_order", type: "integer", default: 0 })
  pinOrder: number;

  /** 置顶时刻（置顶时自动写入，取消置顶清空）。 */
  @Column({ name: "pinned_at", type: "timestamptz", nullable: true })
  pinnedAt: Date | null;

  /** 当前正文版本号（从 1 开始单调递增）。 */
  @Column({ name: "version", type: "integer", default: 1 })
  version: number;

  /** 不可变历史修订快照列表（上限 20 版，按版本号升序存储）。 */
  @Column({
    name: "revisions_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  revisionsJson: WorkspaceArtifactRevision[];

  /** 沉淀到企业资产的血缘记录列表。 */
  @Column({
    name: "promoted_assets_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  promotedAssetsJson: WorkspacePromotedAssetRecord[];

  /** 结构化派生元数据（清单完成度、CSV 维度、JSON 校验、HTML 沙箱提示等）。 */
  @Column({
    name: "metadata_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  metadataJson: WorkspaceArtifactMetadata;

  /** 最近一次更新操作人用户 ID。 */
  @Column({ name: "updated_by_user_id", type: "integer", nullable: true })
  updatedByUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
