import { AddChatGroupMessageIdempotency1790000000463 } from "../1790000000463-AddChatGroupMessageIdempotency";

/**
 * Wave 64 / R79 S1：`chat_group_messages."client_message_id"` 幂等键迁移用例。
 *
 * 钉住四件事：
 *   · 可空列（历史消息不带键，零回填） + 非空 CHECK（NULL 或 btrim 后长度 > 0）；
 *   · 部分唯一索引 `(group_id, sender_key, client_message_id) WHERE client_message_id IS NOT NULL`；
 *   · up 全部 IF NOT EXISTS / down 逆序 DROP，二者都可重复执行；
 *   · 零 DML（不 UPDATE 历史行）。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL）。真 PG 上的唯一约束 / 23505
 * 语义由迁移全量跑与群聊幂等 spec 覆盖——本文件不证明约束真的生效。
 */

interface FakeRunner {
  queries: string[];
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

function makeRunner(): FakeRunner {
  const runner: FakeRunner = {
    queries: [],
    query: jest.fn(async (sql: string) => {
      runner.queries.push(sql);
      return [];
    }),
  };
  return runner;
}

const migration = new AddChatGroupMessageIdempotency1790000000463();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

const CHECK = '"chk_chat_group_messages_client_message_id_nonempty"';
const UQ = '"uq_chat_group_messages_group_sender_client_id"';

describe("AddChatGroupMessageIdempotency1790000000463（R79 S1）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddChatGroupMessageIdempotency1790000000463");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：可空列 + 非空 CHECK + 部分唯一索引（WHERE client_message_id IS NOT NULL）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(4);
    expect(sqls[0]).toBe(
      'ALTER TABLE "chat_group_messages" ADD COLUMN IF NOT EXISTS "client_message_id" varchar(64) NULL',
    );
    // 可空列：历史消息不带键，零回填。
    expect(sqls[0]).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(sqls[1]).toBe(
      `ALTER TABLE "chat_group_messages" DROP CONSTRAINT IF EXISTS ${CHECK}`,
    );
    expect(sqls[2]).toContain(`ADD CONSTRAINT ${CHECK} CHECK`);
    expect(sqls[2]).toContain('"client_message_id" IS NULL');
    expect(sqls[2]).toContain('char_length(btrim("client_message_id")) > 0');
    expect(sqls[3]).toBe(
      `CREATE UNIQUE INDEX IF NOT EXISTS ${UQ} ON "chat_group_messages" ("group_id", "sender_key", "client_message_id") WHERE "client_message_id" IS NOT NULL`,
    );
    // 部分唯一索引：只约束带键的行。
    expect(sqls[3]).toContain("UNIQUE INDEX");
    expect(sqls[3]).toContain('WHERE "client_message_id" IS NOT NULL');
    // 迁移不做 DML。
    expect(sqls.some((sql) => /^(UPDATE|INSERT|DELETE)\b/i.test(sql))).toBe(
      false,
    );
  });

  it("up 可重复执行（全部 IF NOT EXISTS / 先 DROP IF EXISTS 再 ADD）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(8);
    expect(sqls[0]).toMatch(/IF NOT EXISTS/);
    expect(sqls[1]).toMatch(/DROP CONSTRAINT IF EXISTS/);
    expect(sqls[2]).toMatch(/ADD CONSTRAINT/);
    expect(sqls[3]).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
  });

  it("down：逆序 DROP（索引 → 约束 → 列）", async () => {
    const runner = makeRunner();
    await migration.down(runner as never);
    expect(normalized(runner.queries)).toEqual([
      `DROP INDEX IF EXISTS ${UQ}`,
      `ALTER TABLE "chat_group_messages" DROP CONSTRAINT IF EXISTS ${CHECK}`,
      'ALTER TABLE "chat_group_messages" DROP COLUMN IF EXISTS "client_message_id"',
    ]);
  });
});
