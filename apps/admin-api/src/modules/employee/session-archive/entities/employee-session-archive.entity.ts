import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/**
 * `employee_session_archive` 表：数字员工会话的确定性归档快照。
 *
 * 一行 = 一个 `agent_thread` 的归档；`threadId` 全局唯一（迁移 241 的
 * `uq_employee_session_archive_thread`），故一个线程只能归档一次。
 * `employeeId` / `cloneId` / `userId` 从 thread 行冻结点复制——后续员工改名、
 * 分身回收、用户删除都不改写历史归档（FK 的 ON DELETE 语义见迁移 241）。
 *
 * `sessionId` 不建 FK：会话本体可能按保留策略独立回收，归档快照仍要可读。
 * `summary` 是创建时固化的文本：调用方显式给出（≤4000 字），或服务层用
 * 「员工名 + 线程状态 + 创建时间 + 会话标题」确定性拼装，全程不调 LLM。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`——与同域 `agent-thread.entity.ts`
 * / `employee-clone.entity.ts` 同款取舍：TypeORM 的 `@Index` 写属性路径、
 * DDL 用物理列名，两套命名同时声明会给 index-drift 守卫制造假漂移。
 */
@Entity("employee_session_archive")
export class EmployeeSessionArchive {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  /** `users.id`（integer）；系统主体线程为 NULL，用户删除时 SET NULL。 */
  @Column({ name: "user_id", type: "int", nullable: true })
  userId: number | null;

  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 被归档的 `agent_thread.id`；唯一，一个线程只归档一次。 */
  @Column({ name: "thread_id", type: "uuid" })
  threadId: string;

  @Column({ name: "summary", type: "text" })
  summary: string;

  @Column({ name: "archived_at", type: "timestamptz", default: () => "now()" })
  archivedAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
