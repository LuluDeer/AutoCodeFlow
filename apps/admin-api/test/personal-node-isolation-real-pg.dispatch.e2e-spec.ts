/**
 * C4-b（D-11）personal 派发闸 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级：
 * 真 PG + 真 TypeORM + 真 Nest controller/service + 真 HTTP）。
 *
 * 覆盖：
 *  - ADMIN `POST /nodes/:id/executor` 绑定 personal 节点 → `node.executor.bind` 审计；
 *  - B 的 pinned 任务命中 A 的 personal 节点 → 403 `PERSONAL_NODE_TASK_FORBIDDEN`
 *    + `audit_logs` 一条（action/resourceId/detail.taskId），且零执行行；
 *  - A 自己的 pinned 任务 → 201（进入既有入队路径）；
 *  - shared 节点绑定的 executor 不参与 personal 闸；
 *  - 同一 executor 绑第二个节点 → 409；解绑后 B 不再 403。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand personal-node-isolation-real-pg.dispatch
 */
import { randomUUID } from "node:crypto";
import { DataSource, QueryRunner } from "typeorm";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { APP_GUARD } from "@nestjs/core";
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import request from "supertest";

import { DB, HAS_DB, RUN } from "./personal-node-isolation-real-pg.helpers";
import { AddExecutionTriggerProvenance1790000000230 } from "../src/migrations/1790000000230-AddExecutionTriggerProvenance";
import { Task } from "../src/modules/task/entities/task.entity";
import { TaskExecution } from "../src/modules/task/entities/task-execution.entity";
import { ExecutionLogLine } from "../src/modules/task/entities/execution-log-line.entity";
import { TaskVersion } from "../src/modules/task/entities/task-version.entity";
import { Project } from "../src/modules/project/project.entity";
import { Application } from "../src/modules/application/entities/application.entity";
import { AuditLog } from "../src/modules/audit/entities/audit-log.entity";
import { Node } from "../src/modules/node/entities/node.entity";
import { TaskController } from "../src/modules/task/task.controller";
import { TaskService } from "../src/modules/task/task.service";
import { TaskWebhookService } from "../src/modules/task/task-webhook.service";
import { NodeController } from "../src/modules/node/node.controller";
import { NodeService } from "../src/modules/node/node.service";
import { AuditService } from "../src/modules/audit/audit.service";
import { SchedulerService } from "../src/modules/scheduler/scheduler.service";
import { SchedulerMetricsService } from "../src/modules/scheduler/scheduler-metrics.service";
import { ExecutorService } from "../src/modules/executor/executor.service";
import { AiService } from "../src/modules/ai/ai.service";
import { AiAnalysisService } from "../src/modules/ai/ai-analysis.service";
import { SecretsCryptoService } from "../src/common/utils/secret-crypto.util.service";
import { ConfigService } from "@nestjs/config";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { RolesGuard } from "../src/common/guards/roles.guard";
import { HttpExceptionFilter } from "../src/common/filters/http-exception.filter";

jest.setTimeout(180_000);

const describeWithPg = HAS_DB ? describe : describe.skip;
const SCHEMA = `pdispatch_${RUN}`;
const USER = { admin: 100, a: 101, b: 102 } as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let app: INestApplication;
let nodeA1 = "";
let nodeA2 = "";
let executorA = "";
let executorShared = "";
let taskA = "";
let taskB = "";
let taskShared = "";

const fakeQueue = { add: jest.fn(async () => ({ id: "job-1" })) };
const fakeExecutor = { notifyExecutorKill: jest.fn(async () => undefined) };
const fakeSecrets = {
  maskForResponse: (value: unknown) => value,
  encryptForStorage: (value: unknown) => value,
  decryptForDispatch: (value: unknown) => value,
};

const jwtGuard = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const rawId = req.headers["x-test-user"];
    if (!rawId) throw new UnauthorizedException();
    const id = Number(rawId);
    req.user = {
      id,
      username: `c4b-u${id}`,
      email: `c4b-u${id}@autoflow.local`,
      role: String(req.headers["x-test-role"] ?? "user"),
      isActive: true,
      sid: randomUUID(),
      sessionVersion: 0,
    };
    return true;
  },
};

function asUser(
  userId: number,
  req: request.Test,
  role = "user",
): request.Test {
  return req.set("x-test-user", String(userId)).set("x-test-role", role);
}

async function exec(sqlText: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sqlText, params);
}

