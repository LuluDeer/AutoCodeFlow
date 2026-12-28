/**
 * R288-C · private 记忆进入 Agent 会话上下文 —— **真实 PG 进程内集成**。
 *
 * 级别：AGENTS §4.4 第 3 级（真 PG + 真 Nest provider + 真 AgentRuntimeService
 * 上下文重建；无真实 LLM/HTTP 传输）。断言的是**实际首条 system 消息正文**，
 * 不是服务返回码。
 *
 * 覆盖：
 *  ① A 的 private 记忆进入 A 的会话上下文，不进入 B 的；
 *  ② 用户 B 伪造 `contextJson.ownerUserId=A` 也拿不到 A 的记忆；
 *  ③ `system:schedule`（无 user owner）会话零 private 记忆；
 *  ④ 同用户跨员工隔离（emp2 的记忆不漏进 emp1 的会话）。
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
import { Memory } from "../src/modules/memory/entities/memory.entity";
import { MemoryModule } from "../src/modules/memory/memory.module";
import { MemoryEpisodeListener } from "../src/modules/memory/episode.listener";
import { MemoryService } from "../src/modules/memory/memory.service";
import { JwtAuthGuard } from "../src/common/guards/jwt-auth.guard";
import { AgentRuntimeService } from "../src/modules/agent/runtime/agent-runtime.service";
import { setPrivateMemoryContextPorts } from "../src/modules/memory/private-memory-context";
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
const SCHEMA = `r288mctx_${RUN}`;
const USER = { a: 9001, b: 9002 } as const;
const USERNAME = { a: "r288-a", b: "r288-b" } as const;
const MARK = {
  aEmp1: "R288_A_EMP1_PRIVATE",
  aEmp2: "R288_A_EMP2_PRIVATE",
  bEmp1: "R288_B_EMP1_PRIVATE",
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let memoryService: MemoryService;
let employee1: string;
let employee2: string;

const evidence: Array<Record<string, unknown>> = [];

function record(
  name: string,
  context: string,
  assertions: Record<string, boolean>,
): void {
  evidence.push({
    case: name,
    contextExcerpt: context.slice(0, 700),
    assertions,
    passed: Object.values(assertions).every(Boolean),
  });
}

async function seedEmployee(name: string): Promise<string> {
  const rows = (await qr.query(
    `INSERT INTO "employee" ("name", "status") VALUES ($1, 'published') RETURNING "id"`,
    [name],
  )) as { id: string }[];
  return rows[0].id;
}

/** 真 AgentRuntimeService 的上下文重建，只替掉会话仓储（本 spec 不测持久化）。 */
async function buildSystemContext(
  employeeId: string,
  createdBy: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const session = {
    id: randomUUID(),
    kind: createdBy.startsWith("system:") ? "employee_run" : "chat",
    status: "pending",
    triggerSource: createdBy,
    createdBy,
    contextJson: { employeeId, ...extra },
    scopeJson: {},
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    listSteps: jest.fn(async () => []),
    listToolCalls: jest.fn(async () => []),
  };
  const runtime = new AgentRuntimeService(
    sessions as never,
    {} as never,
    {} as never,
  );
  const messages = await (
    runtime as unknown as {
      rebuildMessages(id: string): Promise<Array<{ content: string }>>;
    }
  ).rebuildMessages(session.id);
  return String(messages[0]?.content ?? "");
}

