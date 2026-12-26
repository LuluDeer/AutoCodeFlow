/**
 * R33-C1 · 用户删除 / 离职不得移除或停用项目最后一名有效 admin —— 真 PG 验收
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM 事务/行锁 + 真 UsersService /
 *  UserOffboardingService / ProjectAccessService）。
 *
 * 旁路（修复前实测红）：
 *   · UsersService.remove 无条件 delete project_members 行（只守平台最后 ADMIN）；
 *   · UserOffboardingService.offboard 只把 users.isActive 置 false（成员行仍在，
 *     但该 admin 已无法登录 = 项目不再有可用 admin）。
 *
 * 本 spec 钉住：
 *   · 唯一有效 admin：remove → 409 PROJECT_LAST_ADMIN，用户/成员/凭据不动；
 *   · 唯一有效 admin：offboard → 409 PROJECT_LAST_ADMIN，isActive/sessionVersion/
 *     授权/线程不动，且不写审计；
 *   · 非最后 admin / 普通成员 / 已停用账号：行为不变；
 *   · 只有「活跃」admin 计数：另一个 admin 已停用 ⇒ 仍是最后一名有效 admin；
 *   · ProjectAccessService 直写入口同样只计有效 admin（已停用 admin 不算）：
 *     另一 admin 已停用时不能降级/移除/upsert 降级唯一活跃 admin；已停用的
 *     admin 成员行可被清理；重新启用后可恢复直写降级；
 *   · 并发：两个 admin 的 remove/remove、offboard/offboard、remove/offboard、
 *     remove/removeMember、offboard/updateMember 各恰一成功、恰剩 1 个有效 admin。
 *
 * 隔离：独立 schema `r33upa_${RUN}`，只连 *_test 库，结束 DROP SCHEMA。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand users-project-last-admin-real-pg
 */
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { User } from "../src/modules/users/entities/user.entity";
import { UserOffboardingReport } from "../src/modules/users/offboarding/entities/user-offboarding-report.entity";
import { ImIdentity } from "../src/modules/im-identity/entities/im-identity.entity";
import { AppAuthorization } from "../src/modules/app-authorizations/entities/app-authorization.entity";
import { UserCredential } from "../src/modules/user-credentials/entities/user-credential.entity";
import { RefreshToken } from "../src/modules/auth/entities/refresh-token.entity";
import { ApiKey } from "../src/modules/api-keys/entities/api-key.entity";
import { ProjectMember } from "../src/modules/project/entities/project-member.entity";
import { Node } from "../src/modules/node/entities/node.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { UsersService } from "../src/modules/users/users.service";
import { UserOffboardingService } from "../src/modules/users/user-offboarding.service";
import { ProjectAccessService } from "../src/modules/project/project-access.service";
import { DB } from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r33upa_${RUN}`;
const ACTOR = { id: 999_999, username: "r33-actor" };

let admin: DataSource;
let db: DataSource;
let users: UsersService;
let offboard: UserOffboardingService;
let access: ProjectAccessService;
const audit = { log: jest.fn() };

let nextUserId = 1;

async function seedUser(
  isActive = true,
  platformRole: "admin" | "user" = "user",
): Promise<number> {
  const id = nextUserId++;
  await db.query(
    `INSERT INTO "users" ("id", "username", "email", "password", "role", "isActive")
     VALUES ($1, $2, $3, 'x', $4, $5)`,
    [
      id,
      `r33u-${RUN}-${id}`,
      `r33u-${RUN}-${id}@r33.local`,
      platformRole,
      isActive,
    ],
  );
  return id;
}

async function seedMember(
  projectId: string,
  userId: number,
  role: string,
): Promise<void> {
  await db.query(
    `INSERT INTO "project_members" ("projectId", "userId", role) VALUES ($1, $2, $3)`,
    [projectId, userId, role],
  );
}

async function seedProject(
  admins: number[],
  others: Array<[number, string]> = [],
): Promise<string> {
  const projectId = randomUUID();
  for (const userId of admins) await seedMember(projectId, userId, "admin");
  for (const [userId, role] of others) {
    await seedMember(projectId, userId, role);
  }
  return projectId;
}

async function activeAdminIds(projectId: string): Promise<number[]> {
  const rows = (await db.query(
    `SELECT pm."userId"
       FROM "project_members" pm
       JOIN "users" u ON u.id = pm."userId"
      WHERE pm."projectId" = $1 AND pm.role = 'admin' AND u."isActive" = true
      ORDER BY pm."userId"`,
    [projectId],
  )) as { userId: number }[];
  return rows.map((r) => r.userId);
}

async function userRow(
  id: number,
): Promise<{ isActive: boolean; sessionVersion: number } | undefined> {
  const rows = (await db.query(
    `SELECT "isActive", "sessionVersion" FROM "users" WHERE id = $1`,
    [id],
  )) as { isActive: boolean; sessionVersion: number }[];
  return rows[0];
}

async function memberRole(
  projectId: string,
  userId: number,
): Promise<string | null> {
  const rows = (await db.query(
    `SELECT role FROM "project_members" WHERE "projectId" = $1 AND "userId" = $2`,
    [projectId, userId],
  )) as { role: string }[];
  return rows[0]?.role ?? null;
}

async function scalar(sql: string, params: unknown[]): Promise<number | null> {
  const rows = (await db.query(sql, params)) as Array<{ n: string | number }>;
  return rows[0]?.n === undefined ? null : Number(rows[0].n);
}

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

function isProjectLastAdmin(error: unknown): boolean {
  const e = error as {
    errorCode?: string;
    getStatus?: () => number;
  } | null;
  return (
    e?.errorCode === "PROJECT_LAST_ADMIN" &&
    typeof e?.getStatus === "function" &&
    e.getStatus() === 409
  );
}

function expectSingleLastAdminRejection(
  results: Array<{ ok: boolean; error?: unknown }>,
): void {
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(results.filter((r) => !r.ok)).toHaveLength(1);
  const failed = results.find((r) => !r.ok);
  expect(isProjectLastAdmin(failed?.error)).toBe(true);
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
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  db = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [
      User,
      RefreshToken,
      ApiKey,
      ProjectMember,
      Node,
      EmployeeGrant,
      AgentThread,
      UserCredential,
      AppAuthorization,
      ImIdentity,
      UserOffboardingReport,
    ],
    synchronize: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();

  // users：按 User 实体全列建（UsersService 整行读回再删）。
  await db.query(`CREATE TYPE "user_role_enum" AS ENUM ('admin', 'user')`);
  await db.query(`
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
      "department" varchar(128) NULL,
      "createdAt" timestamp NOT NULL DEFAULT now(),
      "updatedAt" timestamp NOT NULL DEFAULT now()
    )
  `);

  // 以下为本 spec 触及的最小列集（只用于同事务回收 / 离职四类写的断言）。
  // R39/R254/R255/R264/R104：UserOffboardingService 同事务撤销的四类表 + 报告表。
  await db.query(`
    CREATE TABLE "app_clients" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "ownerUserId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE
    )
  `);
  await db.query(`
    CREATE TABLE "app_authorizations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "appClientId" uuid NOT NULL,
      "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "scopes" text[] NOT NULL DEFAULT '{}',
      "scopeFingerprint" varchar(64) NOT NULL DEFAULT '0000000000000000000000000000000000000000000000000000000000000000',
      "accessTokenHash" varchar(64) NULL,
      "accessTokenExpiresAt" timestamptz NULL,
      "grantedAt" timestamptz NOT NULL DEFAULT now(),
      "expiresAt" timestamptz NULL,
      "revokedAt" timestamptz NULL,
      "lastUsedAt" timestamptz NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "user_credentials" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "providerKey" varchar(64) NOT NULL,
      "label" varchar(64) NOT NULL,
      "kind" varchar(16) NOT NULL,
      "payloadEnc" jsonb NOT NULL,
      "scopes" text[] NULL,
      "expiresAt" timestamptz NULL,
      "refreshState" varchar(16) NOT NULL DEFAULT 'none',
      "version" integer NOT NULL DEFAULT 1,
      "revokedAt" timestamptz NULL,
      "revokeReason" varchar(200) NULL,
      "lastUsedAt" timestamptz NULL,
      "createdBy" varchar(64) NOT NULL DEFAULT 'test',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "im_identities" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "platform" varchar(16) NOT NULL,
      "imSenderId" varchar(128) NOT NULL,
      "platformUserId" int,
      "projectId" varchar,
      "projectRole" varchar(16),
      "verified" boolean NOT NULL DEFAULT false,
      "createdBy" varchar(64),
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "user_offboarding_reports" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "targetUserId" integer NOT NULL,
      "operatorUserId" integer NOT NULL,
      "status" varchar(16) NOT NULL DEFAULT 'completed',
      "summary" jsonb NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "refresh_tokens" (
      "id" SERIAL PRIMARY KEY,
      "userId" integer NOT NULL
    )
  `);
  await db.query(`
    CREATE TABLE "api_keys" (
      "id" SERIAL PRIMARY KEY,
      "userId" integer NOT NULL,
      "revokedAt" timestamptz NULL
    )
  `);
  await db.query(`
    CREATE TABLE "project_members" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "projectId" uuid NOT NULL,
      "userId" integer NOT NULL,
      "role" varchar(16) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "uq_project_members_project_user" UNIQUE ("projectId", "userId")
    )
  `);
  await db.query(`
    CREATE TABLE "node" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "owner_user_id" int NULL,
      "capability_profile" varchar(16) NOT NULL DEFAULT 'personal',
      "status" varchar(16) NOT NULL DEFAULT 'offline',
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "employee_grant" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "user_id" int NULL,
      "status" varchar(16) NOT NULL DEFAULT 'active',
      "revoked_at" timestamptz NULL,
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.query(`
    CREATE TABLE "agent_thread" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "user_id" int NULL,
      "status" varchar(16) NOT NULL DEFAULT 'active',
      "closed_at" timestamptz NULL,
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )
  `);

  users = new UsersService(
    db.getRepository(User),
    db.getRepository(RefreshToken),
    { get: () => undefined } as never,
  );
  offboard = new UserOffboardingService(db.getRepository(User), audit as never);
  access = new ProjectAccessService(
    db.getRepository(ProjectMember) as never,
    null as never,
  );
});

