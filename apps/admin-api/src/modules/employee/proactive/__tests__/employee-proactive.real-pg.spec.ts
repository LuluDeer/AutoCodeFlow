/**
 * 主动汇报切片 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 断言：
 *  - 迁移 1790000000252 的 up 可重复执行，两张表与四个索引都真的建出来；
 *  - 部分唯一索引 `uq_employee_proactive_report_subject` 会仲裁「同一主体重复汇报」
 *    （23505 + 约束名，而不是服务层先查后写）；
 *  - 真实仓储上跑 `EmployeeProactiveReportService`：24 小时内第二次被抑制并**落一条
 *    可查的抑制记录**；静音后不发但仍可查；
 *  - down 逆序拆干净（表与索引都不存在）。
 *
 * 隔离口径：独立 schema `proactive_<runId>`，所有连接 `search_path=<schema>,public`，
 * 结束 `DROP SCHEMA … CASCADE`。**没有 DB_HOST 时整组 skip**（普通 npm test 不连库）。
 *
 * 夹具说明（刻意的窄）：本 spec 只自建它需要的四张前置表（`users` / `employee` /
 * `employee_grant` 的最小列集 + 本切片的 `user_notification` 不参与），不复跑
 * Phase 0/1 的整条迁移链——那会把本切片的对错绑在别的迁移上。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --runInBand employee-proactive.real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { CreateEmployeeProactiveReport1790000000252 } from "../../../../migrations/1790000000252-CreateEmployeeProactiveReport";
import { Employee } from "../../entities/employee.entity";
import { EmployeeGrant } from "../../entities/employee-grant.entity";
import { EmployeeTrigger } from "../../entities/employee-trigger.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeProactiveMute } from "../entities/employee-proactive-mute.entity";
import { EmployeeProactiveReport } from "../entities/employee-proactive-report.entity";
import { EmployeeProactiveReportService } from "../employee-proactive-report.service";
import { EmployeeProactiveSweepService } from "../employee-proactive-sweep.service";
import { PROACTIVE_SIGNALS } from "../proactive-signal";
import { AgentThread } from "../../entities/agent-thread.entity";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `proactive_${RUN}`;
const EMPLOYEE_ID = randomUUID();

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

/** 最小前置表（只建本 spec 真正用到的列）。 */
const FIXTURE_DDL = [
  `CREATE TABLE "users" (
     "id" integer PRIMARY KEY,
     "username" varchar(64) NOT NULL DEFAULT 'fixture'
   )`,
  `CREATE TABLE "employee" (
     "id" uuid PRIMARY KEY,
     "project_id" uuid NULL,
     "name" varchar(64) NOT NULL,
     "title" varchar(64) NULL,
     "avatar" varchar(256) NULL,
     "manager_id" uuid NULL,
     "grade" varchar(8) NOT NULL DEFAULT 'L1',
     "current_version_id" uuid NULL,
     "status" varchar(16) NOT NULL DEFAULT 'published',
     "created_by" varchar(64) NULL,
     "published_by" varchar(64) NULL,
     "published_at" timestamptz NULL,
     "hired_at" timestamptz NULL,
     "regularized_at" timestamptz NULL,
     "created_at" timestamptz NOT NULL DEFAULT now(),
     "updated_at" timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE "employee_grant" (
     "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     "employee_id" uuid NOT NULL,
     "user_id" integer NULL,
     "principal_kind" varchar(16) NOT NULL DEFAULT 'user',
     "principal_ref" varchar(64) NULL,
     "parent_grant_id" uuid NULL,
     "capability_subset" jsonb NOT NULL DEFAULT '[]'::jsonb,
     "scope_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
     "quota" jsonb NOT NULL DEFAULT '{}'::jsonb,
     "device_binding" jsonb NOT NULL DEFAULT '[]'::jsonb,
     "expiry_at" timestamptz NULL,
     "status" varchar(16) NOT NULL DEFAULT 'active',
     "granted_by" varchar(64) NULL,
     "granted_at" timestamptz NOT NULL DEFAULT now(),
     "revoked_at" timestamptz NULL,
     "created_at" timestamptz NOT NULL DEFAULT now(),
     "updated_at" timestamptz NOT NULL DEFAULT now()
   )`,
  // 预算信号走一行裸 SQL（agent_sessions ⨝ agent_thread）。两张表只建本 spec
  // 真正读到的列——**刻意**保持最小：这段夹具要证明的是「列名口径对不对」，
  // 而不是复刻 agent 域的全量 schema。
  `CREATE TABLE "agent_sessions" (
     "id" uuid PRIMARY KEY,
     "status" varchar(32) NOT NULL,
     "updatedAt" timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE "agent_thread" (
     "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     "employee_id" uuid NOT NULL,
     "session_id" uuid NULL
   )`,
];

