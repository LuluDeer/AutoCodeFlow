import * as fs from "node:fs";
import * as path from "node:path";
import { CreateAuditAction1790000000212 } from "../1790000000212-CreateAuditAction";

/**
 * 迁移 `1790000000212-CreateAuditAction` 的静态形态断言（证明 SQL 文本形状；
 * 真 PG 可执行性与 down/up 可重放见 `test/employee-evaluation-real-pg.e2e-spec.ts`）。
 */
const SOURCE = fs.readFileSync(
  path.join(__dirname, "../1790000000212-CreateAuditAction.ts"),
  "utf8",
);

function betweenUpAndDown(): string {
  const up = SOURCE.indexOf("public async up");
  const down = SOURCE.indexOf("public async down");
  return SOURCE.slice(up, down);
}

function downBody(): string {
  return SOURCE.slice(SOURCE.indexOf("public async down"));
}

describe("迁移 1790000000212-CreateAuditAction", () => {
  it("类名/name 与时间戳一致，up/down 都存在", () => {
    const migration = new CreateAuditAction1790000000212();
    expect(migration.name).toBe("CreateAuditAction1790000000212");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up：CREATE TABLE IF NOT EXISTS + 字段/类型/CHECK 齐全", () => {
    const up = betweenUpAndDown();
    expect(up).toContain('CREATE TABLE IF NOT EXISTS "audit_action"');
    expect(up).toContain('"id" bigserial PRIMARY KEY');
    expect(up).toContain(
      '"employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE',
    );
    expect(up).toContain('"principal_id" varchar(64) NOT NULL');
    expect(up).toContain('"capability_id" varchar(128) NOT NULL');
    expect(up).toContain(
      '"node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL',
    );
    expect(up).toContain(
      '"thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL',
    );
    expect(up).toContain('"args_hash" varchar(64) NOT NULL');
    expect(up).toContain('"decision" varchar(16) NOT NULL');
    expect(up).toContain('"reason_code" varchar(64) NULL');
    expect(up).toContain('"result_status" varchar(16) NULL');
    expect(up).toContain('"approval_id" uuid NULL');
    expect(up).toContain('"created_at" timestamptz NOT NULL DEFAULT now()');
    expect(up).toContain(
      `CONSTRAINT "chk_audit_action_decision"
          CHECK ("decision" IN ('allow', 'ask', 'deny'))`,
    );
    expect(up).toContain(
      `CONSTRAINT "chk_audit_action_result_status"
          CHECK ("result_status" IS NULL OR "result_status" IN ('success', 'failure', 'rejected'))`,
    );
  });

  it("up：三条 (维度, created_at DESC) 索引均为 IF NOT EXISTS", () => {
    const up = betweenUpAndDown();
    expect(up).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_audit_action_employee_created_at"\n        ON "audit_action" ("employee_id", "created_at" DESC)',
    );
    expect(up).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_audit_action_principal_created_at"\n        ON "audit_action" ("principal_id", "created_at" DESC)',
    );
    expect(up).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_audit_action_capability_created_at"\n        ON "audit_action" ("capability_id", "created_at" DESC)',
    );
  });

  it("down：逆序 DROP INDEX ×3 → DROP TABLE，全部 IF EXISTS（可重复 revert）", () => {
    const down = downBody();
    const cap = down.indexOf(
      'DROP INDEX IF EXISTS "idx_audit_action_capability_created_at"',
    );
    const principal = down.indexOf(
      'DROP INDEX IF EXISTS "idx_audit_action_principal_created_at"',
    );
    const employee = down.indexOf(
      'DROP INDEX IF EXISTS "idx_audit_action_employee_created_at"',
    );
    const table = down.indexOf('DROP TABLE IF EXISTS "audit_action"');
    expect(cap).toBeGreaterThan(-1);
    expect(principal).toBeGreaterThan(cap);
    expect(employee).toBeGreaterThan(principal);
    expect(table).toBeGreaterThan(employee);
  });
});
