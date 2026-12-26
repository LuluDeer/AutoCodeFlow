import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 节点能力形态（ADR-047 §2.2 / D-08）：是**属性**不是节点类型——一个设备
 * 始终只有一行，升级/降级只改本列，不产生重复节点。
 */
export type NodeCapabilityProfile = "personal" | "shared";

/**
 * 节点的物理归属（D-30）：决定离职时能否保留设备。
 */
export type NodeAssetOwnership =
  "corporate" | "personal" | "shared_workstation";

/**
 * 节点状态（ADR-047 §3.3 状态机）：
 *
 * ```text
 * [未注册] --登录--> online <--心跳/重新登录--> offline
 *                     |                          |
 *                     +----管理员升级/降级-----> shared（仅改 profile，不改状态）
 *                     |
 *                     +--主人离职/账号停用--> orphaned --管理员注销--> revoked
 * ```
 *
 * 约束：`offline` 只是心跳超时标记，**不改归属**；`orphaned` 立即停止派发新
 * 任务；`revoked` 不可恢复（machine_token 随状态失活，重新注册需管理员审批）。
 */
export type NodeStatus = "online" | "offline" | "orphaned" | "revoked";

/**
 * `node` 表：设备 / 工位节点（Phase 1 切片 4a）。
 *
 * 字段以迁移 `1790000000211-AddDigitalEmployeePhase1Tables` §2.2 与 ADR-047
 * §2.2 为准。**索引只在迁移 DDL 声明，实体不挂 `@Index`**（与
 * `employee.entity.ts` / `employee-grant.entity.ts` 同款取舍：TypeORM 的
 * `@Index` 写属性路径、DDL 用物理列名，两套命名同时声明会给 index-drift
 * 守卫制造假漂移）。
 *
 * `machine_token_hash` 只在服务端由**明文 token** 计算（sha256），接口不接受
 * 客户端传入的 hash；实体层不做任何凭据派生。响应 DTO 也**不包含**该列。
 */
@Entity("node")
export class Node {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 稳定硬件 ID（D-15：`IOPlatformUUID` / `MachineGuid`），全局唯一。 */
  @Column({ name: "device_fingerprint", type: "varchar", length: 128 })
  deviceFingerprint: string;

  /** 设备身份凭据摘要（服务端 `sha256(明文 machineToken)`，永不存明文）。 */
  @Column({
    name: "machine_token_hash",
    type: "varchar",
    length: 128,
    // 设备凭据摘要：默认不出现在任何读回列集里（避免误投影到响应/日志）。
    select: false,
  })
  machineTokenHash: string;

  /** 当前绑定用户（personal 必填；shared 可为空）。`ON DELETE SET NULL`。 */
  @Column({ name: "owner_user_id", type: "int", nullable: true })
  ownerUserId: number | null;

  /** 与既有 `executors` 表的可空桥接列（ADR-047 §6 C-2 留切片拍板）。 */
  @Column({ name: "executor_id", type: "uuid", nullable: true })
  executorId: string | null;

  @Column({
    name: "capability_profile",
    type: "varchar",
    length: 16,
    default: "personal",
  })
  capabilityProfile: NodeCapabilityProfile;

  @Column({
    name: "asset_ownership",
    type: "varchar",
    // Migration 228 accommodates the existing shared_workstation value.
    length: 32,
    default: "personal",
  })
  assetOwnership: NodeAssetOwnership;

  @Column({ name: "status", type: "varchar", length: 16, default: "offline" })
  status: NodeStatus;

  /** CPU / 内存 / 并发上限（Phase 1 先存储，不参与调度）。 */
  @Column({
    name: "resource_limits",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  resourceLimits: Record<string, unknown>;

  @Column({
    name: "client_version",
    type: "varchar",
    length: 32,
    nullable: true,
  })
  clientVersion: string | null;

  @Column({ name: "last_heartbeat_at", type: "timestamptz", nullable: true })
  lastHeartbeatAt: Date | null;

  /** 节点最近一次上报声明的命令面集合（迁移 1790000000426）。 */
  @Column({
    name: "declared_commands_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  declaredCommandsJson: string[];

  /** 已审批放行的命令集合（升级申报新命令时不中断既有授权）。 */
  @Column({
    name: "approved_commands_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  approvedCommandsJson: string[];

  /** 本次升级新增、挂起待审批的命令集合（仅存 `declared \ approved`）。 */
  @Column({
    name: "pending_commands_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  pendingCommandsJson: string[];

  /** 最近一次命令面审批时间戳。 */
  @Column({ name: "surface_reviewed_at", type: "timestamptz", nullable: true })
  surfaceReviewedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
