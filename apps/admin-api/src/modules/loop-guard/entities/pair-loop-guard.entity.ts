import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W17-3：`pair_loop_guards` 实体（迁移 1790000000335）。
 *
 * 每行 = 一个 (pairKey, scope) 的窗口计数 + 冷却状态。读写只经
 * `LoopGuardService.checkAndHit` 的单条 SQL（ON CONFLICT DO UPDATE），
 * 不做「先读后写」的普通 ORM 路径。
 */
@Entity("pair_loop_guards")
@Index("uq_pair_loop_guards_pair_scope", ["pairKey", "scope"], { unique: true })
export class PairLoopGuard {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 256 })
  pairKey: string;

  @Column({ type: "varchar", length: 32 })
  scope: string;

  @Column({ type: "int", default: 0 })
  windowCount: number;

  @Column({ type: "timestamptz" })
  windowStartedAt: Date;

  @Column({ type: "timestamptz", nullable: true })
  cooldownUntil: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
