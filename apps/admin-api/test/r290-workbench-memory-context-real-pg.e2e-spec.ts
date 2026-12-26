/**
 * R290 · workbench 形状会话的 private 记忆上下文 —— **真实 PG 进程内集成**。
 *
 * 级别：AGENTS §4.4 第 3 级（真 PG + 真 Nest provider + 真 MemoryService/SQL +
 * 真 AgentRuntimeService 上下文重建；无真实 LLM/HTTP 传输）。断言的是**实际
 * 首条 system 消息正文**，不是服务返回码。
 *
 * 覆盖（对应真 LLM 缺陷 `06a8b194-…` 的上下文形状）：
 *  ① `createdBy=user:<数字id>`（JWT，服务端写）+ `contextJson.extra.employeeId`
 *     的 workbench 会话注入该 id 自己的 private 记忆；
 *  ② 同员工另一用户零泄漏（B 的记忆不进 A 的正文，反之亦然）；
 *  ③ 伪造 `contextJson.ownerUserId` / `extra.ownerUserId` / `extra.createdBy`
 *     不改变主体；
 *  ④ 停用用户（users.isActive=false）零注入；查不到的数字 id 零注入；
 *  ⑤ `system:schedule` 仍零注入。
 *
 * 端口按 lead 将在 agent.module.ts 接线的口径装配：纯数字 → 直接查 users.id
 * 并校验存在且 isActive；其余回退 findByUsername。本 spec 不替代那一接线，
 * 只钉住 private-memory-context 在真 SQL 上的主体/隔离行为。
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
const SCHEMA = `r290wbctx_${RUN}`;
/** A=活跃普通用户（workbench 数字主体），B=另一活跃用户，D=停用用户。 */
const USER = { a: 9101, b: 9102, disabled: 9103 } as const;
const USERNAME = {
  a: "r290-wb-a",
  b: "r290-wb-b",
  disabled: "r290-wb-d",
} as const;
const MARK = {
  a: "R290_WB_A_PRIVATE",
  b: "R290_WB_B_PRIVATE",
  disabled: "R290_WB_D_PRIVATE",
} as const;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let moduleRef: TestingModule;
let memoryService: MemoryService;
let employee: string;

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

/**
 * workbench 形状：createdBy 是 JWT 数字 id，employeeId 在 dto.context.extra 里。
 * extra 可再携带伪造的 ownerUserId/createdBy，验证其不构成主体。
 */
async function buildSystemContext(
  createdBy: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const session = {
    id: randomUUID(),
    kind: createdBy.startsWith("system:") ? "employee_run" : "chat",
    status: "pending",
    triggerSource: "workbench",
    createdBy,
    contextJson: {
      prompt: "我的常用会议室代号是什么？",
      extra: { employeeId: employee, ...extra },
    },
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
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(128) NULL, "isActive" boolean NOT NULL DEFAULT true)`,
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
    `INSERT INTO "users" ("id", "username", "isActive") VALUES
      ($1, $2, true), ($3, $4, true), ($5, $6, false)`,
    [USER.a, USERNAME.a, USER.b, USERNAME.b, USER.disabled, USERNAME.disabled],
  );
  employee = await seedEmployee("r290-wb-memctx-emp");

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

  for (const [ownerUserId, content] of [
    [USER.a, MARK.a],
    [USER.b, MARK.b],
    [USER.disabled, MARK.disabled],
  ] as const) {
    await memoryService.rememberPrivate({
      employeeId: employee,
      ownerUserId,
      content,
      sensitivity: "internal",
    });
  }

  // lead 将在 agent.module.ts 装配的端口口径（本 spec 用真 users 表实现）：
  // 纯数字直查 id + isActive；其余回退 username；查不到/停用一律 null。
  setPrivateMemoryContextPorts({
    listPrivate: (employeeId, ownerUserId, page, pageSize) =>
      memoryService.listPrivate(employeeId, ownerUserId, page, pageSize),
    resolveOwnerUserId: async (owner) => {
      const rows = /^\d+$/.test(owner)
        ? ((await ds.query(
            `SELECT "id" FROM "users" WHERE "id" = $1 AND "isActive" = true`,
            [Number(owner)],
          )) as { id: number }[])
        : ((await ds.query(
            `SELECT "id" FROM "users" WHERE "username" = $1 AND "isActive" = true`,
            [owner],
          )) as { id: number }[]);
      return rows[0]?.id ?? null;
    },
  });
});

afterAll(async () => {
  try {
    setPrivateMemoryContextPorts(null);
    const dir = path.resolve(
      __dirname,
      "../../../artifacts/verification/r290-workbench-memory-context-real-pg",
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
          employee,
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

describe("R290 workbench 形状会话 private 记忆（真 PG · 断言实际 system 正文）", () => {
  it("① user:<数字id> + extra.employeeId 注入本人记忆", async () => {
    const ctx = await buildSystemContext(`user:${USER.a}`);
    record("workbench-numeric-owner", ctx, {
      hasA: ctx.includes(MARK.a),
      noB: !ctx.includes(MARK.b),
      noDisabled: !ctx.includes(MARK.disabled),
      hasHeader: ctx.includes("## 私人记忆"),
    });
    expect(ctx).toContain(MARK.a);
    expect(ctx).not.toContain(MARK.b);
    expect(ctx).not.toContain(MARK.disabled);
  });

  it("② 同员工其他用户零泄漏：B 只看到 B 的记忆", async () => {
    const ctx = await buildSystemContext(`user:${USER.b}`);
    record("workbench-other-user", ctx, {
      hasB: ctx.includes(MARK.b),
      noA: !ctx.includes(MARK.a),
    });
    expect(ctx).toContain(MARK.b);
    expect(ctx).not.toContain(MARK.a);
  });

  it("③ 伪造 ownerUserId / createdBy 不改变数字主体", async () => {
    const ctx = await buildSystemContext(`user:${USER.a}`, {
      ownerUserId: USER.b,
      createdBy: `user:${USER.b}`,
      extra: { ownerUserId: USER.b, createdBy: `user:${USER.b}` },
    });
    record("workbench-forged-owner", ctx, {
      hasA: ctx.includes(MARK.a),
      noB: !ctx.includes(MARK.b),
    });
    expect(ctx).toContain(MARK.a);
    expect(ctx).not.toContain(MARK.b);
  });

  it("④ 停用用户 / 查不到的数字 id → 零注入", async () => {
    const disabled = await buildSystemContext(`user:${USER.disabled}`);
    const ghost = await buildSystemContext("user:999999");
    record("workbench-disabled", disabled, {
      noHeader: !disabled.includes("## 私人记忆"),
      noOwn: !disabled.includes(MARK.disabled),
    });
    record("workbench-ghost", ghost, {
      noHeader: !ghost.includes("## 私人记忆"),
      noA: !ghost.includes(MARK.a),
    });
    expect(disabled).not.toContain("## 私人记忆");
    expect(disabled).not.toContain(MARK.disabled);
    expect(ghost).not.toContain("## 私人记忆");
    expect(ghost).not.toContain(MARK.a);
  });

  it("⑤ system:schedule 仍零注入", async () => {
    const ctx = await buildSystemContext("system:schedule", {
      ownerUserId: USER.a,
    });
    record("workbench-system-schedule", ctx, {
      noHeader: !ctx.includes("## 私人记忆"),
      noA: !ctx.includes(MARK.a),
    });
    expect(ctx).not.toContain("## 私人记忆");
    expect(ctx).not.toContain(MARK.a);
  });
});
