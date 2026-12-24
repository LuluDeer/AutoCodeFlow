import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-2：AI 配额规则 + 周期预占桶 + 消耗台账。
 *
 * ## 事实源
 *
 *  · `ai_quota_rules`：用途 / 调用方 / 端点三维配额规则（token 预算为主，可选次数预算）；
 *  · `ai_quota_buckets`：周期预占桶，PG 条件 UPDATE 原子防超卖（不依赖 Redis 持久性）；
 *  · `ai_usage_ledger`：每次调用一行的消耗台账，看板聚合走 SQL。
 *
 * ## 取舍
 *
 * - 预算列用 bigint（token 量级可超 int）；pg 驱动以字符串返回，service 层 Number() 收敛。
 * - 不建硬外键：规则删除后预占桶成为孤儿无害（周期桶按时间自然失效），台账永久保留归因。
 * - 状态 / 维度值域用 varchar + CHECK（与 mcp_client_servers 同风格，不用 PG enum）。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateAiQuotaAndUsageLedger1790000000270 implements MigrationInterface {
  name = "CreateAiQuotaAndUsageLedger1790000000270";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_quota_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "purpose" varchar(16) NOT NULL,
        "targetType" varchar(16) NOT NULL DEFAULT 'purpose',
        "targetId" varchar(128) NULL,
        "period" varchar(8) NOT NULL,
        "tokenBudget" bigint NOT NULL,
        "callBudget" bigint NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_ai_quota_rules_purpose" CHECK (
          "purpose" IN ('analysis','agent','video')
        ),
        CONSTRAINT "chk_ai_quota_rules_targetType" CHECK (
          "targetType" IN ('purpose','user','provider')
        ),
        CONSTRAINT "chk_ai_quota_rules_period" CHECK (
          "period" IN ('day','month')
        ),
        CONSTRAINT "chk_ai_quota_rules_budget" CHECK (
          "tokenBudget" > 0 AND ("callBudget" IS NULL OR "callBudget" > 0)
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_quota_rules_purpose"
        ON "ai_quota_rules" ("purpose")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_quota_buckets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "ruleId" uuid NOT NULL,
        "periodBucket" varchar(16) NOT NULL,
        "usedTokens" bigint NOT NULL DEFAULT 0,
        "usedCalls" bigint NOT NULL DEFAULT 0,
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_ai_quota_buckets_rule_bucket"
          UNIQUE ("ruleId", "periodBucket")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_usage_ledger" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "purpose" varchar(16) NOT NULL,
        "providerId" varchar(64) NOT NULL,
        "model" varchar(128) NOT NULL DEFAULT '',
        "status" varchar(16) NOT NULL DEFAULT 'succeeded',
        "tokensIn" bigint NOT NULL DEFAULT 0,
        "tokensOut" bigint NOT NULL DEFAULT 0,
        "cachedTokens" bigint NOT NULL DEFAULT 0,
        "callCount" integer NOT NULL DEFAULT 1,
        "latencyMs" integer NOT NULL DEFAULT 0,
        "errorKind" varchar(32) NULL,
        "callerUserId" varchar(128) NULL,
        "callerRef" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_ai_usage_ledger_status" CHECK (
          "status" IN ('succeeded','failed','quota_rejected')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_provider_created"
        ON "ai_usage_ledger" ("providerId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_createdAt"
        ON "ai_usage_ledger" ("createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_provider_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_usage_ledger"`);

    await queryRunner.query(`DROP TABLE IF EXISTS "ai_quota_buckets"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_quota_rules_purpose"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_quota_rules"`);
  }
}
