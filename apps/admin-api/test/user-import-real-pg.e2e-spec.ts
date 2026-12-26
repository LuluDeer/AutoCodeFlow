/**
 * R348 用户批量导入 v1 · 切片 C —— 真 PG 验收 + 反假绿
 * （AGENTS §4.4 第 3 级：真 PG + 真 TypeORM + 真 Nest controller/service +
 * 真 HTTP + 真 `AuditService` 写真 `audit_logs`；仅 JwtAuthGuard 为内存桩）。
 *
 * 契约：docs/plan/user-import-v1.md §2.3（冻结）——
 *  C1 两行导入 ⇒ 201 count=2，响应 2 个不同 16 位口令；真 users 2 行
 *     role=user/isActive=true、password 为 bcrypt 哈希（≠明文）；用返回口令
 *     真实 POST /api/auth/login 两账号均成功。
 *  C2 同批重复 username / 重复 email、DB 已存在 username/email ⇒ 409
 *     USER_IMPORT_CONFLICT 且零新增。
 *  C3 users=[] / 51 行 / 非法 email ⇒ 400 VALIDATION_FAILED，零新增。
 *  C4 真 audit_logs 一行 user.import，detail 含 count/userIds/usernames，
 *     JSON 字符串不含任何初始口令/密码哈希；resource=user。
 *  C5 真实唯一索引制造插入期 23505 ⇒ 整批回滚、零新增（409 归因）。
 *
 * 隔离：独立 schema `uimp_${RUN}`，只连 `*_test` 库。users 表由真实
 * InitialSchema + users 相关后续迁移（0016/0017/0031 等）建成真形状；
 * refresh_tokens 由真实迁移建成（登录签发 token 需要）；audit_logs 由
 * InitialSchema 建成真形状。结束 DROP SCHEMA … CASCADE。
 *
 * 响应口径：与真实 main.ts 一致，注册 ClassSerializerInterceptor +
 * ResponseInterceptor（全局 `{code,message,data}` 信封）；错误响应由
 * HttpExceptionFilter 直出（`errorCode` 在顶层）。因此成功响应统一读
 * `res.body.data`，失败响应读 `res.body.errorCode`。
 *
 * 反假绿（人工执行，产物在 artifacts/verification/user-import-v1/patch/）：
 *  ① 把事务内 `repo.insert` 短路成只返回内存结果 ⇒ C1 的 DB 行断言红；
 *  ② 把审计 detail 加上 `initialPassword` ⇒ C4 的键集合/脱敏断言红；
 *  两次都 cp 快照逐字还原 + diff -q exit 0 + sha256 一致 + 复跑全绿。
 *
 * 跑法（项目既有口径，勿用裸 npx jest）：
 *   cd apps/admin-api && PATH=/opt/homebrew/opt/node@26/bin:$PATH \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand user-import-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import * as bcrypt from "bcrypt";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { APP_GUARD, Reflector } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import {
  ClassSerializerInterceptor,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import request from "supertest";

import { InitialSchema1717473142678 } from "../src/migrations/1717473142678-InitialSchema";
import { RefreshTokenTable1717473142680 } from "../src/migrations/1717473142680-RefreshTokenTable";
import { AccountLockout1717473142681 } from "../src/migrations/1717473142681-AccountLockout";
import { LimitUsersUsernameLength1717473142702 } from "../src/migrations/1717473142702-LimitUsersUsernameLength";
import { AddUserTotpAndSessionMeta1789800000001 } from "../src/migrations/1789800000001-AddUserTotpAndSessionMeta";
import { AddUsersOidcSub1790000000016 } from "../src/migrations/1790000000016-AddUsersOidcSub";
import { AddUserSessionVersion1790000000017 } from "../src/migrations/1790000000017-AddUserSessionVersion";
import { AddUserLastTotpCounter1790000000031 } from "../src/migrations/1790000000031-AddUserLastTotpCounter";

import { User } from "../src/modules/users/entities/user.entity";
import { RefreshToken } from "../src/modules/auth/entities/refresh-token.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { UsersController } from "../src/modules/users/users.controller";
import { UsersService } from "../src/modules/users/users.service";
import { UserImportService } from "../src/modules/users/user-import.service";
import { UserLocalFileAccessService } from "../src/modules/users/user-local-file-access.service";
import { UserOffboardingService } from "../src/modules/users/user-offboarding.service";
import { AuthController } from "../src/modules/auth/auth.controller";
import { AuthService } from "../src/modules/auth/auth.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";
import { ResponseInterceptor } from "../src/common/interceptors/response.interceptor";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../src/migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddAuditLogHashChain1790000000379 } from "../src/migrations/1790000000379-AddAuditLogHashChain";

jest.setTimeout(180_000);

// ── 连接参数（与 R285/R344/R347 real-pg specs 同口径）──────────────────────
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
const SCHEMA = `uimp_${RUN}`;

const ACTOR = {
  id: 9101,
  username: "uimp-admin",
  role: "admin",
} as const;

/** C2 预置的 DB 已存在账号（唯一索引的真实冲突源）。 */
const EXISTING = {
  username: "uimp-c2-existing",
  email: "uimp-c2-existing@example.com",
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;

/** 测试用认证桩：按请求头注入主体（真实 RolesGuard 仍生效）。 */
const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    // 登录入口是 @Public()：真实项目由全局 JwtAuthGuard 校验 @Public 元数据，
    // 本 spec 的传输桩只需放行，不需要注入主体。
    if (String(req.path ?? req.url ?? "").startsWith("/api/auth/login")) {
      return true;
    }
    const rawId = req.headers["x-test-user-id"];
    const role = req.headers["x-test-role"];
    if (!rawId || !role) throw new UnauthorizedException();
    req.user = {
      id: Number(rawId),
      username: req.headers["x-test-username"] ?? `uimp-user-${rawId}`,
      role,
      isActive: true,
    };
    return true;
  },
};

