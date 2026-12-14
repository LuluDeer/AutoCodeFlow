/**
 * R286-C · Phase 1 4b：节点心跳超时 sweep —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 Nest DI）。
 *
 * 被测对象：`NodeHeartbeatSweepService`（NodeModule 注册的 provider）。
 *
 * ## 为什么必须真 PG
 *
 * 本切片的核心是一个**条件 UPDATE**：`status='online' AND last_heartbeat_at <
 * now - timeout` → `status='offline'`，且不改 owner。内存替身只能证明「方法调用
 * 了 update」，证明不了：
 *   · `<` 谓词在真实 `timestamptz` 上的边界（未超时行绝不能动）；
 *   · 单条 UPDATE 的 affected 口径（只有超时行被计数）；
 *   · orphaned/revoked/offline 行不被状态机误伤。
 *
 * ## 隔离
 *
 * 与 `node-registration-real-pg.e2e-spec.ts` 同款：独立 schema
 * `r286nhb_<runId>` + search_path；前置 users/executors/agent_sessions 只作
 * FK 目标建最小列集；`node` 表由真实迁移 209 → 211 建立。结束 DROP SCHEMA。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { Node } from "../src/modules/node/entities/node.entity";
import { NodeModule } from "../src/modules/node/node.module";
import {
  NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
  NodeHeartbeatSweepService,
} from "../src/modules/node/node-heartbeat-sweep.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";

jest.setTimeout(180_000);

// ── 连接参数（与 R285 node-registration real-pg spec 同口径）──────────────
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
const SCHEMA = `r286nhb_${RUN}`;

const USER_ALICE = 1;
const USER_BOB = 2;
const USER_CAROL = 3;
const USER_DAVE = 4;
const USER_ERIN = 5;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let sweep: NodeHeartbeatSweepService;

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedNode(input: {
  fingerprint: string;
  ownerUserId: number;
  status: "online" | "offline" | "orphaned" | "revoked";
  lastHeartbeatAt: Date | null;
}): Promise<string> {
  const rows = (await exec(
    `INSERT INTO "node"
       ("device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status", "last_heartbeat_at")
     VALUES ($1, $2, $3, 'personal', 'personal', $4, $5)
     RETURNING "id"`,
    [
      input.fingerprint,
      `hash-${input.fingerprint}`,
      input.ownerUserId,
      input.status,
      input.lastHeartbeatAt,
    ],
  )) as { id: string }[];
  return rows[0].id;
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
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);

  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES
       (${USER_ALICE}, 'r286-u1'),
       (${USER_BOB}, 'r286-u2'),
       (${USER_CAROL}, 'r286-u3'),
       (${USER_DAVE}, 'r286-u4'),
       (${USER_ERIN}, 'r286-u5')`,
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
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({ canActivate: () => true })
    .compile();
  // 只验证 DI 装配与 provider 可取；不走 HTTP 面（本切片无新端点）。
  await moduleRef.init();
  sweep = moduleRef.get(NodeHeartbeatSweepService);
});

afterAll(async () => {
  try {
    await moduleRef?.close();
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R286-C 节点心跳超时 sweep（真实 PG）", () => {
  it("只把超时的 online 行置 offline：未超时/ orphaned / revoked / NULL 心跳全部不动", async () => {
    const now = new Date();
    const oldHeartbeat = new Date(now.getTime() - 10 * 60_000);
    const freshHeartbeat = new Date(now.getTime() - 30_000);

    const timeoutId = await seedNode({
      fingerprint: "r286-fp-timeout",
      ownerUserId: USER_ALICE,
      status: "online",
      lastHeartbeatAt: oldHeartbeat,
    });
    const freshId = await seedNode({
      fingerprint: "r286-fp-fresh",
      ownerUserId: USER_BOB,
      status: "online",
      lastHeartbeatAt: freshHeartbeat,
    });
    const orphanedId = await seedNode({
      fingerprint: "r286-fp-orphaned",
      ownerUserId: USER_CAROL,
      status: "orphaned",
      lastHeartbeatAt: oldHeartbeat,
    });
    const revokedId = await seedNode({
      fingerprint: "r286-fp-revoked",
      ownerUserId: USER_DAVE,
      status: "revoked",
      lastHeartbeatAt: oldHeartbeat,
    });
    const nullHeartbeatId = await seedNode({
      fingerprint: "r286-fp-null-heartbeat",
      ownerUserId: USER_ERIN,
      status: "online",
      lastHeartbeatAt: null,
    });

    const swept = await sweep.sweepHeartbeatTimeouts(now);
    expect(swept).toBe(1);

    const rows = (await exec(
      `SELECT "id", "status", "owner_user_id", "last_heartbeat_at"
         FROM "node" WHERE "id" = ANY($1::uuid[])`,
      [[timeoutId, freshId, orphanedId, revokedId, nullHeartbeatId]],
    )) as any[];
    const byId = new Map(rows.map((r) => [r.id, r]));

    // 超时 online → offline，owner 不变（offline 只是心跳超时标记，不改归属）。
    expect(byId.get(timeoutId)).toMatchObject({
      status: "offline",
      owner_user_id: USER_ALICE,
    });
    // 未超时仍 online。
    expect(byId.get(freshId)).toMatchObject({
      status: "online",
      owner_user_id: USER_BOB,
    });
    // orphaned / revoked 状态机不被 sweep 推进。
    expect(byId.get(orphanedId)).toMatchObject({
      status: "orphaned",
      owner_user_id: USER_CAROL,
    });
    expect(byId.get(revokedId)).toMatchObject({
      status: "revoked",
      owner_user_id: USER_DAVE,
    });
    // last_heartbeat_at = NULL 的 online 行不命中 `<`（NULL 语义），保持原样。
    expect(byId.get(nullHeartbeatId)).toMatchObject({
      status: "online",
      owner_user_id: USER_ERIN,
    });
  });

  it("幂等：同一时刻重复 sweep 返回 0，不产生二次写", async () => {
    const now = new Date();
    await expect(sweep.sweepHeartbeatTimeouts(now)).resolves.toBe(0);
  });

  it("超时判定边界与默认值一致（180000ms）：180s 以内不动、以外才动", async () => {
    const now = new Date();
    // 默认超时 3 分钟的边界两侧各放一行（旧行已被上一条用例扫过，这里用新指纹）。
    const justInsideId = await seedNode({
      fingerprint: "r286-fp-inside",
      ownerUserId: USER_ALICE,
      status: "online",
      lastHeartbeatAt: new Date(
        now.getTime() - (NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT - 1000),
      ),
    });
    const justOutsideId = await seedNode({
      fingerprint: "r286-fp-outside",
      ownerUserId: USER_BOB,
      status: "online",
      lastHeartbeatAt: new Date(
        now.getTime() - (NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT + 1000),
      ),
    });

    await expect(sweep.sweepHeartbeatTimeouts(now)).resolves.toBe(1);

    const rows = (await exec(
      `SELECT "id", "status" FROM "node" WHERE "id" = ANY($1::uuid[])`,
      [[justInsideId, justOutsideId]],
    )) as { id: string; status: string }[];
    const byId = new Map(rows.map((r) => [r.id, r.status]));
    expect(byId.get(justInsideId)).toBe("online");
    expect(byId.get(justOutsideId)).toBe("offline");
  });
});
