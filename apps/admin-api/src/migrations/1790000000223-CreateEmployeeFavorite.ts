import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R353 切片 A · 员工收藏与置顶 v1（契约 `docs/plan/employee-favorites-v1.md`
 * §2.1 A-1）：建 `employee_favorite`。
 *
 * ## 为什么是独立表而不是 grant/员工字段
 *
 * 收藏是「员工 × 用户」的个人偏好，不是授权：它不改变 grantState / 申请 /
 * 可见性，也不能写进 `employee_grant`（否则撤销/过期收藏会跟着消失，个人偏好
 * 被授权生命周期绑架）。每个用户每员工至多一行，故 `UNIQUE (user_id, employee_id)`
 * 直接承担幂等键（写入侧 `INSERT ... ON CONFLICT DO NOTHING`）。
 *
 * ## 索引口径
 *
 * `(user_id, created_at DESC)` 服务「当前用户收藏集合」的批量回填与后续按收藏
 * 时间排序；读面只按 user_id + employee_id IN 查询，唯一约束索引已覆盖
 * `(user_id, employee_id)` 等值查找，不再重复建单列索引。
 *
 * ## 幂等与回滚
 *
 * up 全部 `IF NOT EXISTS`；down 逆序 DROP INDEX → DROP TABLE，可重复 revert。
 */
export class CreateEmployeeFavorite1790000000223 implements MigrationInterface {
  name = "CreateEmployeeFavorite1790000000223";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_favorite" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_employee_favorite_user_employee"
          UNIQUE ("user_id", "employee_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_favorite_user_created"
        ON "employee_favorite" ("user_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_favorite_user_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_favorite"`);
  }
}
