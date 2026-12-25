import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 24（w24-dir-backend）：C6 目录级本地授权——`employee_local_file_access`
 * 增加 `scope` 列（迁移 361）。
 *
 * - `scope` varchar(16) NOT NULL DEFAULT 'file'：file=单个文件（缺省），
 *   directory=整个目录。存量票据零回填即为 file，旧调用不带 body 仍落 file；
 *   值域由 DTO `@IsIn` 与服务层双重校验，不用 PG 原生 enum / CHECK（避免加值需 DDL）。
 * - 幂等：up `ADD COLUMN IF NOT EXISTS`；down 对称 `DROP COLUMN IF EXISTS`。
 */
export class AddEmployeeLocalFileAccessScope1790000000361 implements MigrationInterface {
  name = "AddEmployeeLocalFileAccessScope1790000000361";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_local_file_access" ADD COLUMN IF NOT EXISTS "scope" varchar(16) NOT NULL DEFAULT 'file'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_local_file_access" DROP COLUMN IF EXISTS "scope"`,
    );
  }
}
