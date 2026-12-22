/**
 * D-39「先做成本可见」成本事件**只读报表** —— 真实 PG 进程内集成（AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 *  · GET /api/employee-cost-events：过滤（scope / scopeId / workItemId / 时间窗）、
 *    分页（page / pageSize / total 与「翻过最后一页」的 total 如实）、排序（新的在前）；
 *  · GET /api/employee-cost-events/summary：总额 / 条数 / 按 scope / 按天聚合正确，
 *    含金额精度（0.1+0.2 这类浮点陷阱按 4 位小数的精确和断言）；
 *  · 空结果：total=0、count=0、totalRu=0、byScope/byDay 空数组（不返回 null）；
 *  · 非法参数：scope 不在闭集 / 非 UUID 的 scopeId / 反的窗口 / 跨度 >366 天 /
 *    pageSize>100 → 400 VALIDATION_FAILED；多余未知参数 → 400；
 *  · 鉴权：非 ADMIN → 403，无 token → 401。
 *
 * 隔离：独立 schema `costread_<runId>`，只建 `employee_cost_event`（迁移 242）
 * 与 `users`；无 DB_HOST 时整组 skip。
 *
 * 分级：单测/内存替身**不适用**——本 spec 走真 PG + 真 Nest HTTP。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { CreateEmployeeCostEvent1790000000242 } from "../../../../migrations/1790000000242-CreateEmployeeCostEvent";

import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { EmployeeCostEventController } from "../employee-cost-event.controller";
import { EmployeeCostEventService } from "../employee-cost-event.service";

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
const SCHEMA = `costread_${RUN}`;
const ADMIN_ID = 731;
const USER_ID = 732;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let app: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: `costread-u${rawId}`,
      email: `costread-u${rawId}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

/** 插入一条成本事件（`created_at` 显式给值，便于按天断言）。 */
async function seedEvent(input: {
  scope?: "work_item" | "run";
  scopeId?: string;
  workItemId?: string | null;
  amountRu: string;
  createdAt: string;
}): Promise<{ id: string; scopeId: string; workItemId: string | null }> {
  const scopeId = input.scopeId ?? randomUUID();
  const scope = input.scope ?? "work_item";
  const workItemId =
    input.workItemId === undefined
      ? scope === "work_item"
        ? scopeId
        : null
      : input.workItemId;
  const rows = (await exec(
    `INSERT INTO "employee_cost_event" ("scope","scope_id","work_item_id","amount_ru","created_at")
     VALUES ($1,$2::uuid,$3::uuid,$4::numeric,$5::timestamptz)
     RETURNING "id"`,
    [scope, scopeId, workItemId, input.amountRu, input.createdAt],
  )) as { id: string }[];
  return { id: rows[0].id, scopeId, workItemId };
}

function get(
  url: string,
  opts: { role?: string | null; user?: number } = {},
): request.Test {
  const role = opts.role === undefined ? "admin" : opts.role;
  const req = request(app.getHttpServer()).get(url);
  if (role !== null) {
    req.set("x-test-user", String(opts.user ?? ADMIN_ID));
    req.set("x-test-role", role);
  }
  return req;
}