function asUser(
  req: request.Test,
  principal: { id: number; username?: string; role: string } = ACTOR,
): request.Test {
  return req
    .set("x-test-user-id", String(principal.id))
    .set("x-test-role", principal.role)
    .set("x-test-username", principal.username ?? `uimp-user-${principal.id}`);
}

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function countUsers(): Promise<number> {
  const rows = (await exec(`SELECT count(*)::int AS "n" FROM "users"`)) as {
    n: number;
  }[];
  return rows[0].n;
}

async function seedUser(
  username: string,
  email: string,
  opts: { role?: "admin" | "user"; password?: string } = {},
): Promise<number> {
  const rows = (await exec(
    `INSERT INTO "users" ("username", "email", "password", "role", "isActive")
     VALUES ($1, $2, $3, $4, true)
     RETURNING "id"`,
    [
      username,
      email,
      opts.password ?? "not-a-real-password",
      opts.role ?? "user",
    ],
  )) as { id: number }[];
  return rows[0].id;
}

function importRequest(
  payload: object,
  principal: { id: number; username?: string; role: string } = ACTOR,
): request.Test {
  return asUser(
    request(app.getHttpServer()).post("/api/users/import"),
    principal,
  ).send(payload);
}

/** 成功响应统一取 ResponseInterceptor 的 data 信封。 */
function dataOf(res: request.Response): any {
  expect(res.body).toHaveProperty("code", res.status);
  expect(res.body).toHaveProperty("message", "success");
  expect(res.body).toHaveProperty("data");
  return res.body.data;
}

async function readUsersByNames(names: string[]): Promise<any[]> {
  return exec(
    `SELECT "id", "username", "email", "role", "isActive", "password"
       FROM "users" WHERE "username" = ANY($1::text[]) ORDER BY "username"`,
    [names],
  );
}

