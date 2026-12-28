/**
 * W17-10 · W16-3 SCIM 2.0 目录同步 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w17_verify，286 条迁移）+ 真 Nest HTTP（supertest）+ 真 ScimService /
 * ScimTokenGuard / AuditService。断言的落点是数据库副作用：
 *   - scim_tokens 只存 sha256（tokenHash）与前缀，明文只出现在创建响应；
 *   - PATCH /scim/v2/Users/:id active=false → users.isActive=false、sessionVersion+1、
 *     refresh_tokens.revoked=true、scim.user_deactivated 审计；
 *   - 管理员账号保护；externalId 唯一约束冲突。
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { ScimService } from "../scim.service";
import { ScimV2Controller } from "../scim-v2.controller";
import { ScimAdminController } from "../scim-admin.controller";
import { ScimTokenGuard } from "../guards/scim-token.guard";
import { ScimToken } from "../entities/scim-token.entity";
import { ScimGroup } from "../entities/scim-group.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { AuditService } from "../../audit/audit.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";

function readEnvFile(rel: string): Record<string, string> {
  try {
    const file = path.resolve(__dirname, rel);
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const ADMIN_API_ENV = readEnvFile("../../../../.env");
const ROOT_ENV = readEnvFile("../../../../../../.env");

function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return ADMIN_API_ENV.DB_PASSWORD ?? ROOT_ENV.DB_PASSWORD ?? fromProcess ?? "";
}

function dbHost(): string {
  const raw = process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST;
  if (!raw || raw === "postgres" || raw === "localhost") return "127.0.0.1";
  return raw;
}

const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? ADMIN_API_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? ADMIN_API_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? "autoflow_w17_verify",
};

const HAS_DB = Boolean(
  process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST,
);
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(120_000);
const RUN = randomUUID().replace(/-/g, "").slice(0, 10);
const PREFIX = `w17scim_${RUN}`;

let moduleRef: TestingModule;
let ds: DataSource;
let app: INestApplication;

let adminToken = "";
let tokenId = "";
let userOneId = "";

/** 测试用 JWT 认证桩：x-test-user / x-test-role 决定 req.user（不测 JwtAuthGuard 内部）。 */
const jwtGuardStub = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    req.user = {
      id: Number(raw),
      username: String(req.headers["x-test-username"] ?? `${PREFIX}_admin`),
      email: `${PREFIX}_admin@w17.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function cleanup(): Promise<void> {
  await ds.query(
    `DELETE FROM "refresh_tokens" WHERE "userId" IN (SELECT "id" FROM "users" WHERE "username" LIKE $1)`,
    [`${PREFIX}%`],
  );
  await ds.query(`DELETE FROM "users" WHERE "username" LIKE $1`, [
    `${PREFIX}%`,
  ]);
  await ds.query(`DELETE FROM "scim_tokens" WHERE "name" LIKE $1`, [
    `${PREFIX}%`,
  ]);
}

beforeAll(async () => {
  if (!HAS_DB) return;
  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [ScimToken, ScimGroup, AuditLog],
        synchronize: false,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([ScimToken, ScimGroup, AuditLog]),
    ],
    controllers: [ScimV2Controller, ScimAdminController],
    providers: [ScimService, ScimTokenGuard, AuditService],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuardStub)
    .compile();

  ds = moduleRef.get(DataSource);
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
  await cleanup();
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup().catch(() => undefined);
  await app?.close().catch(() => undefined);
});

describeWithPg("W17-10 真 PG：SCIM 2.0 目录同步", () => {
  it("管理员创建 SCIM 令牌：明文只在创建响应，库内只存 sha256 与前缀", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/scim/admin/tokens")
      .set("x-test-user", "94301")
      .send({ name: `${PREFIX}_token` })
      .expect(201);

    adminToken = res.body.token;
    tokenId = res.body.id;
    expect(adminToken.startsWith("scim_")).toBe(true);
    expect(adminToken.length).toBeGreaterThan(40);
    expect(res.body.prefix).toBe(adminToken.slice(0, 12));

    const rows = await ds.query(
      `SELECT "id","name","tokenHash","prefix","enabled","lastUsedAt","createdByUserId"
         FROM "scim_tokens" WHERE "id" = $1`,
      [tokenId],
    );
    expect(rows).toHaveLength(1);
    const expectedHash = createHash("sha256")
      .update(adminToken, "utf8")
      .digest("hex");
    expect(rows[0].tokenHash).toBe(expectedHash);
    expect(rows[0].tokenHash).toHaveLength(64);
    expect(rows[0].tokenHash).not.toBe(adminToken);
    expect(rows[0].enabled).toBe(true);
    expect(rows[0].lastUsedAt).toBeNull();
    expect(JSON.stringify(rows[0])).not.toContain(adminToken);
    expect(rows[0].createdByUserId).toBe("94301");

    const list = await request(app.getHttpServer())
      .get("/api/scim/admin/tokens")
      .set("x-test-user", "94301")
      .expect(200);
    const listText = JSON.stringify(list.body);
    expect(listText).not.toContain(adminToken);
    expect(listText).not.toContain(expectedHash);

    await request(app.getHttpServer())
      .get("/api/scim/admin/tokens")
      .set("x-test-user", "94301")
      .set("x-test-role", "user")
      .expect(403);
  });

  it("ScimTokenGuard：有效 Bearer 200 并刷新 lastUsedAt；无/错令牌 401 SCIM_INVALID_TOKEN", async () => {
    await request(app.getHttpServer())
      .get("/api/scim/v2/ServiceProviderConfig")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    const rows = await ds.query(
      `SELECT "lastUsedAt" FROM "scim_tokens" WHERE "id" = $1`,
      [tokenId],
    );
    expect(rows[0].lastUsedAt).not.toBeNull();

    const noAuth = await request(app.getHttpServer()).get(
      "/api/scim/v2/ServiceProviderConfig",
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.errorCode).toBe("SCIM_INVALID_TOKEN");

    const bad = await request(app.getHttpServer())
      .get("/api/scim/v2/ServiceProviderConfig")
      .set("Authorization", "Bearer scim_not-a-real-token");
    expect(bad.status).toBe(401);
    expect(bad.body.errorCode).toBe("SCIM_INVALID_TOKEN");
  });

  it("POST /scim/v2/Users：users 行 + scim.user_provisioned 审计；重复 externalId → 409 SCIM_CONFLICT", async () => {
    const body = {
      userName: `${PREFIX}_user1`,
      externalId: `${PREFIX}_ext1`,
      displayName: "W17 SCIM User One",
      active: true,
      emails: [{ value: `${PREFIX}_u1@w17.local`, primary: true }],
    };
    const res = await request(app.getHttpServer())
      .post("/api/scim/v2/Users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send(body)
      .expect(201);
    userOneId = String(res.body.id);
    expect(/^\d+$/.test(userOneId)).toBe(true);
    expect(res.body).toMatchObject({
      userName: body.userName,
      externalId: body.externalId,
      displayName: body.displayName,
      active: true,
    });

    const userRows = await ds.query(
      `SELECT "username","email","password","isActive","externalId","displayName","sessionVersion"
         FROM "users" WHERE "id" = $1`,
      [Number(userOneId)],
    );
    expect(userRows).toHaveLength(1);
    expect(userRows[0]).toMatchObject({
      username: body.userName,
      email: `${PREFIX}_u1@w17.local`,
      isActive: true,
      externalId: body.externalId,
      displayName: body.displayName,
      sessionVersion: 0,
    });
    expect(String(userRows[0].password)).toMatch(/^\$2[aby]\$/);
    expect(String(userRows[0].password)).not.toContain(body.userName);

    const audit = await ds.query(
      `SELECT "action","resource","resourceId","detail" FROM "audit_logs"
        WHERE "action" = 'scim.user_provisioned' AND "resourceId" = $1`,
      [userOneId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      resource: "scim_user",
      detail: {
        userName: body.userName,
        externalId: body.externalId,
        active: true,
      },
    });

    const dup = await request(app.getHttpServer())
      .post("/api/scim/v2/Users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ ...body, userName: `${PREFIX}_user1_dup` });
    expect(dup.status).toBe(409);
    expect(dup.body.errorCode).toBe("SCIM_CONFLICT");
    const cnt = await ds.query(
      `SELECT count(*)::int AS n FROM "users" WHERE "externalId" = $1`,
      [body.externalId],
    );
    expect(Number(cnt[0].n)).toBe(1);

    // 唯一索引本身也必须是真约束（不只是 service 的预检 SELECT）。
    let indexRejected = false;
    try {
      await ds.query(
        `INSERT INTO "users" ("username","email","password","externalId") VALUES ($1,$2,'x',$3)`,
        [`${PREFIX}_rawdup`, `${PREFIX}_rawdup@w17.local`, body.externalId],
      );
    } catch (err: unknown) {
      indexRejected = (err as { code?: string }).code === "23505";
    }
    expect(indexRejected).toBe(true);
  });

  it("PATCH /scim/v2/Users/:id active=false：users.isActive=false、sessionVersion+1、refresh_tokens 吊销、审计", async () => {
    await ds.query(
      `INSERT INTO "refresh_tokens" ("jti","userId","revoked","expiresAt")
       VALUES ($1, $2, false, now() + interval '1 day')`,
      [`${PREFIX}_jti1`, Number(userOneId)],
    );
    const before = await ds.query(
      `SELECT "isActive","sessionVersion" FROM "users" WHERE "id" = $1`,
      [Number(userOneId)],
    );
    expect(before[0]).toMatchObject({ isActive: true, sessionVersion: 0 });

    const res = await request(app.getHttpServer())
      .patch(`/api/scim/v2/Users/${userOneId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "active", value: false }],
      });

    const after = await ds.query(
      `SELECT "isActive","sessionVersion" FROM "users" WHERE "id" = $1`,
      [Number(userOneId)],
    );
    expect(after[0].isActive).toBe(false);
    expect(after[0].sessionVersion).toBe(1);

    const rt = await ds.query(
      `SELECT "revoked" FROM "refresh_tokens" WHERE "jti" = $1`,
      [`${PREFIX}_jti1`],
    );
    expect(rt[0].revoked).toBe(true);

    const audit = await ds.query(
      `SELECT "action","resource","resourceId" FROM "audit_logs"
        WHERE "action" = 'scim.user_deactivated' AND "resourceId" = $1`,
      [userOneId],
    );

    // 真 PG 缺陷：patchUser 的 UPDATE…RETURNING 被 TypeORM 返回 [rows,rowCount]，this.query<T>
    // 直接 rows[0] 拿到数组 → scimUserResource 的 new Date(undefined) 抛 Invalid time value → 500。
    // 同一根因还让 writeAudit 的 resourceId 落成 "undefined"、detail 为空 {}。
    expect(res.status).toBe(200);
    expect(res.body.active).toBe(false);
    expect(audit).toHaveLength(1);
  });

  it("管理员账号受保护：SCIM PATCH active=false 不应停用管理员账号（真 PG 实际成功 → 产品缺陷）", async () => {
    const adminUsername = `${PREFIX}_admin_victim`;
    const inserted = await ds.query(
      `INSERT INTO "users" ("username","email","password","role","isActive")
       VALUES ($1,$2,'x','admin'::user_role_enum,true) RETURNING "id"`,
      [adminUsername, `${adminUsername}@w17.local`],
    );
    const victimId = inserted[0].id as number;
    try {
      const res = await request(app.getHttpServer())
        .patch(`/api/scim/v2/Users/${victimId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          Operations: [{ op: "replace", path: "active", value: false }],
        });
      const after = await ds.query(
        `SELECT "isActive","sessionVersion" FROM "users" WHERE "id" = $1`,
        [victimId],
      );
      expect({
        status: res.status,
        isActive: after[0].isActive,
        sessionVersion: after[0].sessionVersion,
      }).toEqual({ status: 403, isActive: true, sessionVersion: 0 });
    } finally {
      await ds.query(
        `UPDATE "users" SET "isActive" = true, "sessionVersion" = 0 WHERE "id" = $1`,
        [victimId],
      );
    }
  });

  it("PATCH externalId 冲突 → 409 SCIM_CONFLICT 且 DB 原值不变", async () => {
    const created = await request(app.getHttpServer())
      .post("/api/scim/v2/Users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ userName: `${PREFIX}_user2`, active: true })
      .expect(201);
    const user2 = Number(created.body.id);
    expect(created.body.externalId).toBeNull();

    const res = await request(app.getHttpServer())
      .patch(`/api/scim/v2/Users/${user2}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        Operations: [
          { op: "replace", path: "externalId", value: `${PREFIX}_ext1` },
        ],
      });
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe("SCIM_CONFLICT");
    const after = await ds.query(
      `SELECT "externalId" FROM "users" WHERE "id" = $1`,
      [user2],
    );
    expect(after[0].externalId).toBeNull();
  });

  it("吊销 SCIM 令牌后：库内 enabled=false，Bearer 立即 401", async () => {
    await request(app.getHttpServer())
      .post(`/api/scim/admin/tokens/${tokenId}/revoke`)
      .set("x-test-user", "94301")
      .expect(200);
    const rows = await ds.query(
      `SELECT "enabled" FROM "scim_tokens" WHERE "id" = $1`,
      [tokenId],
    );
    expect(rows[0].enabled).toBe(false);
    const res = await request(app.getHttpServer())
      .get("/api/scim/v2/ServiceProviderConfig")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(401);
  });
});
