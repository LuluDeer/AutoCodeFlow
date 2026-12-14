/**
 * R282-A · 数字员工 Phase 1 表结构迁移 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 被测对象：`apps/admin-api/src/migrations/1790000000211-AddDigitalEmployeePhase1Tables.ts`
 * （ADR-047 §2.1–§2.4 四表 + D-42 收窄触发器）。
 *
 * ## 为什么必须真 PG
 *
 * 本切片交付的是**结构约束**：CHECK / 部分唯一索引 / 外键 ON DELETE / plpgsql 触发器。
 * 静态 SQL 文本断言（`__tests__/add-digital-employee-phase1-tables.migration.spec.ts`）
 * 只能证明「迁移写了这些语句」，证明不了 ① SQL 在 PG 16 上真的能执行（ADR 草案的
 * `CHECK (… (SELECT …))` 就是不可执行的）；② 触发器真的拒绝越岗行；③ CHECK 真的
 * 挡住无主 private 记忆；④ 部分唯一索引真的只约束 active 行。故本 spec 在**隔离
 * schema** 上真跑 `up()`/`down()`，并逐条断言**拒绝发生在数据库侧**（SQLSTATE +
 * 约束名/消息），而不是断言「代码看起来会拒绝」。
 *
 * ## 隔离手段
 *
 * `autoflow_test` 是全仓 40+ 个 e2e 共用的库。本 spec 先建独立 schema
 * `r282de_<runId>`，连接以 `search_path=<schema>` 打头，迁移 SQL 里的**不带 schema
 * 限定**的表名全部落在夹具 schema 里；跑完 `DROP SCHEMA … CASCADE`。前置表
 * （`users` / `executors` / `agent_sessions`）用**真实迁移的字段形状**的最小列集建在
 * 同一 schema（只作 FK 目标），`employee` / `employee_version` 直接跑**真实 Phase 0
 * 迁移 1790000000209**，保证被引用表形状与生产一致。
 *
 * ## 覆盖（对应任务书 ①–⑥）
 *
 * ① 越岗 capability 的 grant 行被触发器拒绝（含元素非字符串 / 非数组 / 员工无当前版本）。
 * ② 父 grant 子集放大被拒、合法收窄通过（含 scope_json 收窄、跨员工、父行非 active、父行不存在）。
 * ③ private memory 无 `owner_user_id` 被 CHECK 拒绝（D-41）。
 * ④ `(employee_id, user_id)` 只能有一条 active grant（部分唯一索引），revoked 行不参与竞争。
 * ⑤ 外键/级联：employee CASCADE、employee_version RESTRICT、node/session SET NULL、
 *    parent_grant RESTRICT、memory.thread_id CASCADE / source_thread_id / promoted_from SET NULL。
 * ⑥ `down()` 后四表 + 索引 + 触发器 + 函数全部消失，可重复 revert。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand digital-employee-phase1-real-pg
 *
 * 连接参数只取 4 个键（与既有真 PG 夹具同口径，不把整份 `.env` 灌进 process.env）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";

jest.setTimeout(180_000);

// ── 连接参数（同 batch-write-real-pg.helpers.ts 口径：只取 4 个键）──────────────
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r282de_${RUN}`;
const TABLES = ["employee_grant", "node", "agent_thread", "memory"] as const;
const INDEXES = [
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
] as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

/** 夹具 id（beforeAll 里 seed）。 */
const ids = {
  employee1: "",
  version1: "",
  employee2: "", // 无 current_version_id ⇒ 非空子集 fail-closed
  employee3: "",
  version3: "",
  employee4: "",
  version4: "",
  executor: "",
  session: "",
};
const USER = { u1: 1, u2: 2, u3: 3, u4: 4, u5: 5 } as const;

const migration = new AddDigitalEmployeePhase1Tables1790000000211();

async function exec(sqlText: string, params?: unknown[]): Promise<unknown> {
  return ds.query(sqlText, params);
}

