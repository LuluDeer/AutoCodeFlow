import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateEmployeeLocalFileAccess1790000000229 implements MigrationInterface {
  name = "CreateEmployeeLocalFileAccess1790000000229";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_local_file_access" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" int NOT NULL,
        "employee_id" uuid NOT NULL,
        "thread_id" uuid NOT NULL,
        "session_id" uuid NOT NULL,
        "grant_id" uuid NOT NULL,
        "session_version" int NOT NULL,
        "web_sid" uuid NOT NULL,
        "console_sid" uuid NULL,
        "node_id" uuid NULL,
        "node_token_hash" varchar(64) NULL,
        "state" varchar(16) NOT NULL DEFAULT 'created',
        "expires_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_local_file_access_state" CHECK (
          ("state" = 'created' AND "node_id" IS NULL AND "console_sid" IS NULL AND "node_token_hash" IS NULL)
          OR ("state" IN ('bound', 'approved', 'denied', 'consumed')
            AND "node_id" IS NOT NULL AND "console_sid" IS NOT NULL
            AND "node_token_hash" IS NOT NULL AND "node_token_hash" ~ '^[0-9a-f]{64}$')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_local_file_access_expiry"
        ON "employee_local_file_access" ("expires_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_local_file_access"`,
    );
  }
}
