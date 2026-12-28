import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";
import type { CapabilitySource } from "../../capability/entities/capability.entity";

/**
 * R38 / P0-4：安装（订阅）实体——表 `capability_installations`。
 *
 * 一行 = 「某主体把某个能力装到自己这儿」。这是「市场」与「配置页」的分界线：
 * 在此之前只有 ADMIN 建全局能力行 + `enabled` 布尔，谁装了哪个能力根本不存在。
 *
 * ## 刻意声明的地方（改这里之前先读）
 *
 * - **不挂 `@Index`**：本仓 `synchronize=false`，迁移 DDL 是 schema 唯一来源；实体
 *   `@Index` 若在 DDL 没有同名同列序的对应物就是死声明（`scripts/check-index-drift.mjs`
 *   会红）。除唯一主键外，索引（含部分唯一索引 `uq_capability_installations_active`）
 *   一律只在迁移里声明。
 * - **没有任何参与授权判定的列**：安装只授**使用权**，不放宽 managed 策略
 *   （ADR-040 §2）。`inprocess-gate.hasManagedAuthorization` 仍是唯一授权证据，
 *   本表不得成为第二证据源——所以这里没有 grant/allow/override 之类的字段。
 * - **`enabled` ≠ `capabilities.enabled`**：前者是「我这个安装是否生效」，后者是
 *   注册表治理位。卸载是写 `uninstalledAt`（软删），不是把这里置 false。
 *
 * ## 部分唯一索引语义
 *
 * `(capabilityId, scopeType, scopeId) WHERE "uninstalledAt" IS NULL`：
 * 重复安装幂等（不会有第二行 active），而卸载行不占槽 ⇒ **卸载后可以再装**。
 */
@Entity("capability_installations")
export class CapabilityInstallation {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被安装的能力（`capabilities.id`，外键 ON DELETE CASCADE）。 */
  @Column({ type: "uuid" })
  capabilityId: string;

  /** 安装当时那一份声明的版本（`capabilities.version` 的快照，不是当期值）。 */
  @Column({ type: "varchar", length: 64 })
  version: string;

  /**
   * 安装当时那一份声明的内容指纹（`capabilities.contentHash` 快照）。
   *
   * 允许 NULL 是**如实**：P0-3 的指纹列本身允许 NULL（回填前的历史行、裸 SQL 种子行），
   * 安装行不许替这些行"编"一个看起来可信的指纹。
   */
  @Column({ type: "varchar", length: 64, nullable: true })
  contentHash: string | null;

  /** user | project | employee（值域由迁移的 CHECK 兜住）。 */
  @Column({ type: "varchar", length: 16 })
  scopeType: string;

  /**
   * 安装目标标识：user ⇒ 用户 id 的十进制串；project ⇒ 项目 uuid；employee ⇒ 员工 uuid。
   *
   * 不做多态外键（三种目标分属三张表，单列外键表达不了）；可达性由 service 校验，
   * 越权一律 404 且不透露存在性。
   */
  @Column({ type: "varchar", length: 128 })
  scopeId: string;

  /** 安装人身份键（`user:<id>|<username>`，与 `capabilities.createdBy` 同口径）。 */
  @Column({ type: "varchar", length: 64 })
  installedBy: string;

  @CreateDateColumn({ type: "timestamptz" })
  installedAt: Date;

  /** 安装自身是否生效（≠ 注册表治理位 `capabilities.enabled`）。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 卸载时刻；NULL = 在装（部分唯一索引只约束这一段）。 */
  @Column({ type: "timestamptz", nullable: true })
  uninstalledAt: Date | null;

  /** 安装当前生效的配置/参数快照（迁移 1790000000389，支持版本对比与一键回滚）。 */
  @Column({
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  configSnapshot: Record<string, unknown>;
}

/** 安装目标的类型闭包（与迁移的 `chk_capability_installations_scope_type` 同源）。 */
export type CapabilityInstallScopeType = "user" | "project" | "employee";

/** 安装行的读模型（列表/安装响应共用；`latestVersion`/`updateAvailable` 见 service）。 */
export interface CapabilityInstallationView {
  id: string;
  capabilityId: string;
  /** 能力稳定标识（`capabilities.key`）。 */
  capabilityKey: string;
  capabilityLabel: string;
  capabilityKind: string;
  /** 来源闭包（`canAutoUpdate` 的判定输入之一，原样下发给前端做展示）。 */
  capabilitySource: CapabilitySource;
  version: string;
  contentHash: string | null;
  scopeType: string;
  scopeId: string;
  installedBy: string;
  installedAt: Date;
  enabled: boolean;
  uninstalledAt: Date | null;
  /** 注册表当前版本（P0-2 版本历史未落地前，"最新" = 当前注册表行）。 */
  latestVersion: string;
  /** `canAutoUpdate(source, version, latestVersion)` 的结论：为 true 即"有更新"。 */
  updateAvailable: boolean;
  /** 安装当前生效的配置/参数快照（敏感键已脱敏）。 */
  configSnapshot?: Record<string, unknown>;
}