/** 断言一条 SQL 被**数据库侧**拒绝：SQLSTATE + 消息/约束名片段。 */
async function expectRejected(
  promise: Promise<unknown>,
  code: string,
  contains: string,
): Promise<void> {
  let caught: (Error & { code?: string; constraint?: string }) | undefined;
  try {
    await promise;
  } catch (err) {
    caught = err as Error & { code?: string; constraint?: string };
  }
  expect(caught).toBeDefined();
  expect(caught?.code).toBe(code);
  const surface = `${caught?.message ?? ""} ${caught?.constraint ?? ""}`;
  expect(surface).toContain(contains);
}

async function insertGrant(input: {
  employeeId: string;
  userId: number;
  subset?: unknown[];
  scope?: Record<string, unknown>;
  deviceBinding?: unknown[];
  parentGrantId?: string | null;
  status?: "active" | "revoked";
  revokedAt?: Date | null;
}): Promise<string> {
  const rows = (await exec(
    `INSERT INTO employee_grant
       ("employee_id", "user_id", "capability_subset", "scope_json", "device_binding",
        "parent_grant_id", "status", "revoked_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING "id"`,
    [
      input.employeeId,
      input.userId,
      JSON.stringify(input.subset ?? []),
      JSON.stringify(input.scope ?? {}),
      JSON.stringify(input.deviceBinding ?? []),
      input.parentGrantId ?? null,
      input.status ?? "active",
      input.revokedAt ?? null,
    ],
  )) as { id: string }[];
  return rows[0].id;
}

async function countRows(
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  const rows = (await exec(
    `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`,
    params,
  )) as { n: number }[];
  return rows[0].n;
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema、造夹具并跑 DDL。`,
    );
  }
  admin = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  // 所有池连接都带 search_path=<schema>（迁移 SQL 不带 schema 限定）。
  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 2, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 前置表：users / executors / agent_sessions 取真实表的**主键形状**（只作 FK 目标）；
  // employee / employee_version 直接跑真实 Phase 0 迁移，避免夹具形状漂移。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);

  // ── seed ────────────────────────────────────────────────────────────────
  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES (1,'r282-u1'),(2,'r282-u2'),(3,'r282-u3'),(4,'r282-u4'),(5,'r282-u5')`,
  );
  const executors = (await qr.query(
    `INSERT INTO "executors" DEFAULT VALUES RETURNING "id"`,
  )) as { id: string }[];
  ids.executor = executors[0].id;
  const sessions = (await qr.query(
    `INSERT INTO "agent_sessions" DEFAULT VALUES RETURNING "id"`,
  )) as { id: string }[];
  ids.session = sessions[0].id;

  async function seedEmployee(
    name: string,
    capabilitySet: string[] | null,
  ): Promise<{ employeeId: string; versionId: string }> {
    const emp = (await qr.query(
      `INSERT INTO "employee" ("name", "status") VALUES ($1, 'published') RETURNING "id"`,
      [name],
    )) as { id: string }[];
    if (capabilitySet === null) {
      return { employeeId: emp[0].id, versionId: "" };
    }
    const ver = (await qr.query(
      `INSERT INTO "employee_version" ("employee_id", "version", "capability_set", "status")
       VALUES ($1, 1, $2, 'published') RETURNING "id"`,
      [emp[0].id, JSON.stringify(capabilitySet)],
    )) as { id: string }[];
    await qr.query(
      `UPDATE "employee" SET "current_version_id" = $1 WHERE "id" = $2`,
      [ver[0].id, emp[0].id],
    );
    return { employeeId: emp[0].id, versionId: ver[0].id };
  }

  const e1 = await seedEmployee("r282-emp-1", [
    "notify.send",
    "file.read",
    "crm.query",
  ]);
  ids.employee1 = e1.employeeId;
  ids.version1 = e1.versionId;
  ids.employee2 = (await seedEmployee("r282-emp-2", null)).employeeId;
  const e3 = await seedEmployee("r282-emp-3", ["notify.send", "file.read"]);
  ids.employee3 = e3.employeeId;
  ids.version3 = e3.versionId;
  const e4 = await seedEmployee("r282-emp-4", ["notify.send", "file.read"]);
  ids.employee4 = e4.employeeId;
  ids.version4 = e4.versionId;

  // ── 真跑本迁移（并证明 up 可重放）────────────────────────────────────────
  await migration.up(qr);
  await migration.up(qr);
});

