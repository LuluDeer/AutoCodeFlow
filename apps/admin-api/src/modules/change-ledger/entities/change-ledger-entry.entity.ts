import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from "typeorm";

/** 账本可记录的资产类型。 */
export type ChangeLedgerAssetType = "kb_article" | "system_config";

/** 账本条目动作。 */
export type ChangeLedgerAction = "create" | "update" | "rollback";

/** 字段级差异条目。 */
export interface ChangeLedgerDiffField {
  field: string;
  before: unknown;
  after: unknown;
  changeType: "added" | "removed" | "changed";
}

/**
 * 变更账本条目（`change_ledger_entries`，迁移 1790000000289）。
 *
 * 一行对应一次可回滚资产的写入事件；回滚事件另起一行并经 `rollbackOfId`
 * 指回原条目。快照与 diff 在落库前统一脱敏，敏感字段值记 `'***'`。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致），`diffFields` 为 jsonb 数组。
 */
@Entity("change_ledger_entries")
@Index("idx_change_ledger_entries_asset", ["assetType", "assetId", "createdAt"])
@Index("idx_change_ledger_entries_rolled_back_at", ["rolledBackAt"])
@Index("uq_change_ledger_rollback_of", ["rollbackOfId"], {
  unique: true,
})
export class ChangeLedgerEntry {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 32 })
  assetType: ChangeLedgerAssetType;

  @Column({ type: "varchar", length: 128 })
  assetId: string;

  /** 该资产在本账本内的递增序号（非 KB 自身版本号）。 */
  @Column({ type: "int", default: 1 })
  assetVersion: number;

  @Column({ type: "varchar", length: 16 })
  action: ChangeLedgerAction;

  @Column({ type: "jsonb", nullable: true })
  beforeSnapshot: Record<string, unknown> | null;

  @Column({ type: "jsonb", nullable: true })
  afterSnapshot: Record<string, unknown> | null;

  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  diffFields: ChangeLedgerDiffField[];

  @Column({ type: "int", nullable: true })
  actorId: number | null;

  @Column({ type: "text", nullable: true })
  reason: string | null;

  /** 回滚条目指向被回滚的原条目 id；普通条目为 NULL。 */
  @Column({ type: "uuid", nullable: true })
  rollbackOfId: string | null;

  /** 原条目被回滚的时间；NULL = 尚未被回滚。 */
  @Column({ type: "timestamptz", nullable: true })
  rolledBackAt: Date | null;

  /** 回滚原条目的那条账本条目 id。 */
  @Column({ type: "uuid", nullable: true })
  rolledBackById: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
