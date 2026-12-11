import { MigrationInterface, QueryRunner } from "typeorm";

/** The original CHECK permits shared_workstation (18 characters). */
export class WidenNodeAssetOwnership1790000000228 implements MigrationInterface {
  name = "WidenNodeAssetOwnership1790000000228";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "node" ALTER COLUMN "asset_ownership" TYPE varchar(32)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Keep the check and type change under the same lock, including direct migration callers.
    await queryRunner.query(`
      DO $$
      BEGIN
        LOCK TABLE "node" IN ACCESS EXCLUSIVE MODE;
        IF EXISTS (
          SELECT 1 FROM "node" WHERE char_length("asset_ownership") > 16
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '22001',
            MESSAGE = '1790000000228 rollback blocked: node.asset_ownership contains values longer than 16 characters',
            HINT = 'Keep the wider column to preserve these node ownership values.';
        END IF;
        ALTER TABLE "node" ALTER COLUMN "asset_ownership" TYPE varchar(16);
      END $$
    `);
  }
}
