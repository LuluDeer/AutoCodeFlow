import * as fs from "fs";
import * as path from "path";

import { AddWorkItemBudgetReservation1790000000240 } from "../1790000000240-AddWorkItemBudgetReservation";

/**
 * Phase 2 收尾：迁移 240 结构断言（无真机 PG 的单测环境沿用 SQL 文本判据）。
 */
const MIGRATIONS_DIR = path.join(__dirname, "..");
const FILE = path.join(
  MIGRATIONS_DIR,
  "1790000000240-AddWorkItemBudgetReservation.ts",
);

describe("AddWorkItemBudgetReservation1790000000240", () => {
  let sql: string;
  let migration: AddWorkItemBudgetReservation1790000000240;

  beforeAll(() => {
    sql = fs.readFileSync(FILE, "utf8");
    migration = new AddWorkItemBudgetReservation1790000000240();
  });

  it("可被 TypeORM 解析（name/up/down 契约）", () => {
    expect(migration.name).toBe("AddWorkItemBudgetReservation1790000000240");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：work_item 加可空 uuid 列 + FK ON DELETE SET NULL，并建索引", () => {
    const upPart = sql.split("public async down")[0];
    expect(upPart).toContain('ALTER TABLE "work_item"');
    expect(upPart).toContain(
      'ADD COLUMN IF NOT EXISTS "budget_reservation_id" uuid NULL',
    );
    expect(upPart).toContain(
      'REFERENCES "budget_allocation"("id") ON DELETE SET NULL',
    );
    expect(upPart).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_work_item_budget_reservation"',
    );
    expect(upPart).toContain('ON "work_item" ("budget_reservation_id")');
    expect(upPart).not.toMatch(/budget_reservation_id[^\n]*NOT NULL/i);
  });

  it("down：逆序先拆索引再拆列（幂等 IF EXISTS）", () => {
    const downPart = sql.split("public async down")[1] ?? "";
    const dropIndexAt = downPart.indexOf(
      'DROP INDEX IF EXISTS "idx_work_item_budget_reservation"',
    );
    const dropColumnAt = downPart.indexOf(
      'DROP COLUMN IF EXISTS "budget_reservation_id"',
    );
    expect(dropIndexAt).toBeGreaterThanOrEqual(0);
    expect(dropColumnAt).toBeGreaterThan(dropIndexAt);
  });

  it("实体列名与迁移 DDL 对齐", () => {
    const entity = fs.readFileSync(
      path.join(
        MIGRATIONS_DIR,
        "..",
        "modules",
        "employee",
        "objects",
        "entities",
        "work-item.entity.ts",
      ),
      "utf8",
    );
    expect(entity).toContain('name: "budget_reservation_id"');
  });
});
