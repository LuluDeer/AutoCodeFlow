/**
 * P3-C · 预算分配 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 验收任务书 §5：
 *  - 树创建成功 / 超父 409 EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED；
 *  - 逐层 reserve 成功（叶+父+祖父各 +amount）；
 *  - 祖父层不足 409 layer='employee' 且全部层回滚；
 *  - 20 并发 reserve 同一叶（余额只够 10）恰好 10 成功 10 409；
 *  - settle/release；列表 / 详情 / active；
 *  - 迁移 238 down×2 / up×2。
 *
 * 隔离：独立 schema `budget_<runId>`（search_path 打头），只跑迁移
 * 238（预算分配）+ 242/370（成本事件及 W38-4 的 dedupe_key）的 DDL。
 * 无 DB_HOST 自动 skip（普通 npm test 不连库）。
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
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { AppError } from "../../../../common/errors/app-error";
import { HttpExceptionFilter } from "../../../../common/filters/http-exception.filter";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { CreateBudgetAllocation1790000000238 } from "../../../../migrations/1790000000238-CreateBudgetAllocation";
import { CreateEmployeeCostEvent1790000000242 } from "../../../../migrations/1790000000242-CreateEmployeeCostEvent";
import { AddEmployeeCostEventDedupeKey1790000000370 } from "../../../../migrations/1790000000370-AddEmployeeCostEventDedupeKey";
import { BudgetAllocation } from "../budget-allocation.entity";
import { EmployeeBudgetModule } from "../employee-budget.module";
import { EmployeeBudgetService } from "../employee-budget.service";
import {
  activePeriod,
  createChain,
  DAY,
  expiredPeriod,
  NOW,
  reservedOf,
} from "./budget-test-fixtures";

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
  database:
    process.env.E2E_DB_DATABASE ??
    process.env.DB_DATABASE ??
    FILE_ENV.DB_DATABASE ??
    "autoflow",
};

const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;
const RUN = randomUUID().slice(0, 8);
const SCHEMA = `budget_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let service: EmployeeBudgetService;
let httpModule: TestingModule;
let httpApp: INestApplication;

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = {
      id: 1,
      username: "budget-admin",
      email: "budget-admin@autoflow.local",
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function captureAppError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(Error);
    expect(typeof (err as AppError).errorCode).toBe("string");
    return err as AppError;
  }
  throw new Error("expected AppError, but call resolved");
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/^(autoflow|.*_test)$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 autoflow / *_test 库（实际 ${DB.database}）`,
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
  await admin.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [BudgetAllocation],
    synchronize: false,
    installExtensions: false,
    extra: { max: 20, options: `-c search_path=${SCHEMA},public` },
  }).initialize();

  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await new CreateBudgetAllocation1790000000238().up(qr);
  // W38-4：settle 自开事务会在同一事务插入 employee_cost_event，需要其 DDL。
  await new CreateEmployeeCostEvent1790000000242().up(qr);
  await new AddEmployeeCostEventDedupeKey1790000000370().up(qr);
  service = new EmployeeBudgetService(ds);

  httpModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [BudgetAllocation],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      EmployeeBudgetModule,
    ],
    providers: [
      { provide: APP_GUARD, useValue: jwtGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuard)
    .compile();
  httpApp = httpModule.createNestApplication();
  httpApp.setGlobalPrefix("api");
  httpApp.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  httpApp.useGlobalFilters(new HttpExceptionFilter());
  await httpApp.init();
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    await httpApp?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("BudgetAllocation real PG（P3-C §5）", () => {
  it("迁移 238：up×2 / down×2 / up×2 幂等，5 CHECK + 3 索引在盘", async () => {
    const migration = new CreateBudgetAllocation1790000000238();
    await migration.up(qr);
    await migration.up(qr);

    const constraints = await qr.query(
      `SELECT conname FROM pg_constraint c
         JOIN pg_class t ON c.conrelid = t.oid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE t.relname = 'budget_allocation' AND c.contype = 'c'
          AND n.nspname = current_schema()
        ORDER BY conname`,
    );
    expect(constraints.map((r: { conname: string }) => r.conname)).toEqual([
      "chk_budget_amount",
      "chk_budget_not_over",
      "chk_budget_reserved",
      "chk_budget_scope",
      "chk_budget_settled",
    ]);
    const indexes = await qr.query(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'budget_allocation'
        ORDER BY indexname`,
    );
    expect(indexes.map((r: { indexname: string }) => r.indexname)).toEqual(
      expect.arrayContaining([
        "budget_allocation_pkey",
        "idx_budget_parent",
        "idx_budget_period",
        "idx_budget_scope",
      ]),
    );

    await migration.down(qr);
    await migration.down(qr);
    const gone = await qr.query(
      `SELECT to_regclass('"${SCHEMA}"."budget_allocation"') AS t`,
    );
    expect(gone[0].t).toBeNull();

    await migration.up(qr);
    await migration.up(qr);
    const back = await qr.query(
      `SELECT to_regclass('"${SCHEMA}"."budget_allocation"') AS t`,
    );
    expect(back[0].t).not.toBeNull();
  });

  it("树：employee 10000 → clone 4000/3000 成功；再加 3001 超父 → 409 EXCEEDED", async () => {
    const scopeId = randomUUID();
    const period = activePeriod();
    const root = await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 10000,
      ...period,
    });
    const a = await service.createAllocation({
      scope: "clone",
      scopeId: randomUUID(),
      parentId: root.id,
      amountRu: 4000,
      ...period,
    });
    const b = await service.createAllocation({
      scope: "clone",
      scopeId: randomUUID(),
      parentId: root.id,
      amountRu: 3000,
      ...period,
    });
    expect(a.parentId).toBe(root.id);
    expect(b.amountRu).toBe(3000);

    const err = await captureAppError(() =>
      service.createAllocation({
        scope: "clone",
        scopeId: randomUUID(),
        parentId: root.id,
        amountRu: 3001,
        ...period,
      }),
    );
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      parentId: root.id,
      requestedRu: 3001,
      availableRu: 3000,
    });
  });

  it("错级 parent employee→work_item 400；同 scope+scopeId+period 重复 409", async () => {
    const scopeId = randomUUID();
    const period = activePeriod();
    const root = await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 1000,
      ...period,
    });
    const bad = await captureAppError(() =>
      service.createAllocation({
        scope: "work_item",
        scopeId: randomUUID(),
        parentId: root.id,
        amountRu: 10,
        ...period,
      }),
    );
    expect(bad.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(bad.getStatus()).toBe(400);

    const dup = await captureAppError(() =>
      service.createAllocation({
        scope: "employee",
        scopeId,
        amountRu: 1000,
        ...period,
      }),
    );
    expect(dup.errorCode).toBe("EMPLOYEE_BUDGET_ALREADY_ALLOCATED");
    expect(dup.getStatus()).toBe(409);
  });

  it("逐层 reserve 成功：叶 + 父 + 祖父 reserved 各 +amount", async () => {
    const chain = await createChain(service, [10000, 5000, 2000, 1000]);
    const dto = await service.reserve(chain.run.id, 25);
    expect(dto.reserved).toBe(25);
    expect(dto.availableRu).toBe(975);
    expect(await reservedOf(ds, chain.run.id)).toBe("25.0000");
    expect(await reservedOf(ds, chain.workItem.id)).toBe("25.0000");
    expect(await reservedOf(ds, chain.clone.id)).toBe("25.0000");
    expect(await reservedOf(ds, chain.employee.id)).toBe("25.0000");
  });

  it("childrenSum 纳入 reserve 可用额：parent 10000 两 child 合计 10000 后父层直接 reserve 1000 → 409 layer='employee' 不扣任何层", async () => {
    const period = activePeriod();
    const scopeId = randomUUID();
    const root = await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 10000,
      ...period,
    });
    const child1 = await service.createAllocation({
      scope: "clone",
      scopeId: randomUUID(),
      parentId: root.id,
      amountRu: 6000,
      ...period,
    });
    const child2 = await service.createAllocation({
      scope: "clone",
      scopeId: randomUUID(),
      parentId: root.id,
      amountRu: 4000,
      ...period,
    });
    const ids = [root.id, child1.id, child2.id];
    const err = await captureAppError(() => service.reserve(root.id, 1000));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "employee",
      scopeId: root.scopeId,
      availableRu: 0,
      requestedRu: 1000,
    });
    const after = await ds.query(
      `SELECT "id", "reserved"::text, "settled"::text FROM "budget_allocation"
        WHERE "id" = ANY($1::uuid[]) ORDER BY "id"`,
      [ids],
    );
    expect(after.map((r: { reserved: string }) => Number(r.reserved))).toEqual([
      0, 0, 0,
    ]);
    expect(after.map((r: { settled: string }) => Number(r.settled))).toEqual([
      0, 0, 0,
    ]);

    const full = await captureAppError(() =>
      service.createAllocation({
        scope: "clone",
        scopeId: randomUUID(),
        parentId: root.id,
        amountRu: 1,
        ...period,
      }),
    );
    expect(full.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED");
    expect(full.params).toMatchObject({ availableRu: 0, requestedRu: 1 });
  });

  it("child 剩余可分配额 = amount_ru - reserved - settled - childrenSum（create 口径）", async () => {
    const period = activePeriod();
    const root = await service.createAllocation({
      scope: "employee",
      scopeId: randomUUID(),
      amountRu: 1000,
      ...period,
    });
    await service.reserve(root.id, 200);
    const over = await captureAppError(() =>
      service.createAllocation({
        scope: "clone",
        scopeId: randomUUID(),
        parentId: root.id,
        amountRu: 801,
        ...period,
      }),
    );
    expect(over.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED");
    expect(over.params).toMatchObject({ requestedRu: 801, availableRu: 800 });
    await expect(
      service.createAllocation({
        scope: "clone",
        scopeId: randomUUID(),
        parentId: root.id,
        amountRu: 800,
        ...period,
      }),
    ).resolves.toMatchObject({ amountRu: 800 });
    const blocked = await captureAppError(() => service.reserve(root.id, 1));
    expect(blocked.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect(blocked.params).toMatchObject({
      layer: "employee_budget",
      scope: "employee",
      availableRu: 0,
    });
  });

  it("祖父层不足：409 EMPLOYEE_BUDGET_EXHAUSTED 归一闸层 employee_budget，全部层回滚零变化", async () => {
    const chain = await createChain(service, [1000, 890, 780, 670]);
    await service.reserve(chain.run.id, 100);
    const before = await ds.query(
      `SELECT "id", "reserved"::text, "settled"::text FROM "budget_allocation"
        WHERE "id" = ANY($1::uuid[]) ORDER BY "id"`,
      [[chain.employee.id, chain.clone.id, chain.workItem.id, chain.run.id]],
    );

    const err = await captureAppError(() => service.reserve(chain.run.id, 20));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "employee",
      scopeId: chain.employee.scopeId,
      availableRu: 10,
      requestedRu: 20,
    });
    const after = await ds.query(
      `SELECT "id", "reserved"::text, "settled"::text FROM "budget_allocation"
        WHERE "id" = ANY($1::uuid[]) ORDER BY "id"`,
      [[chain.employee.id, chain.clone.id, chain.workItem.id, chain.run.id]],
    );
    expect(after).toEqual(before);
  });

  it("20 并发 reserve 同一叶（余额只够 10）：恰好 10 成功 / 10 409，且 reserved+settled<=amount_ru", async () => {
    const chain = await createChain(service, [1000, 500, 300, 10]);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => service.reserve(chain.run.id, 1)),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(10);
    expect(rejected).toHaveLength(10);
    for (const r of rejected) {
      expect((r.reason as AppError).errorCode).toBe(
        "EMPLOYEE_BUDGET_EXHAUSTED",
      );
    }
    const rows = await ds.query(
      `SELECT "reserved"::text AS "reserved", "settled"::text AS "settled",
              "amount_ru"::text AS "amount_ru"
         FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])`,
      [[chain.employee.id, chain.clone.id, chain.workItem.id, chain.run.id]],
    );
    for (const row of rows) {
      expect(Number(row.reserved)).toBe(10);
      expect(Number(row.settled)).toBe(0);
      expect(Number(row.reserved) + Number(row.settled)).toBeLessThanOrEqual(
        Number(row.amount_ru),
      );
    }
  });

  it("settle/release：只动本层；超额 409 EMPLOYEE_BUDGET_INVALID", async () => {
    const chain = await createChain(service, [10000, 5000, 2000, 1000]);
    await service.reserve(chain.run.id, 100);

    const settled = await service.settle(chain.run.id, 40);
    expect(settled.reserved).toBe(60);
    expect(settled.settled).toBe(40);
    expect(await reservedOf(ds, chain.clone.id)).toBe("100.0000");
    const events = (await ds.query(
      `SELECT "scope", "scope_id" AS "scopeId", "work_item_id" AS "workItemId",
              "amount_ru"::text AS "amountRu", "dedupe_key" AS "dedupeKey"
         FROM "employee_cost_event" WHERE "scope_id" = $1::uuid`,
      [chain.run.scopeId],
    )) as Array<Record<string, string>>;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      scope: "run",
      workItemId: chain.workItem.scopeId,
      amountRu: "40.0000",
    });
    expect(String(events[0].dedupeKey)).toContain(chain.run.id);

    const overSettle = await captureAppError(() =>
      service.settle(chain.run.id, 999),
    );
    expect(overSettle.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(overSettle.params).toMatchObject({
      detail: "settle exceeds reserved",
    });

    const released = await service.release(chain.run.id, 10);
    expect(released.reserved).toBe(50);
    expect(released.settled).toBe(40);
    expect(await reservedOf(ds, chain.clone.id)).toBe("100.0000");

    const overRelease = await captureAppError(() =>
      service.release(chain.run.id, 999),
    );
    expect(overRelease.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");

    const missing = await captureAppError(() =>
      service.getAllocation(randomUUID()),
    );
    expect(missing.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND");
    expect(missing.getStatus()).toBe(404);
  });

  it("列表/详情/active：分页正确，active=true 排除过期 period", async () => {
    const scopeId = randomUUID();
    const a = await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 1,
      ...activePeriod(),
    });
    await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 2,
      periodStart: new Date(NOW - 2 * DAY).toISOString(),
      periodEnd: new Date(NOW + 2 * DAY).toISOString(),
    });
    await service.createAllocation({
      scope: "employee",
      scopeId,
      amountRu: 3,
      ...expiredPeriod(),
    });

    const p1 = await service.list({ scopeId, page: 1, pageSize: 2 });
    expect(p1.total).toBe(3);
    expect(p1.data).toHaveLength(2);
    expect(p1.page).toBe(1);
    expect(p1.pageSize).toBe(2);
    const p2 = await service.list({ scopeId, page: 2, pageSize: 2 });
    expect(p2.data).toHaveLength(1);
    const activeOnly = await service.list({ scopeId, active: true });
    expect(activeOnly.total).toBe(2);
    const detail = await service.getAllocation(a.id);
    expect(detail).toMatchObject({ id: a.id, scope: "employee", amountRu: 1 });
  });

  it("HTTP：201 创建 → 400 错级 → 409 重复 → 200 reserve → 404 详情 → 403 非 ADMIN", async () => {
    const server = httpApp.getHttpServer();
    const scopeId = randomUUID();
    const period = activePeriod();
    const created = await request(server)
      .post("/api/employee-budget-allocations")
      .send({ scope: "employee", scopeId, amountRu: 1000, ...period })
      .expect(201);
    expect(created.body).toMatchObject({
      scope: "employee",
      scopeId,
      amountRu: 1000,
      reserved: 0,
      settled: 0,
    });

    const bad = await request(server)
      .post("/api/employee-budget-allocations")
      .send({
        scope: "work_item",
        scopeId: randomUUID(),
        parentId: created.body.id,
        amountRu: 1,
        ...period,
      })
      .expect(400);
    expect(bad.body.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");

    const dup = await request(server)
      .post("/api/employee-budget-allocations")
      .send({ scope: "employee", scopeId, amountRu: 1000, ...period })
      .expect(409);
    expect(dup.body.errorCode).toBe("EMPLOYEE_BUDGET_ALREADY_ALLOCATED");

    const reserved = await request(server)
      .post(`/api/employee-budget-allocations/${created.body.id}/reserve`)
      .send({ amountRu: 5 })
      .expect(200);
    expect(reserved.body.reserved).toBe(5);

    await request(server)
      .get(`/api/employee-budget-allocations/${created.body.id}`)
      .expect(200);
    await request(server)
      .get(`/api/employee-budget-allocations/${randomUUID()}`)
      .expect(404);
    await request(server)
      .get("/api/employee-budget-allocations")
      .query({ scopeId, active: true })
      .expect(200);
    await request(server)
      .get("/api/employee-budget-allocations")
      .set("x-test-role", "user")
      .expect(403);
  });
});
