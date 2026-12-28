import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";
import type { CapabilityScope, CapabilitySource } from "./capability.entity";
import type {
  SkillScanFinding,
  SkillScanState,
} from "../skill-security-scan.util";

/**
 * R39 / 技能市场 P0-2：能力发布物的**不可变快照**——表 `capability_versions`。
 *
 * 一行 = 某能力在某次发布时**冻结**下来的完整声明。本表的存在理由与 SOP 版本表
 * 同源（`sop_versions` 的头注逐字成立）：出问题时必须能回答"当时装的是哪一版、
 * 内容指纹是什么"。所以：
 *
 * - **行永不 UPDATE 内容列**：修订 = 发新版本号。唯一索引
 *   `(capabilityId, version)` 让"同版本原地覆盖"在 DB 层就被拒（service 归因成
 *   409 CAPABILITY_VERSION_EXISTS），而不是靠一条 service 注释；
 * - **软撤**：`yankedAt`/`yankReason` 是唯一的可变列。撤下不删行——删了就无法回答
 *   "A 项目当时装的那一版是什么"。
 *
 * ## `manifest` 只进库、不进响应
 *
 * 版本行带完整 manifest（回滚要按它整份替换），但列表/发布响应**不回**：一份
 * 能力带上十几条历史的完整声明，响应体会成倍膨胀，而调用方要的是"哪一版、指纹、
 * 谁发的、撤没撤"。读模型见 `CapabilityVersionView`（无 manifest 字段，不是漏了）。
 *
 * ## 索引为什么声明在实体上（与 `capability_installations` 的取舍不同）
 *
 * 两端都是明确的命名索引、且 DDL 就在 1790000000253 里，两处同名同列序 ⇒
 * `scripts/check-index-drift.mjs` 能把"实体声明 ⊆ 迁移 DDL"钉死；
 * `capability_installations` 之所以只写在迁移里，是因为它的部分唯一索引带 WHERE
 * 谓词而守卫不比对谓词。
 */
@Entity("capability_versions")
@Index(
  "ux_capability_versions_capability_id_version",
  ["capabilityId", "version"],
  { unique: true },
)
@Index("idx_capability_versions_capability_id", ["capabilityId", "publishedAt"])
export class CapabilityVersion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属能力（`capabilities.id`，外键 ON DELETE CASCADE：能力没了历史副本也没意义）。 */
  @Column({ type: "uuid" })
  capabilityId: string;

  /**
   * 发布版本号。与 `capabilities.version` 是**两种东西**：后者是"当前内容是哪一版"
   * （可被 PATCH 改），本列是"曾经发布过哪一版"（写入即冻结）。
   */
  @Column({ type: "varchar", length: 64 })
  version: string;

  /**
   * 冻结时的内容指纹 `sha256(stableStringify({manifest, scope, source}))`
   * （见 capability-content-hash.ts，与 `capabilities.contentHash` 同一口径同一函数）。
   *
   * 回滚的乐观锁判据就是它：`WHERE id=$1 AND contentHash=<当前值>`——期间别人改过
   * 内容即命中 0 行（409 CAPABILITY_ROLLBACK_CONFLICT），绝不按旧快照盖回去。
   */
  @Column({ type: "varchar", length: 64 })
  contentHash: string;

  /** 发布时的能力声明完整快照（回滚按它整份替换，不参与读模型）。 */
  @Column({ type: "jsonb" })
  manifest: Record<string, unknown>;

  /** 发布时的作用域快照 `{ mode, guidance }`。 */
  @Column({ type: "jsonb" })
  scope: CapabilityScope;

  /** 发布时的来源快照（八源闭包 `{ type, ref? }`）。 */
  @Column({ type: "jsonb" })
  source: CapabilitySource;

  /** 本次发布的变更说明；NULL = 未填写（空串在 service 侧归一为 NULL）。 */
  @Column({ type: "text", nullable: true })
  changelog: string | null;

  /** 发布人身份键 `user:<id>|<username>`（与 `capabilities.createdBy` 同口径）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  publishedBy: string | null;

  @Column({ type: "timestamptz", default: () => "now()" })
  publishedAt: Date;

  /** 撤下时刻；NULL = 仍在架上（列表默认只返回未撤版本）。 */
  @Column({ type: "timestamptz", nullable: true })
  yankedAt: Date | null;

  /** 撤下原因（已清洗为单行、<=200 字符）；NULL = 未填写。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  yankReason: string | null;

  /**
   * Wave 19 / w19-skill-scan：内容安全扫描结论（clean | warn | blocked）。
   *
   * 与 `yankedAt` 一样是**审计态**而不是内容快照：发布时由
   * `CapabilityVersionService.publish` 写入（blocked 不落库、直接 409），
   * `POST .../security-scan` 可按需重扫并覆盖这一对字段。默认 clean = 未扫过
   * （历史行）。
   */
  @Column({ type: "varchar", length: 16, default: "clean" })
  scanState: SkillScanState;

  /** 扫描发现项数组（默认空数组；结构见 skill-security-scan.util.ts 的 SkillScanFinding）。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  scanFindings: SkillScanFinding[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}

/**
 * 版本行的**读模型**（列表 / 发布 / 撤下 / 回滚四个端点共用）。
 *
 * 刻意没有 `manifest`/`scope`/`source`：见实体头注"manifest 只进库、不进响应"。
 * 前端契约（字段名不许改）：id / capabilityId / version / contentHash / changelog /
 * publishedBy / publishedAt / yankedAt / yankReason / scanState / scanFindings。
 */
export interface CapabilityVersionView {
  id: string;
  capabilityId: string;
  version: string;
  /** 64 位小写 hex；服务端派生，客户端永远只读。 */
  contentHash: string;
  changelog: string | null;
  publishedBy: string | null;
  publishedAt: Date;
  yankedAt: Date | null;
  yankReason: string | null;
  /** Wave 19：内容安全扫描状态（clean | warn | blocked）。 */
  scanState: SkillScanState;
  /** Wave 19：内容安全扫描发现项。 */
  scanFindings: SkillScanFinding[];
}