afterAll(async () => {
  try {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R33-C1 用户删除 / 离职不得抽走项目最后一名有效 admin（真 PG）", () => {
  beforeEach(() => {
    audit.log.mockReset();
    audit.log.mockResolvedValue(undefined);
  });

  it("唯一有效 admin：remove → 409 PROJECT_LAST_ADMIN，用户/成员/凭据/节点全部不动", async () => {
    const target = await seedUser(true);
    const editor = await seedUser(true);
    const projectId = await seedProject([target], [[editor, "editor"]]);
    await db.query(`INSERT INTO "refresh_tokens" ("userId") VALUES ($1)`, [
      target,
    ]);
    await db.query(`INSERT INTO "api_keys" ("userId") VALUES ($1)`, [target]);
    await db.query(
      `INSERT INTO "node" ("owner_user_id", "capability_profile", "status")
       VALUES ($1, 'personal', 'online')`,
      [target],
    );

    const result = await settle(users.remove(target, ACTOR.id));

    expect(result.ok).toBe(false);
    expect(isProjectLastAdmin((result as { error?: unknown }).error)).toBe(
      true,
    );
    expect(await userRow(target)).toMatchObject({ isActive: true });
    expect(await memberRole(projectId, target)).toBe("admin");
    expect(await memberRole(projectId, editor)).toBe("editor");
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "refresh_tokens" WHERE "userId" = $1`,
        [target],
      ),
    ).toBe(1);
    expect(
      await scalar(`SELECT count(*) AS n FROM "api_keys" WHERE "userId" = $1`, [
        target,
      ]),
    ).toBe(1);
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "node" WHERE "owner_user_id" = $1`,
        [target],
      ),
    ).toBe(1);
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "node" WHERE "owner_user_id" = $1 AND status = 'online'`,
        [target],
      ),
    ).toBe(1);
  });

  it("唯一有效 admin：offboard → 409 PROJECT_LAST_ADMIN，isActive/sessionVersion/授权/线程/节点不动且无审计", async () => {
    const target = await seedUser(true);
    const projectId = await seedProject([target]);
    await db.query(
      `INSERT INTO "employee_grant" ("user_id", "status") VALUES ($1, 'active')`,
      [target],
    );
    await db.query(
      `INSERT INTO "agent_thread" ("user_id", "status") VALUES ($1, 'active')`,
      [target],
    );
    await db.query(
      `INSERT INTO "node" ("owner_user_id", "capability_profile", "status")
       VALUES ($1, 'personal', 'online')`,
      [target],
    );

    const result = await settle(offboard.offboard(target, ACTOR));

    expect(result.ok).toBe(false);
    expect(isProjectLastAdmin((result as { error?: unknown }).error)).toBe(
      true,
    );
    expect(await userRow(target)).toEqual({
      isActive: true,
      sessionVersion: 0,
    });
    expect(await memberRole(projectId, target)).toBe("admin");
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "employee_grant" WHERE "user_id" = $1 AND status = 'active'`,
        [target],
      ),
    ).toBe(1);
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "agent_thread" WHERE "user_id" = $1 AND status = 'active'`,
        [target],
      ),
    ).toBe(1);
    expect(
      await scalar(
        `SELECT count(*) AS n FROM "node" WHERE "owner_user_id" = $1 AND status = 'online'`,
        [target],
      ),
    ).toBe(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("非最后 admin / 普通成员不受影响（旧行为保持）", async () => {
    const a = await seedUser(true);
    const b = await seedUser(true);
    const editor = await seedUser(true);
    const p1 = await seedProject([a, b], [[editor, "editor"]]);

    await expect(users.remove(a, ACTOR.id)).resolves.toEqual({ deleted: true });
    expect(await activeAdminIds(p1)).toEqual([b]);
    // 普通成员（非 admin）删除不受最后 admin 保护影响。
    await expect(users.remove(editor, ACTOR.id)).resolves.toEqual({
      deleted: true,
    });
    expect(await memberRole(p1, editor)).toBeNull();
    expect(await activeAdminIds(p1)).toEqual([b]);

    const c = await seedUser(true);
    const d = await seedUser(true);
    const p2 = await seedProject([c, d]);
    const res = await offboard.offboard(c, ACTOR);
    expect(res.deactivated).toBe(true);
    expect(await activeAdminIds(p2)).toEqual([d]);
    // 既有行为：离职不清成员行，只是账号停用。
    expect(await memberRole(p2, c)).toBe("admin");
    expect((await userRow(c))?.isActive).toBe(false);
  });

  it("另一个 admin 已停用（不是有效 admin）时，唯一活跃 admin 仍受保护", async () => {
    const active = await seedUser(true);
    const inactive = await seedUser(false);
    const projectId = await seedProject([active, inactive]);

    const removed = await settle(users.remove(active, ACTOR.id));
    expect(isProjectLastAdmin((removed as { error?: unknown }).error)).toBe(
      true,
    );
    const offboarded = await settle(offboard.offboard(active, ACTOR));
    expect(isProjectLastAdmin((offboarded as { error?: unknown }).error)).toBe(
      true,
    );

    expect(await activeAdminIds(projectId)).toEqual([active]);
    expect(await userRow(active)).toEqual({
      isActive: true,
      sessionVersion: 0,
    });
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("已停用 admin 不是有效 admin：重复离职幂等、删除放行", async () => {
    const inactive = await seedUser(false);
    const projectId = await seedProject([inactive]);

    await expect(offboard.offboard(inactive, ACTOR)).resolves.toMatchObject({
      userId: inactive,
      deactivated: false,
    });
    await expect(users.remove(inactive, ACTOR.id)).resolves.toEqual({
      deleted: true,
    });

    expect(await userRow(inactive)).toBeUndefined();
    expect(await memberRole(projectId, inactive)).toBeNull();
  });

  it("唯一有效 admin：UsersService.update({isActive:false}) → 409 PROJECT_LAST_ADMIN，账号/版本不动", async () => {
    const target = await seedUser(true);
    const projectId = await seedProject([target]);

    const result = await settle(
      users.update(target, { isActive: false } as never),
    );

    expect(result.ok).toBe(false);
    expect(isProjectLastAdmin((result as { error?: unknown }).error)).toBe(
      true,
    );
    expect(await userRow(target)).toEqual({
      isActive: true,
      sessionVersion: 0,
    });
    expect(await memberRole(projectId, target)).toBe("admin");
  });

  it("update 停用：还有另一名活跃 admin → 允许（isActive=false, sessionVersion+1）", async () => {
    const target = await seedUser(true);
    const other = await seedUser(true);
    const projectId = await seedProject([target, other]);

    const saved = await users.update(target, { isActive: false } as never);

    expect(saved.isActive).toBe(false);
    expect(await userRow(target)).toEqual({
      isActive: false,
      sessionVersion: 1,
    });
    expect(await activeAdminIds(projectId)).toEqual([other]);
  });

  it("停用一名 admin 后，ProjectAccessService 不再把已停用 admin 计作有效 admin：剩余活跃 admin 不可降级/移除；重新启用后恢复", async () => {
    const a = await seedUser(true);
    const b = await seedUser(true);
    const projectId = await seedProject([a, b]);

    await users.update(a, { isActive: false } as never);
    expect(await activeAdminIds(projectId)).toEqual([b]);

    const demote = await settle(access.updateMember(projectId, b, "viewer"));
    expect(isProjectLastAdmin((demote as { error?: unknown }).error)).toBe(
      true,
    );
    const remove = await settle(access.removeMember(projectId, b));
    expect(isProjectLastAdmin((remove as { error?: unknown }).error)).toBe(
      true,
    );
    expect(await memberRole(projectId, b)).toBe("admin");
    expect(await activeAdminIds(projectId)).toEqual([b]);

    // 恢复路径：重新启用 a 后又有两名有效 admin，b 可被正常降级。
    await users.update(a, { isActive: true } as never);
    expect(await activeAdminIds(projectId)).toEqual([a, b]);
    await expect(
      access.updateMember(projectId, b, "viewer"),
    ).resolves.toMatchObject({ role: "viewer" });
    expect(await activeAdminIds(projectId)).toEqual([a]);
  });

  it("ProjectAccessService 只计有效 admin：另一 admin 已停用时唯一活跃 admin 的 remove/降级/upsert 降级均 409", async () => {
    const active = await seedUser(true);
    const inactive = await seedUser(false);
    const projectId = await seedProject([active, inactive]);

    const attempts: Array<() => Promise<unknown>> = [
      () => access.removeMember(projectId, active),
      () => access.updateMember(projectId, active, "viewer"),
      () => access.addMember(projectId, active, "viewer"),
    ];
    for (const attempt of attempts) {
      const result = await settle(attempt());
      expect(result.ok).toBe(false);
      expect(isProjectLastAdmin((result as { error?: unknown }).error)).toBe(
        true,
      );
    }
    expect(await activeAdminIds(projectId)).toEqual([active]);
    expect(await memberRole(projectId, active)).toBe("admin");
    expect(await memberRole(projectId, inactive)).toBe("admin");
  });

  it("ProjectAccessService 可清理已停用的 admin 成员行（不是有效 admin），清理后仍保护剩余唯一活跃 admin", async () => {
    const active = await seedUser(true);
    const inactive = await seedUser(false);
    const projectId = await seedProject([active, inactive]);

    await expect(access.removeMember(projectId, inactive)).resolves.toEqual({
      deleted: true,
    });
    expect(await memberRole(projectId, inactive)).toBeNull();
    expect(await activeAdminIds(projectId)).toEqual([active]);
    const guarded = await settle(
      access.updateMember(projectId, active, "viewer"),
    );
    expect(isProjectLastAdmin((guarded as { error?: unknown }).error)).toBe(
      true,
    );
    expect(await activeAdminIds(projectId)).toEqual([active]);
  });

  it("并发 remove + remove（两个 admin）⇒ 恰一成功、恰剩 1 个有效 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.remove(a, ACTOR.id)),
        settle(users.remove(b, ACTOR.id)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 offboard + offboard（两个 admin）⇒ 恰一成功、恰剩 1 个有效 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(offboard.offboard(a, ACTOR)),
        settle(offboard.offboard(b, ACTOR)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
      const states = [await userRow(a), await userRow(b)];
      expect(states.filter((s) => s?.isActive === false)).toHaveLength(1);
    }
  });

  it("并发 remove + offboard（两个 admin）⇒ 恰一成功、恰剩 1 个有效 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.remove(a, ACTOR.id)),
        settle(offboard.offboard(b, ACTOR)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 remove(UsersService) + removeMember(ProjectAccessService) ⇒ 共用行锁串行化（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.remove(a, ACTOR.id)),
        settle(access.removeMember(projectId, b)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 offboard + updateMember 降级(ProjectAccessService) ⇒ 共用行锁串行化（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(offboard.offboard(a, ACTOR)),
        settle(access.updateMember(projectId, b, "viewer")),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 update 停用 + update 停用（两个 admin）⇒ 恰一成功（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.update(a, { isActive: false } as never)),
        settle(users.update(b, { isActive: false } as never)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 update 停用 + remove（两个 admin）⇒ 恰一成功（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.update(a, { isActive: false } as never)),
        settle(users.remove(b, ACTOR.id)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 update 停用 + offboard（两个 admin）⇒ 恰一成功（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.update(a, { isActive: false } as never)),
        settle(offboard.offboard(b, ACTOR)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 update 停用 + updateMember 降级(ProjectAccessService) ⇒ 恰一成功（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true);
      const b = await seedUser(true);
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.update(a, { isActive: false } as never)),
        settle(access.updateMember(projectId, b, "viewer")),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 remove(平台 admin) + update 停用(另一平台 admin) ⇒ 无死锁、恰一成功（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const a = await seedUser(true, "admin");
      const b = await seedUser(true, "admin");
      const projectId = await seedProject([a, b]);

      const results = await Promise.all([
        settle(users.remove(a, ACTOR.id)),
        settle(users.update(b, { isActive: false } as never)),
      ]);
      expectSingleLastAdminRejection(results);
      expect(await activeAdminIds(projectId)).toHaveLength(1);
    }
  });
});
