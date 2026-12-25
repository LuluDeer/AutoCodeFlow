/**
 * W18 · R55 子代理并发/超时/等待聚合 —— 真实 PG 进程内业务断言（AGENTS §4.4 第 3 级）。
 *
 * 真 PG（autoflow_w18_verify，已应用 337 迁移）+ 真 TypeORM Repository +
 * 生产 AgentSubagentService / AgentSubagentTimeoutService 直装。
 * 断言数据库副作用：并发上限拒绝、终态腾位后可派、subagentTimeoutAt 落库、
 * 超时 sweep 条件写 aborted、waitForResult / waitForAllChildren 返回聚合。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, Repository, type DeepPartial } from "typeorm";

import { AgentSession } from "../../entities/agent-session.entity";
import { AgentSubagentService } from "../agent-subagent.service";
import { AgentSubagentTimeoutService } from "../agent-subagent-timeout.service";
import { ErrorCode } from "../../../../common/errors/error-codes";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentEventStreamService } from "../../runtime/agent-event-stream.service";

function readEnvFile(rel: string): Record<string, string> {
  try {
    const file = path.resolve(__dirname, rel);
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const ADMIN_API_ENV = readEnvFile("../../../../../.env");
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
  database: process.env.DB_DATABASE ?? "autoflow_w18_verify",
};

const HAS_DB = Boolean(
  process.env.DB_HOST ?? ADMIN_API_ENV.DB_HOST ?? ROOT_ENV.DB_HOST,
);
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(120_000);

let ds: DataSource;
let repo: Repository<AgentSession>;
let subagents: AgentSubagentService;
let timeoutSvc: AgentSubagentTimeoutService;

const sendMessageAndResume = jest.fn(async () => ({
  sessionId: "unused",
  status: "pending",
  stepSeq: 1,
  action: "enqueued",
}));
const requestAbort = jest.fn(async (sessionId: string) => ({
  sessionId,
  status: "aborted",
  aborted: true,
}));

const stepsBySession = new Map<string, Array<Record<string, unknown>>>();

/** 只把 AgentSessionService 的读/写面收敛到真 repository（生产方法直装）。 */
const sessionsAdapter = {
  requireById: async (id: string) => {
    const row = await repo.findOne({ where: { id } });
    if (!row) throw new Error(`agent session not found: ${id}`);
    return row;
  },
  findById: (id: string) => repo.findOne({ where: { id } }),
  findChildren: (parentSessionId: string) =>
    repo.find({ where: { parentSessionId }, order: { createdAt: "ASC" } }),
  create: async (input: Record<string, unknown>) =>
    repo.save(repo.create({ ...input, status: "pending" } as never)),
  listSteps: async (sessionId: string) => stepsBySession.get(sessionId) ?? [],
} as unknown as AgentSessionService;

const streamAdapter = {
  sendMessageAndResume,
  requestAbort,
} as unknown as AgentEventStreamService;

async function addSession(
  over: Partial<AgentSession> = {},
): Promise<AgentSession> {
  const row = repo.create({
    kind: "chat",
    triggerSource: "w18-real-pg",
    status: "pending",
    title: "w18-real-pg",
    createdBy: "user:w18",
    ...over,
  } as DeepPartial<AgentSession>);
  return repo.save(row);
}

async function cleanup(): Promise<void> {
  await repo.query(
    `DELETE FROM "agent_sessions" WHERE "triggerSource" = 'w18-real-pg'`,
  );
}

beforeAll(async () => {
  if (!HAS_DB) return;
  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [AgentSession],
    synchronize: false,
  }).initialize();
  repo = ds.getRepository(AgentSession);
  subagents = new AgentSubagentService(
    sessionsAdapter,
    streamAdapter,
    undefined,
  );
  timeoutSvc = new AgentSubagentTimeoutService(
    repo as never,
    streamAdapter,
    null,
    null,
  );
  await cleanup();
});

afterAll(async () => {
  if (!HAS_DB) return;
  await cleanup().catch(() => undefined);
  await ds?.destroy().catch(() => undefined);
});

