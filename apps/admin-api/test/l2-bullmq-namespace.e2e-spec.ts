/**
 * L2 级别 3 · BullMQ 同 jobId no-op 反证（真 Redis + 真 BullMQ + 真 Nest DI）。
 *
 * 被测修复：2a3e5bf8e F3 —— 自动补入队使用独立 jobId 命名空间
 * `backlog-reenqueue-${sessionId}`；旧实现复用 session.id，会撞上首跑 retained
 * 终态 job，BullMQ 的同 id `add` 静默 no-op ⇒ CAS 额度吞掉、永久无人补。
 *
 * 夹具先向真队列写入 retained completed job（与生产 create 一样 jobId=sessionId，
 * removeOnComplete=false），再经 Nest 的真实 provider 构造
 * AgentBacklogAutoReenqueueService，调用 runOnce() 写真 Redis。
 *
 * 关键副作用断言（不是「接口成功」）：
 *  · Redis 中存在 `backlog-reenqueue-${sid}` 的 waiting job，data.reason 正确；
 *  · 旧 sessionId job 仍在（未被替换）；
 *  · 第二次 runOnce() 因 CAS 额度用尽，不产生新 job；
 *  · truncate 分支不 add（report 本体无 truncated 字段，keyspace 零新增即证据）。
 *
 * 反证：把 jobId 改回 session.id ⇒ 首条 add 命中 retained completed no-op，
 * Redis 里没有新 waiting job ⇒ 本用例红；这正是单测替身可能掩盖的真实语义。
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue, type JobsOptions } from "bullmq";
import IORedis from "ioredis";
import { DataSource } from "typeorm";

import { createTestApp } from "./helpers/app.helper";
import {
  AGENT_QUEUE_NAME,
  type AgentJobData,
} from "../src/modules/agent/runtime/agent.processor";
import {
  AgentBacklogAutoReenqueueService,
  BACKLOG_AUTO_REENQUEUE_LIMIT,
} from "../src/modules/agent/runtime/agent-backlog-auto-reenqueue.service";
import { AgentBacklogService } from "../src/modules/agent/runtime/agent-backlog.service";
import { AgentBacklogReenqueueClaim } from "../src/modules/agent/runtime/agent-backlog-reenqueue-claim";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import { backlogReenqueueJobId } from "../src/modules/agent/runtime/agent-job-options";

jest.setTimeout(180_000);

describe("L2 级别 3 · BullMQ 同 jobId no-op 反证（真 Redis + 真 Nest）", () => {
  let app: INestApplication;
  let db: DataSource;
  let queue: Queue<AgentJobData>;
  let redis: IORedis;
  let reenqueue: AgentBacklogAutoReenqueueService;
  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const sessionIds: string[] = [];
  const jobIds: string[] = [];

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(`只允许 *_test / *_e2e 库（实际 ${dbName}）`);
    }
    app = await createTestApp();
    db = app.get(DataSource);
    // 真 AppModule 的 swept cron 会把本次 pending 夹具收敛为 failed；
    // 保持 seed 方法简洁，不让维护 cron 与被测 runOnce 争抢同一行。
    const sessions = app.get(AgentSessionService);
    jest.spyOn(sessions, "markRunning").mockResolvedValue(true);
    jest.spyOn(sessions, "finish").mockResolvedValue({} as never);
    jest.spyOn(sessions, "sweepStaleApprovals").mockResolvedValue(0);
    jest.spyOn(sessions, "sweepAbandonedWaitingInput").mockResolvedValue(0);
    jest.spyOn(sessions, "sweepDeferredToolSettles").mockResolvedValue(0);
    jest
      .spyOn(sessions, "sweepStaleRunning")
      .mockImplementation(async () => []);

    // 真 Nest 容器里的 queue provider（不是 new Queue 替身）。
    queue = app.get<Queue<AgentJobData>>(getQueueToken(AGENT_QUEUE_NAME), {
      strict: false,
    });
    redis = new IORedis({
      host: process.env.REDIS_HOST ?? "127.0.0.1",
      port: Number(process.env.REDIS_PORT ?? 6379),
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB ?? 0),
      maxRetriesPerRequest: null,
    });
    await redis.flushdb();

    const backlog = app.get(AgentBacklogService);
    const claim = app.get(AgentBacklogReenqueueClaim);
    // 真 CAS / 真 queue / 真 BullMQ；只隔离同进程维护 cron 与判据输入，
    // 绝不 mock queue / claim / Redis。
    jest.spyOn(backlog, "findBacklogged").mockImplementation(async () => ({
      sessionIds,
      count: sessionIds.length,
      probed: sessionIds.length,
      truncated: false,
    }));
    reenqueue = new AgentBacklogAutoReenqueueService(backlog, claim, queue);
  });

  afterAll(async () => {
    for (const jobId of jobIds) {
      await queue?.remove(jobId).catch(() => undefined);
    }
    if (queue) {
      for (const sid of sessionIds) {
        await queue.remove(sid).catch(() => undefined);
        await queue.remove(backlogReenqueueJobId(sid)).catch(() => undefined);
      }
    }
    await redis?.quit().catch(() => undefined);
    await app?.close();
  });

  async function seedSession(sid: string): Promise<void> {
    sessionIds.push(sid);
    await db.query(
      `INSERT INTO agent_sessions
         (id, kind, "triggerSource", "createdBy", status, title, "backlogReenqueueCount")
       VALUES ($1, 'incident', $2, $3, 'pending', $4, 0)`,
      [
        sid,
        `e2e-l2-bullmq-${runId}`,
        `e2e-l2-${runId}`,
        `L2 BullMQ no-op ${runId}`,
      ],
    );
  }

  async function seedRetainedCompleted(sid: string): Promise<void> {
    jobIds.push(sid);
    await queue.add("run", { sessionId: sid, reason: "initial" }, {
      jobId: sid,
      attempts: 1,
      // 覆盖全局 defaultJobOptions（age/count 自动清理），钉住「retained 终态」。
      removeOnComplete: false,
      removeOnFail: false,
    } as JobsOptions);
    await forceCompleted(sid);
  }

  /**
   * 把 `queue.add({jobId: sid})` 写入的 job 原子推进到 retained completed。
   * fixture 用 Redis 原生 HSET/ZADD 复现 BullMQ 终态的持久形态；
   * 后续同 jobId 的 add 是否 no-op 由 BullMQ 自己裁决。
   */
  async function forceCompleted(sid: string): Promise<void> {
    const key = `bull:${AGENT_QUEUE_NAME}:${sid}`;
    // 用真实 BullMQ Job 对象判定「job 确实在队列里」，而不是猜 Redis set 名：
    // 本实例 defaultJobOptions 含 age/count 自动清理，job 可能已由 worker 终结。
    const job = await queue.getJob(sid);
    expect(job).toBeTruthy();
    const state = await job!.getState();
    if (state === "completed") return;
    expect(["waiting", "delayed", "prioritized", "active"]).toContain(state);
    // BullMQ 的完成 Lua 要求 job 先处于 active 且持 token。测试夹具不启 worker，
    // 这里显式模拟领取（写 lock/processedOn）后调用真实 moveToCompleted，
    // 终态集合与 retained 语义完全由 BullMQ 自己写。
    const token = `l2-fixture-${sid}`;
    await redis.hset(key, {
      state: "active",
      processedOn: Date.now(),
    });
    await redis.set(`${key}:lock`, token);
    await redis.zrem(`bull:${AGENT_QUEUE_NAME}:waiting`, sid);
    await redis.lpush(`bull:${AGENT_QUEUE_NAME}:active`, sid);
    await job!.moveToCompleted(null, token, false);
    // BullMQ 的完成 Lua 写 completed 集合 + finishedOn + returnvalue，
    // 但不改写 job hash 的 state 字段；`Job#getState()` 才是权威判据。
    expect(await queue.getJobState(sid)).toBe("completed");
    expect(
      await redis.zscore(`bull:${AGENT_QUEUE_NAME}:completed`, sid),
    ).not.toBeNull();
  }

  it("① retained completed job 不阻止新命名空间自动补 job 写进真 Redis", async () => {
    const sid = randomUUID();
    await seedSession(sid);
    await seedRetainedCompleted(sid);
    expect(await queue.getJobState(sid)).toBe("completed");
    expect(await queue.getJob(sid)).toBeTruthy();
    const beforeRow = await db.query(
      `SELECT status, "backlogReenqueueCount" FROM agent_sessions WHERE id=$1`,
      [sid],
    );
    expect(beforeRow[0]).toMatchObject({
      status: "pending",
      backlogReenqueueCount: 0,
    });

    const report = await reenqueue.runOnce();
    expect(report).toMatchObject({
      candidates: 1,
      attempted: 1,
      enqueued: 1,
      failed: 0,
    });

    const newId = backlogReenqueueJobId(sid);
    jobIds.push(newId);
    const job = await queue.getJob(newId);
    expect(job).toBeTruthy();
    expect(job!.data.sessionId).toBe(sid);
    expect(job!.data.reason).toBe("backlog:auto-requeue");
    expect(["waiting", "active"]).toContain(await queue.getJobState(newId));
    // 旧 retained job 未被覆盖：两来源并存。
    expect(await queue.getJobState(sid)).toBe("completed");

    const pgCount = await db.query(
      `SELECT "backlogReenqueueCount" FROM agent_sessions WHERE id=$1`,
      [sid],
    );
    expect(Number(pgCount[0].backlogReenqueueCount)).toBe(1);
  });

  it("② 第二次 runOnce：CAS 额度为 0，真 Redis 中不新增 job", async () => {
    const sid = sessionIds[0];
    const before = await queue.getJobState(backlogReenqueueJobId(sid));
    const report = await reenqueue.runOnce();
    expect(report).toMatchObject({ attempted: 0, enqueued: 0 });
    expect(await queue.getJobState(backlogReenqueueJobId(sid))).toBe(before);
  });

  it("③ truncate=true 时 fail-safe：不 add，真 Redis keyspace 零新增", async () => {
    const backlog = app.get(AgentBacklogService);
    const spy = jest.spyOn(backlog, "findBacklogged").mockResolvedValueOnce({
      sessionIds: [randomUUID()],
      count: 1,
      probed: BACKLOG_AUTO_REENQUEUE_LIMIT,
      truncated: true,
    });
    const before = Number(
      (await redis.info("keyspace")).match(/db\d+:keys=(\d+)/)?.[1] ?? 0,
    );
    const report = await reenqueue.runOnce();
    spy.mockRestore();
    expect(report.enqueued).toBe(0);
    const after = Number(
      (await redis.info("keyspace")).match(/db\d+:keys=(\d+)/)?.[1] ?? 0,
    );
    expect(after).toBe(before);
  });
});
