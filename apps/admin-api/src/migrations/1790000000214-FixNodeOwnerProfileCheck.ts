import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R286-C · Phase 1 4b：放宽 `node.chk_node_owner_profile`，允许 **personal +
 * orphaned/revoked** 节点在用户注销后 owner 为空。
 *
 * ## 为什么必须改约束（不能靠应用层绕）
 *
 * `node.owner_user_id` 是 `ON DELETE SET NULL`（ADR-047 §2.2），而原约束
 * `chk_node_owner_profile` 要求 personal 节点 `owner_user_id IS NOT NULL`。
 * 用户注销时 FK 会把 personal 节点 owner 置 NULL → CHECK 失败 → **整个删除
 * 用户事务回滚**（真 PG 已复现）。若在应用层把 profile 改成 shared 规避，
 * 会丢失「个人设备」语义，不可接受。
 *
 * 正确语义：`orphaned` / `revoked` 是**已脱离个人归属**的终态——它们不再接受
 * 派发，等待管理员回收/吊销，owner 为空是合法且预期的。故约束改为：
 *
 *   personal: `owner_user_id IS NOT NULL` **或** `status IN ('orphaned','revoked')`
 *   shared:   任意（shared 本来就不绑定单人）
 *
 * ## 幂等与回滚
 *
 * up：先 `DROP CONSTRAINT IF EXISTS` 再按新口径 `ADD CONSTRAINT`，重复执行安全
 * （同名约束不会被重复创建）。
 * down：先把 `personal AND owner_user_id IS NULL` 的存量行 UPDATE 为 `shared`
 * （这些行只有在新约束下才可能存在；不处理会让旧约束 ADD 失败），再恢复原严格
 * 约束。**只在 down 时改数据**——up 不回填、不触碰任何业务行。down 可重复执行
 * （第二次 UPDATE 0 行，DROP/ADD 幂等）。
 */
export class FixNodeOwnerProfileCheck1790000000214 implements MigrationInterface {
  name = "FixNodeOwnerProfileCheck1790000000214";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "node" DROP CONSTRAINT IF EXISTS "chk_node_owner_profile"`,
    );
    await queryRunner.query(`
      ALTER TABLE "node"
        ADD CONSTRAINT "chk_node_owner_profile" CHECK (
          (
            "capability_profile" = 'personal'
            AND ("owner_user_id" IS NOT NULL OR "status" IN ('orphaned', 'revoked'))
          )
          OR ("capability_profile" = 'shared')
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 旧约束下 personal 节点必须有 owner；新约束允许「personal + owner NULL」
    // 的 orphaned/revoked 行。为避免恢复旧约束失败，先把这些**只在 down 时**
    // 无法表达的存量行转成 shared（数据迁移是回滚路径的必要代价；up 不动数据）。
    await queryRunner.query(`
      UPDATE "node"
         SET "capability_profile" = 'shared',
             "updated_at" = now()
       WHERE "capability_profile" = 'personal'
         AND "owner_user_id" IS NULL
    `);
    await queryRunner.query(
      `ALTER TABLE "node" DROP CONSTRAINT IF EXISTS "chk_node_owner_profile"`,
    );
    await queryRunner.query(`
      ALTER TABLE "node"
        ADD CONSTRAINT "chk_node_owner_profile" CHECK (
          ("capability_profile" = 'personal' AND "owner_user_id" IS NOT NULL)
          OR ("capability_profile" = 'shared')
        )
    `);
  }
}
