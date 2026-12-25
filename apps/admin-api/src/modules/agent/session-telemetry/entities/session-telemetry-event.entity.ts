import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 20（w20-session-telemetry）：`session_telemetry_events` 的 TypeORM 投影
 * （迁移 1790000000348）。
 *
 * 一行 = 一条通过白名单校验、已经过脱敏瀑布的会话遥测事件。payload 列落的是
 * **脱敏后的副本**，原文不入表；sizeBytes 记脱敏后 JSON 的 UTF-8 字节数（写入
 * 时算一次），供 4MB 预算与预览统计使用。
 */
@Entity("session_telemetry_events")
@Index("idx_session_telemetry_events_sessionId_createdAt", [
  "sessionId",
  "createdAt",
])
export class SessionTelemetryEvent {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  @Column({ type: "varchar", length: 64 })
  kind: string;

  /** 已脱敏的 JSON 载荷（写入前经 sanitizeTelemetryPayload）。 */
  @Column({ type: "jsonb" })
  payload: Record<string, unknown>;

  /** 事件在会话里实际发生的时刻（可空：未给时只能按 createdAt 排序）。 */
  @Column({ type: "timestamptz", nullable: true })
  occurredAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  /** 脱敏后 payload 的 JSON UTF-8 字节数。 */
  @Column({ type: "int" })
  sizeBytes: number;
}
