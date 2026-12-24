import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-1：入站 MCP 服务器绑定用户凭据 `credentialId`（`mcp_client_servers` 域内）。
 * 时间戳 275 见 `docs/PLAN-CLAIMS.md` 分配表（仅 W3-1 落盘此号文件）。
 *
 * ## 为什么是可空 uuid 列、不加外键
 *
 * - 与既有 `createdBy` 同口径：本表只留引用，不做多态外键；凭据存在性 / 未撤销 /
 *   授权主体校验在服务层 `resolveForSubject` 收口（撤销是终态，行不删除，故外键
 *   ON DELETE 语义在这里表达不了「已撤销」这一真实状态）。
 * - 可空：未绑凭据的服务器继续走既有静态 Bearer Token / 无鉴权路径。
 *
 * 列名沿用全仓 camelCase 口径（实体属性名 = 库列名）；部分索引只收录已绑定行。
 *
 * ## 幂等与回滚
 *
 * up：`ADD COLUMN IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`；down 逆序
 * DROP INDEX → DROP COLUMN。
 */
export class AddMcpServerCredentialBinding1790000000275 implements MigrationInterface {
  name = "AddMcpServerCredentialBinding1790000000275";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" ADD COLUMN IF NOT EXISTS "credentialId" uuid NULL`,
    );
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_mcp_client_servers_credential_id"
        ON "mcp_client_servers" ("credentialId")
        WHERE "credentialId" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_mcp_client_servers_credential_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "mcp_client_servers" DROP COLUMN IF EXISTS "credentialId"`,
    );
  }
}
