/**
 * 第十三批 · 「真 kill -9 韧性」E2E（验收级别：真实进程内集成 + 真 OS 子进程）。
 *
 * 跑法：
 *   cd apps/admin-api && set -a; . ../../.env; set +a; \
 *   DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *   --runInBand kill-restart
 *
 * 与第十一批 orchestration-resilience.e2e-spec.ts 的「关 Nest app → 同 DB 重建」不同：
 * 本 spec 真的 fork 一个 node OS 子进程（worker.cjs，pg 直连本 schema 的真库），
 * 由测试侧 child.kill('SIGKILL') 与 exit.signal === 'SIGKILL' 证明不是模拟。
 *
 * 场景 A：BEGIN → INSERT agent_checkpoint(seq=N+1) → UPDATE node_run.checkpoint_seq
 *         → COMMIT 前 sleep → SIGKILL → 无新行 / checkpoint_seq 旧值 / findLatest 旧 max。
 * 场景 B：COMMIT seq=N+1 后 sleep → SIGKILL → 新 seq 可见、同 attempt recover 成功、
 *         已完成分支的 agent_run 行数不增加。
 * 反假绿：kill 换成正常退出（code=0 / signal=null）时，同一 DB 事实照样成立——
 *         只有 assertSigkillExit 的 signal 判据会把该用例判红（第 3 条为负向控制）。
 *
 * 独立 schema killrestart_<8位随机>；beforeAll 建、afterAll DROP SCHEMA CASCADE；
 * 不写 public 也不碰生产数据。
 */
import { randomUUID } from "node:crypto";

import { AgentCheckpointService } from "../../src/modules/orchestration/checkpoint/agent-checkpoint.service";
import {
  HAS_DB,
  RUN,
  SCHEMA,
  assertSigkillExit,
  claimStart,
  commitCp,
  createApp,
  createForkJoinFixture,
  exec,
  get,
  post,
  scalarCount,
  seedBudget,
  seedBranchNodeRun,
  setupSchema,
  spawnKillWorker,
  teardownSchema,
  waitUntil,
} from "./kill-restart.helper";

jest.setTimeout(180_000);
const describeWithPg = HAS_DB ? describe : describe.skip;

beforeAll(async () => {
  if (HAS_DB) await setupSchema();
});

afterAll(async () => {
  if (HAS_DB) await teardownSchema();
});

function evidence(label: string, facts: Record<string, unknown>): void {
  console.log(
    `[KILL-RESTART][${RUN}][${SCHEMA}] ${label} ${JSON.stringify(facts)}`,
  );
}

interface NodeRunSnapshot {
  state: string;
  attempt: number;
  checkpointSeq: number;
  checkpointCount: number;
  maxSeq: number;
}

