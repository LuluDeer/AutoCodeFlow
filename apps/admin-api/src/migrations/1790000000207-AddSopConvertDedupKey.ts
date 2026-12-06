import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * owner-sop-dedup-db：convert-to-sop 的 **DB 级幂等键**。
 *
 * 背景：前轮 `fix-convert-dedup` 的进程内 per-key 锁 + 结果缓存只能挡住单副本
 * 内的重复调用；多 pod / 进程重启后缓存丢失，同一工作台会话再次 convert 时，
 * `slugExists → 分配 base-2 → draft` 的 check-then-create 窗口依旧会落第二份
 * 草稿。既有 `uq_sops_slug` 只挡同 slug，挡不住 base / base-2 两个不同 slug。
 *
 * 方案：给 sops 增加可空的来源唯一键 `convertKey`（convert 写入
 * `convert:<sessionId>`），并在其上建 **部分唯一索引**
 * `WHERE "convertKey" IS NOT NULL`：
 *   · 只有 convert 产生的草稿带 key，人工/工具/声明式创建的 SOP 全为 NULL，
 *     PG 唯一索引允许多行 NULL ⇒ 历史与非 convert 写入路径完全不受影响；
 *   · 并发/重启后的重复 convert 即使各自算出了 base 与 base-2，第二次 INSERT
 *     也会撞本索引的 23505；服务捕获后按 convertKey 回读既有草稿返回，不再
 *     留下第二行。
 *
 * 存量数据：新列对所有现存行均为 NULL，不存在重复键，建索引无需去重。
 * 幂等：ADD COLUMN / CREATE INDEX 均带 IF NOT EXISTS，重复执行无副作用；
 * down 先撤索引再撤列，可安全重放（被撤列上的 key 不可从回滚中复原）。
 */
export class AddSopConvertDedupKey1790000000207 implements MigrationInterface {
  name = "AddSopConvertDedupKey1790000000207";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "sops"
      ADD COLUMN IF NOT EXISTS "convertKey" character varying(160)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_sops_convertKey"
      ON "sops" ("convertKey")
      WHERE "convertKey" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_sops_convertKey"`);
    await queryRunner.query(`
      ALTER TABLE "sops" DROP COLUMN IF EXISTS "convertKey"
    `);
  }
}
