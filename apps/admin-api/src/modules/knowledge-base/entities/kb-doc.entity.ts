import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";

/**
 * KB 可见范围三档（与迁移 `chk_kb_docs_visibility` 同值域）：
 * - `private`：仅作者 + `aclUserIds` 内用户可见；
 * - `project`：所属项目成员可见（`projectId` 必填）；
 * - `authenticated`：全员登录可见。
 */
export type KbDocVisibility = "private" | "project" | "authenticated";

export const KB_DOC_VISIBILITIES: readonly KbDocVisibility[] = [
  "private",
  "project",
  "authenticated",
];

/**
 * 团队知识库 / 业务手册文档（R40-S4 KB Docs）。
 *
 * 定位区别于既有域：SOP 是执行流程步骤、`execution_artifacts` 是任务产物、
 * `memory` 是员工事实记忆；本表是**人工维护**的业务规则 / 操作手册 / 制度文档。
 *
 * 列名逐字 camelCase（`"ownerUserId"` / `"projectId"` / `"aclUserIds"` …），
 * 与迁移 `1790000000262-CreateKbDocs` DDL 一致；`tags` / `aclUserIds` 为 jsonb
 * 字符串/整数数组，默认 `'[]'::jsonb`，避免 PG 数组 query builder 坑。
 *
 * 软归档：`archivedAt` 非空即归档，读面与写面默认剔除；不做物理删除。
 */
@Entity("kb_docs")
@Index("IDX_kb_docs_owner", ["ownerUserId"])
@Index("IDX_kb_docs_visibility", ["visibility"])
@Index("IDX_kb_docs_project", ["projectId"])
export class KbDoc {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text" })
  content: string;

  /** 目录路径字符串，如 `人事/考勤`；空串表示未分目录。 */
  @Column({ type: "varchar", length: 500, default: "" })
  folder: string;

  /** 标签数组（jsonb，字符串）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  tags: string[];

  @Column({ type: "varchar", length: 16 })
  visibility: KbDocVisibility;

  /** visibility=project 时必填；其余档位恒为 NULL。 */
  @Column({ type: "uuid", nullable: true })
  projectId: string | null;

  /** private 文档额外授权用户 id 列表（jsonb，users.id 为整数）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  aclUserIds: number[];

  /** 创建者（users.id 为整数，非 uuid）。 */
  @Column({ type: "int" })
  ownerUserId: number;

  /** 乐观锁版本号，从 1 递增。 */
  @Column({ type: "int", default: 1 })
  version: number;

  /** 最近一次修改者（users.id）。 */
  @Column({ type: "int", nullable: true })
  updatedByUserId: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;

  /** 软归档时间；NULL = 正常可见。 */
  @Column({ type: "timestamptz", nullable: true })
  archivedAt: Date | null;
}
