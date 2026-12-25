import {
  CreateDateColumn,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * 知识文档段落分块（W16-8；迁移 `1790000000331-CreateKbDocChunks`）。
 *
 * 一行对应文档原文的一个连续片段（`content.slice(startOffset, endOffset) === text`），
 * `ordinal` 从 1 递增，供引用卡片显示 `p<ordinal>` 与答案内联 `[n]` 溯源。
 * 不做外键：文档软归档/清理后检索侧仍按 `kb_docs` 可见性联查，不保留孤儿可见内容。
 *
 * 显式命名 `@Index` 与迁移 DDL 逐字一致（名称 / 表 / 列序 / 唯一性）。
 */
@Entity("kb_doc_chunks")
@Index("IDX_kb_doc_chunks_docId", ["docId"])
@Index("IDX_kb_doc_chunks_startOffset", ["startOffset"])
export class KbDocChunk {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  docId: string;

  @Column({ type: "int" })
  ordinal: number;

  @Column({ type: "text" })
  text: string;

  @Column({ type: "int" })
  startOffset: number;

  @Column({ type: "int" })
  endOffset: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
