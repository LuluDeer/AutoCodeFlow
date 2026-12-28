import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-memory-provenance）：记忆来源血缘与按源遗忘——建
 * `memory_origins` 与 `memory_ingest_exclusions` 两表（迁移 360）。
 *
 *  - `memory_origins`：一行 = 一条记忆的一个来源（memoryId、sessionId、
 *    messageSeq 可空、sourceType、sourceId 可空、createdAt）。index
 *    (memoryId) 供按记忆溯源；index (sessionId) 供按源会话 forgot 反查。
 *  - `memory_ingest_exclusions`：一行 = 一个被按源遗忘的会话，sessionId
 *    UNIQUE（唯一索引）——再次调用幂等，摄入前 isExcluded 读到 true 即禁入。
 *
 * 非 dry 的遗忘把既有 `memory.status` 置 'archived'（MemoryGovernanceStatus
 * 的现有归档态，召回谓词已排除），不新增 memory 列、不建额外 tombstone 表。
 *
 * 索引命名与实体 @Index 名逐字一致（check-index-drift 静态比对）。
 * up/down 全部 IF [NOT] EXISTS，迁移幂等。
 */
export class CreateMemoryProvenance1790000000360 implements MigrationInterface {
  name = "CreateMemoryProvenance1790000000360";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "memory_origins" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "memoryId" uuid NOT NULL,
        "sessionId" uuid NOT NULL,
        "messageSeq" integer NULL,
        "sourceType" varchar(32) NOT NULL,
        "sourceId" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_memory_origins" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_origins_memoryId"
        ON "memory_origins" ("memoryId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_origins_sessionId"
        ON "memory_origins" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "memory_ingest_exclusions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "reason" varchar(500) NULL,
        "createdBy" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_memory_ingest_exclusions" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_memory_ingest_exclusions_sessionId"
        ON "memory_ingest_exclusions" ("sessionId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_memory_ingest_exclusions_sessionId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "memory_ingest_exclusions"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_origins_sessionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_origins_memoryId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "memory_origins"`);
  }
}
