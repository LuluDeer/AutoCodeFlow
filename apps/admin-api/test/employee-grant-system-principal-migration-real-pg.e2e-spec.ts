/**
 * R287-B · 迁移 `1790000000215-AddEmployeeGrantSystemPrincipal` 与
 * `1790000000216-CreateSystemEmployeeGrants` 的**真实 PG up/down 幂等性**验收
 * （AGENTS §4.4 第 3 级：真 PG + 真迁移，非 mock）。
 *
 * 覆盖：
 * ① 215 up×2：列/类型/可空性、两个 CHECK、重建后的部分唯一索引表达式；存量 user 行零回填；
 * ② 主体一致性 CHECK：user 行带 principal_ref / system 行带 user_id 均被 23514 拒绝；
 * ③ 部分唯一索引：同一 (employee, principal) 一条 active；user 与 system 主体可共存；
 * ④ D-42 触发器对 system 行仍生效（越岗 capability → ACF42），空子集放行；
 * ⑤ 216 up×2：仅 published 且有 current_version_id 的员工回填一条 system:schedule grant，
 *    空子集/scope 空；重复 up 不新增、不覆盖管理员的收窄；down×2 只删 system:schedule 行；
 * ⑥ 215 down×2：system 行清理、user_id 恢复 NOT NULL、旧唯一索引定义复原；再 up×2。
 *
 * 隔离：独立 schema `r287mig_<runId>`，结束 DROP SCHEMA CASCADE。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../src/migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { CreateSystemEmployeeGrants1790000000216 } from "../src/migrations/1790000000216-CreateSystemEmployeeGrants";

jest.setTimeout(180_000);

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
const SCHEMA = `r287mig_${RUN}`;
const migration215 = new AddEmployeeGrantSystemPrincipal1790000000215();
const migration216 = new CreateSystemEmployeeGrants1790000000216();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

const USER1 = 71;
const USER2 = 72;

let beforeColumns: string[] = [];

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function insertEmployee(opts: {
  status: "draft" | "published" | "archived";
  withVersion: boolean;
  capabilities?: string[];
}): Promise<{ employeeId: string; versionId: string | null }> {
  const employeeId = randomUUID();
  const versionId = opts.withVersion ? randomUUID() : null;
  await exec(
    `INSERT INTO "employee" ("id", "name", "status", "current_version_id")
     VALUES ($1, $2, $3, $4)`,
    [
      employeeId,
      `r287-${RUN}-${employeeId.slice(0, 6)}`,
      opts.status,
      versionId,
    ],
  );
  if (versionId) {
    await exec(
      `INSERT INTO "employee_version"
         ("id", "employee_id", "version", "capability_set", "status")
       VALUES ($1, $2, 1, $3::jsonb, 'published')`,
      [
        versionId,
        employeeId,
        JSON.stringify(opts.capabilities ?? ["notify.send", "file.read"]),
      ],
    );
  }
  return { employeeId, versionId };
}

async function insertGrant(input: {
  employeeId: string;
  principalKind?: "user" | "system";
  principalRef?: string | null;
  userId?: number | null;
  capabilitySubset?: unknown[];
  status?: "active" | "revoked";
}): Promise<string> {
  // 不传 principalKind 时走 211 原 SQL（验证存量 user 行零回填）；传了则写新列。
  const withPrincipal = input.principalKind !== undefined;
  const subset = JSON.stringify(input.capabilitySubset ?? []);
  const status = input.status ?? "active";
  const revokedAt = status === "revoked" ? new Date() : null;
  const rows = withPrincipal
    ? ((await exec(
        `INSERT INTO "employee_grant"
           ("employee_id", "principal_kind", "principal_ref", "user_id",
            "capability_subset", "scope_json", "quota", "device_binding",
            "status", "revoked_at")
         VALUES ($1, $2, $3, $4, $5::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, $6, $7)
         RETURNING "id"`,
        [
          input.employeeId,
          input.principalKind,
          input.principalRef ?? null,
          input.userId ?? null,
          subset,
          status,
          revokedAt,
        ],
      )) as { id: string }[])
    : ((await exec(
        `INSERT INTO "employee_grant"
           ("employee_id", "user_id", "capability_subset", "scope_json",
            "quota", "device_binding", "status", "revoked_at")
         VALUES ($1, $2, $3::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, $4, $5)
         RETURNING "id"`,
        [input.employeeId, input.userId ?? null, subset, status, revokedAt],
      )) as { id: string }[]);
  return rows[0].id;
}

async function expectRejected(
  action: Promise<unknown>,
  code: string,
  constraint?: string,
): Promise<string> {
  try {
    await action;
  } catch (err: unknown) {
    const driver =
      (err as { driverError?: { code?: string; message?: string } })
        .driverError ?? (err as { code?: string; message?: string });
    expect(driver.code).toBe(code);
    if (constraint) expect(driver.message).toContain(constraint);
    return driver.message ?? "";
  }
  throw new Error(`期望 ${code} 拒绝，实际成功`);
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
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
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES ($1, 'r287-u1'), ($2, 'r287-u2')`,
    [USER1, USER2],
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);

  beforeColumns = (
    (await exec(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'employee_grant'`,
      [SCHEMA],
    )) as { column_name: string }[]
  ).map((row) => row.column_name);

  // 后续用例都以「已应用 215」的 schema 为起点；up 幂等性在用例 ①/⑥ 内再次验证。
  await migration215.up(qr);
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

describe("R287-B 迁移 215/215 真 PG 结构与约束", () => {
  it("① up×2：列/CHECK/唯一索引定义正确，存量 user 行零回填", async () => {
    expect(beforeColumns).not.toContain("principal_kind");

    const seeded = await insertEmployee({
      status: "published",
      withVersion: true,
    });
    const legacyGrant = await insertGrant({
      employeeId: seeded.employeeId,
      userId: USER1,
    });

    await migration215.up(qr);
    await migration215.up(qr);

    const cols = (await exec(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'employee_grant'
          AND column_name IN ('user_id','principal_kind','principal_ref')
        ORDER BY column_name`,
      [SCHEMA],
    )) as any[];
    expect(cols).toHaveLength(3);
    expect(cols.find((c) => c.column_name === "user_id")).toMatchObject({
      data_type: "integer",
      is_nullable: "YES",
    });
    expect(cols.find((c) => c.column_name === "principal_kind")).toMatchObject({
      data_type: "character varying",
      is_nullable: "NO",
    });
    expect(cols.find((c) => c.column_name === "principal_ref")).toMatchObject({
      data_type: "character varying",
      is_nullable: "YES",
    });

    const checks = (await exec(
      `SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'employee_grant'::regclass
          AND conname IN ('chk_employee_grant_principal_kind','chk_employee_grant_principal')
        ORDER BY conname`,
    )) as { conname: string; def: string }[];
    expect(checks.map((c) => c.conname)).toEqual([
      "chk_employee_grant_principal",
      "chk_employee_grant_principal_kind",
    ]);
    expect(
      checks.find((c) => c.conname === "chk_employee_grant_principal_kind")!
        .def,
    ).toContain("'user'::character varying");

    const indexDef = (
      (await exec(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = $1 AND tablename = 'employee_grant'
            AND indexname = 'uq_employee_grant_active'`,
        [SCHEMA],
      )) as { indexdef: string }[]
    )[0].indexdef;
    expect(indexDef).toContain("principal_kind");
    expect(indexDef).toContain("COALESCE(principal_ref");
    expect(indexDef).toContain("user_id)::text");
    expect(indexDef).toContain("WHERE ((status)::text = 'active'::text)");

    const legacy = (
      (await exec(
        `SELECT "principal_kind", "principal_ref", "user_id" FROM "employee_grant" WHERE "id" = $1`,
        [legacyGrant],
      )) as any[]
    )[0];
    expect(legacy).toMatchObject({
      principal_kind: "user",
      principal_ref: null,
      user_id: USER1,
    });
  });

  it("② 主体一致性 CHECK：错配组合被 23514 拒绝", async () => {
    const seeded = await insertEmployee({
      status: "published",
      withVersion: true,
    });
    await expectRejected(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "user",
        userId: USER1,
        principalRef: "system:schedule",
      }),
      "23514",
      "chk_employee_grant_principal",
    );
    await expectRejected(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        principalRef: "system:schedule",
        userId: USER2,
      }),
      "23514",
      "chk_employee_grant_principal",
    );
    await expectRejected(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        userId: null,
      }),
      "23514",
      "chk_employee_grant_principal",
    );
  });

  it("③ 部分唯一索引：同主体 active 互斥，user/system 可共存", async () => {
    const seeded = await insertEmployee({
      status: "published",
      withVersion: true,
    });
    await insertGrant({
      employeeId: seeded.employeeId,
      principalKind: "system",
      principalRef: "system:schedule",
    });
    await expectRejected(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        principalRef: "system:schedule",
      }),
      "23505",
      "uq_employee_grant_active",
    );
    // 同员工另加一条 user 授权不应冲突。
    const userGrant = await insertGrant({
      employeeId: seeded.employeeId,
      principalKind: "user",
      userId: USER1,
    });
    expect(userGrant).toBeTruthy();
    // 撤销后可再建一条 active（revoked 不参与唯一竞争）。
    const firstSystem = (
      (await exec(
        `SELECT "id" FROM "employee_grant"
          WHERE "employee_id" = $1 AND "principal_kind" = 'system'`,
        [seeded.employeeId],
      )) as { id: string }[]
    )[0].id;
    await exec(
      `UPDATE "employee_grant" SET "status" = 'revoked', "revoked_at" = now() WHERE "id" = $1`,
      [firstSystem],
    );
    await expect(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        principalRef: "system:schedule",
      }),
    ).resolves.toBeTruthy();
  });

  it("④ D-42 触发器对 system 行同样生效：越岗 capability → ACF42，空集放行", async () => {
    const seeded = await insertEmployee({
      status: "published",
      withVersion: true,
      capabilities: ["notify.send"],
    });
    await expectRejected(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        principalRef: "system:schedule",
        capabilitySubset: ["file.read"],
      }),
      "ACF42",
      "outside employee current published capability set",
    );
    await expect(
      insertGrant({
        employeeId: seeded.employeeId,
        principalKind: "system",
        principalRef: "system:schedule",
        capabilitySubset: [],
      }),
    ).resolves.toBeTruthy();
  });

  it("⑤ 216 up×2 / down×2：只回填 published + current_version，幂等且可回滚", async () => {
    const published = await insertEmployee({
      status: "published",
      withVersion: true,
    });
    const draft = await insertEmployee({ status: "draft", withVersion: true });
    const noVersion = await insertEmployee({
      status: "published",
      withVersion: false,
    });
    const userGrant = await insertGrant({
      employeeId: published.employeeId,
      principalKind: "user",
      userId: USER1,
      capabilitySubset: ["notify.send"],
    });

    await migration216.up(qr);
    await migration216.up(qr);

    const systemRows = (await exec(
      `SELECT "id", "employee_id", "principal_kind", "principal_ref", "user_id",
              "capability_subset", "scope_json", "status"
         FROM "employee_grant"
        WHERE "principal_kind" = 'system' AND "employee_id" = ANY($1::uuid[])`,
      [[published.employeeId, draft.employeeId, noVersion.employeeId]],
    )) as any[];
    expect(systemRows).toHaveLength(1);
    expect(systemRows[0]).toMatchObject({
      employee_id: published.employeeId,
      principal_kind: "system",
      principal_ref: "system:schedule",
      user_id: null,
      capability_subset: [],
      scope_json: {},
      status: "active",
    });

    // 管理员手动收窄后重复 up 不覆盖。
    await exec(
      `UPDATE "employee_grant" SET "capability_subset" = '["notify.send"]'::jsonb
        WHERE "id" = $1`,
      [systemRows[0].id],
    );
    await migration216.up(qr);
    const narrowed = (
      (await exec(
        `SELECT "capability_subset" FROM "employee_grant" WHERE "id" = $1`,
        [systemRows[0].id],
      )) as any[]
    )[0].capability_subset;
    expect(narrowed).toEqual(["notify.send"]);

    await migration216.down(qr);
    await migration216.down(qr);
    const afterDown = (await exec(
      `SELECT count(*)::int AS n FROM "employee_grant" WHERE "principal_kind" = 'system'`,
    )) as { n: number }[];
    expect(afterDown[0].n).toBe(0);
    const userSurvived = (
      (await exec(`SELECT "id" FROM "employee_grant" WHERE "id" = $1`, [
        userGrant,
      ])) as any[]
    )[0];
    expect(userSurvived.id).toBe(userGrant);
  });

  it("⑥ 215 down×2 → up×2：旧列/索引/NOT NULL 复原，再 up 幂等", async () => {
    await migration215.down(qr);
    await migration215.down(qr);

    const cols = (await exec(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'employee_grant'
          AND column_name IN ('user_id','principal_kind','principal_ref')
        ORDER BY column_name`,
      [SCHEMA],
    )) as any[];
    expect(cols.map((c) => c.column_name)).toEqual(["user_id"]);
    expect(cols[0].is_nullable).toBe("NO");

    const indexDef = (
      (await exec(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = $1 AND tablename = 'employee_grant'
            AND indexname = 'uq_employee_grant_active'`,
        [SCHEMA],
      )) as { indexdef: string }[]
    )[0].indexdef;
    expect(indexDef).toContain("btree (employee_id, user_id)");
    expect(indexDef).not.toContain("principal_kind");

    await migration215.up(qr);
    await migration215.up(qr);
    const restored = (await exec(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'employee_grant'
          AND column_name IN ('principal_kind','principal_ref')`,
      [SCHEMA],
    )) as any[];
    expect(restored).toHaveLength(2);
  });
});
