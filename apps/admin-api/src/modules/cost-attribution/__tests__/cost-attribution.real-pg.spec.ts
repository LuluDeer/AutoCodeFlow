/**
 * W17-10 · W16-10 成本按项目 / 团队 / 员工分摊 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w17_verify，286 条迁移）+ 真 Nest HTTP（supertest）+ 真 CostAttributionService
 * + 真 AuditService。真插 api_keys / tasks / project_members / model_prices /
 * llm_gateway_call_logs / users / projects，逐条断言聚合、bigint 金额、unpricedCoverage、
 * CSV 转义与只读审计。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { CostAttributionService } from "../cost-attribution.service";
import { CostAttributionController } from "../cost-attribution.controller";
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
const PREFIX = `w17ca_${RUN}`;

const FROM = "2025-01-15";
const TO = "2025-01-16";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P1_NAME = `=SUM(1,2),"Alpha"`;
const P2_NAME = `Beta w17 ${RUN}`;
const BASIC = `w17-basic-${RUN}`;
const PRICY = `w17-pricy-${RUN}`;
const UNPRICED = `w17-unpriced-${RUN}`;

let moduleRef: TestingModule;
let ds: DataSource;
let app: INestApplication;

const adminId = 94601;
let u1 = 0;
let u2 = 0;
let u3 = 0;
let u4 = 0;
let u5 = 0;
let k1 = 0;
let k2 = 0;
let k3 = 0;
let k4 = 0;
let k5 = 0;

const jwtGuardStub = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = {
      id: adminId,
      username: `${PREFIX}_admin`,
      email: `${PREFIX}_admin@w17.local`,
      role: String(req.headers["x-test-role"] ?? "admin"),
      isActive: true,
    };
    return true;
  },
};

async function cleanup(): Promise<void> {
  await ds.query(
    `DELETE FROM "llm_gateway_call_logs" WHERE "apiKeyId" IN (SELECT "id" FROM "api_keys" WHERE "name" LIKE $1)`,
    [`${PREFIX}%`],
  );
  await ds.query(`DELETE FROM "api_keys" WHERE "name" LIKE $1`, [`${PREFIX}%`]);
  await ds.query(`DELETE FROM "project_members" WHERE "projectId" IN ($1,$2)`, [
    P1,
    P2,
  ]);
  await ds.query(`DELETE FROM "tasks" WHERE "name" LIKE $1`, [`${PREFIX}%`]);
  await ds.query(`DELETE FROM "model_prices" WHERE "model" LIKE $1`, [
    `${PREFIX}%`,
  ]);
  await ds.query(`DELETE FROM "projects" WHERE "id" IN ($1,$2)`, [P1, P2]);
  await ds.query(`DELETE FROM "users" WHERE "username" LIKE $1`, [
    `${PREFIX}%`,
  ]);
}

async function insertLog(opts: {
  apiKeyId: number;
  modelResolved: string | null;
  promptTokens: number;
  completionTokens: number;
  createdAt?: string;
  status?: string;
}): Promise<string> {
  const rows = await ds.query(
    `INSERT INTO "llm_gateway_call_logs"
       ("apiKeyId","modelRequested","modelResolved","status","promptTokens","completionTokens","createdAt")
     VALUES ($1,'w17',$2,$3,$4,$5,$6::timestamptz) RETURNING "id"`,
    [
      opts.apiKeyId,
      opts.modelResolved,
      opts.status ?? "ok",
      opts.promptTokens,
      opts.completionTokens,
      opts.createdAt ?? "2025-01-15T10:00:00Z",
    ],
  );
  return rows[0].id as string;
}

async function newUser(tag: string): Promise<number> {
  const rows = await ds.query(
    `INSERT INTO "users" ("username","email","password") VALUES ($1,$2,'x') RETURNING "id"`,
    [`${PREFIX}_${tag}`, `${PREFIX}_${tag}@w17.local`],
  );
  return Number(rows[0].id);
}

async function newApiKey(userId: number, tag: string): Promise<number> {
  const rows = await ds.query(
    `INSERT INTO "api_keys" ("userId","name","keyPrefix","keyHash")
     VALUES ($1,$2,$3,$4) RETURNING "id"`,
    [
      userId,
      `${PREFIX}_${tag}`,
      `w17k_${RUN.slice(0, 6)}_${tag}`,
      randomUUID().replace(/-/g, ""),
    ],
  );
  return Number(rows[0].id);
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
        entities: [AuditLog],
        synchronize: false,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([AuditLog]),
    ],
    controllers: [CostAttributionController],
    providers: [CostAttributionService, AuditService],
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

  await ds.query(
    `INSERT INTO "projects" ("id","name") VALUES ($1,$2), ($3,$4)`,
    [P1, P1_NAME, P2, P2_NAME],
  );
  u1 = await newUser("u1");
  u2 = await newUser("u2");
  u3 = await newUser("u3");
  u4 = await newUser("u4");
  u5 = await newUser("u5");

  await ds.query(
    `INSERT INTO "project_members" ("projectId","userId","role") VALUES
       ($1,$2,'member'), ($3,$4,'member'), ($1,$5,'member'), ($3,$5,'member')`,
    [P1, u1, P2, u2, u5],
  );
  await ds.query(
    `INSERT INTO "tasks" ("name","ownerUserId","projectId","triggerType")
     VALUES ($1,$2,$3,'manual')`,
    [`${PREFIX}_task_u3`, u3, P1],
  );

  k1 = await newApiKey(u1, "k1");
  k2 = await newApiKey(u2, "k2");
  k3 = await newApiKey(u3, "k3");
  k4 = await newApiKey(u4, "k4");
  k5 = await newApiKey(u5, "k5");

  await ds.query(
    `INSERT INTO "model_prices" ("provider","model","inputMicroUsdPer1k","outputMicroUsdPer1k","effectiveFrom")
     VALUES ('w17p',$1,1000,2000,'2025-01-01T00:00:00Z'),
            ('w17p',$2,9200000000000000000,0,'2025-01-01T00:00:00Z')`,
    [BASIC, PRICY],
  );

  await insertLog({
    apiKeyId: k1,
    modelResolved: BASIC,
    promptTokens: 1000,
    completionTokens: 500,
  });
  await insertLog({
    apiKeyId: k1,
    modelResolved: BASIC,
    promptTokens: 1,
    completionTokens: 1,
  });
  await insertLog({
    apiKeyId: k1,
    modelResolved: UNPRICED,
    promptTokens: 100,
    completionTokens: 50,
  });
  await insertLog({
    apiKeyId: k2,
    modelResolved: BASIC,
    promptTokens: 2000,
    completionTokens: 1000,
  });
  await insertLog({
    apiKeyId: k2,
    modelResolved: PRICY,
    promptTokens: 1000,
    completionTokens: 0,
  });
  await insertLog({
    apiKeyId: k3,
    modelResolved: BASIC,
    promptTokens: 500,
    completionTokens: 0,
  });
  await insertLog({
    apiKeyId: k4,
    modelResolved: UNPRICED,
    promptTokens: 0,
    completionTokens: 0,
  });
  await insertLog({
    apiKeyId: k5,
    modelResolved: BASIC,
    promptTokens: 0,
    completionTokens: 0,
  });
  // 非 ok 与窗外行必须被过滤（不应进入任何分组）
  await insertLog({
    apiKeyId: k1,
    modelResolved: BASIC,
    promptTokens: 999999,
    completionTokens: 999999,
    status: "error",
  });
  await insertLog({
    apiKeyId: k1,
    modelResolved: BASIC,
    promptTokens: 999999,
    completionTokens: 999999,
    createdAt: "2025-01-10T00:00:00Z",
  });
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup().catch(() => undefined);
  await app?.close().catch(() => undefined);
});

describeWithPg("W17-10 真 PG：cost-attribution 成本分摊", () => {
  it("groupBy=project 聚合准确：三组、合计、unpricedCoverage 0.25、bigint 字符串精确", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "project", from: FROM, to: TO })
      .set("x-test-role", "admin");
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.total).toBe(3);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.items.map((i: any) => i.key)).toEqual([P2, P1, "unassigned"]);

    const p2 = body.items.find((i: any) => i.key === P2);
    expect(p2).toMatchObject({
      label: P2_NAME,
      calls: 2,
      promptTokens: 3000,
      completionTokens: 1000,
      costMicroUsd: "9200000000000004000",
      pricedCalls: 2,
      unpricedCalls: 0,
    });
    expect(typeof p2.costMicroUsd).toBe("string");

    const p1 = body.items.find((i: any) => i.key === P1);
    expect(p1).toMatchObject({
      label: P1_NAME,
      calls: 5,
      promptTokens: 1601,
      completionTokens: 551,
      costMicroUsd: "2503",
      pricedCalls: 4,
      unpricedCalls: 1,
    });

    expect(body.items.find((i: any) => i.key === "unassigned")).toMatchObject({
      label: "无项目",
      calls: 1,
      promptTokens: 0,
      completionTokens: 0,
      costMicroUsd: "0",
      pricedCalls: 0,
      unpricedCalls: 1,
    });

    expect(body.summary).toEqual({
      totalCostMicroUsd: "9200000000000006503",
      totalCalls: 8,
      unpricedCalls: 2,
      unpricedCoverage: 0.25,
    });
  });

  it("groupBy=team 与 groupBy=employee 的 key/label/金额各自正确", async () => {
    const team = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "team", from: FROM, to: TO })
      .set("x-test-role", "admin")
      .expect(200);
    const teamKeys = team.body.items.map((i: any) => i.key).sort();
    expect(teamKeys).toEqual(
      [`team:${P2}`, `team:${P1}`, "team:unassigned"].sort(),
    );
    expect(
      team.body.items.find((i: any) => i.key === `team:${P1}`),
    ).toMatchObject({
      label: P1_NAME,
      calls: 5,
      costMicroUsd: "2503",
    });
    expect(
      team.body.items.find((i: any) => i.key === "team:unassigned"),
    ).toMatchObject({
      label: "未分组",
      unpricedCalls: 1,
    });

    const emp = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "employee", from: FROM, to: TO })
      .set("x-test-role", "admin")
      .expect(200);
    expect(emp.body.total).toBe(5);
    expect(
      emp.body.items.find((i: any) => i.key === `user:${u1}`),
    ).toMatchObject({
      label: `${PREFIX}_u1`,
      calls: 3,
      promptTokens: 1101,
      completionTokens: 551,
      costMicroUsd: "2003",
      pricedCalls: 2,
      unpricedCalls: 1,
    });
    expect(
      emp.body.items.find((i: any) => i.key === `user:${u2}`).costMicroUsd,
    ).toBe("9200000000000004000");
    expect(
      emp.body.items.find((i: any) => i.key === `user:${u4}`).unpricedCalls,
    ).toBe(1);
  });

  it("bigint 金额不丢精度：9.2e18 > Number.MAX_SAFE_INTEGER 仍以十进制字符串精确返回", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "project", from: FROM, to: TO })
      .set("x-test-role", "admin")
      .expect(200);
    const p2 = res.body.items.find((i: any) => i.key === P2);
    expect(typeof p2.costMicroUsd).toBe("string");
    expect(BigInt(p2.costMicroUsd) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(
      true,
    );
    expect(BigInt(p2.costMicroUsd)).toBe(9200000000000004000n);
    expect(BigInt(res.body.summary.totalCostMicroUsd)).toBe(
      9200000000000006503n,
    );
  });

  it("CSV 导出：UTF-8 BOM、表头、金额列与公式注入引号/逗号转义正确", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/cost-attribution/export")
      .query({ groupBy: "project", from: FROM, to: TO })
      .set("x-test-role", "admin");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const text = res.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trimEnd().split("\n");
    expect(lines[0]).toBe(
      "key,label,calls,promptTokens,completionTokens,costMicroUsd,pricedCalls,unpricedCalls",
    );
    expect(lines).toHaveLength(4);
    const p1line = lines.find((l) => l.startsWith(`${P1},`)) as string;
    // 公式前缀 = 加单引号，再按 RFC4180 用双引号包住并把内部引号翻倍。
    expect(p1line).toBe(`${P1},"'=SUM(1,2),""Alpha""",5,1601,551,2503,4,1`);
    expect(lines.find((l) => l.startsWith(`${P2},`))).toBe(
      `${P2},${P2_NAME},2,3000,1000,9200000000000004000,2,0`,
    );
  });

  it("审计：view/export 落 cost_attribution 审计行；非 ADMIN 403 COST_ATTRIBUTION_FORBIDDEN", async () => {
    const before = await ds.query(
      `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'cost_attribution.view'`,
    );
    await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "project", from: FROM, to: TO })
      .set("x-test-role", "admin")
      .expect(200);
    const after = await ds.query(
      `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = 'cost_attribution.view'`,
    );
    expect(Number(after[0].n)).toBe(Number(before[0].n) + 1);
    const last = await ds.query(
      `SELECT "resource","resourceId","detail" FROM "audit_logs" WHERE "action" = 'cost_attribution.view' ORDER BY "id" DESC LIMIT 1`,
    );
    expect(last[0].resource).toBe("cost_attribution");
    expect(last[0].resourceId).toBe("project");
    expect(last[0].detail).toMatchObject({
      groupBy: "project",
      from: FROM,
      to: TO,
    });

    const forbidden = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "project", from: FROM, to: TO })
      .set("x-test-role", "user");
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.errorCode).toBe("COST_ATTRIBUTION_FORBIDDEN");

    const bad = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "nope", from: FROM, to: TO })
      .set("x-test-role", "admin");
    expect(bad.status).toBe(400);
    expect(bad.body.errorCode).toBe("COST_ATTRIBUTION_INVALID_GROUP_BY");
  });

  it("同名模型多 provider（effectiveFrom 最新价）：byModel 应按 effectiveFrom DESC 取最新（实际取到最旧 → 缺陷）", async () => {
    const shared = `w17-shared-${RUN}`;
    await ds.query(
      `INSERT INTO "model_prices" ("provider","model","inputMicroUsdPer1k","outputMicroUsdPer1k","effectiveFrom")
       VALUES ('newer',$1,1000,1000,'2025-02-01T00:00:00Z'),
              ('older',$1,10,10,'2025-01-01T00:00:00Z')`,
      [shared],
    );
    await insertLog({
      apiKeyId: k1,
      modelResolved: shared,
      promptTokens: 1000,
      completionTokens: 0,
      createdAt: "2025-02-01T10:00:00Z",
    });

    const res = await request(app.getHttpServer())
      .get("/api/cost-attribution")
      .query({ groupBy: "employee", from: "2025-02-01", to: "2025-02-02" })
      .set("x-test-role", "admin")
      .expect(200);
    const item = res.body.items.find((i: any) => i.key === `user:${u1}`);
    expect(item.costMicroUsd).toBe("1000");
  });
});