beforeAll(async () => {
  if (!HAS_DB) return;
  admin = await new DataSource({
    type: "postgres",
    host: process.env.DB_HOST as string,
    port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
    password:
      process.env.DB_PASSWORD && process.env.DB_PASSWORD !== "test-db-password"
        ? process.env.DB_PASSWORD
        : (FILE_ENV.DB_PASSWORD ?? ""),
    database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
    entities: [],
    synchronize: false,
    installExtensions: false,
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    type: "postgres",
    host: process.env.DB_HOST as string,
    port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
    password:
      process.env.DB_PASSWORD && process.env.DB_PASSWORD !== "test-db-password"
        ? process.env.DB_PASSWORD
        : (FILE_ENV.DB_PASSWORD ?? ""),
    database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
    // EmployeeVersion / EmployeeTrigger 只用于满足 Employee 的反向关系元数据，
    // 本 spec 不查这两张表（它们的 DDL 不建，也不该被本切片依赖）。
    entities: [
      Employee,
      EmployeeVersion,
      EmployeeTrigger,
      EmployeeGrant,
      EmployeeProactiveReport,
      EmployeeProactiveMute,
    ],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  for (const ddl of FIXTURE_DDL) await qr.query(ddl);
  await qr.query(`INSERT INTO "users" ("id") VALUES (7), (8)`);
  await qr.query(`INSERT INTO "employee" ("id", "name") VALUES ($1, $2)`, [
    EMPLOYEE_ID,
    "财务小美",
  ]);
  await qr.query(
    `INSERT INTO "employee_grant" ("employee_id", "user_id") VALUES ($1, 7)`,
    [EMPLOYEE_ID],
  );
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await qr?.release();
    await ds?.destroy();
    await admin?.destroy();
  }
});

function makeService(config: Record<string, unknown>) {
  return new EmployeeProactiveReportService(
    ds.getRepository(EmployeeProactiveReport),
    ds.getRepository(EmployeeProactiveMute),
    ds.getRepository(EmployeeGrant),
    ds.getRepository(Employee),
    { get: (key: string) => config[key] } as any,
    null,
  );
}

describeWithPg("迁移 1790000000252（真实 PG）", () => {
  it("up 可重复执行；两张表与四个索引都在", async () => {
    const migration = new CreateEmployeeProactiveReport1790000000252();
    await migration.up(qr);
    await migration.up(qr);

    const tables: Array<{ table_name: string }> = await qr.query(
      `SELECT "table_name" FROM information_schema.tables
        WHERE "table_schema" = $1 ORDER BY "table_name"`,
      [SCHEMA],
    );
    const names = tables.map((row) => row.table_name);
    expect(names).toContain("employee_proactive_report");
    expect(names).toContain("employee_proactive_mute");

    const indexes: Array<{ indexname: string }> = await qr.query(
      `SELECT "indexname" FROM pg_indexes
        WHERE "schemaname" = $1 AND "tablename" = $2`,
      [SCHEMA, "employee_proactive_report"],
    );
    const indexNames = indexes.map((row) => row.indexname);
    expect(indexNames).toContain("idx_employee_proactive_report_window");
    expect(indexNames).toContain("idx_employee_proactive_report_user_created");
    expect(indexNames).toContain("uq_employee_proactive_report_subject");
  });

  it("部分唯一索引仲裁同一主体的重复汇报（23505 + 约束名）", async () => {
    const insert = (subjectId: string | null) =>
      qr.query(
        `INSERT INTO "employee_proactive_report"
           ("employee_id","user_id","signal","report_class","subject_id",
            "title","body","status","suppress_reason","window_started_at")
         VALUES ($1,7,$2,'urgent',$3,'标题','正文','sent',NULL,now())`,
        [EMPLOYEE_ID, PROACTIVE_SIGNALS.WORK_ITEM_FAILED, subjectId],
      );

    await insert("wi-dup");
    await expect(insert("wi-dup")).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_employee_proactive_report_subject",
    });
    // 主体为空的行不参与该部分索引，可以重复插入（信号级汇总不受去重约束）。
    await insert(null);
    await insert(null);
  });

  it("静音开关按员工 × 用户唯一", async () => {
    const insert = () =>
      qr.query(
        `INSERT INTO "employee_proactive_mute" ("employee_id","user_id","muted")
         VALUES ($1,7,true)`,
        [EMPLOYEE_ID],
      );
    await insert();
    await expect(insert()).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_employee_proactive_mute_scope",
    });
  });
});

