import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W47-6（E7）：扩展 `ai_usage_ledger` 底层 LLM 调用 Trace 观测指标列与会话时间轴索引。
 *
 * 增量列全部兼容存量行（可空或带安全默认值，零回填、零外键、零 DML）：
 *  - `stepSeq`              ：关联的 `agent_steps.seq`（非会话调用或存量行为 NULL）；
 *  - `ttftMs`               ：首 Token 延迟毫秒数（非流式/失败调用可为 NULL）；
 *  - `generationDurationMs` ：纯生成阶段耗时毫秒数（计算输出 TPS 的唯一分母，严禁与总延迟混用）；
 *  - `attemptCount`         ：本次调用实际尝试次数（含重试，默认 1）；
 *  - `fallbackHops`         ：本次调用经历的备选模型/Provider 回落跳数（默认 0）；
 *  - `keyFingerprint`       ：实际使用密钥的短指纹（仅用于多 Key 池归因，绝非明文密钥）。
 *
 * 索引：
 *  - `idx_ai_usage_ledger_session_created`：按 `("sessionId", "createdAt" ASC)` 加速单会话时间线读取。
 *
 * up / down 均幂等（IF NOT EXISTS / IF EXISTS），down 严格逆序拆索引再拆列。
 */
export class ExtendUsageLedgerTraceMetrics1790000000407 implements MigrationInterface {
  name = "ExtendUsageLedgerTraceMetrics1790000000407";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "stepSeq" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "ttftMs" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "generationDurationMs" integer NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "attemptCount" smallint NOT NULL DEFAULT 1`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "fallbackHops" smallint NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "keyFingerprint" varchar(16) NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_session_created"
         ON "ai_usage_ledger" ("sessionId", "createdAt" ASC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_session_created"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "keyFingerprint"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "fallbackHops"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "attemptCount"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "generationDurationMs"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "ttftMs"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "stepSeq"`,
    );
  }
}
