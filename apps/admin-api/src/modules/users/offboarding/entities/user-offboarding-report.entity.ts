import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * R40-S11 离职交接报告的终态。`completed` = 同事务内回收动作全部提交；
 * `partial_failed` 预留（当前任一写失败即整事务回滚，不落半截报告）。
 */
export type OffboardingReportStatus = "completed" | "partial_failed";

/**
 * 交接清单的结构化计数（jsonb 落库，前端按 key 分组渲染）。
 *
 * 计数口径与 `UserOffboardingService.offboard` 事务内各条件 UPDATE/DELETE 的
 * 真实影响行数一一对应；重复执行已离职用户时，已撤行被 `revokedAt IS NULL`
 * 条件自然归零，第二次报告对应项即为 0。
 */
export interface OffboardingReportSummary {
  /** 本次是否真正把账号从启用置为禁用（已禁用时为 false）。 */
  disabledUser: boolean;
  /** 本次撤销的 active 员工授权数。 */
  revokedEmployeeGrants: number;
  /** 本次转为 orphaned 的 personal 节点数。 */
  orphanedPersonalNodes: number;
  /** 本次关闭的 active/idle 员工线程数。 */
  closedThreads: number;
  /** 本次撤销的用户级凭据（user_credentials）数。 */
  revokedCredentials: number;
  /** 本次撤销的第三方应用同意行（app_authorizations）数。 */
  revokedAppAuthorizations: number;
  /** 本次撤销的 API Key（api_keys）数。 */
  revokedApiKeys: number;
  /** 本次解除（硬删）的 IM 绑定（im_identities）数。 */
  removedImIdentities: number;
  /** 其他资产类别计数（预留扩展，键 = 类别名，值 = 条数）。 */
  otherRevoked?: Record<string, number>;
  /** 需人工跟进/未自动转移的事项（稳定 token，前端按 locale 翻译渲染）。 */
  warnings: string[];
}

/**
 * R40-S11：员工离职资产回收交接报告。一行 = 一次 offboard 办理动作的可审计清单。
 *
 * 报告在离职事务内落库：回收动作全部提交后报告才存在；任何一步失败整事务回滚，
 * 不会留下「半截离职 + 一份 completed 报告」的漂移状态。
 */
@Entity("user_offboarding_reports")
@Index("idx_user_offboarding_reports_target_user", ["targetUserId"])
export class UserOffboardingReport {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被离职办理的用户（`users.id`，CASCADE：用户删除后报告随之清除）。 */
  @Column({ type: "integer" })
  targetUserId: number;

  /** 执行离职办理的管理员（`users.id`，CASCADE）。 */
  @Column({ type: "integer" })
  operatorUserId: number;

  @Column({ type: "varchar", length: 16, default: "completed" })
  status: OffboardingReportStatus;

  /** 结构化回收计数与人工跟进项（见 `OffboardingReportSummary`）。 */
  @Column({ type: "jsonb" })
  summary: OffboardingReportSummary;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