/** 失败语义：409 USER_IMPORT_CONFLICT + 全表零新增；`absentNames` 逐名回读为零。 */
async function expectImportConflict(
  payload: object,
  absentNames: string[],
): Promise<request.Response> {
  const before = await countUsers();
  const res = await importRequest(payload);
  expect(res.status).toBe(409);
  expect(res.body.errorCode).toBe("USER_IMPORT_CONFLICT");
  expect(await countUsers()).toBe(before);
  expect(await readUsersByNames(absentNames)).toHaveLength(0);
  return res;
}

/** 失败语义：400 VALIDATION_FAILED + 全表零新增。 */
async function expectValidationFailure(payload: object): Promise<void> {
  const before = await countUsers();
  const res = await importRequest(payload);
  expect(res.status).toBe(400);
  expect(res.body.errorCode).toBe("VALIDATION_FAILED");
  expect(await countUsers()).toBe(before);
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

  const typeormOptions = {
    type: "postgres" as const,
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  };

  ds = await new DataSource({ ...typeormOptions, entities: [] }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  const migrations = [
    new InitialSchema1717473142678(),
    new RefreshTokenTable1717473142680(),
    new AccountLockout1717473142681(),
    new LimitUsersUsernameLength1717473142702(),
    new AddUserTotpAndSessionMeta1789800000001(),
    new AddUsersOidcSub1790000000016(),
    new AddUserSessionVersion1790000000017(),
    new AddUserLastTotpCounter1790000000031(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddAuditLogHashChain1790000000379(),
  ];
  for (const migration of migrations) {
    await migration.up(qr);
  }

  // C2 的「DB 已存在」夹具：真实 users 行（密码不是本轮任何初始口令）。
  await seedUser(EXISTING.username, EXISTING.email);

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        ...typeormOptions,
        entities: [User, RefreshToken, AuditLog],
      }),
      TypeOrmModule.forFeature([User, RefreshToken, AuditLog]),
      JwtModule.register({
        // 固定假值，只为让本 spec 自签自验；刻意写成**低熵、非密钥形态**，
        // 免得被 secret-scan 的 generic-api-key 当成真凭据（历史提交里的旧值
        // 已在 .gitleaks.toml 按固定值精确放行）。
        secret: "uimp-test-jwt-fixture",
        signOptions: { expiresIn: "15m" },
      }),
    ],
    controllers: [UsersController, AuthController],
    providers: [
      UsersService,
      UserImportService,
      { provide: UserLocalFileAccessService, useValue: {} },
      // UsersController 的既有依赖（本 spec 不走离职路径，但 DI 需要真实 provider；
      // 其构造器只依赖 User 仓储 + AuditService，不引入额外表）。
      UserOffboardingService,
      AuditService,
      AuthService,
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) => {
            const values: Record<string, string> = {
              "jwt.expiresIn": "15m",
              "jwt.refreshSecret": "uimp-test-refresh-secret-0123456789abcdef",
            };
            return values[key];
          },
        },
      },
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
  // 与 main.ts 同序：ClassSerializer 先裁剪，ResponseInterceptor 后包信封。
  app.useGlobalInterceptors(
    new ClassSerializerInterceptor(app.get(Reflector)),
    new ResponseInterceptor(),
  );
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

