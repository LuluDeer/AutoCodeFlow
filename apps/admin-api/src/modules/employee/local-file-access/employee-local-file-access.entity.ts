import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

export type EmployeeLocalFileAccessState =
  "created" | "bound" | "approved" | "denied" | "consumed";

/** This short-lived ticket contains identity bindings only. The audit record is independent. */
@Entity("employee_local_file_access")
export class EmployeeLocalFileAccess {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "user_id", type: "int" })
  userId: number;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "thread_id", type: "uuid" })
  threadId: string;

  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  @Column({ name: "grant_id", type: "uuid" })
  grantId: string;

  @Column({ name: "session_version", type: "int" })
  sessionVersion: number;

  @Column({ name: "web_sid", type: "uuid" })
  webSid: string;

  @Column({ name: "console_sid", type: "uuid", nullable: true })
  consoleSid: string | null;

  @Column({ name: "node_id", type: "uuid", nullable: true })
  nodeId: string | null;

  /** Binds consent to the exact device credential that proved possession at bind. */
  @Column({
    name: "node_token_hash",
    type: "varchar",
    length: 64,
    nullable: true,
    select: false,
  })
  nodeTokenHash: string | null;

  @Column({ type: "varchar", length: 16, default: "created" })
  state: EmployeeLocalFileAccessState;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt: Date;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
