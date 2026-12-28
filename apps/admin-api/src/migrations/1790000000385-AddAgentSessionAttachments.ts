import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-6（r78 G1）：会话附件服务端持久化表 `agent_session_attachments`（迁移 385）。
 *
 * 解决业务人员上传的报表（CSV/JSON/Markdown/TXT/日志）与截图（PNG/JPEG/WebP）
 * 仅存于浏览器 sessionStorage 导致刷新/换端即丢失、数字员工无法跨轮回读的问题。
 *
 * 字段与约束口径：
 *  - `session_id` (uuid NOT NULL)：归属会话，按 `(session_id, created_at ASC)` 建复合索引，
 *    同时覆盖会话附件列表查询、配额聚合与按创建时间排序；
 *  - `owner_user_id` (integer NOT NULL)：上传者用户 ID，对齐本仓 `users.id` 物理类型
 *    （ADR-047 §6 C-1，与 `memory.owner_user_id` / `agent_sessions.assignedToUserId` 同源）；
 *  - `kind`：封闭为 `'text' | 'image' | 'document' | 'binary'`；
 *  - `size_bytes`：非负整数，配合服务层单文件 5MB / 单会话 20 个 / 总计 20MB 硬配额防 DB 膨胀；
 *  - `text_content`：脱敏后的 UTF-8 文本正文，供 `read_attachment` 工具跨轮切片回读；
 *  - `storage_ref`：小图/文件的受控数据引用（如 `data:<mime>;base64,...`）；
 *  - `redacted`：文本附件是否命中凭据脱敏规则。
 *
 * 幂等与可回滚：up/down 全部使用 `IF NOT EXISTS` / `IF EXISTS`，可重复安全执行。
 */
export class AddAgentSessionAttachments1790000000385 implements MigrationInterface {
  name = "AddAgentSessionAttachments1790000000385";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_attachments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "owner_user_id" integer NOT NULL,
        "filename" varchar(255) NOT NULL,
        "mime_type" varchar(128) NOT NULL,
        "kind" varchar(16) NOT NULL,
        "size_bytes" integer NOT NULL,
        "sha256" varchar(64) NOT NULL,
        "text_content" text NULL,
        "storage_ref" text NULL,
        "redacted" boolean NOT NULL DEFAULT false,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_session_attachments" PRIMARY KEY ("id"),
        CONSTRAINT "chk_agent_session_attachments_kind"
          CHECK ("kind" IN ('text', 'image', 'document', 'binary')),
        CONSTRAINT "chk_agent_session_attachments_size_bytes"
          CHECK ("size_bytes" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_attachments_session_created"
        ON "agent_session_attachments" ("session_id", "created_at" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_attachments_owner_user_id"
        ON "agent_session_attachments" ("owner_user_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_attachments_owner_user_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_attachments_session_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_attachments"`);
  }
}
