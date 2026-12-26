import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";

import type {
  SandboxAuditAction,
  SandboxAuditEventKind,
} from "../sandbox-policy.types";

/**
 * `sandbox_audit_events` 表：执行器/运行时回传的沙箱拦截、越界、降级与策略生效审计流水。
 *
 * 索引仅在迁移 `1790000000397-AddSandboxPoliciesAndAudit.ts` 声明，实体不挂 `@Index`。
 */
@Entity("sandbox_audit_events")
export class SandboxAuditEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "execution_id", type: "uuid", nullable: true })
  executionId: string | null;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ name: "executor_id", type: "uuid", nullable: true })
  executorId: string | null;

  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  @Column({ name: "policy_id", type: "uuid", nullable: true })
  policyId: string | null;

  @Column({ name: "event_kind", type: "varchar", length: 32 })
  eventKind: SandboxAuditEventKind;

  @Column({ name: "target", type: "varchar", length: 500 })
  target: string;

  @Column({ name: "action", type: "varchar", length: 16 })
  action: SandboxAuditAction;

  @Column({
    name: "details",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  details: Record<string, unknown>;

  @Column({
    name: "occurred_at",
    type: "timestamptz",
    default: () => "now()",
  })
  occurredAt: Date;
}
