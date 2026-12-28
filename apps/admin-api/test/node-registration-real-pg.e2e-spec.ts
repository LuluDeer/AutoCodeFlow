/**
 * R285-B · Phase 1 切片 4a：personal 节点注册与状态机 —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest HTTP）。
 *
 * 被测对象：
 *  - `NodeService` / `NodeController`（`POST /api/nodes/register`、
 *    `POST /api/nodes/:id/heartbeat`、`GET /api/nodes/mine`、
 *    `GET /api/nodes`、`POST /api/nodes/:id/orphaned`、
 *    `POST /api/nodes/:id/revoke`）；
 *  - 迁移 `1790000000211` 的 `node` 表、唯一索引 `uq_node_fingerprint` 与
 *    CHECK 约束（真 DDL 真执行）。
 *
 * ## 为什么必须真 PG
 *
 * 本切片的核心契约全部落在数据库侧：`uq_node_fingerprint` 的 23505 幂等重读、
 * 条件写（`WHERE status IN (...)`）的 0 行语义、`CHK` 对 personal 必须有主、
 * `machine_token_hash` 的持久化摘要。内存替身证明不了「同一个指纹并发注册只有
 * 一行」「不同 owner 抢不走设备」。故本 spec 在**独立 schema** 上跑真实迁移
 * 209/211/212，并用真 Nest HTTP 走完整请求链路。
 *
 * ## 隔离
 *
 * `autoflow_test` 是全仓 40+ e2e 共用的库。本 spec 建独立 schema
 * `r285node_<runId>`，连接 `search_path=<schema>`；前置表（users / executors /
 * agent_sessions）只作 FK 目标，`employee` / `employee_version` 由真实迁移 209
 * 建，`node` / `agent_thread` / `memory` / `employee_grant` 由真实 211 建，
 * `audit_action` 由真实 212 建。结束时 `DROP SCHEMA … CASCADE`。
 *
 * ## 覆盖（任务书 §4/§5）
 *
 * ① 注册落库：sha256(明文 token)、status=online、personal 属性、时间戳；响应不含
 *    machineTokenHash；`machineTokenHash` 客户端字段被 forbidNonWhitelisted 拒绝。
 * ② 同 owner 重复注册幂等：同一行、token 轮换、heartbeat 刷新。
 * ③ 不同 owner 同一指纹：409 RESOURCE_EXISTS，设备不被抢。
 * ④ 唯一索引：`pg_indexes` 为 UNIQUE + 直接 INSERT 撞 `uq_node_fingerprint` 23505。
 * ⑤ 并发同 owner 双注册：两次 201、同一 id、只有一行。
 * ⑥ 心跳：owner 可续命；跨用户/不存在/已 orphaned/已 revoked 统一 422 不泄露。
 * ⑦ 状态机：online/offline → orphaned → revoked；revoked 不可恢复；0 行可解释。
 * ⑧ 权限：`GET /nodes`、orphaned、revoke ADMIN-only（普通用户 403）。
 * ⑨ `GET /nodes/mine` 只返回当前用户；`GET /nodes` 返回全部。
 * ⑩ `markOffline` service 方法：online→offline 条件写，重复调用 400。
 * ⑪ stand-alone 装配：`TypeOrmModule.forRoot(...) + NodeModule` 直接可用（本 spec
 *    的 TestingModule 就是这种形态，仅 override 了 JwtAuthGuard）。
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
import { NodeService } from "../src/modules/node/node.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

// ── 连接参数（与 employee-grant-real-pg.e2e-spec.ts 同口径：只取 4 个键）────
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
const SCHEMA = `r285node_${RUN}`;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let nodeService: NodeService;

const USER_ADMIN = 1;
const USER_ALICE = 2;
const USER_BOB = 3;
const USER_CAROL = 4;
const USER_DAVE = 5;

/** 测试认证桩：`x-test-role` 决定角色、`x-test-user-id` 决定主体；真实 RolesGuard 生效。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const role = req.headers["x-test-role"];
    if (!role) throw new UnauthorizedException();
    const id = Number(req.headers["x-test-user-id"] ?? USER_ADMIN);
    req.user = {
      id,
      username: `r285-u${id}`,
      email: `r285-u${id}@autoflow.local`,
      role: role === "admin" ? "admin" : "user",
      isActive: true,
    };
    return true;
  },
};

const asUser = (req: any, id: number): any =>
  req.set("x-test-role", "user").set("x-test-user-id", String(id));
const asAdmin = (req: any): any =>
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
       (${USER_ADMIN}, 'r285-u1'),
       (${USER_ALICE}, 'r285-u2'),
       (${USER_BOB}, 'r285-u3'),
       (${USER_CAROL}, 'r285-u4'),
       (${USER_DAVE}, 'r285-u5')`,
  );

  // stand-alone 装配：只 import TypeOrmModule.forRoot + NodeModule（任务书 §2）。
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
  // 与 main.ts 同口径：whitelist + forbidNonWhitelisted（客户端传 machineTokenHash
  // 这类未声明字段必须 400，而不是被静默接受）。
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();

  nodeService = moduleRef.get(NodeService);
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

describe("R285-B personal 节点注册与状态机（真实 PG · 真 Nest HTTP）", () => {
  it("① 注册：201 落 online personal 行，存 sha256(明文 token)，响应不含 hash", async () => {
    const res = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-alice-1",
      machineToken: "alice-secret-token",
      clientVersion: "1.0.0",
    }).expect(201);

    expect(res.body).toMatchObject({
      deviceFingerprint: "fp-alice-1",
      ownerUserId: USER_ALICE,
      capabilityProfile: "personal",
      assetOwnership: "personal",
      status: "online",
      clientVersion: "1.0.0",
    });
    expect(res.body.machineTokenHash).toBeUndefined();
    expect(res.body.machineToken).toBeUndefined();
    expect(res.body.lastHeartbeatAt).toBeTruthy();

    const rows = (await exec(
      `SELECT "owner_user_id", "status", "machine_token_hash", "capability_profile",
              "asset_ownership", "client_version", "last_heartbeat_at",
              "created_at", "updated_at"
         FROM "node" WHERE "id" = $1`,
      [res.body.id],
    )) as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].owner_user_id).toBe(USER_ALICE);
    expect(rows[0].status).toBe("online");
    expect(rows[0].machine_token_hash).toBe(sha256("alice-secret-token"));
    expect(rows[0].machine_token_hash).not.toBe("alice-secret-token");
    expect(rows[0].capability_profile).toBe("personal");
    expect(rows[0].asset_ownership).toBe("personal");
    expect(rows[0].client_version).toBe("1.0.0");
    expect(rows[0].last_heartbeat_at).not.toBeNull();
    expect(rows[0].created_at).not.toBeNull();
    expect(rows[0].updated_at).not.toBeNull();
  });

  it("①b 客户端传 machineTokenHash 被 forbidNonWhitelisted 拒绝（不接受 hash 冒充）", async () => {
    await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-forbid-hash",
      machineToken: "plain-token",
      machineTokenHash: sha256("fake"),
    }).expect(400);

    const rows = (await exec(
      `SELECT count(*)::int AS n FROM "node" WHERE "device_fingerprint" = $1`,
      ["fp-forbid-hash"],
    )) as { n: number }[];
    expect(rows[0].n).toBe(0);
  });

  it("② 同 owner 重复注册：复用同一行、token 轮换、状态回 online、心跳刷新", async () => {
    const first = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-idem",
      machineToken: "token-v1",
      clientVersion: "1.0.0",
    }).expect(201);

    // 模拟下线 + 旧心跳/旧 updated_at，验证重复注册会刷新两者。
    await exec(
      `UPDATE "node"
          SET "status" = 'offline',
              "last_heartbeat_at" = now() - interval '1 hour',
              "updated_at" = now() - interval '1 hour'
        WHERE "id" = $1`,
      [first.body.id],
    );

    const second = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-idem",
      machineToken: "token-v2",
      clientVersion: "2.0.0",
    }).expect(201);

    expect(second.body.id).toBe(first.body.id);
    const count = (await exec(
      `SELECT count(*)::int AS n FROM "node" WHERE "device_fingerprint" = $1`,
      ["fp-idem"],
    )) as { n: number }[];
    expect(count[0].n).toBe(1);

    const rows = (await exec(
      `SELECT "status", "machine_token_hash", "client_version", "last_heartbeat_at", "updated_at"
         FROM "node" WHERE "id" = $1`,
      [first.body.id],
    )) as any[];
    expect(rows[0].status).toBe("online");
    expect(rows[0].machine_token_hash).toBe(sha256("token-v2"));
    expect(rows[0].machine_token_hash).not.toBe(sha256("token-v1"));
    expect(rows[0].client_version).toBe("2.0.0");
    expect(new Date(rows[0].last_heartbeat_at).getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
    // 重复注册必须刷新 updated_at（实体 @UpdateDateColumn；夹具先把它置为一小时前）。
    expect(new Date(rows[0].updated_at).getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  it("③ 不同 owner 同一指纹：409 RESOURCE_EXISTS，设备不被抢、token 不被轮换", async () => {
    const ownerRow = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-owned",
      machineToken: "alice-token",
    }).expect(201);

    const res = await registerNode(USER_BOB, {
      deviceFingerprint: "fp-owned",
      machineToken: "bob-token",
    }).expect(409);
    expect(res.body.errorCode).toBe("RESOURCE_EXISTS");

    const rows = (await exec(
      `SELECT "owner_user_id", "machine_token_hash" FROM "node" WHERE "id" = $1`,
      [ownerRow.body.id],
    )) as any[];
    expect(rows[0].owner_user_id).toBe(USER_ALICE);
    expect(rows[0].machine_token_hash).toBe(sha256("alice-token"));
  });

  it("④ 唯一索引：pg_indexes 为 UNIQUE，直接 INSERT 撞 uq_node_fingerprint（23505）", async () => {
    const indexes = (await exec(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = $1 AND indexname = 'uq_node_fingerprint'`,
      [SCHEMA],
    )) as { indexdef: string }[];
    expect(indexes).toHaveLength(1);
    expect(indexes[0].indexdef).toContain("CREATE UNIQUE INDEX");
    expect(indexes[0].indexdef).toContain("device_fingerprint");

    const existing = await registerNode(USER_CAROL, {
      deviceFingerprint: "fp-unique",
      machineToken: "carol-token",
    }).expect(201);

    let caught: (Error & { code?: string; constraint?: string }) | undefined;
    try {
      await ds.query(
        `INSERT INTO "node"
           ("device_fingerprint", "machine_token_hash", "owner_user_id", "status")
         VALUES ($1, $2, $3, 'online')`,
        ["fp-unique", sha256("other"), USER_DAVE],
      );
    } catch (err) {
      caught = err as Error & { code?: string; constraint?: string };
    }
    expect(caught).toBeDefined();
    expect(caught!.code).toBe("23505");
    expect(caught!.constraint).toBe("uq_node_fingerprint");

    const count = (await exec(
      `SELECT count(*)::int AS n FROM "node" WHERE "device_fingerprint" = $1`,
      ["fp-unique"],
    )) as { n: number }[];
    expect(count[0].n).toBe(1);
    expect(existing.body.status).toBe("online");
  });

  it("⑤ 并发同 owner 双注册：两次 201、同一 id、仅一行（23505 幂等重读）", async () => {
    const [a, b] = await Promise.all([
      registerNode(USER_DAVE, {
        deviceFingerprint: "fp-concurrent-same",
        machineToken: "dave-v1",
        clientVersion: "1.0.0",
      }),
      registerNode(USER_DAVE, {
        deviceFingerprint: "fp-concurrent-same",
        machineToken: "dave-v2",
        clientVersion: "2.0.0",
      }),
    ]);

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    const rows = (await exec(
      `SELECT count(*)::int AS n FROM "node" WHERE "device_fingerprint" = $1`,
      ["fp-concurrent-same"],
    )) as { n: number }[];
    expect(rows[0].n).toBe(1);
  });

  it("⑤b 并发不同 owner 抢同一指纹：恰好一个 201、一个 409，行归属唯一", async () => {
    const [a, b] = await Promise.all([
      registerNode(USER_ALICE, {
        deviceFingerprint: "fp-concurrent-race",
        machineToken: "alice-race",
      }),
      registerNode(USER_BOB, {
        deviceFingerprint: "fp-concurrent-race",
        machineToken: "bob-race",
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);

    const rows = (await exec(
      `SELECT "owner_user_id" FROM "node" WHERE "device_fingerprint" = $1`,
      ["fp-concurrent-race"],
    )) as { owner_user_id: number }[];
    expect(rows).toHaveLength(1);
    const winner = a.status === 201 ? USER_ALICE : USER_BOB;
    expect(rows[0].owner_user_id).toBe(winner);
  });

  // ── 心跳 ─────────────────────────────────────────────────────────────

  it("⑥ 心跳：owner 可把 offline 续成 online，刷新心跳/版本，不改 owner", async () => {
    const created = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-heartbeat",
      machineToken: "hb-token",
      clientVersion: "1.0.0",
    }).expect(201);
    await exec(`UPDATE "node" SET "status" = 'offline' WHERE "id" = $1`, [
      created.body.id,
    ]);

    const res = await heartbeatNode(USER_ALICE, created.body.id, {
      clientVersion: "4.5.6",
    }).expect(200);
    expect(res.body).toMatchObject({
      id: created.body.id,
      status: "online",
      ownerUserId: USER_ALICE,
      clientVersion: "4.5.6",
    });
    expect(res.body.machineTokenHash).toBeUndefined();

    const rows = (await exec(
      `SELECT "status", "owner_user_id", "client_version", "last_heartbeat_at"
         FROM "node" WHERE "id" = $1`,
      [created.body.id],
    )) as any[];
    expect(rows[0].status).toBe("online");
    expect(rows[0].owner_user_id).toBe(USER_ALICE);
    expect(rows[0].client_version).toBe("4.5.6");
    expect(new Date(rows[0].last_heartbeat_at).getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  it("⑥b 心跳跨用户/不存在/原状态不变：统一 422 RELATED_RESOURCE_NOT_FOUND（不泄露）", async () => {
    const created = await registerNode(USER_ALICE, {
      deviceFingerprint: "fp-heartbeat-denied",
      machineToken: "hb-denied-token",
    }).expect(201);
    await exec(`UPDATE "node" SET "status" = 'offline' WHERE "id" = $1`, [
      created.body.id,
    ]);

    const cross = await heartbeatNode(USER_BOB, created.body.id).expect(422);
    expect(cross.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const missing = await heartbeatNode(USER_BOB, randomUUID()).expect(422);
    expect(missing.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const rows = (await exec(
      `SELECT "status", "owner_user_id" FROM "node" WHERE "id" = $1`,
      [created.body.id],
    )) as any[];
    expect(rows[0].status).toBe("offline");
    expect(rows[0].owner_user_id).toBe(USER_ALICE);
  });

  it("⑥c 心跳不救 orphaned/revoked：422 且状态不被改写", async () => {
    const created = await registerNode(USER_CAROL, {
      deviceFingerprint: "fp-heartbeat-orphan",
      machineToken: "carol-hb",
    }).expect(201);

    await asAdmin(
      request(app.getHttpServer()).post(
        `/api/nodes/${created.body.id}/orphaned`,
      ),
    ).expect(200);

    const res = await heartbeatNode(USER_CAROL, created.body.id).expect(422);
    expect(res.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");
    const rows = (await exec(`SELECT "status" FROM "node" WHERE "id" = $1`, [
      created.body.id,
    ])) as { status: string }[];
    expect(rows[0].status).toBe("orphaned");
  });

  // ── 状态机 ───────────────────────────────────────────────────────────

  it("⑦ orphaned → revoked 条件写；revoked 不可恢复（重复吊销/再注册/心跳全拒绝）", async () => {
    const created = await registerNode(USER_CAROL, {
      deviceFingerprint: "fp-state",
      machineToken: "state-token",
    }).expect(201);

    const orphaned = await asAdmin(
      request(app.getHttpServer()).post(
        `/api/nodes/${created.body.id}/orphaned`,
      ),
    ).expect(200);
    expect(orphaned.body.status).toBe("orphaned");

    const orphanAgain = await asAdmin(
      request(app.getHttpServer()).post(
        `/api/nodes/${created.body.id}/orphaned`,
      ),
    ).expect(400);
    expect(orphanAgain.body.errorCode).toBe("VALIDATION_FAILED");
    expect(orphanAgain.body.params.detail).toContain("orphaned");

    const revoked = await asAdmin(
      request(app.getHttpServer()).post(`/api/nodes/${created.body.id}/revoke`),
    ).expect(200);
    expect(revoked.body.status).toBe("revoked");

    const revokeAgain = await asAdmin(
      request(app.getHttpServer()).post(`/api/nodes/${created.body.id}/revoke`),
    ).expect(400);
    expect(revokeAgain.body.errorCode).toBe("VALIDATION_FAILED");
    expect(revokeAgain.body.params.detail).toContain("revoked");

    const reRegister = await registerNode(USER_CAROL, {
      deviceFingerprint: "fp-state",
      machineToken: "state-token-2",
    }).expect(400);
    expect(reRegister.body.errorCode).toBe("VALIDATION_FAILED");

    const heartbeat = await heartbeatNode(USER_CAROL, created.body.id).expect(
      422,
    );
    expect(heartbeat.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");

    const rows = (await exec(
      `SELECT "status", "machine_token_hash" FROM "node" WHERE "id" = $1`,
      [created.body.id],
    )) as any[];
    expect(rows[0].status).toBe("revoked");
    // revoked 后 token 不被轮换：凭据随状态失活，行保持原摘要。
    expect(rows[0].machine_token_hash).toBe(sha256("state-token"));
  });

  it("⑦b markOffline（service）：online→offline 条件写；重复调用 400", async () => {
    const created = await registerNode(USER_DAVE, {
      deviceFingerprint: "fp-offline",
      machineToken: "offline-token",
    }).expect(201);

    const offline = await nodeService.markOffline(created.body.id);
    expect(offline.status).toBe("offline");
    expect(offline.ownerUserId).toBe(USER_DAVE);

    let caught: any;
    try {
      await nodeService.markOffline(created.body.id);
    } catch (err) {
      caught = err;
    }
    expect(caught?.errorCode).toBe("VALIDATION_FAILED");
    expect(caught?.getStatus()).toBe(400);

    const rows = (await exec(
      `SELECT "status", "owner_user_id" FROM "node" WHERE "id" = $1`,
      [created.body.id],
    )) as any[];
    expect(rows[0].status).toBe("offline");
    expect(rows[0].owner_user_id).toBe(USER_DAVE);
  });

  // ── 权限 / 读面 ───────────────────────────────────────────────────────

  it("⑧ 管理面 ADMIN-only：普通用户 GET /nodes、orphaned、revoke 全 403", async () => {
    const created = await registerNode(USER_DAVE, {
      deviceFingerprint: "fp-admin-only",
      machineToken: "admin-only-token",
    }).expect(201);

    await asUser(
      request(app.getHttpServer()).get("/api/nodes"),
      USER_DAVE,
    ).expect(403);
    await asUser(
      request(app.getHttpServer()).post(
        `/api/nodes/${created.body.id}/orphaned`,
      ),
      USER_DAVE,
    ).expect(403);
    await asUser(
      request(app.getHttpServer()).post(`/api/nodes/${created.body.id}/revoke`),
      USER_DAVE,
    ).expect(403);

    // 未认证：JwtAuthGuard 桩要求 x-test-role，缺头 → 401。
    await request(app.getHttpServer()).get("/api/nodes").expect(401);

    const rows = (await exec(`SELECT "status" FROM "node" WHERE "id" = $1`, [
      created.body.id,
    ])) as { status: string }[];
    expect(rows[0].status).toBe("online");
  });

  it("⑨ GET /nodes/mine 只返回当前用户；GET /nodes 返回全部", async () => {
    const daves = await registerNode(USER_DAVE, {
      deviceFingerprint: "fp-mine-dave",
      machineToken: "dave-mine",
    }).expect(201);

    const mine = await asUser(
      request(app.getHttpServer()).get("/api/nodes/mine"),
      USER_DAVE,
    ).expect(200);
    expect(Array.isArray(mine.body)).toBe(true);
    expect(mine.body.every((n: any) => n.ownerUserId === USER_DAVE)).toBe(true);
    expect(mine.body.map((n: any) => n.id)).toContain(daves.body.id);
    expect(mine.body.map((n: any) => n.id)).not.toContain(
      // Alice 的节点不在 Dave 的列表里。
      (
        await exec(
          `SELECT "id" FROM "node" WHERE "owner_user_id" = $1 LIMIT 1`,
          [USER_ALICE],
        )
      )[0].id,
    );

    const all = await asAdmin(
      request(app.getHttpServer()).get("/api/nodes"),
    ).expect(200);
    expect(Array.isArray(all.body)).toBe(true);
    const owners = new Set(all.body.map((n: any) => n.ownerUserId));
    expect(owners.has(USER_ALICE)).toBe(true);
    expect(owners.has(USER_DAVE)).toBe(true);
    expect(all.body.every((n: any) => n.machineTokenHash === undefined)).toBe(
      true,
    );
  });

  it("⑩ stand-alone 装配：NodeModule 导入即可拿到 service/controller（无 Audit/Employee 依赖）", () => {
    expect(nodeService).toBeInstanceOf(NodeService);
    expect(moduleRef.get(NodeService)).toBe(nodeService);
  });

  it("⑩b stand-alone 装配（无 override）：imports 仅 TypeOrmModule.forRoot + NodeModule 可 init", async () => {
    const standalone = await Test.createTestingModule({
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
          extra: { max: 2, options: `-c search_path=${SCHEMA}` },
        }),
        NodeModule,
      ],
    }).compile();
    const standaloneApp = standalone.createNestApplication();
    try {
      await standaloneApp.init();
      expect(standalone.get(NodeService)).toBeInstanceOf(NodeService);
    } finally {
      await standaloneApp.close();
    }
  });
});
