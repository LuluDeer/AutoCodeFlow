/**
 * Wave 38（W38-2）· 迁移 368 的静态形状守卫（不连 PG）。
 *
 * 证明的是：两表归属键都落了、索引与列名对、up 幂等、down 对称、
 * 回填 SQL 只收「会话上下文 + 服务器主体 + UUID 形状」的确定行、无 FK。
 */
import { AddDeliverableOwnershipAndWorkItemExecution1790000000368 } from "../../../../migrations/1790000000368-AddDeliverableOwnershipAndWorkItemExecution";

function normalize(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

async function run(
  direction: "up" | "down",
): Promise<{ sql: string; statements: string[] }> {
  const statements: string[] = [];
  const queryRunner = {
    query: async (sql: string) => {
      statements.push(sql);
    },
  } as never;
  const migration =
    new AddDeliverableOwnershipAndWorkItemExecution1790000000368();
  if (direction === "up") await migration.up(queryRunner);
  else await migration.down(queryRunner);
  return { sql: normalize(statements.join(" ")), statements };
}

describe("AddDeliverableOwnershipAndWorkItemExecution1790000000368", () => {
  it("类名后缀 = 迁移时间戳；name 与类名一致", () => {
    const instance =
      new AddDeliverableOwnershipAndWorkItemExecution1790000000368();
    expect(instance.name).toBe(
      "AddDeliverableOwnershipAndWorkItemExecution1790000000368",
    );
  });

  it("up：两表四列 + 三索引（全部 IF NOT EXISTS，可重复执行）", async () => {
    const { sql } = await run("up");
    for (const fragment of [
      'ALTER TABLE "agent_turn_deliverables" ADD COLUMN IF NOT EXISTS "employeeId" uuid NULL',
      'CREATE INDEX IF NOT EXISTS "idx_agent_turn_deliverables_employeeId_createdAt" ON "agent_turn_deliverables" ("employeeId", "createdAt" DESC)',
      'ALTER TABLE "work_item" ADD COLUMN IF NOT EXISTS "executed_by_session_id" uuid NULL',
      'ALTER TABLE "work_item" ADD COLUMN IF NOT EXISTS "executed_by_run_id" uuid NULL',
      'CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_session_id" ON "work_item" ("executed_by_session_id")',
      'CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_run_id" ON "work_item" ("executed_by_run_id")',
    ]) {
      expect(sql).toContain(fragment);
    }
    expect(sql).not.toContain("REFERENCES");
  });

  it("up 幂等：重复执行不抛错，DDL 都带 IF NOT EXISTS", async () => {
    const queryRunner = { query: jest.fn(async () => undefined) } as never;
    const migration =
      new AddDeliverableOwnershipAndWorkItemExecution1790000000368();
    await migration.up(queryRunner);
    await migration.up(queryRunner);
    expect(
      (queryRunner as unknown as { query: jest.Mock }).query,
    ).toHaveBeenCalledTimes(14);
    const { statements } = await run("up");
    for (const stmt of statements) {
      const text = normalize(stmt);
      if (text.startsWith("ALTER TABLE")) {
        expect(text).toContain("IF NOT EXISTS");
      }
      if (text.startsWith("CREATE INDEX")) {
        expect(text).toContain("IF NOT EXISTS");
      }
    }
  });

  it("回填只收确定行：只填空值 + 会话上下文 + 服务器主体前缀 + UUID 形状", async () => {
    const { sql, statements } = await run("up");
    const update = normalize(
      statements.find((s) => s.includes('UPDATE "agent_turn_deliverables"')) ??
        "",
    );
    expect(update).toContain('SET "employeeId" = resolved."employeeId"::uuid');
    expect(update).toContain('FROM "agent_sessions" AS s');
    expect(update).toContain('d."employeeId" IS NULL');
    expect(update).toContain('d."sessionId" = resolved."sessionId"');
    expect(update).toContain("contextJson\" ->> 'employeeId'");
    expect(update).toContain("contextJson\" -> 'extra' ->> 'employeeId'");
    expect(update).toContain("LIKE 'user:%'");
    expect(update).toContain("LIKE 'system:%'");
    expect(update).toContain("~*");
    // 只回填交付物归属；work_item 存量无可回指事实行，绝不 UPDATE。
    expect(sql).not.toContain('UPDATE "work_item"');
  });

  it("down 对称：先拆索引再拆列（逆序），全部 IF EXISTS", async () => {
    const { sql } = await run("down");
    for (const fragment of [
      'DROP INDEX IF EXISTS "idx_work_item_executed_by_run_id"',
      'DROP INDEX IF EXISTS "idx_work_item_executed_by_session_id"',
      'ALTER TABLE "work_item" DROP COLUMN IF EXISTS "executed_by_run_id"',
      'ALTER TABLE "work_item" DROP COLUMN IF EXISTS "executed_by_session_id"',
      'DROP INDEX IF EXISTS "idx_agent_turn_deliverables_employeeId_createdAt"',
      'ALTER TABLE "agent_turn_deliverables" DROP COLUMN IF EXISTS "employeeId"',
    ]) {
      expect(sql).toContain(fragment);
    }
    expect(
      sql.indexOf(
        'DROP INDEX IF EXISTS "idx_agent_turn_deliverables_employeeId_createdAt"',
      ),
    ).toBeLessThan(
      sql.indexOf(
        'ALTER TABLE "agent_turn_deliverables" DROP COLUMN IF EXISTS "employeeId"',
      ),
    );
  });
});
