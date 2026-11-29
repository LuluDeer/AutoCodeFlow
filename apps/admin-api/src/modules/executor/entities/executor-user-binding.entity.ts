import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from "typeorm";

/**
 * Round3 D1：设备-用户关联表（多对多，替代 Executor 单列 owner）。
 *
 * 语义（见 artifacts/overhaul/contracts/round3/device-binding.md）：
 * - desktop 登录注册的设备关联当前用户（source=login）；退出登录不解绑；
 * - 直接注册的执行器（source=direct，机器 token）默认无归属，需管理员批准后
 *   才由登录用户关联；
 * - 一个用户可关联多台设备、一台设备可被多个用户关联，故 (executorId,userId)
 *   唯一而非 Executor 上的单列 ownerUserId。
 *
 * 索引/约束与迁移 1790000000200 对齐（synchronize=false，实体声明不会自动
 * 物化）：@Unique(["executorId","userId"]) 对应库里的
 * uq_executor_user_bindings_executor_user 唯一约束，命名 @Index 对应
 * IDX_executor_user_bindings_userId。
 */
export const EXECUTOR_BINDING_SOURCES = ["login", "direct"] as const;
export type ExecutorBindingSource = (typeof EXECUTOR_BINDING_SOURCES)[number];

@Entity("executor_user_bindings")
@Unique(["executorId", "userId"])
@Index("IDX_executor_user_bindings_userId", ["userId"])
export class ExecutorUserBinding {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  executorId: string;

  /** users.id 是 integer（不是 uuid），与 project_members.userId 同型。 */
  @Column({ type: "int" })
  userId: number;

  /** 绑定来源：login=登录用户一键注册；direct=直接注册后经管理员批准关联。 */
  @Column({ type: "varchar", length: 16 })
  source: ExecutorBindingSource;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
