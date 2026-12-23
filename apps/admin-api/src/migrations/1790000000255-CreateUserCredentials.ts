import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R39 / 应用授权 P0-3：**用户级凭据库**（`docs/plan/r38/gap-app-authorization.md` §4.1 P0-3；
 * 迁移时间戳 255 见 `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * ## 为什么需要这两张表
 *
 * 在此之前「把我的 Jira / 邮箱 / 模型账号授权给某个数字员工」只有一条路：把明文塞进
 * `tasks.secrets`。那是**任务配置**，不是用户资产——谁能改任务，谁就能把明文改成发到
 * 自己 webhook，下一次触发即拿到凭据（P0-3 的利用路径 ①）。本迁移把凭据升成一等事实：
 * `user_credentials` 一行 = 某个用户的**一个**外部账号；`credential_grants` 一行 =
 * 「把这个账号授给谁、只许打哪些主机」。
 *
 * ## 与任务书的三处刻意偏差（都有硬理由，不是顺手改）
 *
 * ① `userId` 是 `integer` 而非 uuid：`users.id` 是 `SERIAL`（全仓 20+ 处
 *    `int REFERENCES "users"("id")` 同一事实源），uuid 列根本无法引用它。
 * ② 列名沿用本仓**唯一的**落库约定「实体属性名 = 库列名」（camelCase 直落 PG）：
 *    `check-index-drift` 按「实体 @Index 的列名 == DDL 列名」逐字比对，改用 snake_case
 *    会让本文件声明的两个命名索引变成无法对应的死声明。先例：`app_clients` /
 *    `capability_installations` 全部 camelCase。
 * ③ `ux_credential_grants_cred_subject` 是**部分**唯一索引（`WHERE "revokedAt" IS NULL`）：
 *    授权撤销是终态（`revokedAt` 只写不清），若写成普通唯一索引，撤销过的
 *    `(credentialId, subjectKind, subjectId)` 会**永久占槽**——用户点错一次「停用」就再也
 *    没法把这份凭据重新授给同一个员工。这正是 `1790000000251-CreateCapabilityInstallations`
 *    头注里那条实测教训（卸载行永久占槽 → 卸载一次就装不回来）。
 *
 * ## 列口径
 *
 * - `kind` / `refreshState` / `subjectKind` 用 varchar + CHECK 收值域（同 `employee` 系列：
 *   不用 PG enum，改值域不必动 DDL 类型）。
 * - `payloadEnc jsonb NOT NULL`：**只存密文**（`enc:v1:` 信封，逐叶子加密）。降级模式
 *   （未配置 `SEC_SECRETS_KEY`）下服务层**拒绝写入**而不是存明文——凭据库退化成明文表
 *   比没有这张表更糟。
 * - `version`：撤销与轮换各自条件 `+1`，派生票据/缓存据它失效（P0-4 的对齐点）。
 * - `revokeReason varchar(200)`：写库前过 `sanitizeSecrets`（防止把令牌粘进原因框后
 *   永久留在 append-only 审计与库里）。
 * - `lastUsedAt`：**只由服务端写**（解密路径成功后节流更新），不接受客户端传值。
 * - `subjectId varchar(128)` 不做多态外键：`user` 主体是十进制用户 id，`employee` /
 *   `agent_session` 是 uuid，单列外键表达不了三种目标；用 CHECK 收 kind + 服务层校验
 *   可达性（与 `capability_installations.scopeId` 同口径）。
 *
 * ## 零回填
 *
 * 全新表。up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表
 * （先 `credential_grants` 后 `user_credentials`，与建表正序相反）。
 */
export class CreateUserCredentials1790000000255 implements MigrationInterface {
  name = "CreateUserCredentials1790000000255";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_credentials" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "providerKey" varchar(64) NOT NULL,
        "label" varchar(64) NOT NULL,
        "kind" varchar(16) NOT NULL,
        "payloadEnc" jsonb NOT NULL,
        "scopes" text[] NULL,
        "expiresAt" timestamptz NULL,
        "refreshState" varchar(16) NOT NULL DEFAULT 'none',
        "version" integer NOT NULL DEFAULT 1,
        "revokedAt" timestamptz NULL,
        "revokeReason" varchar(200) NULL,
        "lastUsedAt" timestamptz NULL,
        "createdBy" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_user_credentials_kind"
          CHECK ("kind" IN ('oauth2', 'api_key', 'basic')),
        CONSTRAINT "chk_user_credentials_refresh_state"
          CHECK ("refreshState" IN ('none', 'ok', 'failed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_user_credentials_user_provider_label"
        ON "user_credentials" ("userId", "providerKey", "label")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_user_credentials_user"
        ON "user_credentials" ("userId", "revokedAt")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "credential_grants" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "credentialId" uuid NOT NULL REFERENCES "user_credentials"("id") ON DELETE CASCADE,
        "subjectKind" varchar(16) NOT NULL,
        "subjectId" varchar(128) NOT NULL,
        "allow" text[] NOT NULL,
        "expiresAt" timestamptz NULL,
        "revokedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_credential_grants_subject_kind"
          CHECK ("subjectKind" IN ('user', 'employee', 'agent_session'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_credential_grants_cred_subject"
        ON "credential_grants" ("credentialId", "subjectKind", "subjectId")
        WHERE "revokedAt" IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_credential_grants_subject"
        ON "credential_grants" ("subjectKind", "subjectId", "revokedAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_credential_grants_subject"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_credential_grants_cred_subject"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "credential_grants"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_user_credentials_user"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_user_credentials_user_provider_label"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_credentials"`);
  }
}