describeWithPg("W18 真 PG：子代理并发/超时/等待聚合", () => {
  it("并发上限：5 个非终态子代理时 spawn 抛 SUBAGENT_CONCURRENCY_LIMIT；终态腾位后可派并落 subagentTimeoutAt", async () => {
    const parent = await addSession({ title: "w18 conc parent" });
    const statuses = [
      "pending",
      "running",
      "waiting_input",
      "pending",
      "running",
    ];
    for (const status of statuses) {
      await addSession({ parentSessionId: parent.id, status: status as never });
    }
    await expect(
      subagents.spawn(parent.id, { task: "超过上限的派生" }, undefined),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.SUBAGENT_CONCURRENCY_LIMIT,
    });

    const before = await repo.find({ where: { parentSessionId: parent.id } });
    expect(before.length).toBe(5);

    await repo.update(before[0].id, { status: "succeeded" });
    const out = await subagents.spawn(
      parent.id,
      { task: "终态腾位后的派生" },
      undefined,
    );
    const child = await repo.findOneOrFail({
      where: { id: out.childSessionId },
    });
    expect(child.parentSessionId).toBe(parent.id);
    expect(child.subagentTimeoutAt).toBeInstanceOf(Date);
    expect(child.subagentTimeoutAt!.getTime()).toBeGreaterThan(Date.now());
    expect(child.subagentTimeoutAt!.getTime()).toBeLessThanOrEqual(
      Date.now() + 900_000 + 5_000,
    );
  });

  it("超时 sweep：只收敛过期非终态行 → aborted + errorMessage；未过期/终态不动，二次运行幂等", async () => {
    const parent = await addSession({ title: "w18 timeout parent" });
    const outOfTime = await addSession({
      parentSessionId: parent.id,
      status: "running",
      subagentTimeoutAt: new Date(Date.now() - 60_000),
    });
    const alive = await addSession({
      parentSessionId: parent.id,
      status: "running",
      subagentTimeoutAt: new Date(Date.now() + 60_000),
    });
    const alreadyDone = await addSession({
      parentSessionId: parent.id,
      status: "succeeded",
      subagentTimeoutAt: new Date(Date.now() - 60_000),
    });

    requestAbort.mockClear();
    const swept = await timeoutSvc.sweepTimedOutSubagents(new Date());
    expect(swept).toEqual([outOfTime.id]);
    expect(requestAbort).toHaveBeenCalledWith(outOfTime.id, "subagent-timeout");

    const dead = await repo.findOneOrFail({ where: { id: outOfTime.id } });
    expect(dead.status).toBe("aborted");
    expect(dead.errorMessage ?? "").toContain("子代理超过时限");

    const still = await repo.findOneOrFail({ where: { id: alive.id } });
    expect(still.status).toBe("running");
    const done = await repo.findOneOrFail({ where: { id: alreadyDone.id } });
    expect(done.status).toBe("succeeded");

    const again = await timeoutSvc.sweepTimedOutSubagents(new Date());
    expect(again).toEqual([]);
  });

  it("wait / wait_all：终态返回 done=true 与最后回答；未终态限时返回 timedOut=true；聚合 total/done/pending", async () => {
    const parent = await addSession({ title: "w18 wait parent" });
    const finished = await addSession({
      parentSessionId: parent.id,
      status: "succeeded",
      summary: "子代理已完成",
    });
    const pending = await addSession({
      parentSessionId: parent.id,
      status: "running",
    });
    stepsBySession.set(finished.id, [
      { seq: 1, role: "assistant", content: "最终回答" },
    ]);

    const r1 = await subagents.waitForResult(finished.id, {
      timeoutMs: 50,
      pollIntervalMs: 5,
    });
    expect(r1.done).toBe(true);
    expect(r1.timedOut).toBe(false);
    expect(r1.summary).toBe("子代理已完成");
    expect(r1.lastAssistant?.content).toBe("最终回答");

    const r2 = await subagents.waitForResult(pending.id, {
      timeoutMs: 20,
      pollIntervalMs: 5,
    });
    expect(r2.done).toBe(false);
    expect(r2.timedOut).toBe(true);

    const all = await subagents.waitForAllChildren(parent.id, {
      timeoutMs: 20,
      pollIntervalMs: 5,
    });
    expect(all.total).toBe(2);
    expect(all.done).toBe(1);
    expect(all.pending).toBe(1);
    expect(all.timedOut).toBe(1);
    expect(all.items.length).toBe(2);
  });
});