describe("用户批量导入 v1 · 真 PG 验收（C1–C5，契约 §2.3）", () => {
  it("C1 两行导入：201 count=2 + 2 个不同 16 位口令 + 真 users 行 + 真登录", async () => {
    const rows = [
      { username: "uimp-c1-alice", email: "uimp-c1-alice@example.com" },
      { username: "uimp-c1-bob", email: "uimp-c1-bob@example.com" },
    ];
    const res = await importRequest({ users: rows }).expect(201);
    expect(res.headers["cache-control"]).toBe("no-store");

    const data = dataOf(res);
    expect(data.count).toBe(2);
    expect(data.users).toHaveLength(2);
    expect(data.users.map((u: any) => u.username).sort()).toEqual(
      rows.map((r) => r.username).sort(),
    );

    const passwords: string[] = data.users.map((u: any) => u.initialPassword);
    for (const password of passwords) {
      expect(password).toHaveLength(16);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).toMatch(/[!@#$%^&*]/);
    }
    // 每个账号一个独立口令，不是同一串复制。
    expect(new Set(passwords).size).toBe(2);

    // 先断言 DB 行事实（反假绿短路 insert 时先红在这里）。
    const dbRows = await readUsersByNames(rows.map((r) => r.username));
    expect(dbRows).toHaveLength(2);
    for (const row of dbRows) {
      expect(row.role).toBe("user");
      expect(row.isActive).toBe(true);
      expect(row.password).not.toBe(
        data.users.find((u: any) => u.username === row.username)
          ?.initialPassword,
      );
      expect(row.password).toMatch(/^\$2[aby]\$12\$/);
      const plain = data.users.find(
        (u: any) => u.username === row.username,
      ).initialPassword;
      expect(await bcrypt.compare(plain, row.password)).toBe(true);
    }

    // 返回的 id 必须就是真 users 行 id（不是内存伪造）。
    for (const user of data.users) {
      const dbRow = dbRows.find((r) => r.username === user.username);
      expect(user.id).toBe(dbRow.id);
      expect(user.email).toBe(dbRow.email);
    }

    // 用响应里的初始口令走真实 POST /api/auth/login。
    for (const user of data.users) {
      const login = await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: user.username, password: user.initialPassword });
      expect([200, 201]).toContain(login.status);
      const loginData = login.body.data ?? login.body;
      expect(typeof loginData.accessToken).toBe("string");
      expect(loginData.accessToken.length).toBeGreaterThan(0);
      expect(typeof loginData.refreshToken).toBe("string");
      expect(loginData.refreshToken.length).toBeGreaterThan(0);
    }
  });

  it("C2 同批重复 username / 重复 email、DB 已存在 username/email ⇒ 409 且零新增", async () => {
    // ① 同批重复 username（email 各不相同）。
    await expectImportConflict(
      {
        users: [
          {
            username: "uimp-c2-dupname",
            email: "uimp-c2-dupname-a@example.com",
          },
          {
            username: "uimp-c2-dupname",
            email: "uimp-c2-dupname-b@example.com",
          },
        ],
      },
      ["uimp-c2-dupname"],
    );

    // ② 同批重复 email（username 各不相同）。
    await expectImportConflict(
      {
        users: [
          {
            username: "uimp-c2-dupemail-a",
            email: "uimp-c2-dup@example.com",
          },
          {
            username: "uimp-c2-dupemail-b",
            email: "uimp-c2-dup@example.com",
          },
        ],
      },
      ["uimp-c2-dupemail-a", "uimp-c2-dupemail-b"],
    );

    // ③ DB 已存在 username（该行不是本轮新增，零新增由 count 相等保证）。
    await expectImportConflict(
      {
        users: [
          {
            username: EXISTING.username,
            email: "uimp-c2-other@example.com",
          },
        ],
      },
      [],
    );

    // ④ DB 已存在 email（username 是新的）。
    await expectImportConflict(
      {
        users: [{ username: "uimp-c2-new-name", email: EXISTING.email }],
      },
      ["uimp-c2-new-name"],
    );

    // 夹具本身仍在，且没有任何半写入的新行。
    const existing = await readUsersByNames([EXISTING.username]);
    expect(existing).toHaveLength(1);
    expect(existing[0].email).toBe(EXISTING.email);
  });

  it("C3 users=[] / 51 行 / 非法 email ⇒ 400 VALIDATION_FAILED 且零新增", async () => {
    await expectValidationFailure({ users: [] });

    const tooMany = Array.from({ length: 51 }, (_, i) => ({
      username: `uimp-c3-row-${i}`,
      email: `uimp-c3-row-${i}@example.com`,
    }));
    await expectValidationFailure({ users: tooMany });

    await expectValidationFailure({
      users: [{ username: "uimp-c3-bademail", email: "not-an-email" }],
    });

    const rows = (await exec(
      `SELECT count(*)::int AS "n" FROM "users" WHERE "username" LIKE 'uimp-c3-%'`,
    )) as { n: number }[];
    expect(rows[0].n).toBe(0);
  });

  it("C4 真 audit_logs：一行 user.import，detail 含 count/userIds/usernames 且无口令/哈希", async () => {
    const maxRows = (await exec(
      `SELECT COALESCE(MAX("id"), 0)::int AS "max" FROM "audit_logs"`,
    )) as { max: number }[];
    const beforeMax = maxRows[0].max;

    const rows = [
      { username: "uimp-c4-alpha", email: "uimp-c4-alpha@example.com" },
      { username: "uimp-c4-beta", email: "uimp-c4-beta@example.com" },
    ];
    const res = await importRequest({ users: rows }).expect(201);
    const data = dataOf(res);
    const passwords: string[] = data.users.map((u: any) => u.initialPassword);

    const audits = await exec(
      `SELECT "id", "userId", "username", "action", "resource", "resourceId",
              "detail", "result"
         FROM "audit_logs"
        WHERE "id" > $1 AND "action" = 'user.import'
        ORDER BY "id" ASC`,
      [beforeMax],
    );
    expect(audits).toHaveLength(1);
    const row = audits[0];
    expect(row).toMatchObject({
      userId: ACTOR.id,
      username: ACTOR.username,
      action: "user.import",
      resource: "user",
      resourceId: "batch",
      result: "success",
    });

    const detail = row.detail;
    // 严格三键：多加 initialPassword/password/hash 都会先红在这里。
    expect(Object.keys(detail).sort()).toEqual([
      "count",
      "userIds",
      "usernames",
    ]);
    expect(detail.count).toBe(2);
    expect([...detail.userIds].sort((a: number, b: number) => a - b)).toEqual(
      data.users.map((u: any) => u.id).sort((a: number, b: number) => a - b),
    );
    expect([...detail.usernames].sort()).toEqual(
      rows.map((r) => r.username).sort(),
    );

    // 脱敏：审计整行 JSON 不含任何初始口令、也不含真密码哈希。
    const raw = JSON.stringify(row);
    for (const password of passwords) {
      expect(raw).not.toContain(password);
    }
    const hashes = await exec(
      `SELECT "password" FROM "users" WHERE "username" = ANY($1::text[])`,
      [rows.map((r) => r.username)],
    );
    expect(hashes).toHaveLength(2);
    for (const hashRow of hashes) {
      expect(raw).not.toContain(hashRow.password);
    }
    expect(raw).not.toMatch(/initialPassword/i);
    expect(raw).not.toMatch(/"password"/i);
    expect(raw).not.toMatch(/passwordHash|password_hash|bcrypt/i);
  });

  it("C5 真实唯一索引制造插入期 23505 ⇒ 整批回滚、零新增（409 归因）", async () => {
    // 测试专属的真实唯一索引：按邮箱域名唯一（仅覆盖本轮 c5race.example）。
    // 同批两行邮箱不同 ⇒ service 的同批 email 查重与 DB 预检都不会提前拦截；
    // 第一行 insert 成功后第二行撞真实唯一索引 ⇒ PG 23505 ⇒ 整个事务回滚。
    await exec(
      `CREATE UNIQUE INDEX "uimp_c5_domain_uq"
         ON "users" ((split_part("email", '@', 2)))
       WHERE "email" LIKE '%@c5race.example'`,
    );
    try {
      const before = await countUsers();
      const names = ["uimp-c5-one", "uimp-c5-two"];
      const res = await importRequest({
        users: [
          { username: "uimp-c5-one", email: "uimp-c5-one@c5race.example" },
          { username: "uimp-c5-two", email: "uimp-c5-two@c5race.example" },
        ],
      });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe("USER_IMPORT_CONFLICT");

      // 关键：整批零新增——第一行也不能残留。
      expect(await countUsers()).toBe(before);
      expect(await readUsersByNames(names)).toHaveLength(0);
    } finally {
      await exec(`DROP INDEX IF EXISTS "uimp_c5_domain_uq"`);
    }
  });
});
