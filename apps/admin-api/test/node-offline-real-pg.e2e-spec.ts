/**
 * R361 契约 §2.1：`POST /api/nodes/:id/offline` —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest HTTP）。
 *
 * 被测对象：`NodeController` / `NodeService.markOfflineForOwner`
 * （`POST /api/nodes/:id/offline`），以及迁移 211 真 DDL 上的 `node` 行状态。
 *
 * ## 为什么必须真 PG
 *
 * 本端点的契约全部落在**条件写 + 0 行读回**上：
 *  - `online → offline` 必须是 `WHERE id + owner_user_id + status='online'` 的
 *    条件写（内存替身证明不了「别人的节点写不到」）；
 *  - `offline` 幂等必须**零写入**（`last_heartbeat_at` / `updated_at` 不前进）；
 *  - 跨用户/不存在统一 422（不泄露归属），orphaned/revoked → 400。
 * 这些只有真行 + 真 SQL 才能坐实。
 *
 * ## 隔离
 *
 * 与 `node-registration-real-pg.e2e-spec.ts` 同口径：独立 schema
 * `r361off_<runId>`、`search_path=<schema>`、真迁移 209/211/212、结束
 * `DROP SCHEMA … CASCADE`。只允许连 `*_test` 库。
 *
 * ## 覆盖（契约 §2.1「真 PG」）
 *
 * ① 注册 → 心跳 → 下线：200 且 DB `status='offline'`；`owner_user_id` /
 *    `machine_token_hash` / `capability_profile` / `last_heartbeat_at` 不变；
 *    再心跳回到 `online`（offline 是可逆的心跳标记，不是终态）。
 * ② 他人下线：422 `RELATED_RESOURCE_NOT_FOUND`，行状态与归属不变；
 *    不存在的 id 同为 422（不泄露归属/存在性）。
 * ③ offline 重复调用幂等：200 返回同一行，DB `last_heartbeat_at` /
 *    `updated_at` 不再前进（零写入）。
 * ④ orphaned / revoked → 400 `VALIDATION_FAILED`，detail 含当前状态，行不变。
 * ⑤ 响应不含 `machineTokenHash`；未认证 401。
 */
import { createHash, randomUUID } from "node:crypto";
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

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../src/migrations/1790000000212-CreateAuditAction";
import { AddNodePairingAndCommandSurface1790000000426 } from "../src/migrations/1790000000426-AddNodePairingAndCommandSurface";
import { Node } from "../src/modules/node/entities/node.entity";
import { NodeModule } from "../src/modules/node/node.module";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

