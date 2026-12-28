/**
 * R286-C · Phase 1 4b：用户删除前 orphan personal 节点 —— **真实 PG 进程内集成**
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM 事务 + 真 Nest DI）。
 *
 * ## 为什么必须真 PG
 *
 * `node.owner_user_id` 是 `ON DELETE SET NULL`，原 `chk_node_owner_profile`
 * 要求 personal 节点 `owner_user_id IS NOT NULL`；删除用户时 FK 会把 owner 置
 * NULL，CHECK 随即失败、整个删除事务回滚——这是**只有真库才会显形**的结构性
 * 冲突（内存替身永远绿）。迁移 1790000000214 把约束放宽为「personal 且
 * (owner NOT NULL 或 status IN ('orphaned','revoked'))」，于是 personal 节点
 * 可以在用户注销后保留「个人设备」语义 + orphaned/revoked + owner NULL。
 *
 * 本 spec 直接跑真实迁移 209/211/214 建 `node` 表，用真 `UsersService.remove()`
 * 删真实用户行，断言：
 *   · 有 personal online/offline 节点的用户可删除成功（无 CHECK 报错）；
 *   · 节点行保留、status='orphaned'、owner 由 FK 清空、**capability_profile
 *     仍是 personal**；
 *   · revoked personal 节点状态保持 revoked、profile 也保持 personal；
 *   · 无节点用户零影响；
 *   · shared 节点不因使用者删除被 orphan。
 *
 * 隔离：独立 schema `r286urn_<runId>`，结束 DROP SCHEMA；users 表按 User 实体
 * 全列建（UsersService 会整行读回再删），refresh_tokens/api_keys/project_members
 * 按最小可用列建（本 spec 只验证同事务清理，不做完整表结构验收）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";

import { AddEmployeeTables1790000000209 } from "../src/migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../src/migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../src/migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { FixNodeOwnerProfileCheck1790000000214 } from "../src/migrations/1790000000214-FixNodeOwnerProfileCheck";
import { User } from "../src/modules/users/entities/user.entity";
import { RefreshToken } from "../src/modules/auth/entities/refresh-token.entity";
import { ApiKey } from "../src/modules/api-keys/entities/api-key.entity";
import { ProjectMember } from "../src/modules/project/entities/project-member.entity";
import { Node } from "../src/modules/node/entities/node.entity";
import { UsersService } from "../src/modules/users/users.service";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../src/migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../src/migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../src/migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../src/migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../src/migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../src/migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../src/migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../src/migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../src/migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../src/migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../src/migrations/1790000000347-AddAgentSessionTitleMeta";

jest.setTimeout(180_000);

// ── 连接参数（与 R285 real-pg specs 同口径）──────────────────────────────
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
const SCHEMA = `r286urn_${RUN}`;

const USER_WITH_NODES = 10;
const USER_WITHOUT_NODES = 11;
const USER_WITH_SHARED = 12;
const ACTING_ADMIN = 99;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let usersService: UsersService;

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedUser(id: number, username: string): Promise<void> {
  await exec(
    `INSERT INTO "users"
       ("id", "username", "email", "password", "role", "isActive")
     VALUES ($1, $2, $3, 'x', 'user', true)`,
    [id, username, `${username}@autoflow.local`],
  );
}

async function seedNode(input: {
  fingerprint: string;
  ownerUserId: number;
  status: "online" | "offline" | "orphaned" | "revoked";
  capabilityProfile?: "personal" | "shared";
}): Promise<string> {
  const rows = (await exec(
    `INSERT INTO "node"
       ("device_fingerprint", "machine_token_hash", "owner_user_id",
        "capability_profile", "asset_ownership", "status", "last_heartbeat_at")
     VALUES ($1, $2, $3, $4, 'personal', $5, now())
     RETURNING "id"`,
    [
      input.fingerprint,
      `hash-${input.fingerprint}`,
      input.ownerUserId,
      input.capabilityProfile ?? "personal",
      input.status,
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

  // users：按 User 实体全列建（UsersService.findOne 整行读取）。
  await qr.query(`CREATE TYPE "user_role_enum" AS ENUM ('admin', 'user')`);
  await qr.query(`
    CREATE TABLE "users" (
      "id" SERIAL PRIMARY KEY,
      "username" varchar(128) NOT NULL UNIQUE,
      "email" varchar NOT NULL UNIQUE,
      "password" varchar NOT NULL,
      "role" "user_role_enum" NOT NULL DEFAULT 'user',
      "isActive" boolean NOT NULL DEFAULT true,
      "loginFailCount" integer NOT NULL DEFAULT 0,
      "lockedUntil" timestamp NULL,
      "totpSecret" varchar NULL,
      "totpEnabled" boolean NOT NULL DEFAULT false,
      "sessionVersion" integer NOT NULL DEFAULT 0,
      "lastTotpCounter" integer NULL,
      "oidcSub" varchar(255) NULL,
      "createdAt" timestamp NOT NULL DEFAULT now(),
      "updatedAt" timestamp NOT NULL DEFAULT now()
    )
  `);
  // 同事务清理的三张附属表（最小列集：只验证 delete({userId}) 命中与行数）。
  await qr.query(`
    CREATE TABLE "refresh_tokens" (
      "id" SERIAL PRIMARY KEY,
      "jti" varchar NOT NULL UNIQUE,
      "userId" integer NOT NULL,
      "revoked" boolean NOT NULL DEFAULT false,
      "expiresAt" timestamp NOT NULL,
      "userAgent" varchar NULL,
      "ip" varchar NULL,
      "createdAt" timestamp NOT NULL DEFAULT now()
    )
  `);
  await qr.query(`
    CREATE TABLE "api_keys" (
      "id" SERIAL PRIMARY KEY,
      "userId" integer NOT NULL,
      "name" varchar(100) NOT NULL,
      "keyPrefix" varchar(16) NOT NULL,
      "keyHash" varchar(64) NOT NULL,
      "scope" varchar(16) NOT NULL DEFAULT 'readonly',
      "scopes" varchar(128) NULL,
      "expiresAt" timestamptz NULL,
      "revokedAt" timestamptz NULL,
      "lastUsedAt" timestamptz NULL,
      "createdAt" timestamp NOT NULL DEFAULT now()
    )
  `);
  await qr.query(`
    CREATE TABLE "project_members" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "projectId" uuid NOT NULL,
      "userId" integer NOT NULL,
      "role" varchar(16) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    )
  `);
  // node 表由真实迁移建（需先有 users/executors/agent_sessions 三个 FK 目标）。
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  await new AddEmployeeTables1790000000209().up(qr);

  await new AddEmployeeManagerGrade1790000000235().up(qr);
  await new AddDigitalEmployeePhase1Tables1790000000211().up(qr);
  // Phase 1 4b：生产态迁移 214——personal+orphaned/revoked 允许 owner NULL。
  await new FixNodeOwnerProfileCheck1790000000214().up(qr);

  await new AddUserDepartmentAndCostSnapshots1790000000378().up(qr);
  await new AddEmployeeAppointmentsAndLifecycle1790000000382().up(qr);
  await new AddMemoryEpisodeKind1790000000260().up(qr);
  await new AddMemoryImportanceAndStatus1790000000288().up(qr);
  await new AddMemoryPendingReviewStatus1790000000291().up(qr);
  await new AddMemoryVitality1790000000341().up(qr);
  await new AddAgentSessionAssignedToUser1790000000376().up(qr);
  await new AddAgentSessionAutoResumeCount1790000000074().up(qr);
  await new AddAgentContextFoldLedger1790000000086().up(qr);
  await new AddBacklogReenqueueCount1790000000099().up(qr);
  await new AddSubagentTimeoutAt1790000000337().up(qr);
  await new AddAgentSessionTitleMeta1790000000347().up(qr);
  await seedUser(USER_WITH_NODES, "r286-delete-with-nodes");
  await seedUser(USER_WITHOUT_NODES, "r286-delete-no-nodes");
  await seedUser(USER_WITH_SHARED, "r286-delete-shared");
  // 被删用户的附属行：验证同事务回收仍然生效（不因新增 node 写而回归）。
  await exec(
    `INSERT INTO "refresh_tokens" ("jti", "userId", "expiresAt")
     VALUES ('r286-jti-10', $1, now() + interval '1 day')`,
    [USER_WITH_NODES],
  );
  await exec(
    `INSERT INTO "api_keys" ("userId", "name", "keyPrefix", "keyHash")
     VALUES ($1, 'r286-key', 'acf_', 'r286-key-hash')`,
    [USER_WITH_NODES],
  );
  await exec(
    `INSERT INTO "project_members" ("projectId", "userId", "role")
     VALUES ($1, $2, 'editor')`,
    [randomUUID(), USER_WITH_NODES],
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
        entities: [User, RefreshToken, ApiKey, ProjectMember, Node],
        synchronize: false,
        installExtensions: false,
        extra: { max: 4, options: `-c search_path=${SCHEMA}` },
      }),
      TypeOrmModule.forFeature([User, RefreshToken]),
    ],
    providers: [
      UsersService,
      {
        provide: ConfigService,
        useValue: { get: jest.fn(() => undefined) },
      },
    ],
  }).compile();
  await moduleRef.init();
  usersService = moduleRef.get(UsersService);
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

describe("R286-C 用户删除前 orphan personal 节点（真实 PG）", () => {
  const NODE_IDS: Record<string, string> = {};

  it("准备：personal online/offline/orphaned/revoked 与 shared online 节点", async () => {
    NODE_IDS.online = await seedNode({
      fingerprint: "r286-del-online",
      ownerUserId: USER_WITH_NODES,
      status: "online",
    });
    NODE_IDS.offline = await seedNode({
      fingerprint: "r286-del-offline",
      ownerUserId: USER_WITH_NODES,
      status: "offline",
    });
    NODE_IDS.orphaned = await seedNode({
      fingerprint: "r286-del-orphaned",
      ownerUserId: USER_WITH_NODES,
      status: "orphaned",
    });
    NODE_IDS.revoked = await seedNode({
      fingerprint: "r286-del-revoked",
      ownerUserId: USER_WITH_NODES,
      status: "revoked",
    });
    NODE_IDS.shared = await seedNode({
      fingerprint: "r286-del-shared",
      ownerUserId: USER_WITH_SHARED,
      status: "online",
      capabilityProfile: "shared",
    });
    expect(Object.keys(NODE_IDS)).toHaveLength(5);
  });

  it("有 personal online 节点的用户删除成功：节点行保留 orphaned、无 CHECK 报错、附属表同事务回收", async () => {
    await expect(
      usersService.remove(USER_WITH_NODES, ACTING_ADMIN),
    ).resolves.toEqual({ deleted: true });

    // 用户行确实没了（不是「异常被吞」的假成功）。
    const users = (await exec(
      `SELECT count(*)::int AS n FROM "users" WHERE "id" = $1`,
      [USER_WITH_NODES],
    )) as { n: number }[];
    expect(users[0].n).toBe(0);

    // 节点行保留（不能级联删），personal online/offline → orphaned；
    // owner 由 FK ON DELETE SET NULL 清空；capability_profile 必须仍是
    // personal（迁移 214 放宽 CHECK，保留「个人设备」语义）。
    const rows = (await exec(
      `SELECT "id", "status", "owner_user_id", "capability_profile"
         FROM "node" WHERE "id" = ANY($1::uuid[])`,
      [
        [
          NODE_IDS.online,
          NODE_IDS.offline,
          NODE_IDS.orphaned,
          NODE_IDS.revoked,
        ],
      ],
    )) as any[];
    expect(rows).toHaveLength(4);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const key of ["online", "offline", "orphaned"]) {
      expect(byId.get(NODE_IDS[key])).toMatchObject({
        status: "orphaned",
        owner_user_id: null,
        capability_profile: "personal",
      });
    }
    // revoked 保持 revoked，profile 仍 personal（不复活/不降级/不换身份）。
    expect(byId.get(NODE_IDS.revoked)).toMatchObject({
      status: "revoked",
      owner_user_id: null,
      capability_profile: "personal",
    });

    // 同事务清理没有回归。
    const refs = (await exec(
      `SELECT
         (SELECT count(*)::int FROM "refresh_tokens" WHERE "userId" = $1) AS tokens,
         (SELECT count(*)::int FROM "api_keys" WHERE "userId" = $1) AS keys,
         (SELECT count(*)::int FROM "project_members" WHERE "userId" = $1) AS members`,
      [USER_WITH_NODES],
    )) as any[];
    expect(refs[0]).toEqual({ tokens: 0, keys: 0, members: 0 });
  });

  it("无节点用户正常删除：零影响", async () => {
    await expect(
      usersService.remove(USER_WITHOUT_NODES, ACTING_ADMIN),
    ).resolves.toEqual({ deleted: true });

    const users = (await exec(
      `SELECT count(*)::int AS n FROM "users" WHERE "id" = $1`,
      [USER_WITHOUT_NODES],
    )) as { n: number }[];
    expect(users[0].n).toBe(0);
  });

  it("shared 节点不因使用者删除被 orphan：status 保持 online，owner 由 FK 清空", async () => {
    await expect(
      usersService.remove(USER_WITH_SHARED, ACTING_ADMIN),
    ).resolves.toEqual({ deleted: true });

    const rows = (await exec(
      `SELECT "status", "owner_user_id", "capability_profile"
         FROM "node" WHERE "id" = $1`,
      [NODE_IDS.shared],
    )) as any[];
    expect(rows[0]).toEqual({
      status: "online",
      owner_user_id: null,
      capability_profile: "shared",
    });
  });
});
