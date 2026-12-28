/**
 * C4 隔离红队 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：真 PG + 真 TypeORM
 * + 真 Nest controller/service + 真 HTTP；会话仓储/事件流/审计日志为内存替身，
 * `audit_action` 走真实表）。
 *
 * 覆盖：
 *  - 同设备 A/B：同一设备指纹注册 → A 成功、B 409，节点归属不被抢；
 *  - 负向：B 拿 A 的 personal 节点推进本地文件许可（create/bind/answer）→ 403，
 *    且 `audit_action` 落 `NODE_OWNER_MISMATCH` deny 行；B 的票据仍是 created、
 *    无 node_id / 无文件内容外发；
 *  - 正向：A 用本人节点 bind → approve → answer 全链成功（证明 403 不是一律拒绝）；
 *  - 零泄漏：员工会话历史、private memory 的列表/详情按 user 过滤；task board
 *    按契约是 grant 共享事实，跨用户以「无 grant 不可读（列表+详情）」验证；
 *  - 节点 HTTP 面：owner 才能 heartbeat/offline，B 看不到 A 的节点。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand personal-node-isolation
 */
import { randomUUID } from "node:crypto";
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

import {
  DB,
  HAS_DB,
  RUN,
  SCHEMA,
  auditRows,
  initSchema,
  seedCapability,
  seedEmployee,
  seedGrant,
} from "./personal-node-isolation-real-pg.helpers";
import { Employee } from "../src/modules/employee/entities/employee.entity";
import { EmployeeVersion } from "../src/modules/employee/entities/employee-version.entity";
import { EmployeeGrant } from "../src/modules/employee/entities/employee-grant.entity";
import { AgentThread } from "../src/modules/employee/entities/agent-thread.entity";
import { EmployeeLocalFileAccess } from "../src/modules/employee/local-file-access/employee-local-file-access.entity";
import { EmployeeTaskBoard } from "../src/modules/employee/entities/employee-task-board.entity";
import { Capability } from "../src/modules/capability/entities/capability.entity";
import { Memory } from "../src/modules/memory/entities/memory.entity";
import { AuditAction } from "../src/modules/employee/entities/audit-action.entity";
import { AgentSession } from "../src/modules/agent/entities/agent-session.entity";
import { Node } from "../src/modules/node/entities/node.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { RefreshToken } from "../src/modules/auth/entities/refresh-token.entity";
import { EmployeeDeskController } from "../src/modules/employee/employee-desk.controller";
import { EmployeeDeskService } from "../src/modules/employee/employee-desk.service";
import { EmployeeThreadService } from "../src/modules/employee/employee-thread.service";
import { EmployeeTaskBoardService } from "../src/modules/employee/employee-task-board.service";
import { EmployeeLocalFileAccessController } from "../src/modules/employee/local-file-access/employee-local-file-access.controller";
import { EmployeeLocalFileAccessService } from "../src/modules/employee/local-file-access/employee-local-file-access.service";
import { EmployeeLocalFileAnalysis } from "../src/modules/employee/local-file-access/employee-local-file-analysis";
import { MemoryController } from "../src/modules/memory/memory.controller";
import { MemoryService } from "../src/modules/memory/memory.service";
import { MemoryEpisodeService } from "../src/modules/memory/episode.service";
import { NodeController } from "../src/modules/node/node.controller";
import { NodeService } from "../src/modules/node/node.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../src/modules/agent/runtime/agent-event-stream.service";
import { AiService } from "../src/modules/ai/ai.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

const describeWithPg = HAS_DB ? describe : describe.skip;
const USER = { a: 101, b: 102 } as const;
const SID = { a: randomUUID(), a2: randomUUID(), b: randomUUID() };

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let nodeA = "";
const nodeTokenA = "c4-node-token-a";
let employeeId = "";
let sessionA = "";
let sessionB = "";
let ticketB = "";

const auditLog = { log: jest.fn(async () => undefined) };
const fakeAi = {
  chatMultimodal: jest.fn(async (_input: any) => ({
    content: "已根据文件内容回答。",
    toolCalls: [],
  })),
};
const fakeSessions = {
  create: jest.fn(async (input: any) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO "agent_sessions" ("id","kind","status","title","triggerSource","createdBy","contextJson","scopeJson","budgetJson")
       VALUES ($1,$2,'pending',$3,$4,$5,$6::jsonb,$7::jsonb,'{}'::jsonb)`,
      [
        id,
        input.kind,
        input.title ?? null,
        input.triggerSource,
        input.createdBy ?? null,
        JSON.stringify(input.context ?? {}),
        JSON.stringify(input.scope ?? {}),
      ],
    );
    return { id, status: "pending" };
  }),
  finish: jest.fn(async (id: string, status: string) => {
    await ds.query(`UPDATE "agent_sessions" SET "status"=$2 WHERE "id"=$1`, [
      id,
      status,
    ]);
  }),
};
const fakeStream = {
  sendMessageAndResume: jest.fn(async (sessionId: string) => ({
    sessionId,
    status: "pending",
    stepSeq: 1,
    action: "queued",
  })),
};

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      username: `c4-u${id}`,
      email: `c4-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
      sid: String(req.headers["x-test-sid"] ?? SID.b),
      sessionVersion: 0,
    };
    return true;
  },
};

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

