import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 20（w20-session-telemetry）：会话遥测事件表 `session_telemetry_events`
 * （迁移时间戳 348）。
 *
 * 一行 = 一条通过白名单校验、已经过脱敏瀑布的会话遥测事件。payload 列落的是
 * 脱敏后的副本（原文不入表）；sizeBytes 记脱敏后 JSON 的 UTF-8 字节数，供
 * 4MB 预算与预览统计使用。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateSessionTelemetryEvents1790000000348 implements MigrationInterface {
  name = "CreateSessionTelemetryEvents1790000000348";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "session_telemetry_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "kind" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "occurredAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "sizeBytes" int NOT NULL DEFAULT 0
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_session_telemetry_events_sessionId_createdAt"
        ON "session_telemetry_events" ("sessionId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_session_telemetry_events_sessionId_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "session_telemetry_events"`);
  }
}
