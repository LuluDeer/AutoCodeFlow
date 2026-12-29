import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Application member sharing (viewer / editor) — migration 453.
 *
 * Table `application_shares`:
 *  - (application_id, user_id) unique: one share row per member per app;
 *  - `role` restricted to 'viewer' | 'editor';
 *  - `created_by` is `integer NULL`, aligned with `users.id` (SERIAL) and
 *    `AuthUser.id` (number);
 *  - FKs cascade on both ends so deleting an application or user cleans up
 *    membership rows automatically;
 *  - All indexes are declared exclusively in this migration DDL; the entity
 *    declares no `@Index` / `@Unique` (preserving `check-index-drift`);
 *  - `up()` and `down()` are strictly symmetric and idempotent
 *    (`IF [NOT] EXISTS`, no `CONCURRENTLY`).
 */
export class AddApplicationShares1790000000453 implements MigrationInterface {
  name = "AddApplicationShares1790000000453";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "application_shares" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "application_id" uuid NOT NULL,
        "user_id" integer NOT NULL,
        "role" varchar(16) NOT NULL,
        "created_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_application_shares_application_id"
          FOREIGN KEY ("application_id")
          REFERENCES "applications" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "fk_application_shares_user_id"
          FOREIGN KEY ("user_id")
          REFERENCES "users" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "uq_application_shares_application_user"
          UNIQUE ("application_id", "user_id"),
        CONSTRAINT "chk_application_shares_role"
          CHECK ("role" IN ('viewer', 'editor')),
        CONSTRAINT "chk_application_shares_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_application_shares_user"
        ON "application_shares" ("user_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_application_shares_application"
        ON "application_shares" ("application_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_application_shares_application"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_application_shares_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "application_shares"`);
  }
}
