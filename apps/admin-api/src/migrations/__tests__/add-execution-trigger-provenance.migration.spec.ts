import * as fs from "fs";
import * as path from "path";
import { AddExecutionTriggerProvenance1790000000230 } from "../1790000000230-AddExecutionTriggerProvenance";

/**
 * ADR-048（S0-a）：迁移 1790000000230 结构断言。
 *
 * 无真机 PG 的单测环境沿既有约定做 SQL 文本逐段断言（先例
 * add-execution-resolved-package.migration.spec / add-execution-deps-fired-at）。
 */

const MIGRATIONS_DIR = path.join(__dirname, "..");
const FILE = path.join(
  MIGRATIONS_DIR,
  "1790000000230-AddExecutionTriggerProvenance.ts",
);

describe("AddExecutionTriggerProvenance1790000000230（ADR-048 S0-a）", () => {
  let sql: string;
  let migration: AddExecutionTriggerProvenance1790000000230;

  beforeAll(() => {
    sql = fs.readFileSync(FILE, "utf8");
    migration = new AddExecutionTriggerProvenance1790000000230();
  });

  it("可被 TypeORM 解析（name/up/down 契约）", () => {
    expect(migration.name).toBe("AddExecutionTriggerProvenance1790000000230");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：task_executions 加四列，全部可空且类型符合 ADR-048", () => {
    const upPart = sql.split("public async down")[0];
    expect(upPart).toContain('ALTER TABLE "task_executions"');
    expect(upPart).toContain(
      'ADD COLUMN IF NOT EXISTS "trigger_source" varchar(16) NULL',
    );
    expect(upPart).toContain(
      'ADD COLUMN IF NOT EXISTS "trigger_context" jsonb NULL',
    );
    expect(upPart).toContain(
      'ADD COLUMN IF NOT EXISTS "correlation_id" uuid NULL',
    );
    expect(upPart).toContain(
      'ADD COLUMN IF NOT EXISTS "parent_execution_id" uuid NULL',
    );
    expect(upPart).not.toMatch(/trigger_(source|context)[^\n]*NOT NULL/i);
  });

  it("up：三个索引名与列一一对应（trigger_source / correlation_id / parent_execution_id）", () => {
    const upPart = sql.split("public async down")[0];
    const expectations: Array<[string, string]> = [
      ["idx_task_executions_trigger_source", '"trigger_source"'],
      ["idx_task_executions_correlation_id", '"correlation_id"'],
      ["idx_task_executions_parent_execution_id", '"parent_execution_id"'],
    ];
    for (const [indexName, column] of expectations) {
      expect(upPart).toContain(`CREATE INDEX IF NOT EXISTS "${indexName}"`);
      expect(upPart).toContain(`ON "task_executions" (${column})`);
    }
  });

  it("ADR-048：不做 backfill（up 不含 UPDATE/INSERT/DEFAULT 数据改写）", () => {
    const upPart = sql.split("public async down")[0];
    expect(upPart).not.toMatch(/^\s*UPDATE\s/im);
    expect(upPart).not.toMatch(/^\s*INSERT\s/im);
    expect(upPart).not.toMatch(/DEFAULT\s+['"]?(system|human|manual)/i);
  });

  it("down：逆序删三索引与四列（幂等 IF EXISTS）", () => {
    const downPart = sql.split("public async down")[1] ?? "";
    const indexOrder = [
      "idx_task_executions_parent_execution_id",
      "idx_task_executions_correlation_id",
      "idx_task_executions_trigger_source",
    ];
    const columnOrder = [
      "parent_execution_id",
      "correlation_id",
      "trigger_context",
      "trigger_source",
    ];
    let lastIndex = -1;
    for (const name of indexOrder) {
      const at = downPart.indexOf(`DROP INDEX IF EXISTS "${name}"`);
      expect(at).toBeGreaterThan(lastIndex);
      lastIndex = at;
    }
    lastIndex = -1;
    for (const name of columnOrder) {
      const at = downPart.indexOf(`DROP COLUMN IF EXISTS "${name}"`);
      expect(at).toBeGreaterThan(lastIndex);
      lastIndex = at;
    }
    expect(downPart.match(/DROP INDEX IF EXISTS/g)?.length).toBe(3);
    expect(downPart.match(/DROP COLUMN IF EXISTS/g)?.length).toBe(4);
  });

  it("实体与迁移列名对齐：@Column({ name: ... }) 显式映射 snake_case", () => {
    const entity = fs.readFileSync(
      path.join(
        MIGRATIONS_DIR,
        "..",
        "modules",
        "task",
        "entities",
        "task-execution.entity.ts",
      ),
      "utf8",
    );
    for (const name of [
      "trigger_source",
      "trigger_context",
      "correlation_id",
      "parent_execution_id",
    ]) {
      expect(entity).toContain(`name: "${name}"`);
    }
    for (const indexName of [
      "idx_task_executions_trigger_source",
      "idx_task_executions_correlation_id",
      "idx_task_executions_parent_execution_id",
    ]) {
      expect(entity).toContain(`@Index("${indexName}")`);
    }
  });
});
