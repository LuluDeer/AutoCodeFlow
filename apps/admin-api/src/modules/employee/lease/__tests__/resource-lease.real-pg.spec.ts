/**
 * P2-B · 资源租约 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真迁移 DDL + 真 service；无 Nest/HTTP 层）。
 *
 * 验收任务书 §6 租约四例：
 *  - A 持有 → B acquire 409 且带 holderRunId=A；A 续租成功；
 *  - 过期后 B acquire 成功且 token 更大；
 *  - A 用旧 token 条件写 0 行 / `assertFencingToken` 409 FENCED；
 *  - release 幂等、错误 token 409、token 跨删除单调。
 *
 * ## 隔离手段
 *
 * 建独立 schema `lease_<runId>`，连接以 `search_path=<schema>,public` 打头；
 * 只跑迁移 234 的 DDL，结束 `DROP SCHEMA … CASCADE`。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && DB_HOST=127.0.0.1 \
 *     npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand resource-lease
 *
 * 无 `DB_HOST` 自动 skip（普通 `npm test` 不连库）。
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
import { CreateResourceLease1790000000234 } from "../../../../migrations/1790000000234-CreateResourceLease";
import { Task } from "../../../task/entities/task.entity";
import { TaskService } from "../../../task/task.service";
import { Project } from "../../../project/project.entity";
import { Application } from "../../../application/entities/application.entity";
import { EmployeeLeaseModule } from "../employee-lease.module";
import { EmployeeLeaseService } from "../employee-lease.service";
import { ResourceLease } from "../entities/resource-lease.entity";
import { unwrapQueryRows } from "../lease.util";

jest.setTimeout(120_000);

function readRootEnv(): Record<string, string> {
  // 本文件在 src/modules/employee/lease/__tests__ 下，比 employee/__tests__
  // 的既有真 PG 夹具多一层，故需要 7 个 `..` 才回到仓库根。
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

/** 与仓内真 PG 夹具同门控：无 DB_HOST 自动 skip。 */
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `lease_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let service: EmployeeLeaseService;
let taskService: TaskService;
let httpModule: TestingModule;
let httpApp: INestApplication;

/** 测试用认证桩：x-test-role 缺省 admin；用于验证 RolesGuard 的 ADMIN 门。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = {
      id: 1,
      username: "lease-admin",
      email: "lease-admin@autoflow.local",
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
    // AppError 构造后原型指向 Nest 内置异常类，`instanceof AppError` 为
    // false；按稳定码字段识别。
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
      `本 spec 只允许连 autoflow / *_test 库（实际 ${DB.database}）：它会建独立 schema 并跑 DDL。`,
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
    entities: [Task, Project, Application],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();

  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await new CreateResourceLease1790000000234().up(qr);
  // P2-B-2：TaskService.patchTaskColumns 的真实行谓词需要 tasks 表。只建
  // 该私有方法实际触及的最小列集（id / name / deletedAt / updatedAt）。
  await qr.query(`
    CREATE TABLE "tasks" (
      "id" uuid PRIMARY KEY,
      "name" varchar(255) NOT NULL,
      "deletedAt" timestamptz NULL,
      "updatedAt" timestamptz NOT NULL DEFAULT now()
    )
  `);

  service = new EmployeeLeaseService(ds);
  // TaskService 全依赖太多；patchTaskColumns 只消费 taskRepo，其余位置传 null。
  taskService = new (
    TaskService as never as new (...args: unknown[]) => TaskService
  )(ds.getRepository(Task), ...Array(23).fill(null));

  httpModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [ResourceLease],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
      }),
      EmployeeLeaseModule,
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

describeWithPg("ResourceLease real PG（P2-B §4/§6）", () => {
  it("A 持有 → B acquire 409 且带 holder=A；A 续租成功（同 token）", async () => {
    const key = `task:${randomUUID()}`;
    const a = await service.acquire(key, "run-a", 120);
    expect(a).toMatchObject({
      resourceKey: key,
      holderRunId: "run-a",
      mode: "exclusive",
    });
    expect(a.fencingToken).toBeGreaterThan(0);

    const conflict = await captureAppError(() =>
      service.acquire(key, "run-b", 120),
    );
    expect(conflict.errorCode).toBe("RESOURCE_LEASE_CONFLICT");
    expect(conflict.getStatus()).toBe(409);
    expect(conflict.params).toMatchObject({
      resourceKey: key,
      holderRunId: "run-a",
    });
    expect(String(conflict.params?.expiresAt)).toContain("T");

    const renewed = await service.renew(a.id, a.fencingToken, 300);
    expect(renewed.id).toBe(a.id);
    expect(renewed.fencingToken).toBe(a.fencingToken);
    expect(new Date(renewed.expiresAt).getTime()).toBeGreaterThan(
      new Date(a.expiresAt).getTime(),
    );
  });

  it("过期后 B acquire 成功且 token 更大；A 旧 token 条件写 0 行 + 409 FENCED", async () => {
    const key = `task:${randomUUID()}`;
    const a = await service.acquire(key, "run-a", 120);

    // 让行过期：created_at 必须同步前移，否则 chk_resource_lease_ttl
    // （expires_at > created_at）会拒绝这次 UPDATE。
    await ds.query(
      `UPDATE "resource_lease"
          SET "created_at" = now() - interval '10 minutes',
              "expires_at" = now() - interval '1 second'
        WHERE "id" = $1`,
      [a.id],
    );

    const b = await service.acquire(key, "run-b", 120);
    expect(b.holderRunId).toBe("run-b");
    expect(b.fencingToken).toBeGreaterThan(a.fencingToken);

    const stale = await captureAppError(() =>
      service.assertFencingToken(key, a.fencingToken),
    );
    expect(stale.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(stale.getStatus()).toBe(409);

    // 直接验证契约里的条件写：旧 token 的 WHERE 命中 0 行。
    const rows = unwrapQueryRows(
      await ds.query(
        `UPDATE "resource_lease"
          SET "updated_at" = now()
        WHERE "resource_key" = $1 AND "fencing_token" = $2
        RETURNING "id"`,
        [key, a.fencingToken],
      ),
    );
    expect(rows).toHaveLength(0);

    await expect(
      service.assertFencingToken(key, b.fencingToken),
    ).resolves.toBeUndefined();
  });

  it("renew：错误 token / 已过期 → 409 FENCED；行不存在 → 404 NOT_FOUND", async () => {
    const key = `task:${randomUUID()}`;
    const a = await service.acquire(key, "run-a", 120);

    const wrong = await captureAppError(() =>
      service.renew(a.id, a.fencingToken + 1, 120),
    );
    expect(wrong.errorCode).toBe("RESOURCE_LEASE_FENCED");

    await ds.query(
      `UPDATE "resource_lease"
          SET "created_at" = now() - interval '10 minutes',
              "expires_at" = now() - interval '1 second'
        WHERE "id" = $1`,
      [a.id],
    );
    const expired = await captureAppError(() =>
      service.renew(a.id, a.fencingToken, 120),
    );
    expect(expired.errorCode).toBe("RESOURCE_LEASE_FENCED");

    const missing = await captureAppError(() =>
      service.renew(randomUUID(), 1, 120),
    );
    expect(missing.errorCode).toBe("RESOURCE_LEASE_NOT_FOUND");
    expect(missing.getStatus()).toBe(404);
  });

  it("release：错误 token 409 且不删行；正确 token 删除；重复释放幂等", async () => {
    const key = `task:${randomUUID()}`;
    const a = await service.acquire(key, "run-a", 120);

    const wrong = await captureAppError(() =>
      service.release(a.id, a.fencingToken + 1),
    );
    expect(wrong.errorCode).toBe("RESOURCE_LEASE_FENCED");
    expect(
      await ds.query(`SELECT "id" FROM "resource_lease" WHERE "id" = $1`, [
        a.id,
      ]),
    ).toHaveLength(1);

    await service.release(a.id, a.fencingToken);
    expect(
      await ds.query(`SELECT "id" FROM "resource_lease" WHERE "id" = $1`, [
        a.id,
      ]),
    ).toHaveLength(0);

    // 重复释放：行已不存在 ⇒ 204 幂等（不抛错）。
    await expect(
      service.release(a.id, a.fencingToken),
    ).resolves.toBeUndefined();
  });

  it("token 跨 release 删除仍单调：counter 保留历史最大值", async () => {
    const key = `task:${randomUUID()}`;
    const first = await service.acquire(key, "run-a", 120);
    await service.release(first.id, first.fencingToken);
    const second = await service.acquire(key, "run-b", 120);

    expect(second.fencingToken).toBeGreaterThan(first.fencingToken);
    const counter = await ds.query(
      `SELECT "last_token" FROM "resource_lease_counter" WHERE "resource_key" = $1`,
      [key],
    );
    expect(Number(counter[0].last_token)).toBe(second.fencingToken);
  });

  it("并发 acquire 同一 key：恰好一个成功，另一个 409 CONFLICT", async () => {
    const key = `task:${randomUUID()}`;
    const results = await Promise.allSettled([
      service.acquire(key, "run-a", 120),
      service.acquire(key, "run-b", 120),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason as AppError;
    expect(reason).toBeInstanceOf(Error);
    expect(reason.errorCode).toBe("RESOURCE_LEASE_CONFLICT");
  });

  it("runFencedWrite 持有 advisory lock：接管 acquire 必须等到业务写结束", async () => {
    const key = `task:${randomUUID()}`;
    const a = await service.acquire(key, "run-a", 120);
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });

    const fenced = service.runFencedWrite(key, a.fencingToken, async () => {
      entered();
      await gate;
      return "written";
    });
    await started;

    let bSettled = false;
    const bPromise = service.acquire(key, "run-b", 120).finally(() => {
      bSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(bSettled).toBe(false);

    unblock();
    await expect(fenced).resolves.toBe("written");
    await expect(bPromise).rejects.toMatchObject({
      errorCode: "RESOURCE_LEASE_CONFLICT",
    });
    await service.release(a.id, a.fencingToken);
    const c = await service.acquire(key, "run-c", 120);
    expect(c.fencingToken).toBeGreaterThan(a.fencingToken);
  });

  it("P2-B-2 TaskService.patchTaskColumns：当前 token 命中；旧 token 0 行且名称不变", async () => {
    const taskId = randomUUID();
    await ds.query(
      `INSERT INTO "tasks" ("id", "name", "deletedAt", "updatedAt")
       VALUES ($1, 'before', NULL, now())`,
      [taskId],
    );
    const key = `task:${taskId}`;
    const patchTaskColumns = (
      taskService as unknown as {
        patchTaskColumns: (
          id: string,
          patch: Record<string, unknown>,
          expectedVersionMs: number | null,
          fencingToken?: string,
        ) => Promise<boolean>;
      }
    ).patchTaskColumns.bind(taskService);

    const a = await service.acquire(key, "task-a", 120);
    await expect(
      patchTaskColumns(
        taskId,
        { name: "after-a" },
        null,
        String(a.fencingToken),
      ),
    ).resolves.toBe(true);
    expect(
      (
        await ds.query(`SELECT "name" FROM "tasks" WHERE "id" = $1`, [taskId])
      )[0].name,
    ).toBe("after-a");

    await service.release(a.id, a.fencingToken);
    const b = await service.acquire(key, "task-b", 120);
    expect(b.fencingToken).toBeGreaterThan(a.fencingToken);

    // 旧 token A：EXISTS 谓词 0 行 ⇒ patchTaskColumns false，库里名称不变。
    await expect(
      patchTaskColumns(taskId, { name: "stale" }, null, String(a.fencingToken)),
    ).resolves.toBe(false);
    expect(
      (
        await ds.query(`SELECT "name" FROM "tasks" WHERE "id" = $1`, [taskId])
      )[0].name,
    ).toBe("after-a");

    // 新 holder B 的 token 命中。
    await expect(
      patchTaskColumns(
        taskId,
        { name: "after-b" },
        null,
        String(b.fencingToken),
      ),
    ).resolves.toBe(true);
    expect(
      (
        await ds.query(`SELECT "name" FROM "tasks" WHERE "id" = $1`, [taskId])
      )[0].name,
    ).toBe("after-b");
  });

  it("HTTP：ADMIN 创建 201 → 他人 409（含 holder）→ renew 200 → DELETE 204 幂等", async () => {
    const server = httpApp.getHttpServer();
    const key = `task:${randomUUID()}`;

    const created = await request(server)
      .post("/api/employee-resource-leases")
      .send({ resourceKey: key, holderRunId: "http-a", ttlSeconds: 120 })
      .expect(201);
    expect(created.body).toMatchObject({
      resourceKey: key,
      holderRunId: "http-a",
      mode: "exclusive",
    });
    expect(created.body.fencingToken).toBeGreaterThan(0);

    const conflict = await request(server)
      .post("/api/employee-resource-leases")
      .send({ resourceKey: key, holderRunId: "http-b", ttlSeconds: 120 })
      .expect(409);
    expect(conflict.body.errorCode).toBe("RESOURCE_LEASE_CONFLICT");
    expect(conflict.body.params).toMatchObject({
      resourceKey: key,
      holderRunId: "http-a",
    });

    const renewed = await request(server)
      .post(`/api/employee-resource-leases/${created.body.id}/renew`)
      .send({ fencingToken: created.body.fencingToken, ttlSeconds: 300 })
      .expect(200);
    expect(renewed.body.fencingToken).toBe(created.body.fencingToken);

    await request(server)
      .delete(`/api/employee-resource-leases/${created.body.id}`)
      .set("x-fencing-token", String(created.body.fencingToken))
      .expect(204);
    // 重复释放：204 幂等。
    await request(server)
      .delete(`/api/employee-resource-leases/${created.body.id}`)
      .set("x-fencing-token", String(created.body.fencingToken))
      .expect(204);

    // 重新 acquire 后旧/错误 token 释放 ⇒ 409 FENCED。
    const reAcquired = await request(server)
      .post("/api/employee-resource-leases")
      .send({ resourceKey: key, holderRunId: "http-b", ttlSeconds: 120 })
      .expect(201);
    const wrong = await request(server)
      .delete(`/api/employee-resource-leases/${reAcquired.body.id}`)
      .set("x-fencing-token", "999999")
      .expect(409);
    expect(wrong.body.errorCode).toBe("RESOURCE_LEASE_FENCED");
  });

  it("HTTP：非 ADMIN 403；缺 resourceKey 400 VALIDATION_FAILED", async () => {
    const server = httpApp.getHttpServer();
    await request(server)
      .post("/api/employee-resource-leases")
      .set("x-test-role", "user")
      .send({ resourceKey: "task:http-role", holderRunId: "http-a" })
      .expect(403);

    const invalid = await request(server)
      .post("/api/employee-resource-leases")
      .send({ holderRunId: "http-a" })
      .expect(400);
    expect(invalid.body.errorCode).toBe("VALIDATION_FAILED");
  });
});