async function snapshot(
  nodeRunId: string,
  attempt: number,
): Promise<NodeRunSnapshot> {
  const rows = await exec(
    `SELECT "state", "attempt", "checkpoint_seq" AS "checkpointSeq"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [nodeRunId],
  );
  const agg = await exec(
    `SELECT count(*)::int AS "count",
            COALESCE(MAX("seq"), 0)::int AS "maxSeq"
       FROM "agent_checkpoint"
      WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int`,
    [nodeRunId, attempt],
  );
  return {
    state: rows[0]?.state,
    attempt: Number(rows[0]?.attempt),
    checkpointSeq: Number(rows[0]?.checkpointSeq),
    checkpointCount: Number(agg[0]?.count),
    maxSeq: Number(agg[0]?.maxSeq),
  };
}

async function agentRunsOf(
  nodeRunId: string,
): Promise<Array<{ id: string; attempt: number }>> {
  const rows = await exec(
    `SELECT "id", "attempt" FROM "agent_run"
      WHERE "node_run_id" = $1::uuid ORDER BY "attempt"`,
    [nodeRunId],
  );
  return rows.map((r: any) => ({ id: r.id, attempt: Number(r.attempt) }));
}

async function checkpointSeqs(nodeRunId: string): Promise<number[]> {
  const rows = await exec(
    `SELECT "seq" FROM "agent_checkpoint"
      WHERE "node_run_id" = $1::uuid ORDER BY "seq"`,
    [nodeRunId],
  );
  return rows.map((r: any) => Number(r.seq));
}

/** 持锁的未提交事务被 SIGKILL 后，另一连接能立刻拿到行锁 → 事务确实终止。 */
async function lockAvailable(nodeRunId: string): Promise<boolean> {
  try {
    await exec(
      `SELECT "id" FROM "orchestration_node_run"
        WHERE "id" = $1::uuid FOR UPDATE NOWAIT`,
      [nodeRunId],
    );
    return true;
  } catch {
    return false;
  }
}

function assertAlive(pid: number): void {
  expect(Number.isInteger(pid)).toBe(true);
  expect(pid).toBeGreaterThan(0);
  expect(pid).not.toBe(process.pid);
  expect(() => process.kill(pid, 0)).not.toThrow();
}

describeWithPg(
  "真 kill -9 韧性（真 PG · 真 Nest · 真 OS 子进程 SIGKILL）",
  () => {
    it("1) 场景 A 事务中断：COMMIT 前 SIGKILL → 无 checkpoint 行、checkpoint_seq 旧值、findLatest 旧 max(seq)", async () => {
      const app = await createApp();
      try {
        const fixture = await createForkJoinFixture(
          app,
          "sceneA",
          `kr-${RUN}-sceneA`,
        );
        const budgetId = await seedBudget(fixture.runId);
        const nodeRunId = await seedBranchNodeRun(
          fixture.runId,
          fixture.branchANodeId,
          budgetId,
          1,
        );
        const started = await claimStart(app, nodeRunId, randomUUID(), {
          inputSnapshot: { messageIds: ["sa-1"], secretToken: "SECRET_KILL_A" },
          correlationId: randomUUID(),
        });
        const agentRunId = started.start.agentRunId as string;
        const fencingToken = String(started.claim.fencingToken);

        // 基线：seq=1 是**已提交**的旧 max(seq)，之后 worker 模拟 seq=N+1=2 的中断事务。
        await commitCp(app, nodeRunId, {
          runId: agentRunId,
          attempt: 1,
          seq: 1,
          kind: "before_tool",
          cursor: { eventSeq: 10, step: "sceneA-baseline" },
          eventSeq: 10,
          fencingToken,
          budgetReservedRu: 5,
          traceId: fixture.traceId,
        }).expect(201);

        const service = app.get(AgentCheckpointService);
        const before = await snapshot(nodeRunId, 1);
        expect(before).toMatchObject({
          state: "running",
          attempt: 1,
          checkpointSeq: 1,
          checkpointCount: 1,
          maxSeq: 1,
        });
        const latestBefore = await service.findLatest(nodeRunId, 1);
        expect(latestBefore).toMatchObject({ seq: 1, kind: "before_tool" });

        const worker = spawnKillWorker("interrupted-tx", {
          schema: SCHEMA,
          nodeRunId,
          agentRunId,
          attempt: 1,
          seq: 2,
          kind: "after_tool",
          cursor: { eventSeq: 20, step: "sceneA-uncommitted" },
          eventSeq: 20,
          fencingToken,
          budgetReservedRu: 5,
        });
        assertAlive(worker.pid);
        const ready = await worker.waitForLine("WORKER_READY");
        const inTx = ready.inTransaction as Record<string, number>;
        expect(ready.mode).toBe("interrupted-tx");
        expect(ready.pid).toBe(worker.pid);
        expect(inTx).toEqual({
          checkpointRows: 1,
          checkpointSeq: 2,
          maxSeq: 2,
        });

        // 事务还开着（COMMIT 前）：别的连接看不到未提交行，行锁还捏在子进程手里。
        expect(await snapshot(nodeRunId, 1)).toMatchObject({
          checkpointSeq: 1,
          checkpointCount: 1,
          maxSeq: 1,
        });
        expect(await lockAvailable(nodeRunId)).toBe(false);

        expect(worker.child.kill("SIGKILL")).toBe(true);
        const exit = await worker.waitForExit(15_000);
        expect(exit.code).toBeNull();
        expect(exit.signal).toBe("SIGKILL");
        expect(worker.child.signalCode).toBe("SIGKILL");
        assertSigkillExit(exit);

        // SIGKILL 后 PG 对断开的会话做事务级回滚：新行/新 seq/新 checkpoint_seq 全部消失。
        await waitUntil(
          () => lockAvailable(nodeRunId),
          "sceneA: SIGKILL 后行锁释放",
          5_000,
        );
        const after = await snapshot(nodeRunId, 1);
        expect(after).toEqual(before);
        expect(after.checkpointSeq).toBe(1);
        expect(after.maxSeq).toBe(1);
        expect(await checkpointSeqs(nodeRunId)).toEqual([1]);
        expect(
          await scalarCount(
            `SELECT count(*)::int AS n FROM "agent_checkpoint"
            WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int AND "seq" = $3::int`,
            [nodeRunId, 1, 2],
          ),
        ).toBe(0);

        // 后续 findLatest 仍返回旧 max(seq)；HTTP 读面同值。
        const latestAfter = await service.findLatest(nodeRunId, 1);
        expect(latestAfter).toMatchObject({ seq: 1, kind: "before_tool" });
        const latestHttp = await get(
          app,
          `/api/orchestration-node-runs/${nodeRunId}/checkpoints/latest?attempt=1`,
        ).expect(200);
        expect(latestHttp.body).toMatchObject({ seq: 1, kind: "before_tool" });

        evidence("sceneA-transaction-interrupted", {
          nodeRunId,
          workerPid: worker.pid,
          exitCode: exit.code,
          exitSignal: exit.signal,
          inTxCheckpointRows: inTx.checkpointRows,
          inTxCheckpointSeq: inTx.checkpointSeq,
          beforeCheckpointCount: before.checkpointCount,
          beforeCheckpointSeq: before.checkpointSeq,
          beforeMaxSeq: before.maxSeq,
          afterCheckpointCount: after.checkpointCount,
          afterCheckpointSeq: after.checkpointSeq,
          afterMaxSeq: after.maxSeq,
          findLatestSeqAfter: latestAfter?.seq ?? null,
          seqRowsAfter: await checkpointSeqs(nodeRunId),
        });
      } finally {
        await app.close();
      }
    });

    it("2) 场景 B 已提交检查点后被 SIGKILL：新 seq 可见、同 attempt recover 成功、已完成分支 agent_run 行数不增", async () => {
      const app = await createApp();
      try {
        const fixture = await createForkJoinFixture(
          app,
          "sceneB",
          `kr-${RUN}-sceneB`,
        );
        const budgetA = await seedBudget(fixture.runId);
        const budgetB = await seedBudget(fixture.runId);
        const branchA = await seedBranchNodeRun(
          fixture.runId,
          fixture.branchANodeId,
          budgetA,
          1,
        );
        const branchB = await seedBranchNodeRun(
          fixture.runId,
          fixture.branchBNodeId,
          budgetB,
          1,
        );
        const a = await claimStart(app, branchA, randomUUID(), {
          inputSnapshot: { messageIds: ["sb-a-1"] },
          correlationId: randomUUID(),
        });
        const b = await claimStart(app, branchB, randomUUID(), {
          inputSnapshot: { messageIds: ["sb-b-1"] },
          correlationId: randomUUID(),
        });

        // 已完成分支 branchA：写 node_done 检查点并 complete。
        await commitCp(app, branchA, {
          runId: a.start.agentRunId,
          attempt: 1,
          seq: 1,
          kind: "node_done",
          cursor: { eventSeq: 10, step: "sceneB-done" },
          eventSeq: 10,
          fencingToken: String(a.claim.fencingToken),
          budgetReservedRu: 5,
          traceId: fixture.traceId,
        }).expect(201);
        await post(app, `/api/orchestration-node-runs/${branchA}/complete`)
          .send({ state: "succeeded", result: { answer: "ok" } })
          .expect(200);
        expect((await snapshot(branchA, 1)).state).toBe("succeeded");

        // branchB：已提交 seq=1（N），worker 将提交 seq=N+1=2 后 sleep → SIGKILL。
        await commitCp(app, branchB, {
          runId: b.start.agentRunId,
          attempt: 1,
          seq: 1,
          kind: "before_tool",
          cursor: { eventSeq: 10, step: "sceneB-baseline" },
          eventSeq: 10,
          fencingToken: String(b.claim.fencingToken),
          budgetReservedRu: 5,
          traceId: fixture.traceId,
        }).expect(201);

        const branchAAgentRunsBefore = (await agentRunsOf(branchA)).length;
        const branchBAgentRunsBefore = (await agentRunsOf(branchB)).length;
        expect(branchAAgentRunsBefore).toBe(1);
        expect(branchBAgentRunsBefore).toBe(1);
        expect(await snapshot(branchB, 1)).toMatchObject({
          state: "running",
          checkpointSeq: 1,
          maxSeq: 1,
        });

        const worker = spawnKillWorker("committed-then-sleep", {
          schema: SCHEMA,
          nodeRunId: branchB,
          agentRunId: b.start.agentRunId,
          attempt: 1,
          seq: 2,
          kind: "after_tool",
          cursor: { eventSeq: 20, step: "sceneB-committed" },
          eventSeq: 20,
          fencingToken: String(b.claim.fencingToken),
          budgetReservedRu: 5,
        });
        assertAlive(worker.pid);
        const ready = await worker.waitForLine("WORKER_READY");
        const committed = ready.committed as Record<string, number>;
        expect(ready.mode).toBe("committed-then-sleep");
        expect(ready.pid).toBe(worker.pid);
        expect(committed).toEqual({
          checkpointRows: 1,
          checkpointSeq: 2,
          maxSeq: 2,
        });

        // COMMIT 之后、被 kill 之前：新 seq 已对别的连接可见。
        const beforeKill = await snapshot(branchB, 1);
        expect(beforeKill).toMatchObject({
          checkpointSeq: 2,
          checkpointCount: 2,
          maxSeq: 2,
        });

        expect(worker.child.kill("SIGKILL")).toBe(true);
        const exit = await worker.waitForExit(15_000);
        expect(exit.code).toBeNull();
        expect(exit.signal).toBe("SIGKILL");
        expect(worker.child.signalCode).toBe("SIGKILL");
        assertSigkillExit(exit);

        // 新 seq 在 kill 后仍可见：findLatest 返回 seq=2（不是旧 1）。
        const service = app.get(AgentCheckpointService);
        const latestAfter = await service.findLatest(branchB, 1);
        expect(latestAfter).toMatchObject({ seq: 2, kind: "after_tool" });
        expect(await checkpointSeqs(branchB)).toEqual([1, 2]);

        // 同 attempt（仍是 1）可继续 recover：先 service 层 ok，再走真 HTTP recover。
        const rec = await service.recover({
          nodeRunId: branchB,
          attempt: 1,
          expectedFencingToken: Number(b.claim.fencingToken),
        });
        expect(rec.ok).toBe(true);
        if (rec.ok) expect(rec.checkpoint.seq).toBe(2);
        const recoverHttp = await post(
          app,
          `/api/orchestration-node-runs/${branchB}/recover`,
        )
          .send({})
          .expect(200);
        expect(recoverHttp.body).toMatchObject({
          nodeRunId: branchB,
          attempt: 1,
          state: "queued",
          checkpointSeq: 2,
          cursor: { eventSeq: 20, step: "sceneB-committed" },
        });

        const afterState = await snapshot(branchB, 1);
        expect(afterState.state).toBe("queued");
        expect(afterState.checkpointSeq).toBe(2);
        expect(afterState.maxSeq).toBe(2);

        // 已完成分支的 agent_run 行数不增加；recover 绝不新建 agent_run（attempt 仍 1）。
        const branchAAgentRunsAfter = (await agentRunsOf(branchA)).length;
        const branchBAgentRunsAfter = (await agentRunsOf(branchB)).length;
        expect(branchAAgentRunsAfter).toBe(branchAAgentRunsBefore);
        expect(branchBAgentRunsAfter).toBe(branchBAgentRunsBefore);
        expect((await agentRunsOf(branchA)).map((r) => r.attempt)).toEqual([1]);
        expect((await agentRunsOf(branchB)).map((r) => r.attempt)).toEqual([1]);

        evidence("sceneB-committed-then-killed", {
          nodeRunId: branchB,
          workerPid: worker.pid,
          exitCode: exit.code,
          exitSignal: exit.signal,
          committedCheckpointSeq: committed.checkpointSeq,
          committedMaxSeq: committed.maxSeq,
          checkpointCountAfterKill: afterState.checkpointCount,
          findLatestSeqAfter: latestAfter?.seq ?? null,
          recoverOk: rec.ok,
          recoverHttpStatus: recoverHttp.status,
          recoverState: recoverHttp.body.state,
          recoverCheckpointSeq: recoverHttp.body.checkpointSeq,
          completedBranchAgentRunsBefore: branchAAgentRunsBefore,
          completedBranchAgentRunsAfter: branchAAgentRunsAfter,
          branchBAgentRunsBefore,
          branchBAgentRunsAfter,
        });
      } finally {
        await app.close();
      }
    });

    it("3) 反假绿：正常退出（code=0 / signal=null）必须被 SIGKILL 判据拒绝（负向控制）", async () => {
      // 单元级：判据本身必须对正常退出 throw；只有真正的 SIGKILL 才放行。
      expect(() => assertSigkillExit({ code: 0, signal: null })).toThrow(
        /KILL_EVIDENCE_FAIL/,
      );
      expect(() =>
        assertSigkillExit({ code: null, signal: "SIGTERM" }),
      ).toThrow(/KILL_EVIDENCE_FAIL/);
      expect(() =>
        assertSigkillExit({ code: null, signal: "SIGKILL" }),
      ).not.toThrow();

      // 真子进程对照：interrupted-tx-exit 不 COMMIT 就正常退出，DB 事实与场景 A 的
      // SIGKILL 结果一模一样（无行 / checkpoint_seq 旧值）——只看 DB 会假绿；
      // assertSigkillExit 因 signal=null 必红。
      const app = await createApp();
      try {
        const fixture = await createForkJoinFixture(
          app,
          "falseGreen",
          `kr-${RUN}-falseGreen`,
        );
        const budgetId = await seedBudget(fixture.runId);
        const nodeRunId = await seedBranchNodeRun(
          fixture.runId,
          fixture.branchANodeId,
          budgetId,
          1,
        );
        const started = await claimStart(app, nodeRunId, randomUUID(), {
          inputSnapshot: { messageIds: ["fg-1"] },
          correlationId: randomUUID(),
        });
        await commitCp(app, nodeRunId, {
          runId: started.start.agentRunId,
          attempt: 1,
          seq: 1,
          kind: "before_tool",
          cursor: { eventSeq: 10, step: "falseGreen-baseline" },
          eventSeq: 10,
          fencingToken: String(started.claim.fencingToken),
          budgetReservedRu: 5,
          traceId: fixture.traceId,
        }).expect(201);

        const worker = spawnKillWorker("interrupted-tx-exit", {
          schema: SCHEMA,
          nodeRunId,
          agentRunId: started.start.agentRunId,
          attempt: 1,
          seq: 2,
          kind: "after_tool",
          cursor: { eventSeq: 20, step: "falseGreen-normal-exit" },
          eventSeq: 20,
          fencingToken: String(started.claim.fencingToken),
          budgetReservedRu: 5,
        });
        const ready = await worker.waitForLine("WORKER_READY");
        expect(ready.mode).toBe("interrupted-tx-exit");
        const exit = await worker.waitForExit(15_000);
        expect(exit).toEqual({ code: 0, signal: null });

        // 只看 DB（若不断言 signal）：这正是场景 A 期望的「无新行 / 旧 seq」——假绿条件成立。
        const after = await snapshot(nodeRunId, 1);
        expect(after).toMatchObject({ checkpointSeq: 1, maxSeq: 1 });
        expect(after.checkpointCount).toBe(1);

        let caught: Error | null = null;
        try {
          assertSigkillExit(exit);
        } catch (error) {
          caught = error as Error;
        }
        expect(caught).not.toBeNull();
        expect(caught?.message).toContain("KILL_EVIDENCE_FAIL");

        evidence("anti-false-green", {
          exitCode: exit.code,
          exitSignal: exit.signal,
          dbLooksLikeSceneA: true,
          rejectedBySigkillAssert: caught?.message ?? null,
        });
      } finally {
        await app.close();
      }
    });
  },
);
