import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from "typeorm";

/**
 * KB 文档历史版本快照（R40-S4 KB Docs）。
 *
 * 每次标题 / 正文 / 目录 / 标签实质修改时插一条快照；初始创建也写 version=1
 * 快照。恢复历史版本只生成新的 version+1 快照，**不篡改**既有历史行。
 */
@Entity("kb_doc_versions")
@Index("IDX_kb_doc_versions_doc", ["docId", "version"])
export class KbDocVersion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  docId: string;

  @Column({ type: "int" })
  version: number;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text" })
  content: string;

  @Column({ type: "varchar", length: 500, default: "" })
  folder: string;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  tags: string[];

  /** 快照保存者（users.id 整数）。 */
  @Column({ type: "int" })
  savedByUserId: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
