import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 应用授权（R38 / P0-2：授权码 + 同意面 + 可解释 scope + 撤销；
 * 迁移时间戳 254 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * ## 事实源：两张表，各管一件事
 *
 * · `app_authorizations` —— 「某用户同意过某接入客户端的哪些 scope」。一行 = 一份
 *   长期同意 + 当前有效的不透明访问令牌。唯一键 `(appClientId, userId)` 让「再同意
 *   一次」成为更新同一行，而不是叠出多份互相矛盾的同意记录。
 * · `app_authorization_codes` —— 授权码的一次性信封。码本身**只存哈希**，被消费即写
 *   `consumedAt`，5 分钟过期。
 *
 * 两表分开而不是合成一张：授权码是**短命且一次性**的中间态，同意行是**长命**的资产。
 * 合表就要在同一行上表达「已消费」「已撤销」「已过期」三种生命周期，任何一次条件写
 * 都要同时说清三者，等于把「码不能被重放」这条不变量稀释掉。
 *
 * ## 为什么唯一约束在索引上、CHECK 在 DDL 上
 *
 * · `ux_app_authorizations_client_user`：同意行的唯一性由 DB 仲裁（并发两次同意由
 *   `ON CONFLICT` 语义/条件更新收敛），不靠 service 先查后写。
 * · `chk_app_authorizations_scopes_not_empty` / `chk_app_authorization_codes_scopes_not_empty`：
 *   **空 scope 数组不构成授权**。这一条写在库里，是因为它是「空集不是授权证据」纪律
 *   的唯一机械拦点——service 里少判一次，审计上就会多出一条没有任何范围的授权，
 *   而事后没人能从行内容看出它是错的。
 * · `chk_app_authorization_codes_pkce_method`：只认 `S256`。`plain` 在 OAuth 2.1 里
 *   已被移除，收下 `plain` 等于允许「从授权请求日志里抄走 verifier」。
 *
 * ## 凭据列的口径
 *
 * `codeHash` 与 `accessTokenHash` 都是 sha256 hex（复用 `api-keys/api-key.util.hashApiKey`），
 * 库内**没有**任何列能还原明文：授权码明文只出现在一次 302 的回跳参数里，访问令牌明文
 * 只出现在一次令牌响应的响应体里。两列在实体上都是 `select: false`。
 *
 * ## 零回填
 *
 * 两张新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序：先拆授权码表
 * （含它的索引），再拆同意表（含它的两个索引），外键随表一起消失。
 */
export class CreateAppAuthorizations1790000000254 implements MigrationInterface {
  name = "CreateAppAuthorizations1790000000254";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "app_authorizations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "appClientId" uuid NOT NULL REFERENCES "app_clients"("id") ON DELETE CASCADE,
        "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "scopes" text[] NOT NULL DEFAULT '{}',
        "scopeFingerprint" varchar(64) NOT NULL,
        "accessTokenHash" varchar(64) NULL,
        "accessTokenExpiresAt" timestamptz NULL,
        "grantedAt" timestamptz NOT NULL DEFAULT now(),
        "expiresAt" timestamptz NULL,
        "revokedAt" timestamptz NULL,
        "lastUsedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_app_authorizations_scopes_not_empty"
          CHECK (cardinality("scopes") > 0),
        CONSTRAINT "chk_app_authorizations_fingerprint_shape"
          CHECK ("scopeFingerprint" ~ '^[0-9a-f]{64}$')
      )
    `);
    // 唯一性交给 DB：并发两次同意由这一个索引收敛成一行（service 侧再补一次幂等兜底）。
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_app_authorizations_client_user"
        ON "app_authorizations" ("appClientId", "userId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_authorizations_user"
        ON "app_authorizations" ("userId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "app_authorization_codes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "codeHash" varchar(64) NOT NULL,
        "appClientId" uuid NOT NULL REFERENCES "app_clients"("id") ON DELETE CASCADE,
        "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "scopes" text[] NOT NULL,
        "redirectUri" text NOT NULL,
        "codeChallenge" varchar(128) NOT NULL,
        "codeChallengeMethod" varchar(8) NOT NULL DEFAULT 'S256',
        "expiresAt" timestamptz NOT NULL,
        "consumedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_app_authorization_codes_hash" UNIQUE ("codeHash"),
        CONSTRAINT "chk_app_authorization_codes_pkce_method"
          CHECK ("codeChallengeMethod" = 'S256'),
        CONSTRAINT "chk_app_authorization_codes_scopes_not_empty"
          CHECK (cardinality("scopes") > 0)
      )
    `);
    // 过期清理扫的是 `expiresAt`（消费判定扫的是唯一键 `codeHash`）。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_app_authorization_codes_expires"
        ON "app_authorization_codes" ("expiresAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_app_authorization_codes_expires"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "app_authorization_codes"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_app_authorizations_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_app_authorizations_client_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "app_authorizations"`);
  }
}
