/**
 * L3 真栈验收（AGENTS §4.4 第 3 级）· 审批恢复窗口 F1 / F2（9e91a839c）。
 *
 * F1：requestApproval 落 pending 后、markWaiting 提交前管理员 deny 的竞态窗口。
 *     probe 在无 pending/granted 时按 waitingFor 的「等待审批」前缀截 approvalKey，
 *     findByKey 命中 scope=once && status=denied ⇒ 补偿入队 resume:approval_denied。
 * F2：granted A + pending B（B 已过 TTL），sweep 把 B 标 expired 后仍须 probe
 *     一次，让 A 的已批准副作用通过 resume:approval job 恢复；不得误收敛 failed。
 *
 * 级别：真 PG（一次性 *_e2e 库 + 全量迁移）+ 真 Nest AppModule + 真 Redis/BullMQ
 * （真 worker 真的领取 job）。唯一替身是 `AgentRuntimeService.run`：用可手动
 * 释放的 Gate 把 worker 钉在 active，既不跑 LLM/状态迁移，又能在真队列里断言
 * job 的 data/opts；每个用例结束（以及 afterAll）必定释放 Gate，避免 app.close()
 * 被 BullMQ shutdown 卡住。绝不 mock queue / DB / approvals 仓储。
 *
 * 隔离：只在 DB_DATABASE 含 test/e2e 的库运行；Redis 用独立逻辑库（REDIS_DB=7），
 * beforeAll FLUSHDB 清掉陈旧 dedup 键；按 runId 前缀清理本 spec 的库行。
 */
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { INestApplication } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import type { Job, Queue } from "bullmq";
import IORedis from "ioredis";
import { DataSource } from "typeorm";

import { createTestApp } from "./helpers/app.helper";
import { AGENT_APPROVAL_TTL_MS } from "../src/modules/agent/runtime/agent-approvals.service";
import { AgentApprovalWakeupService } from "../src/modules/agent/runtime/agent-approval-wakeup.service";
import {
  WAITING_FOR_APPROVAL_PREFIX,
  waitingForApproval,
} from "../src/modules/agent/runtime/agent-approval-waiting";
import { approvalWakeupDeduplicationId } from "../src/modules/agent/runtime/agent-job-options";
import {
  AgentRuntimeService,
  type RunOutcome,
} from "../src/modules/agent/runtime/agent-runtime.service";
import { AgentSessionService } from "../src/modules/agent/runtime/agent-session.service";
import type { AgentJobData } from "../src/modules/agent/runtime/agent.processor";

jest.setTimeout(180_000);

