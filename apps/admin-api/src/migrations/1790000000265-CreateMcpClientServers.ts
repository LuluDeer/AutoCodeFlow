import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-W2：入站 MCP 客户端登记表 `mcp_client_servers`。
 *
 * ## 事实源
 *
 * 反方向于既有出站面（`packages/mcp-server`：把 ACF 工具给外部用）：本表登记
 * **外部团队**的 MCP 服务器（Streamable HTTP），中台 Agent 经两个静态桥接工具
 * （`list_mcp_tools` / `call_mcp_tool`）调用其工具。
 *
 * ## 列与约束取舍
 *
 * - Bearer Token 不落本表：存 `system_configs`（键 `mcp.client.<id>.token`，
 *   `isSecret: true`），本表只留 `toolsCache` / `toolsHash` 等元数据。
 * - `toolsCache jsonb`：`tools/list` 结果缓存（name / description / inputSchema），
 *   默认空数组；`toolsHash` 为工具集合指纹（sha256 截断 64）。
 * - `status` 值域封闭在 `disconnected|connecting|connected|error`（varchar + CHECK，
 *   不用 PG enum——同 app_clients / employee 系列）。
 * - `allowPrivateNetwork`：仅 ADMIN 可开启；云元数据段在任何开关状态下恒拒
 *   （校验在 service 层，不在 DDL）。
 * - `createdBy` 只做留痕（可空、无外键）。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆
 * 索引再拆表。
 */
export class CreateMcpClientServers1790000000265 implements MigrationInterface {
  name = "CreateMcpClientServers1790000000265";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mcp_client_servers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "url" varchar(500) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "allowPrivateNetwork" boolean NOT NULL DEFAULT false,
        "status" varchar(16) NOT NULL DEFAULT 'disconnected',
        "lastError" text NULL,
        "lastConnectedAt" timestamptz NULL,
        "toolCount" integer NOT NULL DEFAULT 0,
        "toolsHash" varchar(64) NULL,
        "toolsCache" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdBy" integer NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_mcp_client_servers_name" UNIQUE ("name"),
        CONSTRAINT "chk_mcp_client_servers_status" CHECK (
          "status" IN ('disconnected','connecting','connected','error')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_mcp_client_servers_status"
        ON "mcp_client_servers" ("status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_mcp_client_servers_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "mcp_client_servers"`);
  }
}
