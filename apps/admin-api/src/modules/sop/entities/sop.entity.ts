import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * P5（agent-and-deployment）：SOP 主表（设计文档 04 §2.1）。
 *
 * SOP = 「文档 + 契约」的合体：`bodyMarkdown` 是给人/LLM 看的血肉，
 * `frontMatterJson` 是给平台代码校验的骨架（验收命令、能力要求、硬边界）。
 * 两者分离的理由（04 §1）：只有 Markdown 平台无法程序化校验「SOP 是否被
 * 执行」；只有 YAML 人和 LLM 都读不懂。
 *
 * 本表承载**当前态**；历史版本在 `sop_versions`（不可变快照）。发布前
 * `currentVersion` 为 NULL（从未发布过），`status` 停留在 `draft`。
 */

/** SOP 状态——封闭枚举，drift 由 check 脚本钉住。 */
export const SOP_STATUSES = ["draft", "published", "deprecated"] as const;
export type SopStatus = (typeof SOP_STATUSES)[number];

@Entity("sops")
@Index("idx_sops_status_updatedAt", ["status", "updatedAt"])
// convert-to-sop 的来源唯一键：只约束 convert 写入的行（非 convert 草稿/正式 SOP
// 的 convertKey 恒为 NULL，PG 唯一索引允许多行 NULL）。与迁移
// 1790000000207-AddSopConvertDedupKey 的 uq_sops_convertKey 逐字对应。
@Index("uq_sops_convertKey", ["convertKey"], {
  unique: true,
  where: '"convertKey" IS NOT NULL',
})
export class Sop {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 机器可读标识（如 `daily-report`）。全仓唯一，指派与拉取都按它寻址。 */
  @Column({ type: "varchar", length: 128, unique: true })
  slug: string;

  @Column({ type: "varchar", length: 255 })
  title: string;

  /** 当前已发布版本（semver）。NULL = 从未发布（草稿态）。 */
  @Column({ type: "varchar", length: 32, nullable: true })
  currentVersion: string | null;

  @Column({ type: "varchar", length: 16, default: "draft" })
  status: SopStatus;

  /**
   * 关联应用（可选——声明式 SOP 的验收锚点未必挂在某个应用上）。
   * 存 id 不加 FK 约束（对齐 AddAgentRuntimeTables 先例：跨模块引用
   * 用可空列 + 索引，避免跨模块迁移顺序耦合）。
   */
  @Column({ type: "uuid", nullable: true })
  applicationId: string | null;

  /**
   * 解析后的 front-matter（**机器读的契约**）。存解析结果而非原文：
   * 校验、执行器拉取、scope 推导都读这里，不必每次重新 parse。
   */
  @Column({ type: "jsonb", nullable: true })
  frontMatterJson: Record<string, unknown> | null;

  @Column({ type: "text", nullable: true })
  bodyMarkdown: string | null;

  /** 创建者：`agent:<sessionId>` 或 `user:<id>`（审计与定责用）。 */
  @Column({ type: "varchar", length: 128 })
  createdBy: string;

  /**
   * convert-to-sop 幂等键，形如 `convert:<sessionId>`；**只有 convert 落库时写**。
   *
   * 与 slug 的区别：slug 冲突会自动分配 base-2/base-3，跨进程重启后同一会话
   * 再次 convert 会绕过进程内缓存再建一份草稿；本列跨进程恒定，部分唯一索引
   * 把「同一来源只能有一份草稿」变成 DB 级事实。人工 draft / 工具创建的行
   * 保持 NULL，不受约束影响；普通编辑工作副本也不改写本列（归属键不可被覆写）。
   */
  @Column({ type: "varchar", length: 160, nullable: true })
  convertKey: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
