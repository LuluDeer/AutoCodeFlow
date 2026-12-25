import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-deliverables）：每轮交付物表 `agent_turn_deliverables`
 * （迁移 354）。
 *
 * 一行 = 某一轮里被声明（source=declared，present 工具）或被判定发生变更
 * （source=changed，工作区变更摘要）的一个交付文件。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）。
 * 唯一索引覆盖 (sessionId, turnSeq, path, source)；普通索引覆盖 (sessionId,
 * turnSeq) 供按轮次读取。索引名与实体 `@Index` 名逐字一致。
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行。
 */
export class CreateAgentTurnDeliverables1790000000354 implements MigrationInterface {
  name = "CreateAgentTurnDeliverables1790000000354";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_turn_deliverables" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "turnSeq" int NOT NULL,
        "path" varchar(1024) NOT NULL,
        "display" varchar(512) NULL,
        "added" int NOT NULL DEFAULT 0,
        "deleted" int NOT NULL DEFAULT 0,
        "binary" boolean NOT NULL DEFAULT false,
        "source" varchar(16) NOT NULL,
        "beforeHash" varchar(64) NULL,
        "afterHash" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_turn_deliverables_source"
          CHECK ("source" IN ('declared', 'changed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_turn_deliverables_session_turn_path_source"
        ON "agent_turn_deliverables" ("sessionId", "turnSeq", "path", "source")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_turn_deliverables_sessionId_turnSeq"
        ON "agent_turn_deliverables" ("sessionId", "turnSeq")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_turn_deliverables_sessionId_turnSeq"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_turn_deliverables_session_turn_path_source"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_turn_deliverables"`);
  }
}
