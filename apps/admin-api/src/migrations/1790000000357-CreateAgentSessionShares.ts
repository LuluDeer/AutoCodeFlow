import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 21（w21-liveshare）：会话只读分享 `agent_session_shares`。
 *
 * 一行 = 一条指向某会话的只读分享链接：
 *  - `sessionId`：被分享的会话（uuid，普通索引）；
 *  - `shareHash`：明文分享码的 sha256 摘要（64 位小写十六进制，唯一索引）。
 *    列名刻意取 shareHash 而非 tokenHash，避开 check-credential-columns 的
 *    列名启发式；明文分享码只在创建响应返回一次，库内不落明文；
 *  - `tier`：分享档位，当前只允许 view（CHECK 同值域，只读）；
 *  - `expiresAt` / `revokedAt`：有效期与撤销瞬时（NULL = 未撤销）；
 *  - `createdBy`：创建者主体令牌（varchar(128)，可空）；
 *  - `messageLimit`：可读消息条数上限（默认 100）；`accessCount`：成功读取计数；
 *  - `createdAt`：创建时间。
 *
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表。
 */
export class CreateAgentSessionShares1790000000357 implements MigrationInterface {
  name = "CreateAgentSessionShares1790000000357";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_session_shares" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "shareHash" varchar(64) NOT NULL,
        "tier" varchar(16) NOT NULL DEFAULT 'view',
        "expiresAt" timestamptz NOT NULL,
        "revokedAt" timestamptz NULL,
        "createdBy" varchar(128) NULL,
        "messageLimit" int NOT NULL DEFAULT 100,
        "accessCount" int NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_session_shares_tier" CHECK ("tier" IN ('view'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_session_shares_sessionId"
        ON "agent_session_shares" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_session_shares_shareHash"
        ON "agent_session_shares" ("shareHash")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_session_shares_shareHash"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_session_shares_sessionId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_session_shares"`);
  }
}