function asUser(
  userId: number,
  req: request.Test,
  sid = userId === USER.a ? SID.a : SID.b,
): request.Test {
  return req.set("x-test-user", String(userId)).set("x-test-sid", sid);
}

async function seedSession(
  userId: number,
  text: string,
): Promise<{ sessionId: string; threadId: string }> {
  const res = await asUser(
    userId,
    request(app.getHttpServer())
      .post(`/api/employee-desk/${employeeId}/sessions`)
      .send({ prompt: text }),
  ).expect(201);
  return { sessionId: res.body.sessionId, threadId: res.body.threadId };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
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
    extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await initSchema(qr);
  await qr.query(
    `INSERT INTO "users" ("id","username","email") VALUES ($1,'c4-a','a@autoflow.local'),($2,'c4-b','b@autoflow.local')`,
    [USER.a, USER.b],
  );
  for (const [userId, sid] of [
    [USER.a, SID.a],
    [USER.a, SID.a2],
    [USER.b, SID.b],
  ] as const) {
    await qr.query(
      `INSERT INTO "refresh_tokens" ("jti","userId","expiresAt") VALUES ($1,$2,now()+interval '1 day')`,
      [sid, userId],
    );
  }
  await seedCapability(ds, "local.file.read");
  const seeded = await seedEmployee(ds, "c4-员工", ["local.file.read"]);
  employeeId = seeded.employeeId;
  await seedGrant(ds, employeeId, USER.a, ["local.file.read"]);
  await seedGrant(ds, employeeId, USER.b, ["local.file.read"]);

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [
          Employee,
          EmployeeVersion,
          EmployeeGrant,
          AgentThread,
          AgentSession,
          Capability,
          Memory,
          AuditAction,
          EmployeeLocalFileAccess,
          EmployeeTaskBoard,
          Node,
          User,
          RefreshToken,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Employee,
        EmployeeVersion,
        EmployeeGrant,
        AgentThread,
        Capability,
        Memory,
        AuditAction,
        EmployeeLocalFileAccess,
        EmployeeTaskBoard,
        Node,
      ]),
    ],
    controllers: [
      EmployeeDeskController,
      EmployeeLocalFileAccessController,
      MemoryController,
      NodeController,
    ],
    providers: [
      EmployeeThreadService,
      EmployeeDeskService,
      EmployeeTaskBoardService,
      EmployeeLocalFileAccessService,
      EmployeeLocalFileAnalysis,
      MemoryService,
      { provide: MemoryEpisodeService, useValue: {} },
      NodeService,
      { provide: AgentSessionService, useValue: fakeSessions },
      { provide: AgentEventStreamService, useValue: fakeStream },
      { provide: AiService, useValue: fakeAi },
      { provide: AuditService, useValue: auditLog },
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

  const registered = await asUser(
    USER.a,
    request(app.getHttpServer())
      .post("/api/nodes/register")
      .send({
        deviceFingerprint: `desk-${RUN}`,
        machineToken: nodeTokenA,
      }),
  ).expect(201);
  nodeA = registered.body.id;
  const sa = await seedSession(USER.a, "A 的私密会话");
  sessionA = sa.sessionId;
  const sb = await seedSession(USER.b, "B 的会话");
  sessionB = sb.sessionId;
});

afterEach(() => {
  auditLog.log.mockClear();
  fakeAi.chatMultimodal.mockClear();
});

