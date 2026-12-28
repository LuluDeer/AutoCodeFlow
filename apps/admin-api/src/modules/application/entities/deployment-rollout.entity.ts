import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W43-G（X-10）：应用灰度批次持久化台账 `deployment_rollouts`。
 *
 * 背景：此前灰度批次本体是进程内 `Map`（最低正确形态），`app_deployments` 上的
 * `rolloutState` / `rolloutMeta` 只提供每行的持久化痕迹与读面展示。推到一半
 * 中台重启（发版 / OOM / 滚动更新）后，内存批次丢失、没有推进器认领，probing
 * 行会永远停住。本表把批次本体落库：进程内 Map 作为工作集缓存，DB 行是重启
 * 后续推的事实源；10s 推进器从 pending/probing 行按 cursor 幂等续推。
 *
 * `app_deployments.rolloutMeta` 保留为读面缓存（批次元数据痕迹），本表不替代它。
 *
 * 状态取值对齐 `RolloutState`：pending | probing | promoted | failed | rolled_back。
 * 表中不存令牌、密钥类列。索引命名与迁移 DDL 逐字一致（check-index-drift 静态比对）。
 */
@Entity("deployment_rollouts")
@Index("uq_deployment_rollouts_batchId", ["batchId"], { unique: true })
@Index("idx_deployment_rollouts_applicationId", ["applicationId"])
export class DeploymentRollout {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 批次 id（与 `rolloutMeta.batchId` 同源；全局唯一，兜并发双建）。 */
  @Column({ type: "varchar", length: 64 })
  batchId: string;

  /** 归属应用 id（applications.id）。 */
  @Column({ type: "uuid" })
  applicationId: string;

  /** 灰度策略：canary | all。 */
  @Column({ type: "varchar", length: 16 })
  strategy: string;

  /** 灰度百分比（未指定时取 50，与既有 ROLLOUT_DEFAULT_PERCENTAGE 对齐）。 */
  @Column({ type: "integer" })
  percentage: number;

  /**
   * 全部目标部署行 id（canary 轮在前、提升轮在后），有序。
   * 与既有模型的 upgradedIds / promotedIds 拆分同源，重启后续推以此为准。
   */
  @Column({ type: "jsonb", nullable: false, default: () => "'[]'::jsonb" })
  targetIds: string[];

  /** canary 轮（首批）目标部署行 id。 */
  @Column({ type: "jsonb", nullable: true })
  upgradedIds: string[] | null;

  /** 提升轮目标部署行 id（canary 通过后逐台升级）。 */
  @Column({ type: "jsonb", nullable: true })
  promotedIds: string[] | null;

  /** 批次状态（对齐 RolloutState）。 */
  @Column({ type: "varchar", length: 16, default: "pending" })
  state: string;

  /**
   * 已推进 / 已下发目标数（幂等续推游标）：重启后续推只处理 `[cursor, targetIds.length)`
   * 尚未到达终态的目标，`[0, cursor)` 不重复下发。
   */
  @Column({ type: "integer", default: 0 })
  cursor: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;

  /** 批次启动时间（创建即写）。 */
  @Column({ type: "timestamptz", nullable: true })
  startedAt: Date | null;

  /** 批次终态收口时间（promoted / failed / rolled_back 时写）。 */
  @Column({ type: "timestamptz", nullable: true })
  finishedAt: Date | null;
}
