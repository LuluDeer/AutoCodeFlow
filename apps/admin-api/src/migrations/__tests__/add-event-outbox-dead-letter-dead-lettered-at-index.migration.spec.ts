import * as fs from "fs";
import * as path from "path";

import { AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208 } from "../1790000000208-AddEventOutboxDeadLetterDeadLetteredAtIndex";

/**
 * outbox 索引覆盖审计的反证测试：
 *
 * 缺陷形态是「retention 按 deadLetteredAt 过滤，但表上只有 createdAt 索引」。
 * 本 spec 把三件事钉死：
 *   ① 迁移 DDL 的索引列必须是 deadLetteredAt（不是 createdAt —— 反证旧缺口）；
 *   ② entity 必须声明同名同列 @Index（check-index-drift 的判据同步）；
 *   ③ CONCURRENTLY / transaction=false / 超时豁免 / down 对称等仓库纪律。
 */
const MIGRATION = path.join(
  __dirname,
  "..",
  "1790000000208-AddEventOutboxDeadLetterDeadLetteredAtIndex.ts",
);
const ENTITY = path.join(
  __dirname,
  "..",
  "..",
  "modules",
  "event-subscriptions",
  "entities",
  "event-outbox-dead-letter.entity.ts",
);

const INDEX = "idx_event_outbox_dead_letters_deadLetteredAt";

describe("AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208（outbox 索引覆盖审计）", () => {
  let sql: string;
  let entity: string;
  let migration: AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208;

  beforeAll(() => {
    sql = fs.readFileSync(MIGRATION, "utf8");
    entity = fs.readFileSync(ENTITY, "utf8");
    migration = new AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208();
  });

  it("TypeORM 契约 + CONCURRENTLY 必须 transaction=false", () => {
    expect(migration.name).toBe(
      "AddEventOutboxDeadLetterDeadLetteredAtIndex1790000000208",
    );
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
    expect(sql).toContain("transaction = false");
  });

  it("up：索引列是 deadLetteredAt（retention 谓词列），不是 createdAt", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX}"`);
    expect(up).toContain('ON "event_outbox_dead_letters" ("deadLetteredAt")');
    // 反证：旧缺口正是「拿 createdAt 索引冒充 deadLetteredAt 过滤」——
    // 本迁移绝不能把索引建在 createdAt 上，否则缺陷原样保留。
    expect(up).not.toContain(
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX}"\n        ON "event_outbox_dead_letters" ("createdAt")`,
    );
  });

  it("entity 声明同名同列 @Index（与迁移 DDL 对齐，synchronize=false 下不是死声明）", () => {
    expect(entity).toContain(`@Index("${INDEX}", ["deadLetteredAt"])`);
  });

  it("幂等与超时豁免：IF NOT EXISTS + SET/RESET statement_timeout", () => {
    const up = sql.split("public async down")[0];
    expect(up).toContain("IF NOT EXISTS");
    expect(up).toContain("SET statement_timeout = 0");
    expect(up).toContain("RESET statement_timeout");
    expect(up).toContain("finally");
  });

  it("down：DROP CONCURRENTLY IF EXISTS（可重复 revert，与 up 对称）", () => {
    const down = sql.split("public async down")[1];
    expect(down).toContain(`DROP INDEX CONCURRENTLY IF EXISTS "${INDEX}"`);
    expect(down).toContain("SET statement_timeout = 0");
    expect(down).toContain("RESET statement_timeout");
  });
});
