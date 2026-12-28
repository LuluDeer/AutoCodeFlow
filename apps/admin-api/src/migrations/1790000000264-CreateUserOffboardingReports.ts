import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-S11：离职资产回收交接报告表（`user_offboarding_reports`，时间戳 264
 * 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一次 offboard 办理动作的可审计清单：被离职用户、执行管理员、终态、
 * jsonb 结构化计数（停用账号 / 撤员工授权 / 孤立 personal 节点 / 关线程 /
 * 撤凭据 / 撤应用授权 / 撤 API Key / 解除 IM 绑定 + warnings）。
 *
 * 列口径：
 * - camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名，与 254/255
 *   一致）；`summary` jsonb 存结构化计数，不存明文令牌/密码。
 * - `targetUserId` / `operatorUserId` 均 CASCADE：用户删除后报告随之清除，
 *   不留悬空外键。
 * - `status` 封闭在 varchar + CHECK（completed / partial_failed），不用 PG
 *   enum；当前任一写失败即整事务回滚，不落半截报告，`partial_failed` 为预留。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 * 存量零回填——本表只记录迁移上线后的新离职动作。
 */
export class CreateUserOffboardingReports1790000000264 implements MigrationInterface {
  name = "CreateUserOffboardingReports1790000000264";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_offboarding_reports" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "targetUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "operatorUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar(16) NOT NULL DEFAULT 'completed',
        "summary" jsonb NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_user_offboarding_reports_status"
          CHECK ("status" IN ('completed', 'partial_failed'))
      )
    `);
    // 读面按目标用户倒序拉最近 20 条，与实体 @Index 同名同列。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_offboarding_reports_target_user"
        ON "user_offboarding_reports" ("targetUserId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_offboarding_reports_target_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_offboarding_reports"`);
  }
}
