import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R39 / 技能市场 P0-2：发布物不可变 + 版本历史（迁移时间戳 253 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * ## 为什么需要一张独立的版本表
 *
 * 在此之前"发布"只等于 `capabilities` 那一行的**当前状态**：发布者改一版，
 * 正在用 v1.2.0 的项目下次读到的就是 v1.3.0 的内容——"装的是哪一版、内容指纹
 * 是什么"无从回答。本表把"发布过什么"变成一等事实：一行 = 某能力的一次
 * **不可变发布物**，`manifest`/`scope`/`source`/`contentHash` 是冻结快照。
 *
 * ## 唯一索引 (capabilityId, version) 就是"不可原地覆盖"的闸
 *
 * 同版本第二次发布在 DB 层被拒（service 归因成 409 CAPABILITY_VERSION_EXISTS），
 * 修订只能发新号。没有这条索引，"不可变"只是一句 service 注释——并发两条同版本
 * 发布时唯一索引是唯一仲裁点。
 *
 * ## capabilities.publishedVersionId 为什么不加外键
 *
 * 版本行已经 `REFERENCES capabilities(id) ON DELETE CASCADE`；再给 capabilities
 * 加一条指向版本行的外键就形成**删除环**（删能力要删版本、删版本还要清指针），
 * PG 虽允许，但会让"单独 DROP TABLE capability_versions"失败、每次级联删除都要
 * 多维护一条反向约束。指针的完整性由 service 的条件写承担（撤当前发布版时指针
 * 指向最近未撤版本，无未撤版本则置 NULL），DB 不拿一条环去换并不存在的原子性。
 *
 * ## 列口径
 *
 * 列名驼峰加引号，对齐 TypeORM 默认命名策略（与 1790000000103-CreateCapabilities、
 * 1790000000251-CreateCapabilityInstallations 同款）；索引名沿用分配表登记的
 * `ux_capability_versions_capability_id_version` / `idx_capability_versions_capability_id`。
 *
 * - `yankedAt`/`yankReason` 成对：撤下是**软撤**（行保留，审计仍能回答"当时装
 *   的是哪一版、内容指纹是什么"）；`yankReason` varchar(200) 与 service 的清洗
 *   上限逐字一致。
 * - `publishedBy` 可空：`user:<id>|<username>` 身份键，与 capabilities.createdBy
 *   同口径；NULL = 系统/迁移写入。
 * - `changelog` 可空：NULL = 本次发布未填写说明（service 把空串归一为 NULL，
 *   而不是存一个看起来有内容的空字符串）。
 *
 * ## 零回填
 *
 * 新表无存量行；capabilities 的新列全 NULL（= 尚未发布过任何版本，不是"发布过
 * 一个空版本"）。up/down 全部 IF [NOT] EXISTS，可重复执行；down 严格逆序先拆列，
 * 再拆索引，最后拆表。
 */
export class CreateCapabilityVersions1790000000253 implements MigrationInterface {
  name = "CreateCapabilityVersions1790000000253";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "capability_versions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "capabilityId" uuid NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
        "version" varchar(64) NOT NULL,
        "contentHash" varchar(64) NOT NULL,
        "manifest" jsonb NOT NULL,
        "scope" jsonb NOT NULL,
        "source" jsonb NOT NULL,
        "changelog" text,
        "publishedBy" varchar(64),
        "publishedAt" timestamptz NOT NULL DEFAULT now(),
        "yankedAt" timestamptz,
        "yankReason" varchar(200),
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_capability_versions" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_capability_versions_capability_id_version"
      ON "capability_versions" ("capabilityId", "version")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_versions_capability_id"
      ON "capability_versions" ("capabilityId", "publishedAt" DESC)
    `);
    await queryRunner.query(
      `ALTER TABLE "capabilities" ADD COLUMN IF NOT EXISTS "publishedVersionId" uuid`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "capabilities" DROP COLUMN IF EXISTS "publishedVersionId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_versions_capability_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_capability_versions_capability_id_version"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "capability_versions"`);
  }
}
