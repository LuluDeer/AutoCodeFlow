import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-spill）：大工具结果溢写记录表 `agent_spill_artifacts`（迁移 356）。
 *
 * 一行 = 一次溢写：`path` 是受控目录下按 id 派生的绝对路径（文件 0600），
 * `bytes` / `sha256` 是全文的 UTF-8 字节数与摘要，`expiresAt` 为空表示不过期。
 * 索引 (sessionId, createdAt) 供按会话读面与过期清理使用。
 *
 * 列名与实体 @Index 名逐字一致（check-index-drift 静态比对）。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行。
 */
export class CreateAgentSpillArtifacts1790000000356 implements MigrationInterface {
  name = "CreateAgentSpillArtifacts1790000000356";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_spill_artifacts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "toolCallId" varchar(128) NULL,
        "toolName" varchar(128) NULL,
        "path" varchar(1024) NOT NULL,
        "bytes" int NOT NULL DEFAULT 0,
        "sha256" varchar(64) NOT NULL,
        "expiresAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_spill_artifacts_sessionId_createdAt"
        ON "agent_spill_artifacts" ("sessionId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_spill_artifacts_sessionId_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_spill_artifacts"`);
  }
}
