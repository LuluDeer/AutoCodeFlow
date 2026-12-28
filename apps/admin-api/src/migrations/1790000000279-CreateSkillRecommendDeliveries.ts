import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-6 · 团队技能推荐 / 升级提醒的去重投递记录（表 `skill_recommend_deliveries`）。
 *
 * 一行 = 「某用户对某技能的某一版本，已被推过某类提醒」这件事。
 *
 * ## 为什么需要这张表（幂等硬闸）
 *
 * 升级提醒由定时扫描 + 手动端点两路触发，多副本部署时同一安装可能被反复扫到。
 * 去重不能靠「先查再写」（并发下两个副本同时查都为空 → 重复发通知），唯一约束
 * `(userId, capabilityId, deliveredVersion, kind)` 下沉到 DB 由仲裁：
 *   · 同用户、同技能、同版本、同 kind 只允许一行；
 *   · `ON CONFLICT DO NOTHING` 撞库即视为「本轮已提醒」，不重复落 `user_notification`；
 *   · 技能再次升级（`deliveredVersion` 变为新版本号）后，唯一键不同 ⇒ 允许再次提醒。
 *
 * ## 列口径（列名驼峰加引号，对齐 TypeORM 默认命名策略，同 1790000000253）
 *
 * - `kind` 封闭在 `upgrade | recommend`：升级提醒 vs 推荐位投递；当前切片主动推送
 *   只产 `upgrade`，`recommend` 预留推荐位异步投递口径。
 * - `deliveredVersion`：提醒当时指向的技能版本（`capabilities.version` / 安装快照），
 *   版本号变了才允许再投，本表不存正文（正文由前端按 kind + payload 本地化）。
 *
 * ## 零回填 / 回滚
 *
 * 新表无存量行；up/down 全部 `IF [NOT] EXISTS`，down 逆序先拆索引再拆表。
 */
export class CreateSkillRecommendDeliveries1790000000279 implements MigrationInterface {
  name = "CreateSkillRecommendDeliveries1790000000279";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "skill_recommend_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "capabilityId" uuid NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
        "deliveredVersion" varchar(64) NOT NULL,
        "kind" varchar(24) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_skill_recommend_deliveries_kind"
          CHECK ("kind" IN ('upgrade', 'recommend')),
        CONSTRAINT "uq_skill_recommend_deliveries_user_cap_version_kind"
          UNIQUE ("userId", "capabilityId", "deliveredVersion", "kind")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_skill_recommend_deliveries_user"
        ON "skill_recommend_deliveries" ("userId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_skill_recommend_deliveries_user"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "skill_recommend_deliveries"`,
    );
  }
}