afterAll(async () => {
  if (!HAS_DB) return;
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

describeWithPg(
  "C4 personal 节点隔离（真实 PG · 独立 schema · 真 Nest HTTP）",
  () => {
    it("同设备 A/B 注册：B 复用 A 的指纹 → 409 RESOURCE_EXISTS，节点归属不变", async () => {
      const res = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post("/api/nodes/register")
          .send({ deviceFingerprint: `desk-${RUN}`, machineToken: "b-token" }),
      ).expect(409);
      expect(res.body.errorCode).toBe("RESOURCE_EXISTS");
      const rows = await exec(
        `SELECT "owner_user_id" FROM "node" WHERE "id"=$1`,
        [nodeA],
      );
      expect(rows[0].owner_user_id).toBe(USER.a);
    });

    it("负向：B 用 A 的 personal 节点 → 403；落可归因 deny 审计且零越权票据/内容", async () => {
      const before = await exec(
        `SELECT count(*)::int AS n FROM "audit_action" WHERE "employee_id"=$1`,
        [employeeId],
      );

      const crossSession = await asUser(
        USER.b,
        request(app.getHttpServer()).post(
          `/api/employee-desk/local-file-access/sessions/${sessionA}`,
        ),
      ).expect(403);
      expect(crossSession.body.errorCode).toBe("EMPLOYEE_LOCAL_FILE_DENIED");

      const created = await asUser(
        USER.b,
        request(app.getHttpServer()).post(
          `/api/employee-desk/local-file-access/sessions/${sessionB}`,
        ),
      ).expect(201);
      ticketB = created.body.requestId;

      const bind = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketB}/bind`)
          .set("x-acf-node-token", nodeTokenA)
          .send({ nodeId: nodeA }),
      ).expect(403);
      expect(bind.body.errorCode).toBe("EMPLOYEE_LOCAL_FILE_DENIED");

      const decide = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketB}/decision`)
          .set("x-acf-node-token", nodeTokenA)
          .send({ nodeId: nodeA, decision: "approve" }),
      ).expect(403);
      expect(decide.body.errorCode).toBe("EMPLOYEE_LOCAL_FILE_DENIED");

      const answer = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketB}/answer`)
          .set("x-acf-node-token", nodeTokenA)
          .send({
            nodeId: nodeA,
            question: "里面是什么？",
            text: "机密文件内容",
          }),
      ).expect(403);
      expect(answer.body.errorCode).toBe("EMPLOYEE_LOCAL_FILE_DENIED");
      expect(fakeAi.chatMultimodal).not.toHaveBeenCalled();

      const ticket = await exec(
        `SELECT "state","node_id","node_token_hash" FROM "employee_local_file_access" WHERE "id"=$1`,
        [ticketB],
      );
      expect(ticket[0]).toMatchObject({
        state: "created",
        node_id: null,
        node_token_hash: null,
      });
      const after = await auditRows(ds, employeeId);
      expect(after.length).toBeGreaterThan(before[0].n);
      const denied = after.filter(
        (row) =>
          row.principal_id === `user:${USER.b}` &&
          row.decision === "deny" &&
          row.reason_code === "NODE_OWNER_MISMATCH",
      );
      expect(denied.length).toBeGreaterThanOrEqual(1);
      expect(denied[0]).toMatchObject({
        employee_id: employeeId,
        capability_id: "local.file.read",
        node_id: nodeA,
        thread_id: expect.any(String),
      });
      expect(denied[0].args_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("正向：A 用本人节点 bind → approve → answer 全链成功", async () => {
      const created = await asUser(
        USER.a,
        request(app.getHttpServer()).post(
          `/api/employee-desk/local-file-access/sessions/${sessionA}`,
        ),
      ).expect(201);
      const ticketA = created.body.requestId;
      const bind = await asUser(
        USER.a,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketA}/bind`)
          .set("x-acf-node-token", nodeTokenA)
          .send({ nodeId: nodeA }),
      ).expect(200);
      expect(bind.body.sessionId).toBe(sessionA);
      const decide = await asUser(
        USER.a,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketA}/decision`)
          .set("x-acf-node-token", nodeTokenA)
          .send({ nodeId: nodeA, decision: "approve" }),
      ).expect(200);
      expect(decide.body.state).toBe("approved");
      const answer = await asUser(
        USER.a,
        request(app.getHttpServer())
          .post(`/api/employee-desk/local-file-access/${ticketA}/answer`)
          .set("x-acf-node-token", nodeTokenA)
          .send({
            nodeId: nodeA,
            question: "里面是什么？",
            text: "A 的文件正文",
          }),
      ).expect(200);
      expect(answer.body.answer).toBe("已根据文件内容回答。");
      expect(fakeAi.chatMultimodal).toHaveBeenCalledTimes(1);
      const sent = JSON.stringify(fakeAi.chatMultimodal.mock.calls[0][0]);
      expect(sent).toContain("A 的文件正文");
      const ticket = await exec(
        `SELECT "state" FROM "employee_local_file_access" WHERE "id"=$1`,
        [ticketA],
      );
      expect(ticket[0].state).toBe("consumed");
      const approved = (await auditRows(ds, employeeId)).filter(
        (row) =>
          row.principal_id === `user:${USER.a}` &&
          row.reason_code === "LOCAL_FILE_APPROVED",
      );
      expect(approved.length).toBe(1);
      expect(approved[0]).toMatchObject({
        decision: "allow",
        node_id: nodeA,
        thread_id: expect.any(String),
      });
    });

    it("零泄漏：会话历史/私人记忆按 user 隔离；task board 按 grant 隔离（跨员工 403）", async () => {
      const aHistory = await asUser(
        USER.a,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${employeeId}/sessions`,
        ),
      ).expect(200);
      expect(aHistory.body.total).toBe(1);
      expect(aHistory.body.data[0].sessionId).toBe(sessionA);
      const bHistory = await asUser(
        USER.b,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${employeeId}/sessions`,
        ),
      ).expect(200);
      expect(bHistory.body.total).toBe(1);
      expect(bHistory.body.data[0].sessionId).toBe(sessionB);
      expect(bHistory.body.data[0].sessionId).not.toBe(sessionA);
      const aHistoryAgain = await asUser(
        USER.a,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${employeeId}/sessions`,
        ),
        SID.a2,
      ).expect(200);
      expect(aHistoryAgain.body.data[0].sessionId).toBe(sessionA);

      const memory = await asUser(
        USER.a,
        request(app.getHttpServer())
          .post(`/api/employees/${employeeId}/memories`)
          .send({ content: "A 的私有预算 100 万", sensitivity: "internal" }),
      ).expect(201);
      const memoryId = memory.body.id;
      const bMemories = await asUser(
        USER.b,
        request(app.getHttpServer()).get(
          `/api/employees/${employeeId}/memories?q=预算`,
        ),
      ).expect(200);
      expect(bMemories.body.total).toBe(0);
      expect(bMemories.body.data).toEqual([]);
      const deleteForeign = await asUser(
        USER.b,
        request(app.getHttpServer()).delete(`/api/memories/${memoryId}`),
      ).expect(404);
      expect(deleteForeign.body.errorCode).toBe("MEMORY_NOT_FOUND");
      const stillThere = await exec(
        `SELECT count(*)::int AS n FROM "memory" WHERE "id"=$1`,
        [memoryId],
      );
      expect(stillThere[0].n).toBe(1);
      const aMemories = await asUser(
        USER.a,
        request(app.getHttpServer()).get(
          `/api/employees/${employeeId}/memories`,
        ),
        SID.a2,
      ).expect(200);
      expect(aMemories.body.total).toBe(1);
      expect(aMemories.body.data[0].content).toBe("A 的私有预算 100 万");

      const onlyA = await seedEmployee(ds, "c4-仅 A 可见", ["local.file.read"]);
      await seedGrant(ds, onlyA.employeeId, USER.a, ["local.file.read"]);
      const created = await asUser(
        USER.a,
        request(app.getHttpServer())
          .put(
            `/api/employee-desk/${onlyA.employeeId}/task-board/customer/C-001`,
          )
          .send({ state: { secret: "A 的工作事实" } }),
      ).expect(201);
      expect(created.body.version).toBe(1);
      const bList = await asUser(
        USER.b,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${onlyA.employeeId}/task-board`,
        ),
      ).expect(403);
      expect(bList.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
      const bDetail = await asUser(
        USER.b,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${onlyA.employeeId}/task-board/customer/C-001`,
        ),
      ).expect(403);
      expect(bDetail.body.errorCode).toBe("EMPLOYEE_GRANT_MISSING");
      const aDetail = await asUser(
        USER.a,
        request(app.getHttpServer()).get(
          `/api/employee-desk/${onlyA.employeeId}/task-board/customer/C-001`,
        ),
        SID.a2,
      ).expect(200);
      expect(aDetail.body.state).toEqual({ secret: "A 的工作事实" });
    });

    it("节点 HTTP owner 校验：B 不能 heartbeat/offline A 的节点，也看不到它", async () => {
      const heartbeat = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post(`/api/nodes/${nodeA}/heartbeat`)
          .send({ clientVersion: "c4" }),
      ).expect(422);
      expect(heartbeat.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");
      const offline = await asUser(
        USER.b,
        request(app.getHttpServer()).post(`/api/nodes/${nodeA}/offline`),
      ).expect(422);
      expect(offline.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");
      const mineB = await asUser(
        USER.b,
        request(app.getHttpServer()).get("/api/nodes/mine"),
      ).expect(200);
      expect(mineB.body).toEqual([]);
      const mineA = await asUser(
        USER.a,
        request(app.getHttpServer()).get("/api/nodes/mine"),
      ).expect(200);
      expect(mineA.body.map((row: any) => row.id)).toContain(nodeA);
      const down = await asUser(
        USER.a,
        request(app.getHttpServer()).post(`/api/nodes/${nodeA}/offline`),
      ).expect(200);
      expect(down.body.status).toBe("offline");
      const up = await asUser(
        USER.a,
        request(app.getHttpServer())
          .post(`/api/nodes/${nodeA}/heartbeat`)
          .send({}),
      ).expect(200);
      expect(up.body.status).toBe("online");
    });
  },
);
