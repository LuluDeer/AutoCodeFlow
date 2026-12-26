import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 修订操作类型封闭枚举（与迁移 CHECK 约束 `chk_capability_installation_revisions_action` 同源）。 */
export const CAPABILITY_REVISION_ACTIONS = [
  "install",
  "upgrade",
  "rollback",
  "config_update",
] as const;

export type CapabilityRevisionAction =
  (typeof CAPABILITY_REVISION_ACTIONS)[number];

/**
 * W44-11（r78 K2）：能力 / 技能包安装修订历史实体——表 `capability_installation_revisions`。
 *
 * 一行 = 某次安装实例的一个不可变修订快照（append-only）：
 * - `(installation_id, revision_no)` 唯一约束由迁移 DDL 声明，确保修订序号单调递增；
 * - 索引一律只在迁移 DDL 声明（本仓 `synchronize=false` 且实体采用 snake_case 列映射，
 *   遵循 `CapabilityInstallation` / `EmployeeAppointment` 同口径，避免 index-drift 死声明）；
 * - `config_snapshot` 在落库侧保存真实配置快照以支持精确回滚；对外读面与 diff 统一脱敏。
 */
@Entity("capability_installation_revisions")
export class CapabilityInstallationRevision {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属安装行（`capability_installations.id`，外键 ON DELETE CASCADE）。 */
  @Column({ name: "installation_id", type: "uuid" })
  installationId: string;

  /** 被安装的能力标识（`capabilities.id`）。 */
  @Column({ name: "capability_id", type: "uuid" })
  capabilityId: string;

  /** 同一安装实例内严格递增的修订号（从 1 开始）。 */
  @Column({ name: "revision_no", type: "integer" })
  revisionNo: number;

  /** 当次修订生效的能力/技能包版本。 */
  @Column({ name: "version", type: "varchar", length: 64 })
  version: string;

  /** 修订触发动作：install | upgrade | rollback | config_update。 */
  @Column({ name: "action", type: "varchar", length: 32 })
  action: CapabilityRevisionAction;

  /** 当次修订的完整配置/参数快照（默认空对象 `{}`）。 */
  @Column({
    name: "config_snapshot",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  configSnapshot: Record<string, unknown>;

  /** 变更说明或回滚原因（最大 500 字符；空串归一为 NULL）。 */
  @Column({ name: "change_note", type: "varchar", length: 500, nullable: true })
  changeNote: string | null;

  /** 执行本次变更的操作者标识（兼容整型用户 ID 字符串与 UUID 主体；系统动作可空）。 */
  @Column({
    name: "actor_user_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  actorUserId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
