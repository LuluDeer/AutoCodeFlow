/**
 * P3-A · 级别与组织基础 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 `EmployeeService`；审计缺席按 @Optional 降级）。
 *
 * 验收任务书 §5：
 *  - 创建 L1 员工并指定 L2 主管 → 落库 manager_id / grade；
 *  - 自环 → 409 EMPLOYEE_MANAGER_SELF，零写入；
 *  - A→B→A 环 → 409 EMPLOYEE_MANAGER_CYCLE，两行均未变；
 *  - 四级链（A→B→C→D）→ 409 EMPLOYEE_ORG_DEPTH_EXCEEDED；
 *  - L1 当主管 → 409 EMPLOYEE_MANAGER_NOT_SUPERVISOR；
 *  - L2 有下级改 L1 → 409 EMPLOYEE_GRADE_HAS_REPORTS；
 *  - org-tree → roots / directReportCount / 排序正确，无环；
 *  - 并发双改主管 → 两请求串行，最终无环、深度合法；
 *  - 迁移 235 up/down 可重复执行。
 *
 * 隔离：独立 schema `orgtree_<runId>`，所有连接 `search_path=<schema>,public`；
 * 结束 `DROP SCHEMA … CASCADE`。无 DB_HOST 时整组 skip（普通 npm test 不连库）。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --runInBand employee-org-tree
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DataSource, QueryRunner } from "typeorm";
import request from "supertest";

import { AddEmployeeTables1790000000209 } from "../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";

import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { EmployeeController } from "../employee.controller";
import { EmployeeService } from "../employee.service";
import { EmployeeVersionService } from "../employee-version.service";
import { EmployeeUsageService } from "../employee-usage.service";
import { EmployeeTriggerVisibilityService } from "../employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "../employee-trigger-control.service";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  // __tests__ → employee → modules → src → admin-api → apps → 仓库根。
  const file = path.resolve(__dirname, "../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `orgtree_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let service: EmployeeService;
let app: INestApplication;

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
): Promise<any> {
  try {
    await promise;
    throw new Error(`expected ${code}, but promise resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
    return err;
  }
}

async function createEmployee(
  name: string,
  grade: "L1" | "L2",
  managerId: string | null = null,
): Promise<Employee> {
  return service.create({ name, grade, managerId });
}

async function rawEmployee(id: string): Promise<any> {
  const rows = await exec(
    `SELECT "manager_id", "grade", "status" FROM "employee" WHERE "id" = $1`,
    [id],
  );
  return rows[0];
}

beforeAll(async () => {
  if (!HAS_DB) return;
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
    entities: [Employee, EmployeeVersion, EmployeeTrigger],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await new AddEmployeeTables1790000000209().up(qr);
  await new AddEmployeeManagerGrade1790000000235().up(qr);
  // 382：Employee 实体已带 hired_at / regularized_at（与全量迁移后列齐平）。
  await new AddEmployeeAppointmentsAndLifecycle1790000000382().up(qr);
  // 幂等复跑：up 可重复执行。
  await new AddEmployeeManagerGrade1790000000235().up(qr);

  service = new EmployeeService(
    ds.getRepository(Employee),
    ds.getRepository(EmployeeVersion),
    ds.getRepository(EmployeeTrigger),
    ds,
    null,
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [EmployeeController],
    providers: [
      { provide: EmployeeService, useValue: service },
      { provide: EmployeeVersionService, useValue: {} },
      { provide: EmployeeUsageService, useValue: {} },
      { provide: EmployeeTriggerVisibilityService, useValue: {} },
      { provide: EmployeeTriggerControlService, useValue: {} },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({ canActivate: () => true })
    .compile();
  app = moduleRef.createNestApplication();
  await app.init();
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (app) await app.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P3-A 组织基础（真实 PG）", () => {
  it("org-tree：roots / 节点 / directReportCount / 排序稳定且无环", async () => {
    const boss = await createEmployee("TreeBoss", "L2");
    const lead = await createEmployee("TreeLead", "L2", boss.id);
    const alice = await createEmployee("TreeAlice", "L1", lead.id);
    const zed = await createEmployee("TreeZed", "L1");

    const tree = await service.getOrgTree();
    expect(tree.nodes.map((n) => n.name)).toEqual([
      "TreeBoss",
      "TreeLead",
      "TreeAlice",
      "TreeZed",
    ]);
    expect(tree.roots).toEqual([boss.id, zed.id]);
    expect(tree.nodes.find((n) => n.id === boss.id)?.directReportCount).toBe(1);
    expect(tree.nodes.find((n) => n.id === lead.id)?.directReportCount).toBe(1);
    expect(tree.nodes.find((n) => n.id === alice.id)?.directReportCount).toBe(
      0,
    );
    expect(tree.nodes.find((n) => n.id === zed.id)?.directReportCount).toBe(0);
    // 排序契约：grade DESC（L2 在前），同 grade name ASC。
    const grades = tree.nodes.map((n) => n.grade);
    expect(grades.indexOf("L1")).toBeGreaterThan(grades.lastIndexOf("L2"));
  });

  it("listReports：返回直接下级；员工不存在 404 EMPLOYEE_NOT_FOUND", async () => {
    const rows = await exec(`SELECT "id" FROM "employee" WHERE "name" = $1`, [
      "TreeLead",
    ]);
    const leadId = rows[0].id as string;

    const reports = await service.listReports(leadId);
    expect(reports.map((r) => r.name)).toEqual(["TreeAlice"]);

    const http = await request(app.getHttpServer())
      .get(`/employees/${leadId}/reports`)
      .expect(200);
    expect(http.body.map((r: any) => r.name)).toEqual(["TreeAlice"]);

    const err = await expectAppError(
      service.listReports(randomUUID()),
      "EMPLOYEE_NOT_FOUND",
    );
    expect(err.params).toEqual({ employeeId: expect.any(String) });
  });

  it("HTTP：org-tree 可达；PATCH 自环 → 409 EMPLOYEE_MANAGER_SELF 且零写入", async () => {
    const tree = await request(app.getHttpServer())
      .get("/employees/org-tree")
      .expect(200);
    expect(Array.isArray(tree.body.nodes)).toBe(true);
    expect(Array.isArray(tree.body.roots)).toBe(true);

    const worker = await createEmployee("HttpSelf", "L1");
    const res = await request(app.getHttpServer())
      .patch(`/employees/${worker.id}`)
      .send({ managerId: worker.id })
      .expect(409);
    expect(res.body).toMatchObject({
      errorCode: "EMPLOYEE_MANAGER_SELF",
      params: { employeeId: worker.id },
    });
    expect((await rawEmployee(worker.id)).manager_id).toBeNull();
  });

  it("创建 L1 员工并指定 L2 主管：落库 managerId / grade", async () => {
    const boss = await createEmployee("CreateBoss", "L2");
    const worker = await createEmployee("CreateWorker", "L1", boss.id);

    expect(worker.managerId).toBe(boss.id);
    expect(worker.grade).toBe("L1");
    expect(await rawEmployee(worker.id)).toMatchObject({
      manager_id: boss.id,
      grade: "L1",
    });

    const defaulted = await createEmployee("CreateDefault", "L1");
    expect(await rawEmployee(defaulted.id)).toMatchObject({
      manager_id: null,
      grade: "L1",
    });
  });

  it("HTTP：POST 创建 L1 员工并指定 L2 主管，响应字段与落库一致", async () => {
    const boss = await createEmployee("HttpCreateBoss", "L2");
    const res = await request(app.getHttpServer())
      .post("/employees")
      .send({ name: "HttpCreateWorker", managerId: boss.id, grade: "L1" })
      .expect(201);

    expect(res.body).toMatchObject({
      name: "HttpCreateWorker",
      managerId: boss.id,
      grade: "L1",
    });
    expect(await rawEmployee(res.body.id)).toMatchObject({
      manager_id: boss.id,
      grade: "L1",
    });
  });

  it("规则 2：主管不存在 → 404 EMPLOYEE_MANAGER_NOT_FOUND；已归档 → 409", async () => {
    const worker = await createEmployee("Rule2Worker", "L1");

    const notFound = await expectAppError(
      service.update(worker.id, { managerId: randomUUID() }),
      "EMPLOYEE_MANAGER_NOT_FOUND",
    );
    expect(notFound.params.managerId).toBeDefined();
    expect((await rawEmployee(worker.id)).manager_id).toBeNull();

    const archived = await createEmployee("Rule2Archived", "L2");
    await exec(`UPDATE "employee" SET "status" = 'archived' WHERE "id" = $1`, [
      archived.id,
    ]);
    const archivedErr = await expectAppError(
      service.update(worker.id, { managerId: archived.id }),
      "EMPLOYEE_MANAGER_ARCHIVED",
    );
    expect(archivedErr.params).toEqual({ managerId: archived.id });
  });

  it("规则 1：自环 → 409 EMPLOYEE_MANAGER_SELF，零写入", async () => {
    const worker = await createEmployee("Rule1Worker", "L1");

    const err = await expectAppError(
      service.update(worker.id, { managerId: worker.id }),
      "EMPLOYEE_MANAGER_SELF",
    );
    expect(err.params).toEqual({ employeeId: worker.id });
    expect((await rawEmployee(worker.id)).manager_id).toBeNull();
  });

  it("规则 3：L1 当主管 → 409 EMPLOYEE_MANAGER_NOT_SUPERVISOR", async () => {
    const l1 = await createEmployee("Rule3L1", "L1");
    const worker = await createEmployee("Rule3Worker", "L1");

    const err = await expectAppError(
      service.update(worker.id, { managerId: l1.id }),
      "EMPLOYEE_MANAGER_NOT_SUPERVISOR",
    );
    expect(err.params).toEqual({ managerId: l1.id });
  });

  it("规则 4：A→B→A 环 → 409 EMPLOYEE_MANAGER_CYCLE，两行均未变", async () => {
    const a = await createEmployee("Rule4A", "L2");
    const b = await createEmployee("Rule4B", "L2", a.id);

    const err = await expectAppError(
      service.update(a.id, { managerId: b.id }),
      "EMPLOYEE_MANAGER_CYCLE",
    );
    expect(err.params).toEqual({ managerId: b.id });
    expect((await rawEmployee(a.id)).manager_id).toBeNull();
    expect((await rawEmployee(b.id)).manager_id).toBe(a.id);
  });

  it("规则 5：四级链 A→B→C→D → 409 EMPLOYEE_ORG_DEPTH_EXCEEDED", async () => {
    const d = await createEmployee("Rule5D", "L2");
    const c = await createEmployee("Rule5C", "L2", d.id);
    const b = await createEmployee("Rule5B", "L2", c.id);
    const a = await createEmployee("Rule5A", "L1");

    const err = await expectAppError(
      service.update(a.id, { managerId: b.id }),
      "EMPLOYEE_ORG_DEPTH_EXCEEDED",
    );
    expect(err.params).toEqual({ managerId: b.id, maxDepth: 3 });
    expect((await rawEmployee(a.id)).manager_id).toBeNull();
  });

  it("规则 6：L2 有下级改 L1 → 409 EMPLOYEE_GRADE_HAS_REPORTS", async () => {
    const lead = await createEmployee("Rule6Lead", "L2");
    const report = await createEmployee("Rule6Report", "L1", lead.id);

    const err = await expectAppError(
      service.update(lead.id, { grade: "L1" }),
      "EMPLOYEE_GRADE_HAS_REPORTS",
    );
    expect(err.params).toEqual({ employeeId: lead.id });
    expect((await rawEmployee(lead.id)).grade).toBe("L2");
    expect((await rawEmployee(report.id)).manager_id).toBe(lead.id);
  });

  it("并发双改主管：两请求串行，最终无环且深度合法", async () => {
    const a = await createEmployee("RaceA", "L2");
    const b = await createEmployee("RaceB", "L2");

    const results = await Promise.allSettled([
      service.update(a.id, { managerId: b.id }),
      service.update(b.id, { managerId: a.id }),
    ]);
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Employee> => r.status === "fulfilled",
    );
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason?.errorCode).toBe("EMPLOYEE_MANAGER_CYCLE");

    const rawA = await rawEmployee(a.id);
    const rawB = await rawEmployee(b.id);
    const finalManagerOfA = rawA.manager_id;
    const finalManagerOfB = rawB.manager_id;
    const aUnderB = finalManagerOfA === b.id && finalManagerOfB === null;
    const bUnderA = finalManagerOfB === a.id && finalManagerOfA === null;
    expect(aUnderB || bUnderA).toBe(true);

    // 最终树无环：从任一员工向上走不超过 3 跳必到顶。
    const tree = await service.getOrgTree();
    const byId = new Map(tree.nodes.map((n) => [n.id, n]));
    for (const start of [a.id, b.id]) {
      let current: string | null = start;
      let steps = 0;
      const seen = new Set<string>();
      while (current !== null) {
        expect(seen.has(current)).toBe(false);
        seen.add(current);
        steps += 1;
        expect(steps).toBeLessThanOrEqual(3);
        current = byId.get(current)?.managerId ?? null;
      }
    }
  });

  it("数据库 SECOND 道闸：grade CHECK 拒绝非法值", async () => {
    const employee = await createEmployee("CheckGrade", "L1");
    await expect(
      exec(`UPDATE "employee" SET "grade" = 'L3' WHERE "id" = $1`, [
        employee.id,
      ]),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({ code: "23514" }),
    });
  });

  it("迁移 235：manager_id 外键 ON DELETE SET NULL（删主管只解除归属）", async () => {
    const boss = await createEmployee("FkBoss", "L2");
    const worker = await createEmployee("FkWorker", "L1", boss.id);

    await exec(`DELETE FROM "employee" WHERE "id" = $1`, [boss.id]);
    expect((await rawEmployee(worker.id)).manager_id).toBeNull();
  });

  it("迁移 235：down×2 / up×2 可重复执行（逆序拆索引/约束/列）", async () => {
    const migration = new AddEmployeeManagerGrade1790000000235();
    await migration.down(qr);
    await migration.down(qr);

    let columns = await exec(
      `SELECT "column_name" FROM information_schema.columns
        WHERE "table_schema" = $1 AND "table_name" = 'employee'
          AND "column_name" IN ('manager_id','grade')`,
      [SCHEMA],
    );
    expect(columns).toEqual([]);

    await migration.up(qr);
    await migration.up(qr);
    columns = await exec(
      `SELECT "column_name" FROM information_schema.columns
        WHERE "table_schema" = $1 AND "table_name" = 'employee'
          AND "column_name" IN ('manager_id','grade')
        ORDER BY "column_name"`,
      [SCHEMA],
    );
    expect(columns.map((c) => c.column_name)).toEqual(["grade", "manager_id"]);
    const indexes = await exec(
      `SELECT "indexname" FROM pg_indexes
        WHERE "schemaname" = $1 AND "tablename" = 'employee'
          AND "indexname" IN ('idx_employee_manager','idx_employee_grade')
        ORDER BY "indexname"`,
      [SCHEMA],
    );
    expect(indexes.map((i) => i.indexname)).toEqual([
      "idx_employee_grade",
      "idx_employee_manager",
    ]);
  });
});