// ── 连接参数（与 node-registration-real-pg.e2e-spec.ts 同口径）──────────────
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
const SCHEMA = `r361off_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

const USER_ADMIN = 1;
const USER_ALICE = 2;
const USER_BOB = 3;

/** 测试认证桩：`x-test-role` 决定角色、`x-test-user-id` 决定主体；真实 RolesGuard 生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    const id = Number(req.headers["x-test-user-id"] ?? USER_ADMIN);
    req.user = {
      id,
      username: `r361-u${id}`,
      email: `r361-u${id}@autoflow.local`,
      role: role === "admin" ? "admin" : "user",
      isActive: true,
    };
    return true;
  },
};

const asUser = (req: request.Test, id: number): request.Test =>
  req.set("x-test-role", "user").set("x-test-user-id", String(id));

const asAdmin = (req: request.Test): request.Test =>
  req.set("x-test-role", "admin").set("x-test-user-id", String(USER_ADMIN));

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

function registerNode(
  userId: number,
  body: Record<string, unknown>,
): request.Test {
  return asUser(
    request(app.getHttpServer()).post("/api/nodes/register").send(body),
    userId,
  );
}

function heartbeatNode(
  userId: number,
  nodeId: string,
  body: Record<string, unknown> = {},
): request.Test {
  return asUser(
    request(app.getHttpServer())
      .post(`/api/nodes/${nodeId}/heartbeat`)
      .send(body),
    userId,
  );
}

function offlineNode(userId: number, nodeId: string): request.Test {
  return asUser(
    request(app.getHttpServer()).post(`/api/nodes/${nodeId}/offline`),
    userId,
  );
}

async function readRow(nodeId: string): Promise<any | undefined> {
  const rows = (await exec(
    `SELECT "status", "owner_user_id", "machine_token_hash",
            "capability_profile", "last_heartbeat_at", "updated_at"
       FROM "node" WHERE "id" = $1`,
    [nodeId],
  )) as any[];
  return rows[0];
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
    extra: { max: 4, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);

  // 前置表（只作 FK 目标，形状按真实主键）。
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL)`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );

  // 真迁移：209（employee/employee_version）→ 211（node 等四表）→ 212（audit_action）。
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
  await new CreateAuditAction1790000000212().up(qr);
  await new AddNodePairingAndCommandSurface1790000000426().up(qr);

  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES
       (${USER_ADMIN}, 'r361-u1'),
       (${USER_ALICE}, 'r361-u2'),
       (${USER_BOB}, 'r361-u3')`,
  );

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [Node],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      NodeModule,
    ],
    providers: [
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
});

afterAll(async () => {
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

describe("R361 节点主动下线（真实 PG · 真 Nest HTTP）", () => {
  it("① 注册 → 心跳 → 下线：200 offline，归属/凭据/心跳时间不变；再心跳回 online", async () => {
    const created = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-off-1",
      machineToken: "alice-offline-token",
      clientVersion: "1.0.0",
    }).expect(201);
    const nodeId = created.body.id as string;

    // 心跳一次，制造可观察的 last_heartbeat_at 事实。
    await heartbeatNode(USER_ALICE, nodeId, { clientVersion: "1.0.1" }).expect(
      200,
    );
    const before = await readRow(nodeId);

    const res = await offlineNode(USER_ALICE, nodeId).expect(200);
    expect(res.body).toMatchObject({
      id: nodeId,
      status: "offline",
      ownerUserId: USER_ALICE,
      capabilityProfile: "personal",
    });
    expect(res.body.machineTokenHash).toBeUndefined();
    expect(res.body.machineToken).toBeUndefined();

    const after = await readRow(nodeId);
    expect(after.status).toBe("offline");
    // 下线是心跳语义：不改归属、不轮换凭据、不伪造心跳时间。
    expect(after.owner_user_id).toBe(before.owner_user_id);
    expect(after.machine_token_hash).toBe(before.machine_token_hash);
    expect(after.machine_token_hash).toBe(sha256("alice-offline-token"));
    expect(after.capability_profile).toBe("personal");
    expect(new Date(after.last_heartbeat_at).getTime()).toBe(
      new Date(before.last_heartbeat_at).getTime(),
    );

    // offline 不是终态：心跳回 online。
    const back = await heartbeatNode(USER_ALICE, nodeId).expect(200);
    expect(back.body.status).toBe("online");
    const online = await readRow(nodeId);
    expect(online.status).toBe("online");
    expect(new Date(online.last_heartbeat_at).getTime()).toBeGreaterThan(
      new Date(before.last_heartbeat_at).getTime(),
    );
  });

  it("② 他人下线 422 且行不变；不存在 id 同为 422（不泄露归属/存在性）", async () => {
    const created = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-off-owned",
      machineToken: "alice-owned-token",
    }).expect(201);
    const nodeId = created.body.id as string;
    const before = await readRow(nodeId);

    const cross = await offlineNode(USER_BOB, nodeId).expect(422);
    expect(cross.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const missing = await offlineNode(USER_BOB, randomUUID()).expect(422);
    expect(missing.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const after = await readRow(nodeId);
    expect(after.status).toBe("online");
    expect(after.owner_user_id).toBe(USER_ALICE);
    expect(new Date(after.updated_at).getTime()).toBe(
      new Date(before.updated_at).getTime(),
    );
  });

  it("③ offline 重复调用幂等：200 同一行，last_heartbeat_at / updated_at 不再前进", async () => {
    const created = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-off-idem",
      machineToken: "alice-idem-token",
    }).expect(201);
    const nodeId = created.body.id as string;

    const first = await offlineNode(USER_ALICE, nodeId).expect(200);
    expect(first.body.status).toBe("offline");
    const snapshot = await readRow(nodeId);

    const second = await offlineNode(USER_ALICE, nodeId).expect(200);
    expect(second.body).toMatchObject({ id: nodeId, status: "offline" });

    const after = await readRow(nodeId);
    // 幂等分支零写入：两条时间戳都不得前进。
    expect(new Date(after.last_heartbeat_at).getTime()).toBe(
      new Date(snapshot.last_heartbeat_at).getTime(),
    );
    expect(new Date(after.updated_at).getTime()).toBe(
      new Date(snapshot.updated_at).getTime(),
    );
    expect(after.owner_user_id).toBe(USER_ALICE);
  });

  it("④ orphaned / revoked → 400 VALIDATION_FAILED（detail 含状态），行不变", async () => {
    const orphanTarget = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-off-orphan",
      machineToken: "alice-orphan-token",
    }).expect(201);
    await asAdmin(
      request(app.getHttpServer()).post(
        `/api/nodes/${orphanTarget.body.id}/orphaned`,
      ),
    ).expect(200);

    const orphanRes = await offlineNode(
      USER_ALICE,
      orphanTarget.body.id,
    ).expect(400);
    expect(orphanRes.body.errorCode).toBe("VALIDATION_FAILED");
    expect(String(orphanRes.body.params?.detail)).toContain("orphaned");
    expect((await readRow(orphanTarget.body.id)).status).toBe("orphaned");

    const revokeTarget = await registerNode(USER_BOB, {
      deviceFingerprint: "fp-off-revoked",
      machineToken: "bob-revoked-token",
    }).expect(201);
    await asAdmin(
      request(app.getHttpServer()).post(
        `/api/nodes/${revokeTarget.body.id}/revoke`,
      ),
    ).expect(200);

    const revokeRes = await offlineNode(USER_BOB, revokeTarget.body.id).expect(
      400,
    );
    expect(revokeRes.body.errorCode).toBe("VALIDATION_FAILED");
    expect(String(revokeRes.body.params?.detail)).toContain("revoked");
    const revokedRow = await readRow(revokeTarget.body.id);
    expect(revokedRow.status).toBe("revoked");
    expect(revokedRow.machine_token_hash).toBe(sha256("bob-revoked-token"));
  });

  it("⑤ 未认证 401（类级 JwtAuthGuard，offline 不是公开面）", async () => {
    await request(app.getHttpServer())
      .post(`/api/nodes/${randomUUID()}/offline`)
      .expect(401);
  });
});
