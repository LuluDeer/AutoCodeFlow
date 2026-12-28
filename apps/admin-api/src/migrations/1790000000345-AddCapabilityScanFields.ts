import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19 / w19-skill-scan：capability_versions 增加内容安全扫描字段（迁移 345）。
 *
 * - `scanState` varchar(16) NOT NULL DEFAULT 'clean'：clean | warn | blocked；
 *   存量行按默认 clean 回填（未扫描过 = 无已知风险，服务端读面另给默认）。
 * - `scanFindings` jsonb NOT NULL DEFAULT '[]'：Findings 数组（code/severity/
 *   line/message[/file]）；默认空数组，不用 NULL 表达"没扫过"。
 *
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序对称。
 */
export class AddCapabilityScanFields1790000000345 implements MigrationInterface {
  name = "AddCapabilityScanFields1790000000345";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "capability_versions" ADD COLUMN IF NOT EXISTS "scanState" varchar(16) NOT NULL DEFAULT 'clean'`,
    );
    await queryRunner.query(
      `ALTER TABLE "capability_versions" ADD COLUMN IF NOT EXISTS "scanFindings" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "capability_versions" DROP COLUMN IF EXISTS "scanFindings"`,
    );
    await queryRunner.query(
      `ALTER TABLE "capability_versions" DROP COLUMN IF EXISTS "scanState"`,
    );
  }
}