beforeAll(async () => {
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
    extra: { max: 3, options: `-c search_path=${SCHEMA}` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}"`);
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
  await qr.query(
    `INSERT INTO "users" ("id", "username") VALUES ($1, $2), ($3, $4)`,
    [USER.a, USERNAME.a, USER.b, USERNAME.b],
  );
  employee1 = await seedEmployee("r288-memctx-emp1");
  employee2 = await seedEmployee("r288-memctx-emp2");

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [Memory],
        synchronize: false,
        installExtensions: false,
        extra: { max: 3, options: `-c search_path=${SCHEMA}` },
      }),
      MemoryModule,
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({ canActivate: () => true })
    .overrideProvider(MemoryEpisodeListener)
    .useValue({ onModuleInit: jest.fn() })
    .compile();
  memoryService = moduleRef.get(MemoryService);

  await memoryService.rememberPrivate({
    employeeId: employee1,
    ownerUserId: USER.a,
    content: MARK.aEmp1,
    sensitivity: "internal",
  });
  await memoryService.rememberPrivate({
    employeeId: employee2,
    ownerUserId: USER.a,
    content: MARK.aEmp2,
    sensitivity: "internal",
  });
  await memoryService.rememberPrivate({
    employeeId: employee1,
    ownerUserId: USER.b,
    content: MARK.bEmp1,
    sensitivity: "internal",
  });

  // 端口 = MemoryService 真实现 + 真 users 表解析出的数值 id。
  // owner 只从 createdBy 的 username 来，绝不读 contextJson.ownerUserId。
  setPrivateMemoryContextPorts({
    listPrivate: (employeeId, ownerUserId, page, pageSize) =>
      memoryService.listPrivate(employeeId, ownerUserId, page, pageSize),
    resolveOwnerUserId: async (username) => {
      const rows = (await ds.query(
        `SELECT "id" FROM "users" WHERE "username" = $1`,
        [username],
      )) as { id: number }[];
      return rows[0]?.id ?? null;
    },
  });
});

afterAll(async () => {
  try {
    setPrivateMemoryContextPorts(null);
    const dir = path.resolve(
      __dirname,
      "../../../artifacts/verification/r288-memory-context-real-pg",
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "evidence.json"),
      JSON.stringify(
        {
          schema: SCHEMA,
          database: DB.database,
          generatedAt: new Date().toISOString(),
          users: USER,
          employees: [employee1, employee2],
          cases: evidence,
          allPassed: evidence.length > 0 && evidence.every((e) => e.passed),
        },
        null,
        2,
      ),
    );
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

describe("R288-C private 记忆上下文（真 PG · 断言实际 system 正文）", () => {
  it("① 用户 A 的会话含自己的记忆；同员工用户 B 的记忆零出现", async () => {
    const a = await buildSystemContext(employee1, `user:${USERNAME.a}`);
    record("A-session", a, {
      hasA: a.includes(MARK.aEmp1),
      noB: !a.includes(MARK.bEmp1),
      noOtherEmployee: !a.includes(MARK.aEmp2),
      hasHeader: a.includes("## 私人记忆"),
    });
    expect(a).toContain(MARK.aEmp1);
    expect(a).not.toContain(MARK.bEmp1);
    expect(a).not.toContain(MARK.aEmp2);
  });

  it("② 用户 B 的会话只含 B 的记忆，A 的记忆零出现", async () => {
    const b = await buildSystemContext(employee1, `user:${USERNAME.b}`);
    record("B-session", b, {
      hasB: b.includes(MARK.bEmp1),
      noA: !b.includes(MARK.aEmp1),
    });
    expect(b).toContain(MARK.bEmp1);
    expect(b).not.toContain(MARK.aEmp1);
  });

  it("③ 伪造 ownerUserId=A 的 B 会话仍拿不到 A 的记忆", async () => {
    const forged = await buildSystemContext(employee1, `user:${USERNAME.b}`, {
      ownerUserId: USER.a,
    });
    record("forged-owner", forged, {
      noA: !forged.includes(MARK.aEmp1),
      hasB: forged.includes(MARK.bEmp1),
    });
    expect(forged).not.toContain(MARK.aEmp1);
    expect(forged).toContain(MARK.bEmp1);
  });

  it("④ system:schedule（employee_run）会话零 private 记忆", async () => {
    const system = await buildSystemContext(employee1, "system:schedule", {
      ownerUserId: USER.a,
    });
    record("system-schedule", system, {
      noHeader: !system.includes("## 私人记忆"),
      noA: !system.includes(MARK.aEmp1),
      noB: !system.includes(MARK.bEmp1),
    });
    expect(system).not.toContain("## 私人记忆");
    expect(system).not.toContain(MARK.aEmp1);
    expect(system).not.toContain(MARK.bEmp1);
  });
});
