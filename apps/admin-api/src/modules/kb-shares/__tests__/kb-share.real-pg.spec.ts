/**
 * W17-10 · W16-7 知识库文档外部分享 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w17_verify，286 条迁移）+ 真 Nest HTTP（supertest）+ 真 KbShareService
 * + 真 AuditService。断言落点：kb_share_links 行（sha256 快照）、公开读 200/410、
 * TTL 1..90 与 90 天总寿命封顶、kb_share.public_read 审计只含 linkId。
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

import { KbShareService } from "../kb-share.service";
import { KbShareLink } from "../entities/kb-share-link.entity";
import { KbSharesController } from "../kb-share.controller";
import { KbSharesPublicController } from "../kb-share-public.controller";
import { KbDoc } from "../../knowledge-base/entities/kb-doc.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { AuditService } from "../../audit/audit.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { HttpExceptionFilter } from "../../../common/filters/http-exception.filter";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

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
const PREFIX = `w17kb_${RUN}`;
const DAY_MS = 24 * 60 * 60 * 1000;

let moduleRef: TestingModule;
let ds: DataSource;
let app: INestApplication;
let svc: KbShareService;
let ownerId: number;
let owner: AuthUser;
let docId: string;

let link1Id = "";
let link1Token = "";

const jwtGuardStub = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const raw = req.headers["x-test-user"];
    if (!raw) throw new UnauthorizedException();
    req.user = {
      id: Number(raw),
      username: String(req.headers["x-test-username"] ?? `${PREFIX}_owner`),
      email: `${PREFIX}_owner@w17.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
    };
    return true;
  },
};

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

async function cleanup(): Promise<void> {
  await ds.query(
    `DELETE FROM "kb_share_links" WHERE "createdByUserId" IN
       (SELECT "id"::text FROM "users" WHERE "username" LIKE $1)`,
    [`${PREFIX}%`],
  );
  await ds.query(
    `DELETE FROM "kb_docs" WHERE "ownerUserId" IN
       (SELECT "id" FROM "users" WHERE "username" LIKE $1)`,
    [`${PREFIX}%`],
  );
  await ds.query(`DELETE FROM "users" WHERE "username" LIKE $1`, [
    `${PREFIX}%`,
  ]);
}

async function auditCount(action: string, resourceId: string): Promise<number> {
  const rows = await ds.query(
    `SELECT count(*)::int AS n FROM "audit_logs" WHERE "action" = $1 AND "resourceId" = $2`,
    [action, resourceId],
  );
  return Number(rows[0]?.n ?? 0);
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
        entities: [KbShareLink, KbDoc, AuditLog],
        synchronize: false,
        retryAttempts: 1,
      }),
      TypeOrmModule.forFeature([KbShareLink, KbDoc, AuditLog]),
    ],
    controllers: [KbSharesController, KbSharesPublicController],
    providers: [KbShareService, AuditService],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(jwtGuardStub)
    .compile();

  ds = moduleRef.get(DataSource);
  svc = moduleRef.get(KbShareService);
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
  const u = await ds.query(
    `INSERT INTO "users" ("username","email","password","role","isActive")
     VALUES ($1,$2,'x','user',true) RETURNING "id"`,
    [`${PREFIX}_owner`, `${PREFIX}_owner@w17.local`],
  );
  ownerId = Number(u[0].id);
  owner = {
    id: ownerId,
    username: `${PREFIX}_owner`,
    email: `${PREFIX}_owner@w17.local`,
    role: UserRole.USER,
    isActive: true,
  };
  docId = randomUUID();
  await ds.query(
    `INSERT INTO "kb_docs" ("id","title","content","visibility","ownerUserId")
     VALUES ($1,'W17 Original Title','W17 original body content','private',$2)`,
    [docId, ownerId],
  );
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup().catch(() => undefined);
  await app?.close().catch(() => undefined);
});

describeWithPg("W17-10 真 PG：kb-share 知识库外部分享", () => {
  it("创建分享：不可变快照 + sha256 token + 7 天 TTL → 公开读 200 且审计只记 linkId", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/kb-shares")
      .set("x-test-user", String(ownerId))
      .send({ docId, ttlDays: 7 })
      .expect(201);

    link1Id = res.body.link.id;
    link1Token = res.body.token;
    expect(link1Token).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.link).toMatchObject({
      docId,
      titleSnapshot: "W17 Original Title",
      ttlDays: 7,
      revokedAt: null,
      status: "active",
    });
    expect(res.body.url).toContain(`/api/kb-shares/public/${link1Token}`);

    const rows = await ds.query(
      `SELECT "tokenHash","titleSnapshot","contentSnapshot","ttlDays","expiresAt","revokedAt","createdByUserId","createdAt"
         FROM "kb_share_links" WHERE "id" = $1`,
      [link1Id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(sha256(link1Token));
    expect(rows[0].tokenHash).not.toBe(link1Token);
    expect(JSON.stringify(rows[0])).not.toContain(link1Token);
    expect(rows[0].titleSnapshot).toBe("W17 Original Title");
    expect(rows[0].contentSnapshot).toBe("W17 original body content");
    expect(rows[0].ttlDays).toBe(7);
    expect(rows[0].revokedAt).toBeNull();
    expect(rows[0].createdByUserId).toBe(String(ownerId));
    expect(
      Math.abs(
        new Date(rows[0].expiresAt).getTime() -
          new Date(rows[0].createdAt).getTime() -
          7 * DAY_MS,
      ),
    ).toBeLessThan(5000);

    // 快照不随源文档改动
    await ds.query(
      `UPDATE "kb_docs" SET "title" = 'CHANGED AFTER SHARE', "content" = 'CHANGED' WHERE "id" = $1`,
      [docId],
    );
    const pub = await request(app.getHttpServer())
      .get(`/api/kb-shares/public/${link1Token}`)
      .expect(200);
    expect(pub.body).toMatchObject({
      title: "W17 Original Title",
      content: "W17 original body content",
    });

    expect(await auditCount("kb_share.create", link1Id)).toBe(1);
    expect(await auditCount("kb_share.public_read", link1Id)).toBe(1);
    const audit = await ds.query(
      `SELECT "detail","resource","userId" FROM "audit_logs"
        WHERE "action" = 'kb_share.public_read' AND "resourceId" = $1`,
      [link1Id],
    );
    expect(audit[0].detail).toEqual({ linkId: link1Id });
    expect(Object.keys(audit[0].detail)).toEqual(["linkId"]);
    expect(JSON.stringify(audit[0].detail)).not.toContain(link1Token);
    expect(JSON.stringify(audit[0].detail)).not.toContain("W17 original body");
    expect(audit[0].resource).toBe("kb_share_link");
  });

  it("过期：公开读 410 KB_SHARE_UNAVAILABLE，且不写 public_read 审计", async () => {
    const before = await auditCount("kb_share.public_read", link1Id);
    await ds.query(
      `UPDATE "kb_share_links" SET "expiresAt" = now() - interval '1 minute' WHERE "id" = $1`,
      [link1Id],
    );
    const res = await request(app.getHttpServer()).get(
      `/api/kb-shares/public/${link1Token}`,
    );
    expect(res.status).toBe(410);
    expect(res.body.errorCode).toBe("KB_SHARE_UNAVAILABLE");
    expect(await auditCount("kb_share.public_read", link1Id)).toBe(before);
  });

  it("撤销后公开读 410，restore 后恢复 200，revokedAt 真落库", async () => {
    const created = await request(app.getHttpServer())
      .post("/api/kb-shares")
      .set("x-test-user", String(ownerId))
      .send({ docId, ttlDays: 7 })
      .expect(201);
    const id = created.body.link.id as string;
    const token = created.body.token as string;

    await request(app.getHttpServer())
      .post(`/api/kb-shares/${id}/revoke`)
      .set("x-test-user", String(ownerId))
      .expect(200);
    const revoked = await ds.query(
      `SELECT "revokedAt" FROM "kb_share_links" WHERE "id" = $1`,
      [id],
    );
    expect(revoked[0].revokedAt).not.toBeNull();

    const denied = await request(app.getHttpServer()).get(
      `/api/kb-shares/public/${token}`,
    );
    expect(denied.status).toBe(410);
    expect(denied.body.errorCode).toBe("KB_SHARE_UNAVAILABLE");
    expect(await auditCount("kb_share.revoke", id)).toBe(1);

    await request(app.getHttpServer())
      .post(`/api/kb-shares/${id}/restore`)
      .set("x-test-user", String(ownerId))
      .expect(200);
    const restored = await ds.query(
      `SELECT "revokedAt" FROM "kb_share_links" WHERE "id" = $1`,
      [id],
    );
    expect(restored[0].revokedAt).toBeNull();
    await request(app.getHttpServer())
      .get(`/api/kb-shares/public/${token}`)
      .expect(200);
    expect(await auditCount("kb_share.restore", id)).toBe(1);
  });

  it("TTL 上限校验：1..90 边界、91 → 400 KB_SHARE_INVALID_TTL、总寿命封顶 90 天", async () => {
    const tooHigh = await request(app.getHttpServer())
      .post("/api/kb-shares")
      .set("x-test-user", String(ownerId))
      .send({ docId, ttlDays: 91 });
    expect(tooHigh.status).toBe(400);

    await expect(svc.create(owner, docId, 91)).rejects.toMatchObject({
      errorCode: "KB_SHARE_INVALID_TTL",
    });

    const atMax = await request(app.getHttpServer())
      .post("/api/kb-shares")
      .set("x-test-user", String(ownerId))
      .send({ docId, ttlDays: 90 })
      .expect(201);
    const row90 = await ds.query(
      `SELECT "ttlDays","expiresAt","createdAt" FROM "kb_share_links" WHERE "id" = $1`,
      [atMax.body.link.id],
    );
    expect(row90[0].ttlDays).toBe(90);
    expect(
      Math.abs(
        new Date(row90[0].expiresAt).getTime() -
          new Date(row90[0].createdAt).getTime() -
          90 * DAY_MS,
      ),
    ).toBeLessThan(5000);

    // 85 天前创建的链接再调 ttl=30：应 cap 在 createdAt+90d（不是 now+30d）
    const id = atMax.body.link.id as string;
    await ds.query(
      `UPDATE "kb_share_links" SET "createdAt" = now() - interval '85 days' WHERE "id" = $1`,
      [id],
    );
    const beforeRow = await ds.query(
      `SELECT "createdAt" FROM "kb_share_links" WHERE "id" = $1`,
      [id],
    );
    const patched = await request(app.getHttpServer())
      .patch(`/api/kb-shares/${id}/ttl`)
      .set("x-test-user", String(ownerId))
      .send({ ttlDays: 30 });
    expect(patched.status).toBe(200);
    expect(patched.body.ttlDays).toBe(30);
    const capped = new Date(patched.body.expiresAt).getTime();
    const createdAt = new Date(beforeRow[0].createdAt).getTime();
    expect(Math.abs(capped - (createdAt + 90 * DAY_MS))).toBeLessThan(2000);

    const tooHighPatch = await request(app.getHttpServer())
      .patch(`/api/kb-shares/${id}/ttl`)
      .set("x-test-user", String(ownerId))
      .send({ ttlDays: 91 });
    expect(tooHighPatch.status).toBe(400);
  });
});
