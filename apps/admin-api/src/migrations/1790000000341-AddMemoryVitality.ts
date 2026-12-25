import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 19 · 记忆衰减 / 自动整合 / 归档：`memory` 活力三列（迁移 341）。
 *
 * - `lastAccessedAt`：上次被访问时刻（NULL = 尚未记录），idle 判定回退
 *   `updatedAt` / `createdAt`；
 * - `accessCount`：累计访问次数，缺省 0；
 * - `vitality`：活力值 0..1，缺省 1（double precision，与 importance 同型）。
 *
 * 列名沿用 W4-8 的驼峰引号写法；存量行由默认值收口（0 / 1），零回填。
 * 幂等：up / down 均带 IF [NOT] EXISTS；down 逆序对称删除三列。
 */
export class AddMemoryVitality1790000000341 implements MigrationInterface {
  name = "AddMemoryVitality1790000000341";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "lastAccessedAt" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "accessCount" int NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "vitality" double precision NOT NULL DEFAULT 1`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "vitality"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "accessCount"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "lastAccessedAt"`,
    );
  }
}
