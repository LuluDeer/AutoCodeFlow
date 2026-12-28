import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * FEAT-SESSION-SHARE：企业级 Agent 会话只读脱敏快照分享表
 * `agent_session_snapshot_shares`。
 *
 * 与既有 `liveshare` 实时流分享表 `agent_session_shares`（1790000000357）
 * 独立隔离，互不冲突：
 *  - `share_token_hash`：高熵随机分享码的 sha256 十六进制摘要（唯一索引），
 *    库内零明文落盘；
 *  - `token_prefix`：前 12 位展示前缀（`acfsh_` + 6 位 hex），用于列表定位；
 *  - `created_by`：`integer`，严格对齐 `users.id` 主键类型；
 *  - `snapshot_json` / `snapshot_sha256`：创建瞬间冻结的脱敏只读快照及其
 *    规范化 JSON SHA-256 完整性校验摘要；
 *  - `visibility`：可见性策略（`authenticated_team` | `private_link`），
 *    读面一律要求登录态（企业内网安全边界，不裸奔公网）；
 *  - `expires_at` / `revoked_at` / `view_count` / `last_viewed_at`：
 *    生命周期与原子访问统计。
 *
 * 幂等：up / down 全部使用 IF [NOT] EXISTS 且对称逆序拆除。
 */
export class AddAgentSessionShares1790000000409 implements MigrationInterface {
  name = "AddAgentSessionShares1790000000409";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_snapshot_shares" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "share_token_hash" varchar(64) NOT NULL,
        "token_prefix" varchar(12) NOT NULL,
        "created_by" integer NOT NULL,
        "title" varchar(200) NOT NULL,
        "note" text NULL,
        "visibility" varchar(32) NOT NULL DEFAULT 'authenticated_team',
        "snapshot_json" jsonb NOT NULL,
        "snapshot_sha256" varchar(64) NOT NULL,
        "expires_at" timestamptz NULL,
        "revoked_at" timestamptz NULL,
        "view_count" integer NOT NULL DEFAULT 0,
        "last_viewed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_session_snapshot_shares_visibility"
          CHECK ("visibility" IN ('authenticated_team', 'private_link')),
        CONSTRAINT "chk_agent_session_snapshot_shares_view_count"
          CHECK ("view_count" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_snapshot_shares_token_hash"
        ON "agent_session_snapshot_shares" ("share_token_hash")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_snapshot_shares_session_created"
        ON "agent_session_snapshot_shares" ("session_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_snapshot_shares_created_by"
        ON "agent_session_snapshot_shares" ("created_by", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_snapshot_shares_expires_at"
        ON "agent_session_snapshot_shares" ("expires_at")
        WHERE "expires_at" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_snapshot_shares_expires_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_snapshot_shares_created_by"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_snapshot_shares_session_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_snapshot_shares_token_hash"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "agent_session_snapshot_shares"`,
    );
  }
}
