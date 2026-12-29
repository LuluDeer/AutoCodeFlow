import { AddEmployeeDeliveryNoticeState1790000000464 } from "../1790000000464-AddEmployeeDeliveryNoticeState";

/**
 * Wave 64 / R79 S2：`employee_delivery_replies` 回执态迁移用例。
 *
 * 钉住六件事：
 *   · 三列（notice_status / notice_error / notice_attempted_at）以可空形态新增；
 *   · 回填口径三分支：reply_message_id 非空 → sent；source_kind ≠ chat_group → sent；
 *     其余 → pending（**不冒充已送达**，可人工重放补齐）；
 *   · notice_attempted_at 仅在 reply_message_id 非空时回填 updated_at，其余 NULL；
 *   · 回填发生在 SET NOT NULL 之前（否则存量 NULL 行会炸）；
 *   · CHECK 三值 pending / sent / failed，且约束创建幂等（pg_constraint 判存在）；
 *   · down 逆序 DROP（约束 → 三列）。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner 只记录 SQL）；真 PG 语义由迁移全量跑覆盖。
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

const migration = new AddEmployeeDeliveryNoticeState1790000000464();
const normalized = (queries: string[]): string[] =>
  queries.map((sql) => sql.replace(/\s+/g, " ").trim());

const CHECK = '"chk_employee_delivery_replies_notice_status"';

describe("AddEmployeeDeliveryNoticeState1790000000464（R79 S2）", () => {
  it("TypeORM 契约：name / up / down", () => {
    expect(migration.name).toBe("AddEmployeeDeliveryNoticeState1790000000464");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：三列新增 → 回填 → DEFAULT → NOT NULL → CHECK 三值", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);

    expect(sqls).toHaveLength(7);
    expect(sqls[0]).toBe(
      'ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_status" varchar(16)',
    );
    expect(sqls[1]).toBe(
      'ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_error" text',
    );
    expect(sqls[2]).toBe(
      'ALTER TABLE "employee_delivery_replies" ADD COLUMN IF NOT EXISTS "notice_attempted_at" timestamptz',
    );

    // 回填口径三分支 + attempted_at 只在确实已发送（有 message id）时回填。
    const backfill = sqls[3];
    expect(backfill).toMatch(/^UPDATE\b/);
    expect(backfill).toContain('WHERE "notice_status" IS NULL');
    expect(backfill).toContain(
      "WHEN \"reply_message_id\" IS NOT NULL THEN 'sent'",
    );
    expect(backfill).toContain(
      "WHEN \"source_kind\" <> 'chat_group' THEN 'sent'",
    );
    expect(backfill).toContain("ELSE 'pending'");
    expect(backfill).toContain('THEN "updated_at"');
    expect(backfill).toContain("ELSE NULL");

    expect(sqls[4]).toContain(
      "ALTER COLUMN \"notice_status\" SET DEFAULT 'pending'",
    );
    expect(sqls[5]).toContain('ALTER COLUMN "notice_status" SET NOT NULL');

    // 顺序不变量：回填 → DEFAULT → NOT NULL（否则存量 NULL 行会炸）。
    expect(sqls[3]).toMatch(/^UPDATE\b/);
    expect(sqls[5]).toContain("SET NOT NULL");

    const check = sqls[6];
    expect(check).toContain(`ADD CONSTRAINT ${CHECK}`);
    expect(check).toContain("pg_constraint");
    expect(check).toContain("IF NOT EXISTS");
    expect(check).toContain("CHECK");
    for (const v of ["pending", "sent", "failed"]) {
      expect(check).toContain(`'${v}'`);
    }
  });

  it("up 可重复执行（列 IF NOT EXISTS / 回填有 NULL 守卫 / 约束先判存在）", async () => {
    const runner = makeRunner();
    await migration.up(runner as never);
    await migration.up(runner as never);
    const sqls = normalized(runner.queries);
    expect(sqls).toHaveLength(14);
    expect(sqls[0]).toMatch(/ADD COLUMN IF NOT EXISTS/);
    expect(sqls[3]).toContain('WHERE "notice_status" IS NULL');
    expect(sqls[6]).toContain("IF NOT EXISTS");
    expect(sqls[7]).toMatch(/ADD COLUMN IF NOT EXISTS/);
    expect(sqls[10]).toContain('WHERE "notice_status" IS NULL');
    expect(sqls[13]).toContain("IF NOT EXISTS");
  });

  it("down：逆序 DROP（约束 → attempted_at → error → status）", async () => {
    const runner = makeRunner();
    await migration.down(runner as never);
    expect(normalized(runner.queries)).toEqual([
      `ALTER TABLE "employee_delivery_replies" DROP CONSTRAINT IF EXISTS ${CHECK}`,
      'ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_attempted_at"',
      'ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_error"',
      'ALTER TABLE "employee_delivery_replies" DROP COLUMN IF EXISTS "notice_status"',
    ]);
  });
});
