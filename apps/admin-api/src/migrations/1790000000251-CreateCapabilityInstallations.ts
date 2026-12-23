import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 安装/卸载（订阅）语义（R38 / P0-4，`docs/plan/r38/gap-skill-marketplace.md` §4 P0-4；
 * 迁移时间戳 251 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * ## 事实源
 *
 * 一张新表 `capability_installations`：一行 = 「某主体把某个能力装到自己这儿」这件事。
 * 它把「市场」与「配置页」分开——在此之前只有 ADMIN 建全局能力行 + `enabled` 布尔，
 * 用户/项目/数字员工各自"装了哪些"根本不是一等事实。
 *
 * ## 部分唯一索引为什么必须是**部分**
 *
 * `uq_capability_installations_active` =
 * `(capabilityId, scopeType, scopeId) WHERE "uninstalledAt" IS NULL`：
 *   · 有它 ⇒ 重复安装幂等（同一主体不会出现第二行 active），并发同时装由 DB 仲裁；
 *   · 只约束 `uninstalledAt IS NULL` ⇒ **卸载后可以再装**。若写成普通唯一索引，
 *     卸载行会永久占槽，用户卸载一次就再也装不回来（这是本表最容易写错的一处）。
 *
 * ## 与 managed 策略的边界（ADR-040 §2）
 *
 * 本表**只授予使用权**，不放宽任何引擎级策略：命中 managed 名单的能力安装后**仍不可**
 * 由用户 disable——`inprocess-gate` 的 `hasManagedAuthorization` 依旧是唯一授权证据，
 * 安装行刻意**没有**任何参与授权判定的列（没有 grant/allow 之类字段），也不得成为
 * 第二证据源。表里没有 `disabledBy`/`revokedBy` 这类"用户可关"语义的列，是因为
 * 关闭走的是 `uninstalledAt`（卸载），而不是放宽 managed。
 *
 * ## 列口径
 *
 * - `scopeType` 三值封闭在 `user | project | employee`（varchar + CHECK，不用 PG enum：
 *   同 `employee` 系列，避免改值域要动 DDL 类型）。
 * - `scopeId varchar(128)`：user ⇒ 用户 id 的十进制串；project ⇒ 项目 uuid；
 *   employee ⇒ 员工 uuid。**刻意不做多态外键**：三种目标分属三张表，单列外键表达不了，
 *   用 CHECK 收值域 + service 侧可达性校验（越权 404，不透露存在性）。
 * - `version` / `contentHash`：安装当时那一份声明的快照。`contentHash` 可空——P0-3 的
 *   指纹列本身允许 NULL（回填前的历史行 / 裸 SQL 种子行），安装行不许把这些行"补成"
 *   一个看起来可信的指纹。
 * - `enabled`：安装自身的启停位（默认 true）。它与 `capabilities.enabled`（全局启停）
 *   是两个不同的东西：前者是"我这个安装是否生效"，后者是注册表治理位。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateCapabilityInstallations1790000000251 implements MigrationInterface {
  name = "CreateCapabilityInstallations1790000000251";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "capability_installations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "capabilityId" uuid NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
        "version" varchar(64) NOT NULL,
        "contentHash" varchar(64) NULL,
        "scopeType" varchar(16) NOT NULL,
        "scopeId" varchar(128) NOT NULL,
        "installedBy" varchar(64) NOT NULL,
        "installedAt" timestamptz NOT NULL DEFAULT now(),
        "enabled" boolean NOT NULL DEFAULT true,
        "uninstalledAt" timestamptz NULL,
        CONSTRAINT "chk_capability_installations_scope_type"
          CHECK ("scopeType" IN ('user', 'project', 'employee'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_capability_installations_active"
        ON "capability_installations" ("capabilityId", "scopeType", "scopeId")
        WHERE "uninstalledAt" IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_installations_scope"
        ON "capability_installations" ("scopeType", "scopeId", "uninstalledAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_installations_capability"
        ON "capability_installations" ("capabilityId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_installations_capability"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_installations_scope"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_capability_installations_active"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "capability_installations"`);
  }
}
