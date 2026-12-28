import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W45-8（F5）：入站 MCP 服务器健康探活、工具漂移检测、OAuth 2.1 发现元数据与可信只读注解开关。
 *
 * 为 `mcp_client_servers` 增量追加六个非破坏性列：
 * - `trustReadOnlyAnnotations`：是否信任远端 `readOnlyHint: true` 注解（默认 false，fail-closed）；
 * - `lastProbeAt` / `lastProbeLatencyMs`：最近一次探活时间与耗时（毫秒）；
 * - `lastDriftSummary`：最近一次探活记录的新增/移除/schema 变更摘要（jsonb）；
 * - `authRequired`：401/403 鉴权失效标记（默认 false）；
 * - `oauthConfigJson`：非密 OAuth 2.1 发现元数据（authorizationEndpoint / tokenEndpoint / scopes / clientId）。
 *
 * 幂等与回滚：up 使用 `ADD COLUMN IF NOT EXISTS`，down 逆序 `DROP COLUMN IF EXISTS`。
 */
export class ExtendMcpHealthAndDiscovery1790000000396 implements MigrationInterface {
  name = "ExtendMcpHealthAndDiscovery1790000000396";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "trustReadOnlyAnnotations" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "lastProbeAt" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "lastProbeLatencyMs" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "lastDriftSummary" jsonb NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "authRequired" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "oauthConfigJson" jsonb NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "oauthConfigJson"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "authRequired"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "lastDriftSummary"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "lastProbeLatencyMs"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "lastProbeAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "trustReadOnlyAnnotations"`,
    );
  }
}