describeWithPg("EmployeeProactiveReportService（真实仓储）", () => {
  // 上一组用的是裸 SQL 直插，会污染「窗口内已发送条数」——每组前清空本切片两表。
  beforeEach(async () => {
    await qr.query('DELETE FROM "employee_proactive_report"');
    await qr.query('DELETE FROM "employee_proactive_mute"');
  });

  it("反证：24 小时内第二次被抑制，抑制记录真的落库且可查", async () => {
    const service = makeService({});
    const user = { id: 7, username: "fixture" } as any;

    const first = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.SLA_TIMEOUT,
      subjectId: "wi-first",
      summary: "第一条",
    });
    expect(first.sent).toBe(1);

    const second = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
      subjectId: "dec-second",
      summary: "第二条",
    });
    expect(second.suppressedRateLimited).toBe(1);

    const rows = await qr.query(
      `SELECT "status","signal","suppress_reason" FROM "employee_proactive_report"
        WHERE "user_id" = 7 ORDER BY "created_at" ASC`,
    );
    const suppressed = rows.find(
      (row: any) => row.status === "suppressed_rate_limited",
    );
    expect(suppressed).toBeDefined();
    expect(suppressed.signal).toBe(PROACTIVE_SIGNALS.APPROVAL_OVERDUE);
    expect(String(suppressed.suppress_reason)).toContain("上限");

    const list = await service.listReports(user, EMPLOYEE_ID, {});
    expect(
      list.data.some((row) => row.status === "suppressed_rate_limited"),
    ).toBe(true);
  });

  it("反证：静音后不发但仍可查（suppressed_muted）", async () => {
    const service = makeService({});
    const user = { id: 7, username: "fixture" } as any;

    await service.setMute(user, EMPLOYEE_ID, true);
    const result = await service.ingest({
      employeeId: EMPLOYEE_ID,
      signal: PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
      subjectId: "ses-muted",
      summary: "预算触顶",
    });
    expect(result.suppressedMuted).toBe(1);

    const list = await service.listReports(user, EMPLOYEE_ID, {
      status: "suppressed_muted",
    });
    expect(list.total).toBe(1);
    expect(list.data[0].suppressReason).toContain("静音");
  });
});

describeWithPg("预算信号的裸 SQL（真实 PG 列名口径）", () => {
  it("agent_sessions 的时间列是带引号的驼峰：扫得到 budget_exceeded 会话", async () => {
    const sessionId = randomUUID();
    await qr.query(
      `INSERT INTO "agent_sessions" ("id","status","updatedAt") VALUES ($1,$2,now())`,
      [sessionId, "budget_exceeded"],
    );
    await qr.query(
      `INSERT INTO "agent_thread" ("employee_id","session_id") VALUES ($1,$2)`,
      [EMPLOYEE_ID, sessionId],
    );

    const emptyRepo: any = { find: async () => [] };
    const sweep = new EmployeeProactiveSweepService(
      emptyRepo,
      emptyRepo,
      ds.getRepository(AgentThread),
      makeService({}) as EmployeeProactiveReportService,
      { getStats: () => ({ isLeader: true }) } as any,
    );

    const signals = await sweep.collectSignals(new Date());
    const budget = signals.filter(
      (signal) => signal.signal === PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
    );
    expect(budget).toHaveLength(1);
    expect(budget[0].employeeId).toBe(EMPLOYEE_ID);
    expect(budget[0].subjectId).toBe(sessionId);
  });
});

describeWithPg("迁移 1790000000252 down（真实 PG）", () => {
  it("down 逆序拆干净，且可重复执行", async () => {
    const migration = new CreateEmployeeProactiveReport1790000000252();
    await migration.down(qr);
    await migration.down(qr);

    const tables: Array<{ table_name: string }> = await qr.query(
      `SELECT "table_name" FROM information_schema.tables
        WHERE "table_schema" = $1 AND "table_name" LIKE 'employee_proactive%'`,
      [SCHEMA],
    );
    expect(tables).toHaveLength(0);

    const indexes: Array<{ indexname: string }> = await qr.query(
      `SELECT "indexname" FROM pg_indexes
        WHERE "schemaname" = $1 AND "indexname" LIKE '%proactive%'`,
      [SCHEMA],
    );
    expect(indexes).toHaveLength(0);
  });
});
