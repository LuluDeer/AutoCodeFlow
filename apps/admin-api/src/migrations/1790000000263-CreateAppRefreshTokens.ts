import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 刷新令牌表（R40-S10）：`app_refresh_tokens`。
 *
 * ## 事实源：为什么单独一张表
 *
 * 同意行（`app_authorizations`）表达「长期授权关系」，授权码（`app_authorization_codes`）
 * 表达「一次性兑换信封」，刷新令牌表达「可轮换的长命凭据影子」——三者生命周期与
 * 状态语义都不同，合表就要在同一行上同时表达消费位、撤销位、过期位与家族归属，
 * 把「一次一换 + 重放族吊销」这条不变量稀释成多个分支（与既有两表分设的理由一致）。
 *
 * ## 索引与唯一约束
 *
 * · `uq_app_refresh_tokens_hash`：按 `tokenHash` 定位兑换行，唯一性由 DB 仲裁
 *   （sha256 摘要空间下撞库不可达，唯一约束主要是防重复写入的机械拦点）。
 * · `idx_app_refresh_tokens_authorization`：撤销同意行时按 `authorizationId`
 *   批量吊销其下全部未撤销刷新令牌。
 * · `idx_app_refresh_tokens_family`：重放检测命中后，按 `familyId` 整族吊销。
 *
 * ## 不建外键
 *
 * `authorizationId` 只建普通列 + 索引，不建 FK：同意行是软撤销（`revokedAt`），
 * 不存在硬删除级联场景；刷新令牌的生命周期联动由 service 在撤销同意行时条件更新
 * （`revokedAt` 补齐），不依赖 DB 级联。
 *
 * ## 凭据列口径
 *
 * `tokenHash` 是 sha256 hex（复用 `api-keys/api-key.util.hashApiKey`），库内没有
 * 任何列能还原明文：刷新令牌明文只出现在一次令牌响应的响应体里。`chk_..._hash_shape`
 * 把摘要形态锁在库层，与 `app_authorizations` 的指纹 CHECK 同口径。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateAppRefreshTokens1790000000263 implements MigrationInterface {
  name = "CreateAppRefreshTokens1790000000263";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "app_refresh_tokens" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "authorizationId" uuid NOT NULL,
        "clientId" varchar(64) NOT NULL,
        "tokenHash" varchar(64) NOT NULL,
        "familyId" varchar(36) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "issuedAt" timestamptz NOT NULL,
        "expiresAt" timestamptz NOT NULL,
        "familyExpiresAt" timestamptz NOT NULL,
        "rotatedAt" timestamptz NULL,
        "revokedAt" timestamptz NULL,
        "replacedByHash" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_app_refresh_tokens_hash_shape"
          CHECK ("tokenHash" ~ '^[0-9a-f]{64}$')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_app_refresh_tokens_hash"
        ON "app_refresh_tokens" ("tokenHash")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_refresh_tokens_authorization"
        ON "app_refresh_tokens" ("authorizationId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_refresh_tokens_family"
        ON "app_refresh_tokens" ("familyId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_app_refresh_tokens_family"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_app_refresh_tokens_authorization"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_app_refresh_tokens_hash"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "app_refresh_tokens"`);
  }
}