beforeAll(async () => {
  if (!HAS_DB) return;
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
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(128) NULL)`,
  );
  await new CreateEmployeeCostEvent1790000000242().up(qr);

  const moduleRef: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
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
      }),
    ],
    controllers: [EmployeeCostEventController],
    providers: [
      EmployeeCostEventService,
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();

  app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();

  await exec(
    `INSERT INTO "users" ("id","username") VALUES ($1,'costread-a'),($2,'costread-u')`,
    [ADMIN_ID, USER_ID],
  );
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await app?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

/** 清空事件表，保证用例之间不互相污染（同一 schema 复用）。 */
beforeEach(async () => {
  if (!HAS_DB) return;
  await exec(`TRUNCATE TABLE "employee_cost_event"`);
});

describeWithPg("成本事件只读报表（真实 PG · 真 Nest HTTP）", () => {
  it("列表：按 scope / scopeId / workItemId 过滤，新的在前", async () => {
    const workItem = randomUUID();
    const runId = randomUUID();
    await seedEvent({
      scopeId: workItem,
      amountRu: "1.2500",
      createdAt: "2026-12-10T02:00:00.000Z",
    });
    await seedEvent({
      scope: "run",
      scopeId: runId,
      workItemId: workItem,
      amountRu: "2.5000",
      createdAt: "2026-12-11T02:00:00.000Z",
    });
    await seedEvent({
      scope: "run",
      scopeId: randomUUID(),
      amountRu: "9.0000",
      createdAt: "2026-12-12T02:00:00.000Z",
    });

    const all = await get(
      "/api/employee-cost-events?from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(all.body.data).toHaveLength(3);
    expect(all.body.total).toBe(3);
    expect(all.body.page).toBe(1);
    expect(all.body.pageSize).toBe(20);
    // 新的在前：12-12 → 12-11 → 12-10。
    expect(all.body.data.map((row: any) => row.amountRu)).toEqual([
      9, 2.5, 1.25,
    ]);
    expect(all.body.data[1]).toMatchObject({
      scope: "run",
      scopeId: runId,
      workItemId: workItem,
      amountRu: 2.5,
    });

    const onlyRun = await get(
      "/api/employee-cost-events?scope=run&from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(onlyRun.body.data).toHaveLength(2);
    expect(onlyRun.body.data.every((row: any) => row.scope === "run")).toBe(
      true,
    );

    const byScopeId = await get(
      `/api/employee-cost-events?scopeId=${workItem}&from=2026-12-01&to=2026-12-31`,
    ).expect(200);
    expect(byScopeId.body.data).toHaveLength(1);
    expect(byScopeId.body.data[0].amountRu).toBe(1.25);

    const byWorkItem = await get(
      `/api/employee-cost-events?workItemId=${workItem}&from=2026-12-01&to=2026-12-31`,
    ).expect(200);
    expect(byWorkItem.body.data).toHaveLength(2);
    expect(byWorkItem.body.data.map((row: any) => row.workItemId)).toEqual([
      workItem,
      workItem,
    ]);
  });

  it("列表：时间窗 [from, to] 左闭右闭，字面日期 to 覆盖当天末尾", async () => {
    await seedEvent({
      amountRu: "1.0000",
      createdAt: "2026-12-09T23:59:59.999Z",
    });
    await seedEvent({
      amountRu: "2.0000",
      createdAt: "2026-12-10T00:00:00.000Z",
    });
    await seedEvent({
      amountRu: "3.0000",
      createdAt: "2026-12-10T23:59:59.999Z",
    });
    await seedEvent({
      amountRu: "4.0000",
      createdAt: "2026-12-11T00:00:00.000Z",
    });

    const singleDay = await get(
      "/api/employee-cost-events?from=2026-12-10&to=2026-12-10",
    ).expect(200);
    expect(singleDay.body.total).toBe(2);
    expect(singleDay.body.data.map((row: any) => row.amountRu)).toEqual([3, 2]);

    const from = await get(
      "/api/employee-cost-events?from=2026-12-10T00:00:00.000Z&to=2026-12-10T23:59:59.999Z",
    ).expect(200);
    expect(from.body.total).toBe(2);
  });

  it("列表：分页 page / pageSize，翻过最后一页 total 仍如实", async () => {
    for (let day = 1; day <= 5; day += 1) {
      await seedEvent({
        amountRu: `${day}.0000`,
        createdAt: `2026-12-0${day}T00:00:00.000Z`,
      });
    }
    const p1 = await get(
      "/api/employee-cost-events?page=1&pageSize=2&from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(p1.body).toMatchObject({ total: 5, page: 1, pageSize: 2 });
    expect(p1.body.data.map((row: any) => row.amountRu)).toEqual([5, 4]);

    const p3 = await get(
      "/api/employee-cost-events?page=3&pageSize=2&from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(p3.body.data).toHaveLength(1);
    expect(p3.body.data[0].amountRu).toBe(1);
    expect(p3.body.total).toBe(5);

    // 第 4 页：空数据，但 total 不能塌成 0（否则前端会误显示「一共 0 条」）。
    const p4 = await get(
      "/api/employee-cost-events?page=4&pageSize=2&from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(p4.body.data).toEqual([]);
    expect(p4.body.total).toBe(5);
  });

  it("汇总：金额精度（0.1+0.2 类陷阱）与按 scope / 按天聚合正确", async () => {
    const workItem = randomUUID();
    // 4 位小数的精确和：0.0001 × 3 + 0.0002 = 0.0005（浮点直接相加会飘）。
    await seedEvent({
      scopeId: workItem,
      amountRu: "0.0001",
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    await seedEvent({
      scopeId: randomUUID(),
      amountRu: "0.0001",
      createdAt: "2026-12-10T02:00:00.000Z",
    });
    await seedEvent({
      scopeId: randomUUID(),
      amountRu: "0.0001",
      createdAt: "2026-12-10T03:00:00.000Z",
    });
    await seedEvent({
      scope: "run",
      scopeId: randomUUID(),
      amountRu: "0.0002",
      createdAt: "2026-12-11T01:00:00.000Z",
    });
    await seedEvent({
      scope: "run",
      scopeId: randomUUID(),
      amountRu: "1000000.0003",
      createdAt: "2026-12-11T02:00:00.000Z",
    });

    const res = await get(
      "/api/employee-cost-events/summary?from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(res.body.count).toBe(5);
    expect(res.body.totalRu).toBe(1000000.0008);
    expect(res.body.byScope).toEqual([
      { scope: "run", totalRu: 1000000.0005, count: 2 },
      { scope: "work_item", totalRu: 0.0003, count: 3 },
    ]);
    expect(res.body.byDay).toEqual([
      { date: "2026-12-10", totalRu: 0.0003, count: 3 },
      { date: "2026-12-11", totalRu: 1000000.0005, count: 2 },
    ]);
    expect(res.body.from).toBe("2026-12-01T00:00:00.000Z");
    // 字面日期 to 落到当天 23:59:59.999。
    expect(res.body.to).toBe("2026-12-31T23:59:59.999Z");
  });

  it("汇总：过滤条件同时作用于总额 / byScope / byDay", async () => {
    const employeeWorkItem = randomUUID();
    await seedEvent({
      scopeId: employeeWorkItem,
      amountRu: "5.0000",
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    await seedEvent({
      scopeId: randomUUID(),
      amountRu: "7.0000",
      createdAt: "2026-12-11T01:00:00.000Z",
    });

    const filtered = await get(
      `/api/employee-cost-events/summary?workItemId=${employeeWorkItem}&from=2026-12-01&to=2026-12-31`,
    ).expect(200);
    expect(filtered.body).toMatchObject({
      totalRu: 5,
      count: 1,
      byScope: [{ scope: "work_item", totalRu: 5, count: 1 }],
      byDay: [{ date: "2026-12-10", totalRu: 5, count: 1 }],
    });
  });

  it("空结果：total / count / totalRu 为 0，byScope / byDay 是空数组不是 null", async () => {
    const list = await get(
      "/api/employee-cost-events?from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(list.body).toEqual({ data: [], total: 0, page: 1, pageSize: 20 });

    const summary = await get(
      "/api/employee-cost-events/summary?from=2026-12-01&to=2026-12-31",
    ).expect(200);
    expect(summary.body).toEqual({
      totalRu: 0,
      count: 0,
      byScope: [],
      byDay: [],
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-31T23:59:59.999Z",
    });
  });

  it("非法参数一律 400 VALIDATION_FAILED（不新增错误码）", async () => {
    const cases = [
      "/api/employee-cost-events?scope=employee",
      "/api/employee-cost-events?scopeId=not-a-uuid",
      "/api/employee-cost-events?workItemId=abc",
      "/api/employee-cost-events?pageSize=101",
      "/api/employee-cost-events?page=0",
      "/api/employee-cost-events?from=2026-12-31&to=2026-12-01",
      "/api/employee-cost-events?from=2025-01-01&to=2026-12-31",
      "/api/employee-cost-events?from=not-a-date",
      "/api/employee-cost-events?page=1&unknownParam=x",
      "/api/employee-cost-events/summary?scope=clone",
      "/api/employee-cost-events/summary?scopeId=zzz",
      "/api/employee-cost-events/summary?from=2026-12-31&to=2026-12-01",
      // 汇总端点不接受分页参数：契约如实，传了就是 400 而不是静默忽略。
      "/api/employee-cost-events/summary?page=2",
    ];
    for (const url of cases) {
      const res = await get(url);
      expect([url, res.status]).toEqual([url, 400]);
      expect([url, res.body.errorCode]).toEqual([url, "VALIDATION_FAILED"]);
    }
  });

  it("鉴权：非 ADMIN 403，无 token 401", async () => {
    await seedEvent({
      amountRu: "1.0000",
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    for (const url of [
      "/api/employee-cost-events?from=2026-12-01&to=2026-12-31",
      "/api/employee-cost-events/summary?from=2026-12-01&to=2026-12-31",
    ]) {
      const forbidden = await get(url, { role: "user", user: USER_ID });
      expect([url, forbidden.status]).toEqual([url, 403]);

      const anonymous = await get(url, { role: null });
      expect([url, anonymous.status]).toEqual([url, 401]);
    }
  });

  it("导出 CSV：真实过滤 + 响应头 + 中文表头 + BOM + 无审计装配时 X-Audit-Recorded:0", async () => {
    const workItem = randomUUID();
    await seedEvent({
      scopeId: workItem,
      workItemId: workItem,
      amountRu: "1.2500",
      createdAt: "2026-12-10T02:00:00.000Z",
    });
    await seedEvent({
      scope: "run",
      workItemId: workItem,
      amountRu: "2.5000",
      createdAt: "2026-12-11T02:00:00.000Z",
    });
    await seedEvent({
      scopeId: randomUUID(),
      amountRu: "9.0000",
      createdAt: "2026-12-12T02:00:00.000Z",
    });

    const res = await get(
      `/api/employee-cost-events/export?workItemId=${workItem}&from=2026-12-01&to=2026-12-31`,
    ).expect(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="employee-cost-events.csv"',
    );
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-result-truncated"]).toBe("0");
    expect(res.headers["x-result-limit"]).toBe("10000");
    expect(res.headers["x-audit-recorded"]).toBe("0");

    expect(res.text.startsWith("\uFEFF")).toBe(true);
    const lines = res.text
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\n");
    expect(lines[0]).toBe(
      "记账ID,记账时间,记账层级,层级对象ID,工作项ID,金额（RU）",
    );
    expect(lines).toHaveLength(3);
    // 新的在前：12-11 run 先于 12-10 work_item；金额保留 numeric 原串。
    expect(lines[1]).toContain(",run,");
    expect(lines[1].endsWith(",2.5000")).toBe(true);
    expect(lines[2].endsWith(",1.2500")).toBe(true);
  });

  it("导出：limit=1 截断（X-Result-Truncated:1 + 截断标记）；非法 limit / page 参数 400；非 ADMIN 403", async () => {
    await seedEvent({
      amountRu: "1.0000",
      createdAt: "2026-12-10T01:00:00.000Z",
    });
    await seedEvent({
      amountRu: "2.0000",
      createdAt: "2026-12-11T01:00:00.000Z",
    });
    const res = await get(
      "/api/employee-cost-events/export?from=2026-12-01&to=2026-12-31&limit=1",
    ).expect(200);
    expect(res.headers["x-result-truncated"]).toBe("1");
    expect(res.headers["x-result-limit"]).toBe("1");
    const lines = res.text
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(",2.0000");
    expect(lines[2]).toBe("# truncated at 1 rows");

    for (const url of [
      "/api/employee-cost-events/export?limit=0",
      "/api/employee-cost-events/export?limit=10001",
      "/api/employee-cost-events/export?page=1",
      "/api/employee-cost-events/export?scope=clone",
    ]) {
      const bad = await get(url);
      expect([url, bad.status]).toEqual([url, 400]);
    }

    const forbidden = await get("/api/employee-cost-events/export", {
      role: "user",
      user: USER_ID,
    }).expect(403);
    expect(forbidden.status).toBe(403);
  });
});