async function seedTask(
  name: string,
  ownerUserId: number,
  executorId: string,
): Promise<string> {
  const id = randomUUID();
  await exec(
    `INSERT INTO "tasks" ("id","name","triggerType","ownerUserId","executorId")
     VALUES ($1,$2,'manual',$3,$4)`,
    [id, name, ownerUserId, executorId],
  );
  return id;
}

function triggerTask(userId: number, taskId: string): request.Test {
  return asUser(
    userId,
    request(app.getHttpServer()).post(`/api/tasks/${taskId}/trigger`).send({}),
  );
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
  await qr.query(`SET search_path TO "${SCHEMA}", public`);
  await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY,"username" varchar(64),"email" varchar(128))`,
  );
  await qr.query(
    `CREATE TABLE "executors" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
  );
  for (const table of ["node", "audit_logs", "tasks", "task_executions"]) {
    await qr.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (LIKE public."${table}" INCLUDING ALL)`,
    );
  }
  await new AddExecutionTriggerProvenance1790000000230().up(qr);
  await qr.query(
    `INSERT INTO "users" ("id","username","email") VALUES ($1,'c4b-admin','admin@autoflow.local'),($2,'c4b-a','a@autoflow.local'),($3,'c4b-b','b@autoflow.local')`,
    [USER.admin, USER.a, USER.b],
  );
  executorA = randomUUID();
  executorShared = randomUUID();
  await qr.query(`INSERT INTO "executors" ("id") VALUES ($1),($2)`, [
    executorA,
    executorShared,
  ]);
  await qr.query(
    `INSERT INTO "node" ("id","device_fingerprint","machine_token_hash","owner_user_id","executor_id","capability_profile","asset_ownership","status","resource_limits","created_at","updated_at")
     VALUES ($1,$2,$3,NULL,$4,'shared','corporate','online','{}'::jsonb,now(),now())`,
    [randomUUID(), `shared-${RUN}`, "a".repeat(64), executorShared],
  );
  taskA = await seedTask(`c4b-a-${RUN}`, USER.a, executorA);
  taskB = await seedTask(`c4b-b-${RUN}`, USER.b, executorA);
  taskShared = await seedTask(`c4b-shared-${RUN}`, USER.b, executorShared);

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
          Task,
          TaskExecution,
          ExecutionLogLine,
          TaskVersion,
          Project,
          Application,
          AuditLog,
          Node,
        ],
        synchronize: false,
        installExtensions: false,
        extra: { max: 6, options: `-c search_path=${SCHEMA},public` },
      }),
      TypeOrmModule.forFeature([
        Task,
        TaskExecution,
        ExecutionLogLine,
        TaskVersion,
        AuditLog,
        Node,
      ]),
    ],
    controllers: [TaskController, NodeController],
    providers: [
      TaskService,
      NodeService,
      AuditService,
      { provide: getQueueToken("task-queue"), useValue: fakeQueue },
      { provide: SchedulerService, useValue: {} },
      { provide: ExecutorService, useValue: fakeExecutor },
      { provide: AiService, useValue: {} },
      { provide: AiAnalysisService, useValue: {} },
      {
        provide: ConfigService,
        useValue: { get: () => undefined },
      },
      { provide: SecretsCryptoService, useValue: fakeSecrets },
      { provide: TaskWebhookService, useValue: {} },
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

  const first = await asUser(
    USER.a,
    request(app.getHttpServer())
      .post("/api/nodes/register")
      .send({ deviceFingerprint: `desk-a1-${RUN}`, machineToken: "token-a1" }),
  ).expect(201);
  nodeA1 = first.body.id;
  const second = await asUser(
    USER.a,
    request(app.getHttpServer())
      .post("/api/nodes/register")
      .send({ deviceFingerprint: `desk-a2-${RUN}`, machineToken: "token-a2" }),
  ).expect(201);
  nodeA2 = second.body.id;
  await asUser(
    USER.admin,
    request(app.getHttpServer())
      .post(`/api/nodes/${nodeA1}/executor`)
      .send({ executorId: executorA }),
    "admin",
  ).expect(200);
});

afterEach(() => {
  fakeQueue.add.mockClear();
  fakeExecutor.notifyExecutorKill.mockClear();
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
  "C4-b personal 派发闸（真实 PG · 独立 schema · 真 Nest HTTP）",
  () => {
    it("ADMIN 绑定 personal 节点到 executor，并写 node.executor.bind 审计", async () => {
      const node = await exec(
        `SELECT "executor_id","capability_profile" FROM "node" WHERE "id"=$1`,
        [nodeA1],
      );
      expect(node[0]).toMatchObject({
        executor_id: executorA,
        capability_profile: "personal",
      });
      const audits = await exec(
        `SELECT "action","resource","resourceId","detail" FROM "audit_logs"
        WHERE "action"='node.executor.bind' AND "resourceId"=$1`,
        [nodeA1],
      );
      expect(audits).toHaveLength(1);
      expect(audits[0].resource).toBe("node");
      expect(audits[0].detail).toMatchObject({
        nodeId: nodeA1,
        executorId: executorA,
      });
    });

    it("绑定不存在的 executor → 422，且不改变节点绑定", async () => {
      const res = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .post(`/api/nodes/${nodeA2}/executor`)
          .send({ executorId: randomUUID() }),
        "admin",
      ).expect(422);
      expect(res.body.errorCode).toBe("RELATED_RESOURCE_NOT_FOUND");
      const node = await exec(
        `SELECT "executor_id" FROM "node" WHERE "id"=$1`,
        [nodeA2],
      );
      expect(node[0].executor_id).toBeNull();
    });

    it("B 的 pinned 任务命中 A 的 personal 节点 → 403 + node.dispatch.denied 审计，零执行行", async () => {
      const res = await triggerTask(USER.b, taskB).expect(403);
      expect(res.body.errorCode).toBe("PERSONAL_NODE_TASK_FORBIDDEN");
      const denied = await exec(
        `SELECT "action","resource","resourceId","detail" FROM "audit_logs"
        WHERE "action"='node.dispatch.denied' AND "resourceId"=$1`,
        [nodeA1],
      );
      expect(denied).toHaveLength(1);
      expect(denied[0].resource).toBe("node");
      expect(denied[0].detail).toMatchObject({
        taskId: taskB,
        taskOwnerUserId: USER.b,
        nodeOwnerUserId: USER.a,
        executorId: executorA,
      });
      const executions = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskB],
      );
      expect(executions[0].n).toBe(0);
      expect(fakeQueue.add).not.toHaveBeenCalled();
    });

    it("A 自己的 pinned 任务 → 201，执行行落库并入队（闸不是一律拒绝）", async () => {
      const res = await triggerTask(USER.a, taskA).expect(201);
      expect(res.body.taskId).toBe(taskA);
      const executions = await exec(
        `SELECT "status","taskId" FROM "task_executions" WHERE "taskId"=$1`,
        [taskA],
      );
      expect(executions).toHaveLength(1);
      expect(executions[0].status).toBe("pending");
      expect(fakeQueue.add).toHaveBeenCalledTimes(1);
    });

    it("shared 节点绑定的 executor 不参与 personal owner 闸", async () => {
      const res = await triggerTask(USER.b, taskShared).expect(201);
      expect(res.body.taskId).toBe(taskShared);
      const executions = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskShared],
      );
      expect(executions[0].n).toBe(1);
      expect(fakeQueue.add).toHaveBeenCalledTimes(1);
    });

    it("cron 路径（SchedulerService.enqueue）同样被闸拦截，不建执行行/不入队", async () => {
      const before = await exec(
        `SELECT count(*)::int AS n FROM "audit_logs"
        WHERE "action"='node.dispatch.denied' AND "resourceId"=$1`,
        [nodeA1],
      );
      await exec(`UPDATE "tasks" SET "status"='active' WHERE "id"=$1`, [taskB]);
      const appDs = app.get(DataSource);
      const scheduler = new SchedulerService(
        appDs.getRepository(Task),
        appDs.getRepository(TaskExecution),
        fakeQueue as never,
        {
          acquireLock: jest.fn().mockResolvedValue({
            key: `task:trigger:${taskB}`,
            lockId: "cron-lock",
            ttlMs: 60_000,
            released: false,
            release: jest.fn(),
          }),
        } as never,
        appDs,
        new SchedulerMetricsService(),
        fakeExecutor as never,
        { get: jest.fn() } as never,
        null,
        moduleRef.get(AuditService),
      );
      fakeQueue.add.mockClear();
      const result = await scheduler.enqueue(
        (await appDs
          .getRepository(Task)
          .findOne({ where: { id: taskB } })) as Task,
        "cron",
      );
      expect(result).toBeNull();
      expect(fakeQueue.add).not.toHaveBeenCalled();
      const executions = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskB],
      );
      expect(executions[0].n).toBe(0);
      const after = await exec(
        `SELECT count(*)::int AS n FROM "audit_logs"
        WHERE "action"='node.dispatch.denied' AND "resourceId"=$1`,
        [nodeA1],
      );
      expect(after[0].n).toBe(before[0].n + 1);
    });

    it("rollback 路径同样被闸拦截（403 + 审计，零执行行/入队）", async () => {
      const before = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskB],
      );
      const auditBefore = await exec(
        `SELECT count(*)::int AS n FROM "audit_logs"
        WHERE "action"='node.dispatch.denied' AND "resourceId"=$1`,
        [nodeA1],
      );
      fakeQueue.add.mockClear();
      const res = await asUser(
        USER.b,
        request(app.getHttpServer())
          .post(`/api/tasks/${taskB}/rollback`)
          .send({ gitCommit: "c4d0" }),
      ).expect(403);
      expect(res.body.errorCode).toBe("PERSONAL_NODE_TASK_FORBIDDEN");
      const after = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskB],
      );
      expect(after[0].n).toBe(before[0].n);
      expect(fakeQueue.add).not.toHaveBeenCalled();
      const auditAfter = await exec(
        `SELECT count(*)::int AS n FROM "audit_logs"
        WHERE "action"='node.dispatch.denied' AND "resourceId"=$1`,
        [nodeA1],
      );
      expect(auditAfter[0].n).toBe(auditBefore[0].n + 1);
    });

    it("并发双绑同一 node：两个不同 executor 同时 bind → 1 成功 1 409，重绑再 409", async () => {
      const nodeA3 = randomUUID();
      const executorC = randomUUID();
      const executorD = randomUUID();
      const executorE = randomUUID();
      await exec(`INSERT INTO "executors" ("id") VALUES ($1),($2),($3)`, [
        executorC,
        executorD,
        executorE,
      ]);
      await exec(
        `INSERT INTO "node" ("id","device_fingerprint","machine_token_hash","owner_user_id","executor_id","capability_profile","asset_ownership","status","resource_limits","created_at","updated_at")
       VALUES ($1,$2,$3,$4,NULL,'personal','personal','online','{}'::jsonb,now(),now())`,
        [nodeA3, `desk-a3-${RUN}`, "b".repeat(64), USER.a],
      );
      const [first, second] = await Promise.all([
        asUser(
          USER.admin,
          request(app.getHttpServer())
            .post(`/api/nodes/${nodeA3}/executor`)
            .send({ executorId: executorC }),
          "admin",
        ),
        asUser(
          USER.admin,
          request(app.getHttpServer())
            .post(`/api/nodes/${nodeA3}/executor`)
            .send({ executorId: executorD }),
          "admin",
        ),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      const rebound = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .post(`/api/nodes/${nodeA3}/executor`)
          .send({ executorId: executorE }),
        "admin",
      ).expect(409);
      expect(rebound.body.errorCode).toBe("RESOURCE_EXISTS");
      const audits = await exec(
        `SELECT count(*)::int AS n FROM "audit_logs"
        WHERE "action"='node.executor.bind' AND "resourceId"=$1`,
        [nodeA3],
      );
      expect(audits[0].n).toBe(1);
    });

    it("同一 executor 绑第二个节点 → 409 RESOURCE_EXISTS", async () => {
      const res = await asUser(
        USER.admin,
        request(app.getHttpServer())
          .post(`/api/nodes/${nodeA2}/executor`)
          .send({ executorId: executorA }),
        "admin",
      ).expect(409);
      expect(res.body.errorCode).toBe("RESOURCE_EXISTS");
      const node = await exec(
        `SELECT "executor_id" FROM "node" WHERE "id"=$1`,
        [nodeA2],
      );
      expect(node[0].executor_id).toBeNull();
    });

    it("解绑后 B 的 pinned 任务不再 403，并写 node.executor.unbind 审计", async () => {
      const unbound = await asUser(
        USER.admin,
        request(app.getHttpServer()).delete(`/api/nodes/${nodeA1}/executor`),
        "admin",
      ).expect(200);
      expect(unbound.body.executorId).toBeNull();
      const audits = await exec(
        `SELECT "action","resourceId","detail" FROM "audit_logs"
        WHERE "action"='node.executor.unbind' AND "resourceId"=$1`,
        [nodeA1],
      );
      expect(audits).toHaveLength(1);
      expect(audits[0].detail).toMatchObject({
        nodeId: nodeA1,
        executorId: executorA,
      });
      const res = await triggerTask(USER.b, taskB).expect(201);
      expect(res.body.taskId).toBe(taskB);
      const executions = await exec(
        `SELECT count(*)::int AS n FROM "task_executions" WHERE "taskId"=$1`,
        [taskB],
      );
      expect(executions[0].n).toBe(1);
      expect(fakeQueue.add).toHaveBeenCalledTimes(1);
    });
  },
);
