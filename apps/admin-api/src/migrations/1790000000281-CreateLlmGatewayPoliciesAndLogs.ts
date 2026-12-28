import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-1：OpenAI 兼容 LLM 网关 —— Key 策略、调用台账与每分钟速率桶。
 *
 * ## 表
 *
 * - `llm_gateway_key_policies`：一行一把 API Key 的模型白名单 / 每分钟限额 /
 *   启用位（`apiKeyId` 唯一）；
 * - `llm_gateway_call_logs`：每次调用一行的归因台账（模型名、token、延迟、
 *   错误码）；不存请求 / 响应明文与密钥；
 * - `llm_gateway_rate_buckets`：每分钟速率闸的 PG 原子计数桶（条件 UPDATE
 *   防多副本超卖）。
 *
 * ## 列口径
 *
 * 列名驼峰加引号；状态封闭在 varchar + CHECK（与 ai_quota_ledger 同风格，
 * 不用 PG enum）。新表零回填；up/down 全部 `IF [NOT] EXISTS`，down 逆序先
 * 拆索引再拆表。
 *
 * 预留号 1790000000282 本切片未使用（未建文件，退还 lead 更新 PLAN-CLAIMS）。
 */
export class CreateLlmGatewayPoliciesAndLogs1790000000281 implements MigrationInterface {
  name = "CreateLlmGatewayPoliciesAndLogs1790000000281";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_key_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "apiKeyId" int NOT NULL,
        "allowedModels" jsonb NULL,
        "requestsPerMinute" int NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_llm_gateway_policies_api_key"
          UNIQUE ("apiKeyId")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_call_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "apiKeyId" int NOT NULL,
        "modelRequested" varchar(128) NOT NULL DEFAULT '',
        "modelResolved" varchar(128) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ok',
        "promptTokens" int NOT NULL DEFAULT 0,
        "completionTokens" int NOT NULL DEFAULT 0,
        "latencyMs" int NOT NULL DEFAULT 0,
        "errorCode" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_llm_gateway_logs_status" CHECK (
          "status" IN ('ok','error','denied','rate_limited')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_llm_gateway_logs_key_created"
        ON "llm_gateway_call_logs" ("apiKeyId", "createdAt")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "llm_gateway_rate_buckets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "apiKeyId" int NOT NULL,
        "windowKey" varchar(16) NOT NULL,
        "usedCalls" bigint NOT NULL DEFAULT 0,
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_llm_gateway_buckets_key_window"
          UNIQUE ("apiKeyId", "windowKey")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "llm_gateway_rate_buckets"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_llm_gateway_logs_key_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "llm_gateway_call_logs"`);

    await queryRunner.query(`DROP TABLE IF EXISTS "llm_gateway_key_policies"`);
  }
}
