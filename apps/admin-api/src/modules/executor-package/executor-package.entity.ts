import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from "typeorm";

export enum ExecutorPackageType {
  NODE = "node",
  PYTHON = "python",
  UNIVERSAL = "universal",
}

export enum ExecutorPackageStatus {
  ACTIVE = "active",
  DEPRECATED = "deprecated",
  UPLOADING = "uploading",
}

@Entity("executor_packages")
@Index(["name", "version", "type"], { unique: true })
export class ExecutorPackage {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 255 })
  name: string;

  @Column({ type: "varchar", length: 64 })
  version: string;

  @Column({
    type: "enum",
    enum: ExecutorPackageType,
    default: ExecutorPackageType.UNIVERSAL,
  })
  type: ExecutorPackageType;

  @Column({ type: "varchar", length: 128, nullable: true })
  platform: string;

  /** Filename on disk (includes checksum prefix, unique) */
  @Column({ type: "varchar", length: 256, nullable: true })
  filename: string;

  /** Absolute file path on the server */
  @Column({ type: "varchar", length: 1024 })
  filePath: string;

  /** Original filename at upload time */
  @Column({ type: "varchar", length: 256, nullable: true })
  originalFilename: string;

  /** MIME type of the uploaded file */
  @Column({ type: "varchar", length: 128, nullable: true })
  mimeType: string;

  // PK-10（DEEP_REVIEW 0ef3bbe）: PG bigint（int8）经 node-pg 读回恒为 string
  // （`"12345"`），实体声明 fileSize: number 与 API JSON 实际形态漂移——消费方按
  // number 做比较/Content-Length 运算时 string 静默出错。列级 transformer 在 read
  // 边界 from 把 string→number 数值化（to 透传，写路径 number 原样绑定）。
  @Column({
    type: "bigint",
    default: 0,
    transformer: {
      to: (v?: number): number | undefined => v,
      from: (v?: string | number): number =>
        typeof v === "string" ? Number(v) : (v ?? 0),
    },
  })
  fileSize: number;

  @Column({ type: "varchar", length: 64, nullable: true })
  checksum: string;

  @Column({ type: "text", nullable: true })
  description: string;

  @Column({
    type: "enum",
    enum: ExecutorPackageStatus,
    default: ExecutorPackageStatus.ACTIVE,
  })
  status: ExecutorPackageStatus;

  @Column({ type: "varchar", length: 255, nullable: true })
  uploadedBy: string;

  /** Push history (appended on each executor push-result callback) */
  @Column({ type: "jsonb", default: [] })
  pushHistory: Array<{
    executorId: string;
    status: "downloaded" | "failed";
    version: string;
    error?: string;
    timestamp: string;
  }>;

  /**
   * AUTH-01（多租户 Project，第一批）：包归属项目（可空）。迁移
   * 1790000000009 加列 + FK ON DELETE SET NULL + 索引。存量行不回填——
   * 可空 = 未分配，语义上归默认项目视图。只加列不加关系。
   */
  @Column({ type: "uuid", nullable: true })
  projectId: string | null;

  /**
   * W43-F：本次推送的灰度策略。`ring` = 按批次环；`percent` = 按百分比；
   * NULL = 旧的全量推送（行为与迁移前一致）。
   */
  @Column({ type: "varchar", length: 16, nullable: true })
  rolloutStrategy: "ring" | "percent" | null;

  /** W43-F：ring 策略下的批次环 `canary|1|10|50|100`；其余策略为 NULL。 */
  @Column({ type: "varchar", length: 16, nullable: true })
  rolloutRing: string | null;

  /** W43-F：percent 策略下的目标百分比（1..100）；其余策略为 NULL。 */
  @Column({ type: "int", nullable: true })
  rolloutPercent: number | null;

  /**
   * W43-F：本次灰度状态。任一台失败即停在当前环（不自动回滚旧版本），
   * 状态可查询、可审计。
   */
  @Column({ type: "varchar", length: 16, nullable: true })
  rolloutState:
    "pending" | "in_progress" | "completed" | "paused" | "failed" | null;

  /** W43-F：灰度元信息（批次/百分比/失败目标/原因/时间戳），观测与排障用。 */
  @Column({ type: "jsonb", nullable: true })
  rolloutMeta: Record<string, unknown> | null;

  @CreateDateColumn({ default: () => "CURRENT_TIMESTAMP" })
  createdAt: Date;

  @UpdateDateColumn({ default: () => "CURRENT_TIMESTAMP" })
  updatedAt: Date;
}
