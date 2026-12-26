import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W38-4（r74 P1-1）：token 台账补会话归属键。
 *
 * `ai_usage_ledger` 此前只有 purpose / provider / model / callerUserId /
 * callerRef（callerRef 写的是 provider 名），无法回答「哪个会话花了多少
 * token」。补一列裸 uuid 指向 agent 会话；**不建外键、不级联**：会话删除后
 * 台账仍要保留（行上的 uuid 变成孤儿是可接受的取证口径，删除会话不应连带
 * 删掉已发生的花费事实）。
 *
 * 可空 + 索引，存量行零回填（本列上线前的行没有会话键，不编造）。
 * up/down 全部 IF [NOT] EXISTS，可重复执行。
 */
export class AddAiUsageLedgerSessionId1790000000369 implements MigrationInterface {
  name = "AddAiUsageLedgerSessionId1790000000369";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         ADD COLUMN IF NOT EXISTS "sessionId" uuid NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_sessionId"
         ON "ai_usage_ledger" ("sessionId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_sessionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_ledger"
         DROP COLUMN IF EXISTS "sessionId"`,
    );
  }
}
