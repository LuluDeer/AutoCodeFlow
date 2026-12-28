import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { HookEvent, HookHandlerType, HookOnError } from "../hook.util";

/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 配置行。
 *
 * 一行 = 一个挂在 Agent 生命周期事件上的 Hook。event 只能是七种事件之一
 * （CHECK 与 HOOK_EVENTS 同值域）；matcher 是可选正则，空 = 匹配全部；
 * handlerType 决定 handler 是 command 还是 webhook。表中没有令牌、密钥列。
 */
@Entity("agent_lifecycle_hooks")
@Index("idx_agent_lifecycle_hooks_event_enabled_priority", [
  "event",
  "enabled",
  "priority",
])
export class AgentLifecycleHook {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 200 })
  name: string;

  @Column({ type: "varchar", length: 32 })
  event: HookEvent;

  /** 可选匹配正则（≤200）；null 或空串表示匹配该事件的全部触发。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  matcher: string | null;

  @Column({ type: "varchar", length: 16 })
  handlerType: HookHandlerType;

  /** command 命令行，或 webhook URL。 */
  @Column({ type: "text" })
  handler: string;

  @Column({ type: "int", default: 5000 })
  timeoutMs: number;

  /** Hook 自身超时 / 执行失败时的兜底裁决。 */
  @Column({ type: "varchar", length: 8, default: "allow" })
  onError: HookOnError;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 数值越大越先执行。 */
  @Column({ type: "int", default: 0 })
  priority: number;

  @Column({ type: "varchar", length: 128, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
