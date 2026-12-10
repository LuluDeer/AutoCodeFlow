import * as fs from "fs";
import * as path from "path";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../1790000000211-AddDigitalEmployeePhase1Tables";

/**
 * R282-A：迁移 1790000000211（数字员工 Phase 1 四表 + D-42 收窄触发器）静态结构断言。
 *
 * 口径同仓内既有 `add-*.migration.spec.ts`：不连库，只对 SQL 文本逐段断言——
 * 本 spec 证明「迁移写了什么」，**不**证明「SQL 能在真 PG 上跑通 / 触发器真拒绝越岗行」；
 * 后者由 `apps/admin-api/test/digital-employee-phase1-real-pg.e2e-spec.ts`（真 PG、
 * 独立 schema、真跑 up/down）负责，两级结论不得互相代替。
 */

const MIGRATIONS_DIR = path.join(__dirname, "..");
const FILE = path.join(
  MIGRATIONS_DIR,
  "1790000000211-AddDigitalEmployeePhase1Tables.ts",
);

describe("AddDigitalEmployeePhase1Tables1790000000211（R282-A · ADR-047 §2）", () => {
  let sql: string;
  let upPart: string;
  let downPart: string;
  let migration: AddDigitalEmployeePhase1Tables1790000000211;

  beforeAll(() => {
    sql = fs.readFileSync(FILE, "utf8");
    upPart = sql.split("public async down")[0];
    downPart = sql.split("public async down")[1] ?? "";
    migration = new AddDigitalEmployeePhase1Tables1790000000211();
  });

  it("可被 TypeORM 解析（name/up/down 契约）", () => {
    expect(migration.name).toBe("AddDigitalEmployeePhase1Tables1790000000211");
    expect(typeof migration.up).toBe("function");
    expect(typeof migration.down).toBe("function");
  });

  it("up 幂等：四张表全部 CREATE TABLE IF NOT EXISTS", () => {
    for (const table of ["employee_grant", "node", "agent_thread", "memory"]) {
      expect(upPart).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
  });

  it("employee_grant：FK 类型/ON DELETE 与部分唯一索引按 ADR §2.1 落地（users.id 为 int）", () => {
    expect(upPart).toContain(
      '"employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE',
    );
    // ADR §6 C-1 校正项：users.id 是 integer，不是 uuid。
    expect(upPart).toContain(
      '"user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE',
    );
    expect(upPart).toContain(
      '"parent_grant_id" uuid NULL REFERENCES "employee_grant"("id") ON DELETE RESTRICT',
    );
    expect(upPart).toContain(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_active"`,
    );
    expect(upPart).toContain(`WHERE "status" = 'active'`);
    expect(upPart).toContain(
      `CREATE INDEX IF NOT EXISTS "idx_employee_grant_user" ON "employee_grant" ("user_id")`,
    );
    expect(upPart).toContain(
      `CREATE INDEX IF NOT EXISTS "idx_employee_grant_employee" ON "employee_grant" ("employee_id")`,
    );
    // 三条 CHECK：状态值域 / 数组结构 / revoked 时间戳配对。
    expect(upPart).toContain('CONSTRAINT "chk_employee_grant_status"');
    expect(upPart).toContain('CONSTRAINT "chk_employee_grant_subset_array"');
    expect(upPart).toContain(
      'CONSTRAINT "chk_employee_grant_device_binding_array"',
    );
    expect(upPart).toContain('CONSTRAINT "chk_employee_grant_revoked_ts"');
    // 偏差登记：CHECK 不允许子查询（ADR 草案原样不可执行），元素字符串校验在触发器里。
    expect(sql).toContain("cannot use subquery in check constraint");
  });

  it("node：三组值域 CHECK + personal 归属人 CHECK + fingerprint 唯一", () => {
    expect(upPart).toContain(
      '"owner_user_id" int NULL REFERENCES "users"("id") ON DELETE SET NULL',
    );
    expect(upPart).toContain(
      '"executor_id" uuid NULL REFERENCES "executors"("id") ON DELETE SET NULL',
    );
    expect(upPart).toContain('CONSTRAINT "chk_node_profile"');
    expect(upPart).toContain('CONSTRAINT "chk_node_asset"');
    expect(upPart).toContain('CONSTRAINT "chk_node_status"');
    expect(upPart).toContain('CONSTRAINT "chk_node_owner_profile"');
    expect(upPart).toContain(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_node_fingerprint" ON "node" ("device_fingerprint")`,
    );
    expect(upPart).toContain(
      "\"capability_profile\" IN ('personal', 'shared')",
    );
  });

  it("agent_thread：版本锁定 RESTRICT + 桥接列 SET NULL + 状态/closed_at 配对", () => {
    expect(upPart).toContain(
      '"employee_version_id" uuid NOT NULL REFERENCES "employee_version"("id") ON DELETE RESTRICT',
    );
    expect(upPart).toContain(
      '"node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL',
    );
    expect(upPart).toContain(
      '"session_id" uuid NULL REFERENCES "agent_sessions"("id") ON DELETE SET NULL',
    );
    expect(upPart).toContain('CONSTRAINT "chk_thread_status"');
    expect(upPart).toContain('CONSTRAINT "chk_thread_closed_ts"');
    expect(upPart).toContain(
      `CREATE INDEX IF NOT EXISTS "idx_thread_employee_user" ON "agent_thread" ("employee_id", "user_id")`,
    );
  });

  it("memory：D-41 归属键 CHECK + private 部分索引 + 本轮无 embedding 列", () => {
    expect(upPart).toContain('CONSTRAINT "chk_memory_scope"');
    expect(upPart).toContain('CONSTRAINT "chk_memory_sensitivity"');
    expect(upPart).toContain('CONSTRAINT "chk_memory_owner_by_scope"');
    expect(upPart).toContain('CONSTRAINT "chk_memory_sensitive_not_team"');
    expect(upPart).toContain(
      `CREATE INDEX IF NOT EXISTS "idx_memory_private_owner"`,
    );
    expect(upPart).toContain(`WHERE "scope" = 'private'`);
    expect(upPart).toContain(
      '"promoted_from" uuid NULL REFERENCES "memory"("id") ON DELETE SET NULL',
    );
    // pgvector 前置不满足 ⇒ 本轮不落 embedding（ADR §2.4 授权推迟 Phase 2）。
    // 只断言 memory 的 CREATE TABLE 语句体：头注里的「将来加列路径」会提到列名。
    const memoryDdlStart = upPart.indexOf(
      'CREATE TABLE IF NOT EXISTS "memory"',
    );
    const memoryDdl = upPart.slice(
      memoryDdlStart,
      upPart.indexOf("`);", memoryDdlStart),
    );
    expect(memoryDdlStart).toBeGreaterThanOrEqual(0);
    expect(memoryDdl).not.toContain('"embedding"');
    expect(memoryDdl).not.toContain("vector(");
    expect(sql).toContain("pg_available_extensions");
    expect(sql).toContain("Phase 2");
  });

  it("D-42 触发器：函数可重放 + 触发器先 DROP 再 CREATE（PG 无 IF NOT EXISTS）", () => {
    expect(upPart).toContain(
      `CREATE OR REPLACE FUNCTION "employee_grant_narrowing_guard"() RETURNS trigger`,
    );
    expect(upPart).toContain(
      `DROP TRIGGER IF EXISTS "trg_employee_grant_narrowing" ON "employee_grant"`,
    );
    expect(upPart).toContain(`CREATE TRIGGER "trg_employee_grant_narrowing"`);
    expect(upPart).toContain(`BEFORE INSERT OR UPDATE ON "employee_grant"`);
    expect(upPart).toContain(
      `FOR EACH ROW EXECUTE FUNCTION "employee_grant_narrowing_guard"()`,
    );
    // 越岗能力判定：E 取自 employee.current_version_id → employee_version.capability_set。
    expect(upPart).toContain(`FROM "employee" e`);
    expect(upPart).toContain(
      `JOIN "employee_version" ev ON ev."id" = e."current_version_id"`,
    );
    expect(upPart).toContain("employee_set ? k");
    // 员工无当前发布版本 ⇒ 非空子集 fail-closed。
    expect(upPart).toContain("has no current published version");
    expect(upPart).toContain("fail-closed");
    // 父行收窄：同员工 / active / 子集 ⊆ 父行 / scope_json 包含关系。
    expect(upPart).toContain("belongs to another employee");
    expect(upPart).toContain("is not active");
    expect(upPart).toContain("outside parent grant subset");
    expect(upPart).toContain(`parent_row."scope_json" @> NEW."scope_json"`);
    // 空数组语义：无父行 = 不额外收窄（G=E）；有非空父行时禁止空数组放大。
    expect(upPart).toContain(
      "child capability_subset must be non-empty and narrower",
    );
    // 统一 SQLSTATE，便于调用侧/测试按 code 归因。
    expect(upPart).toContain("ERRCODE = 'ACF42'");
    // 元素字符串校验（ADR 草案 CHECK 里被删掉的那段判据的落地位置）。
    expect(upPart).toContain("must be arrays of strings");
    // 版本发布收窄的已知缺口必须在头注登记（后续切片引用）。
    expect(sql).toContain("发布新版本把 capability_set 收窄");
    expect(sql).toContain("本触发器不覆盖");
  });

  it("down 逆序对称：触发器/函数 → memory → agent_thread → node → employee_grant", () => {
    expect(downPart).toContain(
      `DROP TRIGGER IF EXISTS "trg_employee_grant_narrowing" ON "employee_grant"`,
    );
    expect(downPart).toContain(
      `DROP FUNCTION IF EXISTS "employee_grant_narrowing_guard"()`,
    );
    for (const table of ["memory", "agent_thread", "node", "employee_grant"]) {
      expect(downPart).toContain(`DROP TABLE IF EXISTS "${table}"`);
    }
    const order = [
      `DROP TRIGGER IF EXISTS "trg_employee_grant_narrowing"`,
      `DROP FUNCTION IF EXISTS "employee_grant_narrowing_guard"()`,
      `DROP TABLE IF EXISTS "memory"`,
      `DROP TABLE IF EXISTS "agent_thread"`,
      `DROP TABLE IF EXISTS "node"`,
      `DROP TABLE IF EXISTS "employee_grant"`,
    ].map((stmt) => downPart.indexOf(stmt));
    expect(order.every((idx) => idx >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // 每条 down 语句都幂等（IF EXISTS）。
    for (const index of [
      "uq_employee_grant_active",
      "idx_employee_grant_user",
      "idx_employee_grant_employee",
      "uq_node_fingerprint",
      "idx_node_owner",
      "idx_node_status",
      "idx_node_profile",
      "idx_thread_employee_user",
      "idx_thread_user",
      "idx_thread_status",
      "idx_memory_private_owner",
      "idx_memory_employee_scope",
      "idx_memory_thread",
    ]) {
      expect(downPart).toContain(`DROP INDEX IF EXISTS "${index}"`);
    }
  });

  it("ARCH-29：时间戳 1790000000211 已在迁移分配表登记", () => {
    const registry = fs.readFileSync(
      path.join(__dirname, "../../../../../docs/PLAN-CLAIMS.md"),
      "utf8",
    );
    expect(registry).toContain(
      "| 1790000000211 | AddDigitalEmployeePhase1Tables |",
    );
  });
});
