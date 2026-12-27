import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 受控虚拟 MCP Hub 配置文件表（`mcp_hub_profiles`，迁移 443，受 R3 启发）。
 *
 * 每个 Profile 聚合一组已登记的入站 `mcp_client_servers`，按服务器白名单、
 * ReDoS 安全的 allow/deny glob、只读门禁、渐进发现阈值（Okapi BM25）与
 * Profile 级每分钟速率限制，将受控命名空间工具通过统一 Streamable-HTTP
 * JSON-RPC 2.0 端点对外投影，下游凭据严格隔离在 `admin-api` 内部。
 *
 * 约定：
 *  - `created_by` 为 `integer NULL`，严格对齐全仓 `users.id`（SERIAL，绝非 uuid）；
 *  - 全部索引与唯一约束均在本迁移 DDL 声明，实体类不挂 `@Index`/`@Unique`；
 *  - `up()` / `down()` 严格对称且幂等（`IF [NOT] EXISTS`，无 `CONCURRENTLY`）。
 */
export class AddMcpHubProfiles1790000000443 implements MigrationInterface {
  name = "AddMcpHubProfiles1790000000443";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mcp_hub_profiles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "slug" varchar(80) NOT NULL,
        "name" varchar(160) NOT NULL,
        "description" text NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "allowed_server_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "tool_allow_globs" jsonb NOT NULL DEFAULT '["*"]'::jsonb,
        "tool_deny_globs" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "read_only_only" boolean NOT NULL DEFAULT true,
        "progressive_discovery_threshold" integer NOT NULL DEFAULT 40,
        "rpm_limit" integer NOT NULL DEFAULT 60,
        "project_id" uuid NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_mcp_hub_profiles_slug" UNIQUE ("slug"),
        CONSTRAINT "chk_mcp_hub_profiles_slug_nonempty"
          CHECK (char_length(btrim("slug")) >= 1),
        CONSTRAINT "chk_mcp_hub_profiles_name_nonempty"
          CHECK (char_length(btrim("name")) >= 1),
        CONSTRAINT "chk_mcp_hub_profiles_progressive_threshold"
          CHECK (
            "progressive_discovery_threshold" >= 1
            AND "progressive_discovery_threshold" <= 5000
          ),
        CONSTRAINT "chk_mcp_hub_profiles_rpm_limit"
          CHECK ("rpm_limit" >= 1 AND "rpm_limit" <= 60000),
        CONSTRAINT "chk_mcp_hub_profiles_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0),
        CONSTRAINT "chk_mcp_hub_profiles_jsonb_arrays"
          CHECK (
            jsonb_typeof("allowed_server_ids") = 'array'
            AND jsonb_typeof("tool_allow_globs") = 'array'
            AND jsonb_typeof("tool_deny_globs") = 'array'
          )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_mcp_hub_profiles_enabled"
        ON "mcp_hub_profiles" ("enabled")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_mcp_hub_profiles_project_id"
        ON "mcp_hub_profiles" ("project_id")
        WHERE "project_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_mcp_hub_profiles_created_at"
        ON "mcp_hub_profiles" ("created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_mcp_hub_profiles_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_mcp_hub_profiles_project_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_mcp_hub_profiles_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "mcp_hub_profiles"`);
  }
}
