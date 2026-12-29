import { Column, CreateDateColumn, Entity, PrimaryColumn } from "typeorm";

import type { BuiltinAppBindingStatus } from "../dto/builtin-app.dto";
import type { BuiltinAppBindingReceiptDto } from "../dto/builtin-app.dto";

/**
 * 内置 App 绑定操作账本（`builtin_app_operations`，迁移 1790000000458）。
 *
 * 一行 = 一次带 `operationId` 的绑定请求的**幂等事实**：
 *  - `operationId` 全局唯一（主键）：同 id 同内容重放直接回放既有回执，不再变更；
 *  - `subjectKey` = `user:<id>`，与 owner 隔离口径一致；`(subjectKey, appId)`
 *    的 `revision` 单调递增，`applied` 行由部分唯一索引
 *    `uq_builtin_app_operations_applied_revision` 兜底并发；
 *  - `resultStatus` 记录该次请求的终态（applied / conflict / missing）；
 *  - `requestDigest` 是归一化请求的 SHA-256，用于「同 operationId 异内容 -> invalid」。
 *
 * 列名逐字 snake_case、与迁移 DDL 一致；索引只在 DDL 声明（不挂 @Index，避免
 * 属性名与物理列名在 index-drift 守卫里错配）。
 */
@Entity("builtin_app_operations")
export class BuiltinAppOperation {
  @PrimaryColumn({ name: "operation_id", type: "varchar", length: 128 })
  operationId: string;

  /** 请求主体作用域：`user:<id>`（与 personal_automations.ownerUserId 同源）。 */
  @Column({ name: "subject_key", type: "varchar", length: 128 })
  subjectKey: string;

  /** 发起人命中的 JWT 用户 id（审计留痕用，不参与幂等键）。 */
  @Column({ name: "actor_user_id", type: "int" })
  actorUserId: number;

  /** 内置 App 的不可变 id（清单外的 appId 在进入本表前已被拒绝）。 */
  @Column({ name: "app_id", type: "varchar", length: 120 })
  appId: string;

  /** 绑定到的员工会话 id；schema 校验通过的请求必有值。 */
  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  /** 归一化请求的 SHA-256（十六进制 64 字符）。 */
  @Column({ name: "request_digest", type: "varchar", length: 64 })
  requestDigest: string;

  /** 本次请求终态：applied / conflict / missing。 */
  @Column({ name: "result_status", type: "varchar", length: 16 })
  resultStatus: BuiltinAppBindingStatus;

  /** 对外回执原文（jsonb）：重放时逐字回放，不再重新计算。 */
  @Column({ name: "receipt", type: "jsonb" })
  receipt: BuiltinAppBindingReceiptDto;

  /** 请求声明的 revision（applied 行为生效后的新 revision）。 */
  @Column({ name: "revision", type: "int" })
  revision: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
