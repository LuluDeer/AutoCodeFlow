import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { AgentAttachmentKind } from "../agent-attachments.constants";

/**
 * W44-6（r78 G1）：`agent_session_attachments` 实体（迁移 1790000000385）。
 *
 * 一行 = 业务人员在某次数字员工会话中上传的一份持久化附件（报表/日志/文档/截图）。
 *  - `owner_user_id` 对齐 `users.id`（integer，ADR-047 §6 C-1）；
 *  - `text_content` 保存脱敏后的文本内容，支持跨轮次 `read_attachment` 切片回读；
 *  - `storage_ref` 保存小图/文档的受控数据引用（如 `data:<mime>;base64,...`）；
 *  - 索引只在迁移 DDL 声明，实体不挂 `@Index`（与 `employee-appointment.entity.ts` 同款，
 *    避免物理 snake_case 列名与 TypeORM camelCase 属性名触发 index-drift 假漂移）。
 */
@Entity("agent_session_attachments")
export class AgentSessionAttachment {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "session_id", type: "uuid" })
  sessionId: string;

  /** 上传者用户 ID（`users.id` 物理类型为 integer，ADR-047 §6 C-1）。 */
  @Column({ name: "owner_user_id", type: "int" })
  ownerUserId: number;

  @Column({ name: "filename", type: "varchar", length: 255 })
  filename: string;

  @Column({ name: "mime_type", type: "varchar", length: 128 })
  mimeType: string;

  @Column({ name: "kind", type: "varchar", length: 16 })
  kind: AgentAttachmentKind;

  @Column({ name: "size_bytes", type: "int" })
  sizeBytes: number;

  @Column({ name: "sha256", type: "varchar", length: 64 })
  sha256: string;

  /** 脱敏后的文本正文（仅文本类附件写入；大列表接口显式排除本列）。 */
  @Column({ name: "text_content", type: "text", nullable: true })
  textContent: string | null;

  /** 小图/二进制文件的受控存储或 data URL 引用（大列表接口显式排除本列）。 */
  @Column({ name: "storage_ref", type: "text", nullable: true })
  storageRef: string | null;

  @Column({ name: "redacted", type: "boolean", default: false })
  redacted: boolean;

  @Column({
    name: "metadata",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  metadata: Record<string, unknown>;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