afterAll(async () => {
  try {
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R282-A 数字员工 Phase 1 表结构（真实 PG · 独立 schema）", () => {
  it("前置：up 真实执行且可重放；四表/13 索引/触发器就位；memory 无 embedding 列", async () => {
    const schemaRows = (await exec(`SELECT current_schema() AS s`)) as {
      s: string;
    }[];
    expect(schemaRows[0].s).toBe(SCHEMA);

    const tables = (await exec(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = $1::text AND table_name::text = ANY($2::text[]) ORDER BY table_name`,
      [SCHEMA, TABLES as unknown as string[]],
    )) as { table_name: string }[];
    expect(tables.map((t) => t.table_name)).toEqual([...TABLES].sort());

    const indexes = (await exec(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1::text AND indexname::text = ANY($2::text[]) ORDER BY indexname`,
      [SCHEMA, INDEXES as unknown as string[]],
    )) as { indexname: string }[];
    expect(indexes.map((i) => i.indexname)).toEqual([...INDEXES].sort());

    const triggers = (await exec(
      `SELECT t.tgname, t.tgenabled FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal AND t.tgname = 'trg_employee_grant_narrowing'`,
      [SCHEMA],
    )) as { tgname: string; tgenabled: string }[];
    expect(triggers).toHaveLength(1);
    expect(triggers[0].tgenabled).toBe("O"); // 触发器启用

    const fn = (await exec(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = 'employee_grant_narrowing_guard'`,
      [SCHEMA],
    )) as { n: number }[];
    expect(fn[0].n).toBe(1);

    // pgvector 前置不满足 ⇒ 本轮不落 embedding（ADR §2.4 授权推迟 Phase 2）。
    const memoryColumns = (await exec(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = $1::text AND table_name = 'memory' ORDER BY column_name`,
      [SCHEMA],
    )) as { column_name: string }[];
    const columnNames = memoryColumns.map((c) => c.column_name);
    expect(columnNames).not.toContain("embedding");
    expect(columnNames).toEqual(
      expect.arrayContaining([
        "employee_id",
        "scope",
        "owner_user_id",
        "team_id",
        "thread_id",
        "content",
        "sensitivity",
        "source_thread_id",
        "promoted_from",
        "ttl_at",
        "created_at",
      ]),
    );
  });

  it("① 越岗 capability 的 grant 行被触发器拒绝（D-42 第一道闸）", async () => {
    // 岗位能力 = notify.send / file.read / crm.query；admin.delete 越岗。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u1,
        subset: ["notify.send", "admin.delete"],
      }),
      "ACF42",
      "outside employee current published capability set",
    );
    expect(
      await countRows("employee_grant", `"employee_id" = $1`, [ids.employee1]),
    ).toBe(0);

    // 元素必须为字符串（ADR 草案 CHECK 里的 bool_and 判据，本轮落在触发器）。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u1,
        subset: ["notify.send", 42],
      }),
      "ACF42",
      "must be arrays of strings",
    );
    // 非数组由 CHECK 拒绝（结构判据留在 CHECK，元素类型在触发器）。
    await expectRejected(
      exec(
        `INSERT INTO "employee_grant" ("employee_id", "user_id", "capability_subset")
         VALUES ($1, $2, '{"a":1}'::jsonb)`,
        [ids.employee1, USER.u1],
      ),
      "23514",
      "chk_employee_grant_subset_array",
    );

    // 员工无当前发布版本 ⇒ 非空子集 fail-closed；空数组仍允许（= 不额外收窄）。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee2,
        userId: USER.u1,
        subset: ["notify.send"],
      }),
      "ACF42",
      "has no current published version",
    );
    const noVersionGrant = await insertGrant({
      employeeId: ids.employee2,
      userId: USER.u1,
      subset: [],
    });
    expect(noVersionGrant).toBeTruthy();

    // 合法：子集 ⊆ E。
    const legal = await insertGrant({
      employeeId: ids.employee1,
      userId: USER.u1,
      subset: ["notify.send", "file.read"],
      scope: { projects: ["42"] },
    });
    expect(legal).toBeTruthy();
  });

  it("② 父 grant 子集放大被拒、合法收窄通过（含 scope_json / 跨员工 / 父行状态）", async () => {
    // ⚠️ 收窄链**跨 (employee_id, user_id)**：部分唯一索引 `uq_employee_grant_active`
    // 只允许同一员工 × 同一使用者一条 active 行，所以子行必须落在另一个使用者上
    // （父行 active + 子行同 user ⇒ 23505，见 ④）。这是 ADR §2.1 两条约束的直接后果。
    // 父行：员工 e1 × 使用者 u2，子集 [notify.send, file.read]，scope projects=["42"]。
    const parent = await insertGrant({
      employeeId: ids.employee1,
      userId: USER.u2,
      subset: ["notify.send", "file.read"],
      scope: { projects: ["42"] },
    });

    // 子集放大（crm.query 不在父行）⇒ 拒绝。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u3,
        subset: ["notify.send", "crm.query"],
        scope: { projects: ["42"] },
        parentGrantId: parent,
      }),
      "ACF42",
      "outside parent grant subset",
    );
    // 合法收窄 ⇒ 通过（并落库可读回）。
    const narrowed = await insertGrant({
      employeeId: ids.employee1,
      userId: USER.u3,
      subset: ["notify.send"],
      scope: { projects: ["42"] },
      parentGrantId: parent,
    });
    const narrowedRows = (await exec(
      `SELECT "capability_subset", "parent_grant_id" FROM "employee_grant" WHERE "id" = $1`,
      [narrowed],
    )) as { capability_subset: string[]; parent_grant_id: string }[];
    expect(narrowedRows[0].capability_subset).toEqual(["notify.send"]);
    expect(narrowedRows[0].parent_grant_id).toBe(parent);

    // scope 放大 ⇒ 拒绝（parent.scope_json @> NEW.scope_json 不成立）。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u4,
        subset: ["notify.send"],
        scope: { projects: ["42", "43"] },
        parentGrantId: parent,
      }),
      "ACF42",
      "scope_json is not contained by parent grant scope_json",
    );
    // 空数组在非空父行下 = 放大回 E ⇒ 拒绝（ADR「空数组=不额外收窄」不是「放大」）。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u4,
        subset: [],
        scope: { projects: ["42"] },
        parentGrantId: parent,
      }),
      "ACF42",
      "must be non-empty and narrower",
    );
    // 父行跨员工 ⇒ 拒绝。
    const foreignParent = await insertGrant({
      employeeId: ids.employee3,
      userId: USER.u2,
      subset: ["notify.send"],
    });
    await expectRejected(
      insertGrant({
        employeeId: ids.employee1,
        userId: USER.u4,
        subset: ["notify.send"],
        parentGrantId: foreignParent,
      }),
      "ACF42",
      "belongs to another employee",
    );
    // 父行非 active ⇒ 拒绝。
    const revokedParent = await insertGrant({
      employeeId: ids.employee3,
      userId: USER.u3,
      subset: ["notify.send"],
    });
    await exec(
      `UPDATE "employee_grant" SET "status" = 'revoked', "revoked_at" = now() WHERE "id" = $1`,
      [revokedParent],
    );
    await expectRejected(
      insertGrant({
        employeeId: ids.employee3,
        userId: USER.u4,
        subset: ["notify.send"],
        parentGrantId: revokedParent,
      }),
      "ACF42",
      "is not active",
    );
    // 父行不存在 ⇒ 拒绝（而不是落到 FK 的 23503）。
    await expectRejected(
      insertGrant({
        employeeId: ids.employee3,
        userId: USER.u4,
        subset: ["notify.send"],
        parentGrantId: randomUUID(),
      }),
      "ACF42",
      "not found",
    );
    // 父行 ON DELETE RESTRICT：子行仍在时删父行 ⇒ 23503。
    await expectRejected(
      exec(`DELETE FROM "employee_grant" WHERE "id" = $1`, [parent]),
      "23503",
      "employee_grant_parent_grant_id_fkey",
    );
  });

  it("③ private memory 无 owner_user_id 被 CHECK 拒绝（D-41 隔离落库）", async () => {
    await expectRejected(
      exec(
        `INSERT INTO "memory" ("employee_id", "scope", "content") VALUES ($1, 'private', 'x')`,
        [ids.employee1],
      ),
      "23514",
      "chk_memory_owner_by_scope",
    );
    // private 不能挂 thread_id（否则出现共享路径）。
    const thread = await insertThread(ids.employee1, USER.u1, ids.version1);
    await expectRejected(
      exec(
        `INSERT INTO "memory" ("employee_id", "scope", "owner_user_id", "thread_id", "content")
         VALUES ($1, 'private', $2, $3, 'x')`,
        [ids.employee1, USER.u1, thread],
      ),
      "23514",
      "chk_memory_owner_by_scope",
    );
    // sensitive 永远不能进 team 域（D-18）。
    await expectRejected(
      exec(
        `INSERT INTO "memory" ("employee_id", "scope", "team_id", "content", "sensitivity")
         VALUES ($1, 'team', gen_random_uuid(), 'x', 'sensitive')`,
        [ids.employee1],
      ),
      "23514",
      "chk_memory_sensitive_not_team",
    );
    // 合法 private 行落库可读回（隔离键完整）。
    const ok = (await exec(
      `INSERT INTO "memory" ("employee_id", "scope", "owner_user_id", "content")
       VALUES ($1, 'private', $2, 'r282-private') RETURNING "id"`,
      [ids.employee1, USER.u1],
    )) as { id: string }[];
    expect(ok[0].id).toBeTruthy();
    expect(
      await countRows(
        "memory",
        `"employee_id" = $1 AND "owner_user_id" = $2 AND "scope" = 'private'`,
        [ids.employee1, USER.u1],
      ),
    ).toBe(1);
  });

  it("④ (employee_id, user_id) 只能一条 active grant；revoked 行不参与唯一竞争", async () => {
    const first = await insertGrant({
      employeeId: ids.employee4,
      userId: USER.u5,
      subset: ["notify.send"],
    });
    await expectRejected(
      insertGrant({
        employeeId: ids.employee4,
        userId: USER.u5,
        subset: ["file.read"],
      }),
      "23505",
      "uq_employee_grant_active",
    );
    // 撤销后可以再发一条 active；revoked 行保留审计痕迹。
    await exec(
      `UPDATE "employee_grant" SET "status" = 'revoked', "revoked_at" = now() WHERE "id" = $1`,
      [first],
    );
    const second = await insertGrant({
      employeeId: ids.employee4,
      userId: USER.u5,
      subset: ["file.read"],
    });
    expect(second).not.toBe(first);
    expect(
      await countRows(
        "employee_grant",
        `"employee_id" = $1 AND "user_id" = $2 AND "status" = 'active'`,
        [ids.employee4, USER.u5],
      ),
    ).toBe(1);
    expect(
      await countRows(
        "employee_grant",
        `"employee_id" = $1 AND "user_id" = $2 AND "status" = 'revoked'`,
        [ids.employee4, USER.u5],
      ),
    ).toBe(1);
    // revoked 行必须带 revoked_at（chk_employee_grant_revoked_ts）。
    await expectRejected(
      exec(`UPDATE "employee_grant" SET "status" = 'revoked' WHERE "id" = $1`, [
        second,
      ]),
      "23514",
      "chk_employee_grant_revoked_ts",
    );
  });

  it("⑤ 外键与 ON DELETE 语义（CASCADE / RESTRICT / SET NULL）", async () => {
    // ── 准备：员工 e4 的授权 / thread / 私人记忆 / personal 节点 ────────────
    const grant = await insertGrant({
      employeeId: ids.employee4,
      userId: USER.u3,
      subset: ["notify.send"],
    });
    const thread = await insertThread(ids.employee4, USER.u3, ids.version4);
    const privateMemory = (await exec(
      `INSERT INTO "memory" ("employee_id", "scope", "owner_user_id", "content")
       VALUES ($1, 'private', $2, 'r282-cascade') RETURNING "id"`,
      [ids.employee4, USER.u3],
    )) as { id: string }[];
    const taskMemory = (await exec(
      `INSERT INTO "memory" ("employee_id", "scope", "thread_id", "content")
       VALUES ($1, 'task', $2, 'r282-task') RETURNING "id"`,
      [ids.employee4, thread],
    )) as { id: string }[];
    // source_thread_id / promoted_from 的 SET NULL 语义。
    const sourced = (await exec(
      `INSERT INTO "memory" ("employee_id", "scope", "owner_user_id", "content", "source_thread_id")
       VALUES ($1, 'private', $2, 'r282-sourced', $3) RETURNING "id"`,
      [ids.employee4, USER.u3, thread],
    )) as { id: string }[];
    const promoted = (await exec(
      `INSERT INTO "memory" ("employee_id", "scope", "owner_user_id", "content", "promoted_from")
       VALUES ($1, 'private', $2, 'r282-promoted', $3) RETURNING "id"`,
      [ids.employee4, USER.u3, privateMemory[0].id],
    )) as { id: string }[];
    const node = (await exec(
      `INSERT INTO "node" ("device_fingerprint", "machine_token_hash", "owner_user_id", "executor_id", "capability_profile")
       VALUES ($1, 'hash', $2, $3, 'personal') RETURNING "id"`,
      [`r282-fp-${RUN}`, USER.u3, ids.executor],
    )) as { id: string }[];

    // agent_thread.session_id → agent_sessions ON DELETE SET NULL
    await exec(`UPDATE "agent_thread" SET "session_id" = $1 WHERE "id" = $2`, [
      ids.session,
      thread,
    ]);
    await exec(`DELETE FROM "agent_sessions" WHERE "id" = $1`, [ids.session]);
    expect(
      await countRows("agent_thread", `"id" = $1 AND "session_id" IS NULL`, [
        thread,
      ]),
    ).toBe(1);
    // 重新造一个 session 供后续 down 前的清理（不必须，仅为语义完整）。
    ids.session = (
      (await exec(
        `INSERT INTO "agent_sessions" DEFAULT VALUES RETURNING "id"`,
      )) as { id: string }[]
    )[0].id;

    // node.executor_id → executors ON DELETE SET NULL
    await exec(`DELETE FROM "executors" WHERE "id" = $1`, [ids.executor]);
    expect(
      await countRows("node", `"id" = $1 AND "executor_id" IS NULL`, [
        node[0].id,
      ]),
    ).toBe(1);

    // employee_version ON DELETE RESTRICT：thread 还引用版本时删版本 ⇒ 23503。
    await expectRejected(
      exec(`DELETE FROM "employee_version" WHERE "id" = $1`, [ids.version4]),
      "23503",
      "agent_thread_employee_version_id_fkey",
    );

    // memory.thread_id ON DELETE CASCADE：删 thread ⇒ task 记忆随之删除；
    // source_thread_id ON DELETE SET NULL：来源列置空但行保留。
    await exec(`DELETE FROM "agent_thread" WHERE "id" = $1`, [thread]);
    expect(await countRows("memory", `"id" = $1`, [taskMemory[0].id])).toBe(0);
    expect(
      await countRows("memory", `"id" = $1 AND "source_thread_id" IS NULL`, [
        sourced[0].id,
      ]),
    ).toBe(1);
    // memory.promoted_from ON DELETE SET NULL：删被升格来源行 ⇒ 引用列置空。
    await exec(`DELETE FROM "memory" WHERE "id" = $1`, [privateMemory[0].id]);
    expect(
      await countRows("memory", `"id" = $1 AND "promoted_from" IS NULL`, [
        promoted[0].id,
      ]),
    ).toBe(1);

    // 员工删除 CASCADE：授权 / 私人记忆随员工消失（thread 已删，避开
    // employee_version CASCADE 与 agent_thread.employee_version_id RESTRICT 的
    // 同语句触发顺序问题——该组合在 PG 内部顺序不确定，本轮不作断言）。
    await exec(`DELETE FROM "employee" WHERE "id" = $1`, [ids.employee4]);
    expect(await countRows("employee_grant", `"id" = $1`, [grant])).toBe(0);
    expect(
      await countRows("memory", `"employee_id" = $1`, [ids.employee4]),
    ).toBe(0);
    expect(
      await countRows("employee_version", `"employee_id" = $1`, [
        ids.employee4,
      ]),
    ).toBe(0);

    // ── users：shared 节点 SET NULL 生效；personal 节点会挡住用户删除（fail-closed）
    const sharedNode = (await exec(
      `INSERT INTO "node" ("device_fingerprint", "machine_token_hash", "owner_user_id", "capability_profile")
       VALUES ($1, 'hash', $2, 'shared') RETURNING "id"`,
      [`r282-fp-shared-${RUN}`, USER.u4],
    )) as { id: string }[];
    await exec(`DELETE FROM "users" WHERE "id" = $1`, [USER.u4]);
    expect(
      await countRows("node", `"id" = $1 AND "owner_user_id" IS NULL`, [
        sharedNode[0].id,
      ]),
    ).toBe(1);

    // personal 节点（owner NOT NULL 由 chk_node_owner_profile 强制）与
    // ON DELETE SET NULL 存在张力：删用户时 SET NULL 会违反 CHECK ⇒ 删除被拒。
    // 这是 ADR-047 §2.2 两条规则的直接后果，行为是 fail-closed（不会产生无主
    // personal 节点）；用户注销需要状态机先把节点转 orphaned/删除，Phase 1 未接线。
    await expectRejected(
      exec(`DELETE FROM "users" WHERE "id" = $1`, [USER.u3]),
      "23514",
      "chk_node_owner_profile",
    );
    // 用户删除 CASCADE（无 personal 节点时）：授权 / thread / 私人记忆随用户消失。
    const u5Grant = await insertGrant({
      employeeId: ids.employee1,
      userId: USER.u5,
      subset: ["notify.send"],
    });
    await exec(`DELETE FROM "users" WHERE "id" = $1`, [USER.u5]);
    expect(await countRows("employee_grant", `"id" = $1`, [u5Grant])).toBe(0);
  });

  it("⑥ down 后四表/索引/触发器/函数消失，可重复 revert", async () => {
    await migration.down(qr);

    const tables = (await exec(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = $1::text AND table_name::text = ANY($2::text[])`,
      [SCHEMA, TABLES as unknown as string[]],
    )) as { table_name: string }[];
    expect(tables).toHaveLength(0);
    const indexes = (await exec(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1::text AND indexname::text = ANY($2::text[])`,
      [SCHEMA, INDEXES as unknown as string[]],
    )) as { indexname: string }[];
    expect(indexes).toHaveLength(0);
    const triggers = (await exec(
      `SELECT count(*)::int AS n FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND NOT t.tgisinternal`,
      [SCHEMA],
    )) as { n: number }[];
    expect(triggers[0].n).toBe(0);
    const fn = (await exec(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = 'employee_grant_narrowing_guard'`,
      [SCHEMA],
    )) as { n: number }[];
    expect(fn[0].n).toBe(0);

    // 可重复 revert：第二次 down 不抛错（全部 IF EXISTS）。
    await expect(migration.down(qr)).resolves.toBeUndefined();
    // up 可再次重放（回滚后重跑收敛到同一终态）。
    await migration.up(qr);
    const tablesAgain = (await exec(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema = $1::text AND table_name::text = ANY($2::text[])`,
      [SCHEMA, TABLES as unknown as string[]],
    )) as { n: number }[];
    expect(tablesAgain[0].n).toBe(TABLES.length);
    await migration.down(qr);
  });
});

/** 造一条 agent_thread（员工 × 用户 × 锁定版本）。 */
async function insertThread(
  employeeId: string,
  userId: number,
  versionId: string,
): Promise<string> {
  const rows = (await exec(
    `INSERT INTO "agent_thread" ("employee_id", "user_id", "employee_version_id")
     VALUES ($1, $2, $3) RETURNING "id"`,
    [employeeId, userId, versionId],
  )) as { id: string }[];
  return rows[0].id;
}
