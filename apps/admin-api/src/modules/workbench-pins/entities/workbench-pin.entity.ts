import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 置顶快捷入口可指向的对象类型。 */
export type WorkbenchPinTargetType = "task" | "task_template" | "page";

/** 目标类型值域（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const WORKBENCH_PIN_TARGET_TYPES: readonly WorkbenchPinTargetType[] = [
  "task",
  "task_template",
  "page",
];

/**
 * 个人工作台置顶快捷入口（`workbench_pins`，迁移 1790000000293）。
 *
 * 一行 = 当前用户置顶的一个快捷入口：可指向任务 / 任务模板 / 站内安全页面。
 * 归属强约束在 `userId`（与 `users.id` 同型，integer），读 / 改 / 删一律按
 * `userId` 过滤隔离，越权访问他人 pin 一律 404。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致）；`targetRef` 对 task / template 为
 * uuid，对 page 为站内纯路径。`title` 可空，缺省由前端按目标类型 / 名称回显。
 */
@Entity("workbench_pins")
@Index("idx_workbench_pins_user_sort", ["userId", "sortOrder"])
@Index("uq_workbench_pins_user_target", ["userId", "targetType", "targetRef"], {
  unique: true,
})
export class WorkbenchPin {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属用户 id（`users.id`，integer）。 */
  @Column({ type: "integer" })
  userId: number;

  @Column({ type: "varchar", length: 32 })
  targetType: WorkbenchPinTargetType;

  @Column({ type: "varchar", length: 128 })
  targetRef: string;

  /** 置顶条目标题（可空；缺省由前端回显）。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  title: string | null;

  /** 排序序号，越小越靠前；追加在队尾。 */
  @Column({ type: "int", default: 0 })
  sortOrder: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