describe("L3 级别 3 · 审批恢复窗口 F1/F2（真 PG + 真 Nest + 真 Redis/BullMQ）", () => {
  /** getJobs 的全状态面：任何状态下的残留 job 都算「入队过」。 */
  const ALL_JOB_STATES = [
    "waiting",
    "active",
    "delayed",
    "prioritized",
    "completed",
    "failed",
    "waiting-children",
  ] as const;
  const FINGERPRINT = "f".repeat(64);
  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const sessionIds: string[] = [];
  const gates: Gate[] = [];
  const runCalls: Array<{ sessionId: string; options: unknown }> = [];

  let app: INestApplication;
  let db: DataSource;
  let sessions: AgentSessionService;
  let runtime: AgentRuntimeService;
  let wakeup: AgentApprovalWakeupService;
  let queue: Queue<AgentJobData>;
  let redis: IORedis;
  let currentGate: Gate | null = null;

  /** 可手动释放的一次性闸门；释放前 worker 的 run() 一直 pending，job 钉在 active。 */
  class Gate {
    private resolveFn!: () => void;
    readonly promise: Promise<void>;
    constructor() {
      gates.push(this);
      this.promise = new Promise<void>((resolve) => {
        this.resolveFn = resolve;
      });
    }
    open(): void {
      this.resolveFn();
    }
  }

  async function q<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query(sql, params)) as T[];
  }

  async function seedSession(opts: {
    status: "running" | "waiting_input";
    totalSteps: number;
    waitingFor: string | null;
  }): Promise<string> {
    const sid = randomUUID();
    sessionIds.push(sid);
    await q(
      `INSERT INTO agent_sessions
         (id, kind, "triggerSource", "createdBy", status, "waitingFor", title, "totalSteps")
       VALUES ($1, 'incident', $2, $3, $4, $5, $6, $7)`,
      [
        sid,
        `e2e-l3-recovery-${runId}`,
        `e2e-l3-${runId}`,
        opts.status,
        opts.waitingFor,
        `L3 recovery ${runId}`,
        opts.totalSteps,
      ],
    );
    return sid;
  }

  async function seedApproval(opts: {
    sid: string;
    key: string;
    status: "pending" | "granted" | "denied";
    scope: "once" | "session";
    createdAt: Date;
    decidedBy?: string | null;
    decidedAt?: Date | null;
  }): Promise<void> {
    await q(
      `INSERT INTO agent_approvals
         ("approvalKey", "sessionId", "toolName", reason, "argsDigest", preview,
          status, scope, "policyFingerprint", "expiresAt", "decidedBy", "decidedAt",
          "consumedAt", "createdAt")
       VALUES ($1, $2, 'stop_deployment', $3, $4, NULL,
               $5, $6, $7, NULL, $8, $9, NULL, $10)`,
      [
        opts.key,
        opts.sid,
        `L3 recovery fixture ${runId}`,
        "a".repeat(64),
        opts.status,
        opts.scope,
        FINGERPRINT,
        opts.decidedBy ?? null,
        opts.decidedAt ?? null,
        opts.createdAt,
      ],
    );
  }

  type SessionRow = {
    status: string;
    waitingFor: string | null;
    totalSteps: number;
    finishedAt: Date | null;
    errorMessage: string | null;
  };
  type ApprovalRow = {
    approvalKey: string;
    status: string;
    scope: string;
    decidedBy: string | null;
    decidedAt: Date | null;
    consumedAt: Date | null;
  };

  async function readSession(id: string): Promise<SessionRow> {
    const rows = await q<SessionRow>(
      `SELECT status, "waitingFor", "totalSteps", "finishedAt", "errorMessage"
         FROM agent_sessions WHERE id = $1`,
      [id],
    );
    return rows[0] as SessionRow;
  }

  async function readApproval(key: string): Promise<ApprovalRow> {
    const rows = await q<ApprovalRow>(
      `SELECT "approvalKey", status, scope, "decidedBy", "decidedAt", "consumedAt"
         FROM agent_approvals WHERE "approvalKey" = $1`,
      [key],
    );
    return rows[0] as ApprovalRow;
  }

  async function jobsFor(sessionId: string): Promise<Array<Job<AgentJobData>>> {
    const jobs = await queue.getJobs([...ALL_JOB_STATES], 0, -1, false);
    return jobs.filter((j) => j.data?.sessionId === sessionId);
  }

  /** 真 Redis/BullMQ 轮询；红跑时把「观察到的 job」原样打进失败信息。 */
  async function waitForJob(
    sessionId: string,
    reason: string,
    timeoutMs = 8_000,
  ): Promise<Job<AgentJobData>> {
    const deadline = Date.now() + timeoutMs;
    do {
      const found = (await jobsFor(sessionId)).find(
        (j) => j.data?.reason === reason,
      );
      if (found) return found;
      await wait(50);
    } while (Date.now() < deadline);
    const observed = await jobsFor(sessionId);
    throw new Error(
      `timeout waiting BullMQ job reason=${reason} session=${sessionId}; ` +
        `observed=${JSON.stringify(
          observed.map((j) => ({ id: j.id, data: j.data, opts: j.opts })),
        )}`,
    );
  }

  /** 真 worker 领走 job 后 state=active；被 Gate 钉住，不会很快消失。 */
  async function waitForActive(
    job: Job<AgentJobData>,
    timeoutMs = 5_000,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let state = await job.getState();
    while (state !== "active" && Date.now() < deadline) {
      await wait(50);
      state = await job.getState();
    }
    return state;
  }

  async function waitForRunCall(sessionId: string, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    do {
      const call = runCalls.find((c) => c.sessionId === sessionId);
      if (call) return call;
      await wait(50);
    } while (Date.now() < deadline);
    throw new Error(
      `worker never called runtime.run for ${sessionId}; calls=${JSON.stringify(runCalls)}`,
    );
  }

  /** 等本 spec 所有 job 终结，避免 active job 带到下一个用例 / app.close()。 */
  async function waitForDrain(timeoutMs = 5_000): Promise<void> {
    if (!queue) return;
    const deadline = Date.now() + timeoutMs;
    do {
      const jobs = await queue.getJobs([...ALL_JOB_STATES], 0, -1, false);
      if (!jobs.some((j) => sessionIds.includes(String(j.data?.sessionId)))) {
        return;
      }
      await wait(50);
    } while (Date.now() < deadline);
  }

  beforeAll(async () => {
    const dbName = process.env.DB_DATABASE ?? "";
    if (!/(^|_)(test|e2e)(_|$)/i.test(dbName)) {
      throw new Error(`只允许 *_test / *_e2e 库（实际 ${dbName}）`);
    }
    app = await createTestApp();
    db = app.get(DataSource);
    sessions = app.get(AgentSessionService);
    runtime = app.get(AgentRuntimeService);
    wakeup = app.get(AgentApprovalWakeupService);
    // 必须取 wakeup provider 实际注入的 Queue：lost-wakeup e2e 已实证
    // app.get(getQueueToken(AGENT_QUEUE_NAME)) 会是另一个实例。
    queue = (wakeup as unknown as { queue: Queue<AgentJobData> }).queue;
    expect(queue).toBeDefined();

    // 维护 cron 防护：spy 满足「不抢测试窗口」的显式纪律；同时停掉
    // @nestjs/schedule 在 app.init() 时已捕获原方法引用的 cron job（spy 拦不到它）。
    jest
      .spyOn(sessions, "handleStaleRunningSweep")
      .mockResolvedValue(undefined);
    try {
      const registry = app.get(SchedulerRegistry, { strict: false });
      for (const cronJob of registry.getCronJobs().values()) cronJob.stop();
    } catch {
      // 无 ScheduleModule 时无需防护。
    }

    // 真 worker 仍在跑；只把 runtime.run 换成受控 promise，job 被领走即钉在 active。
    jest
      .spyOn(runtime, "run")
      .mockImplementation(
        async (sid: string, options?: unknown): Promise<RunOutcome> => {
          runCalls.push({ sessionId: sid, options });
          if (currentGate) await currentGate.promise;
          return {
            status: "waiting_input",
            steps:
              (options as { expectTotalSteps?: number } | undefined)
                ?.expectTotalSteps ?? 0,
          } as RunOutcome;
        },
      );

    redis = new IORedis({
      host: process.env.REDIS_HOST ?? "127.0.0.1",
      port: Number(process.env.REDIS_PORT ?? 6379),
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB ?? 0),
      maxRetriesPerRequest: null,
    });
    await redis.flushdb();
  });

  afterEach(async () => {
    // 不在这里 restoreAllMocks()：cron 防护与 runtime Gate 是跨用例装配。
    for (const gate of gates.splice(0)) gate.open();
    currentGate = null;
    await waitForDrain();
  });

  afterAll(async () => {
    try {
      for (const gate of gates.splice(0)) gate.open();
      currentGate = null;
      await waitForDrain();
    } catch {
      // 清理失败不覆盖用例结论（throwaway 库随后整体销毁）。
    }
    jest.restoreAllMocks();
    try {
      if (db?.isInitialized && sessionIds.length) {
        const ids = sessionIds;
        await q(
          `DELETE FROM agent_events WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        await q(
          `DELETE FROM agent_tool_calls WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        await q(`DELETE FROM agent_steps WHERE "sessionId" = ANY($1::uuid[])`, [
          ids,
        ]);
        await q(
          `DELETE FROM agent_approvals WHERE "sessionId" = ANY($1::uuid[])`,
          [ids],
        );
        await q(`DELETE FROM agent_sessions WHERE id = ANY($1::uuid[])`, [ids]);
      }
    } catch {
      // 同上。
    }
    await redis?.quit().catch(() => undefined);
    await app?.close();
  });

  it("① F1 正向 · denied once + markWaiting 尾钩 → 真队列 resume:approval_denied（active）", async () => {
    runCalls.length = 0;
    currentGate = new Gate();
    const sid = await seedSession({
      status: "running",
      totalSteps: 2,
      waitingFor: null,
    });
    const key = `l2-${runId}-deny`;
    const decidedAt = new Date();
    await seedApproval({
      sid,
      key,
      status: "denied",
      scope: "once",
      createdAt: new Date(Date.now() - 60_000),
      decidedBy: "l3-reviewer",
      decidedAt,
    });
    const waitingFor = waitingForApproval(key);
    expect(waitingFor.startsWith(WAITING_FOR_APPROVAL_PREFIX)).toBe(true);
    expect(await jobsFor(sid)).toHaveLength(0);

    // deny 已落库、会话仍 running → 真实 markWaiting 提交并触发尾钩 probe。
    await sessions.markWaiting(sid, waitingFor);

    const job = await waitForJob(sid, "resume:approval_denied");
    expect(job.name).toBe("run");
    expect(job.data).toMatchObject({
      sessionId: sid,
      reason: "resume:approval_denied",
      expectTotalSteps: 2,
      expectWaitingFor: waitingFor,
    });
    expect(job.opts.deduplication?.id).toBe(
      approvalWakeupDeduplicationId(sid, 2),
    );
    const state = await waitForActive(job);
    expect(state).toBe("active");
    const call = await waitForRunCall(sid);
    expect(call.options).toMatchObject({
      expectTotalSteps: 2,
      expectWaitingFor: waitingFor,
    });

    // DB 真实副作用：markWaiting 只挂起会话、不 consume/改写 denied 单。
    const session = await readSession(sid);
    expect(session).toMatchObject({
      status: "waiting_input",
      waitingFor,
      totalSteps: 2,
      finishedAt: null,
    });
    const approval = await readApproval(key);
    expect(approval).toMatchObject({
      status: "denied",
      scope: "once",
      decidedBy: "l3-reviewer",
    });
    expect(approval.decidedAt).toBeTruthy();
    expect(approval.consumedAt).toBeNull();
    console.log(
      `L3-F1-EVIDENCE sid=${sid} job=${JSON.stringify(job.data)} ` +
        `dedup=${JSON.stringify(job.opts.deduplication)} state=${state} ` +
        `session=${JSON.stringify(session)} approval=${JSON.stringify(approval)}`,
    );
  });

  it("② F1 负例 · scope=session 的 denied 单不补偿入队", async () => {
    runCalls.length = 0;
    currentGate = new Gate();
    const sid = await seedSession({
      status: "running",
      totalSteps: 4,
      waitingFor: null,
    });
    const key = `l2-${runId}-deny-session`;
    const decidedAt = new Date();
    await seedApproval({
      sid,
      key,
      status: "denied",
      scope: "session",
      createdAt: new Date(Date.now() - 60_000),
      decidedBy: "l3-reviewer",
      decidedAt,
    });
    const waitingFor = waitingForApproval(key);

    await sessions.markWaiting(sid, waitingFor);

    expect(await jobsFor(sid)).toHaveLength(0);
    expect(runCalls.some((c) => c.sessionId === sid)).toBe(false);
    const session = await readSession(sid);
    expect(session).toMatchObject({
      status: "waiting_input",
      waitingFor,
      totalSteps: 4,
    });
    expect(await readApproval(key)).toMatchObject({
      status: "denied",
      scope: "session",
    });
  });

  it("③ F1 负例 · waitingFor 指向不存在的 approvalKey → 无 job", async () => {
    runCalls.length = 0;
    currentGate = new Gate();
    const sid = await seedSession({
      status: "running",
      totalSteps: 6,
      waitingFor: null,
    });
    const waitingFor = waitingForApproval(`l2-${runId}-missing`);

    await sessions.markWaiting(sid, waitingFor);

    expect(await jobsFor(sid)).toHaveLength(0);
    expect(runCalls.some((c) => c.sessionId === sid)).toBe(false);
    expect(await readSession(sid)).toMatchObject({
      status: "waiting_input",
      waitingFor,
      totalSteps: 6,
    });
  });

  it("④ F2 正向 · granted A + 过期 pending B → 补 resume:approval job，会话不收敛 failed", async () => {
    runCalls.length = 0;
    currentGate = new Gate();
    const pendingKey = `l2-${runId}-ttl-pending`;
    const grantedKey = `l2-${runId}-ttl-granted`;
    const waitingFor = waitingForApproval(pendingKey);
    const sid = await seedSession({
      status: "waiting_input",
      totalSteps: 3,
      waitingFor,
    });
    const decidedAt = new Date(Date.now() - 3_600_000);
    await seedApproval({
      sid,
      key: grantedKey,
      status: "granted",
      scope: "once",
      createdAt: decidedAt,
      decidedBy: "l3-approver",
      decidedAt,
    });
    await seedApproval({
      sid,
      key: pendingKey,
      status: "pending",
      scope: "once",
      createdAt: new Date(Date.now() - AGENT_APPROVAL_TTL_MS - 60_000),
    });

    const converged = await sessions.sweepStaleApprovals(new Date());
    expect(converged).toBe(0);

    const expired = await readApproval(pendingKey);
    expect(expired).toMatchObject({
      status: "expired",
      decidedBy: "system:approval-ttl",
    });
    expect(expired.decidedAt).toBeTruthy();
    const granted = await readApproval(grantedKey);
    expect(granted).toMatchObject({ status: "granted", scope: "once" });
    expect(granted.consumedAt).toBeNull();
    const session = await readSession(sid);
    expect(session).toMatchObject({
      status: "waiting_input",
      waitingFor,
      totalSteps: 3,
    });
    expect(session.finishedAt).toBeNull();

    const job = await waitForJob(sid, "resume:approval");
    expect(job.name).toBe("run");
    expect(job.data).toMatchObject({
      sessionId: sid,
      reason: "resume:approval",
      expectTotalSteps: 3,
      expectWaitingFor: waitingFor,
    });
    expect(job.opts.deduplication?.id).toBe(
      approvalWakeupDeduplicationId(sid, 3),
    );
    const state = await waitForActive(job);
    expect(state).toBe("active");
    const call = await waitForRunCall(sid);
    expect(call.options).toMatchObject({
      expectTotalSteps: 3,
      expectWaitingFor: waitingFor,
    });
    console.log(
      `L3-F2-EVIDENCE sid=${sid} job=${JSON.stringify(job.data)} ` +
        `dedup=${JSON.stringify(job.opts.deduplication)} state=${state} ` +
        `session=${JSON.stringify(session)} pending=${JSON.stringify(expired)} ` +
        `granted=${JSON.stringify(granted)} converged=${converged}`,
    );
  });

  it("⑤ F2 负例 · 仅 pending 过期且无 granted → 收敛 failed，不入队", async () => {
    runCalls.length = 0;
    currentGate = new Gate();
    const pendingKey = `l2-${runId}-ttl-solo`;
    const sid = await seedSession({
      status: "waiting_input",
      totalSteps: 5,
      waitingFor: waitingForApproval(pendingKey),
    });
    await seedApproval({
      sid,
      key: pendingKey,
      status: "pending",
      scope: "once",
      createdAt: new Date(Date.now() - AGENT_APPROVAL_TTL_MS - 120_000),
    });

    const converged = await sessions.sweepStaleApprovals(new Date());
    expect(converged).toBe(1);

    const session = await readSession(sid);
    expect(session.status).toBe("failed");
    expect(String(session.errorMessage)).toContain("审批超时");
    expect(session.waitingFor).toBeNull();
    expect(session.finishedAt).toBeTruthy();
    const expired = await readApproval(pendingKey);
    expect(expired).toMatchObject({
      status: "expired",
      decidedBy: "system:approval-ttl",
    });
    expect(await jobsFor(sid)).toHaveLength(0);
    expect(runCalls.some((c) => c.sessionId === sid)).toBe(false);
  });
});
