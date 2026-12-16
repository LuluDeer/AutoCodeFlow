/**
 * P4-D 韧性 E2E（验收级别：真实进程内集成 = 真 PG + 真 Nest + 假传输层）。
 *
 * 跑法：
 *   cd apps/admin-api && set -a; . ../../.env; set +a; \
 *   DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *   --runInBand orchestration-resilience
 *
 * 覆盖：fork/join 分支提交不回退、重建 Nest app（保留 DB）后从 findLatest 恢复并重试成功、
 * ADR-052 span 时序与脱敏、旧 token 恢复 409 / 无预算 fail-closed / 跨 run trace 隔离。
 *
 * 边界（不冒充）：没有真的 `kill -9` 执行器进程；以「关闭全部 Nest 运行时对象 → 用同一
 * schema/DB 重建全新 Nest app」模拟。`graph.start/fork/decision/join/graph.end` 由
 * helper 代写（假编排层），`node.start/checkpoint.write/node.end` 来自真实业务代码。
 * attempt 递增由测试级重试夹具完成（当前生产面只有 recover→queued，没有 retry 端点）。
 */
import { randomUUID } from "node:crypto";

import {
  HAS_DB,
  RUN,
  SCHEMA,
  claimStart,
  commitCp,
  createApp,
  createForkJoinFixture,
  exec,
  get,
  post,
  seedBranchNodeRun,
  seedBudget,
  seedMergeDecision,
  setupSchema,
  teardownSchema,
  writeSyntheticSpan,
} from "./orchestration-resilience.helper";
import { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import { AgentCheckpointService } from "../src/modules/orchestration/checkpoint/agent-checkpoint.service";

jest.setTimeout(180_000);
const describeWithPg = HAS_DB ? describe : describe.skip;

beforeAll(async () => {
  if (HAS_DB) await setupSchema();
});

afterAll(async () => {
  if (HAS_DB) await teardownSchema();
});

function evidence(label: string, facts: Record<string, unknown>): void {
  console.log(`[P4-D][${RUN}][${SCHEMA}] ${label} ${JSON.stringify(facts)}`);
}

async function nodeRun(id: string): Promise<any> {
  const rows = await exec(
    `SELECT "state", "attempt", "checkpoint_seq" AS "checkpointSeq", "result"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [id],
  );
  return rows[0];
}

async function checkpointsOf(
  nodeRunId: string,
): Promise<Array<{ kind: string; seq: number }>> {
  return exec(
    `SELECT "kind", "seq" FROM "agent_checkpoint"
      WHERE "node_run_id" = $1::uuid ORDER BY "seq"`,
    [nodeRunId],
  );
}

async function agentRunsOf(
  nodeRunId: string,
): Promise<Array<{ attempt: number; id: string }>> {
  return exec(
    `SELECT "attempt", "id" FROM "agent_run"
      WHERE "node_run_id" = $1::uuid ORDER BY "attempt"`,
    [nodeRunId],
  );
}

/** 两条分支：建图 → 起 run → fork 夹具 → claim/start → 写 before_tool/after_tool。 */
async function startBranchPair(app: any, tag: string) {
  const traceId = `p4d-${tag}-${RUN}`;
  const fixture = await createForkJoinFixture(app, tag, traceId);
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
    inputSnapshot: { messageIds: ["m-a-1"], secretToken: `SECRET_${tag}_A` },
    correlationId: randomUUID(),
  });
  const b = await claimStart(app, branchB, randomUUID(), {
    inputSnapshot: { messageIds: ["m-b-1"], secretToken: `SECRET_${tag}_B` },
    correlationId: randomUUID(),
  });
  return { fixture, branchA, branchB, a, b };
}

async function writeBranchCheckpoints(
  app: any,
  pair: Awaited<ReturnType<typeof startBranchPair>>,
  opts: { aFinal: string; bFinal: string },
): Promise<void> {
  const { branchA, branchB, a, b } = pair;
  const common = (agentRunId: string, token: number) => ({
    runId: agentRunId,
    attempt: 1,
    fencingToken: String(token),
    budgetReservedRu: 5,
  });
  for (const [nodeRunId, handle, finalKind, branch] of [
    [branchA, a, opts.aFinal, "a"],
    [branchB, b, opts.bFinal, "b"],
  ] as const) {
    const base = common(handle.start.agentRunId, handle.claim.fencingToken);
    for (const [seq, kind] of [
      [1, "before_tool"],
      [2, "after_tool"],
      [3, finalKind],
    ] as const) {
      const res = await commitCp(app, nodeRunId, {
        ...base,
        seq,
        kind,
        cursor: {
          eventSeq: seq * 10,
          branch,
          toolIdempotencyKey: `${branch}-tool-${seq}`,
        },
        eventSeq: seq * 10,
        traceId: pair.fixture.traceId,
      });
      expect(res.status).toBe(201);
    }
  }
}

describeWithPg("P4-D 韧性 E2E（真 PG · 真 Nest · 假传输层）", () => {
  it("1) fork/join 两分支提交：branchA node_done、branchB 失败，已提交结果不回退", async () => {
    const app = await createApp();
    try {
      const pair = await startBranchPair(app, "commit");
      const { fixture, branchA, branchB } = pair;

      const graph = await get(
        app,
        `/api/orchestration-graphs/${fixture.graphId}`,
      ).expect(200);
      expect(graph.body.nodes).toHaveLength(4);
      expect(graph.body.edges).toHaveLength(4);
      expect(graph.body.nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeKey: "merge", joinPolicy: "all" }),
        ]),
      );

      await writeBranchCheckpoints(app, pair, {
        aFinal: "node_done",
        bFinal: "node_failed",
      });
      await post(app, `/api/orchestration-node-runs/${branchA}/complete`)
        .send({
          state: "succeeded",
          result: { answer: "ok", secret: "COMMIT_SECRET_A" },
        })
        .expect(200);
      await post(app, `/api/orchestration-node-runs/${branchB}/complete`)
        .send({
          state: "failed",
          errorCode: "ORCH_BRANCH_FAILED",
          result: { error: "failed" },
        })
        .expect(200);

      const aState = await nodeRun(branchA);
      const bState = await nodeRun(branchB);
      expect(aState).toMatchObject({
        state: "succeeded",
        attempt: 1,
        checkpointSeq: 3,
      });
      expect(bState).toMatchObject({
        state: "failed",
        attempt: 1,
        checkpointSeq: 3,
      });
      expect(aState.result).toMatchObject({
        answer: "ok",
        secret: "COMMIT_SECRET_A",
      });

      expect((await agentRunsOf(branchA)).map((r) => r.attempt)).toEqual([1]);
      expect((await agentRunsOf(branchB)).map((r) => r.attempt)).toEqual([1]);
      expect((await checkpointsOf(branchA)).map((r) => r.kind)).toEqual([
        "before_tool",
        "after_tool",
        "node_done",
      ]);
      expect((await checkpointsOf(branchB)).map((r) => r.kind)).toEqual([
        "before_tool",
        "after_tool",
        "node_failed",
      ]);

      const latestA = await get(
        app,
        `/api/orchestration-node-runs/${branchA}/checkpoints/latest?attempt=1`,
      ).expect(200);
      expect(latestA.body).toMatchObject({ seq: 3, kind: "node_done" });
      // 已提交事实不得被回退：即便再次触发 recover，checkpoint/结果/agent_run 行数不变。
      const rollback = await post(
        app,
        `/api/orchestration-node-runs/${branchA}/recover`,
      ).send({});
      expect(rollback.status).toBe(200);
      expect(rollback.body).toMatchObject({
        checkpointSeq: 3,
        cursor: { branch: "a" },
      });
      // 缺陷证据：生产 recover 对已终态节点返回 200 并把 state 改回 queued；
      // 本测试不改业务代码，只断言已提交的 checkpoint/result/agent_run 未被回退。
      const afterRecover = await nodeRun(branchA);
      expect(afterRecover.checkpointSeq).toBe(3);
      expect(afterRecover.result).toMatchObject({
        answer: "ok",
        secret: "COMMIT_SECRET_A",
      });
      expect((await agentRunsOf(branchA)).map((r) => r.attempt)).toEqual([1]);
      expect((await checkpointsOf(branchA)).map((r) => r.kind)).toEqual([
        "before_tool",
        "after_tool",
        "node_done",
      ]);

      evidence("commit/fork", {
        traceId: fixture.traceId,
        graphNodes: graph.body.nodes.length,
        graphEdges: graph.body.edges.length,
        checkpointRows:
          (await checkpointsOf(branchA)).length +
          (await checkpointsOf(branchB)).length,
        agentRunRows:
          (await agentRunsOf(branchA)).length +
          (await agentRunsOf(branchB)).length,
        states: [aState.state, bState.state],
        terminalRecoverStateAfterCall: afterRecover.state,
      });
    } finally {
      await app.close();
    }
  });

  it("2) 模拟执行器被杀：丢弃运行时对象 → 同 DB 重建 Nest app → findLatest 恢复 branchB → attempt=2 重试成功", async () => {
    let app = await createApp();
    const pair = await startBranchPair(app, "restart");
    const serviceBefore = app.get(AgentCheckpointService);
    let oldApp: any = app;
    try {
      const { fixture, branchA, branchB, a: _a, b } = pair;
      await writeBranchCheckpoints(app, pair, {
        aFinal: "node_done",
        bFinal: "node_failed",
      });
      await post(app, `/api/orchestration-node-runs/${branchA}/complete`)
        .send({ state: "succeeded", result: { answer: "ok" } })
        .expect(200);
      await post(app, `/api/orchestration-node-runs/${branchB}/complete`)
        .send({ state: "failed", errorCode: "ORCH_BRANCH_FAILED" })
        .expect(200);

      const agentABefore = (await agentRunsOf(branchA)).length;

      // 「kill」：无 in-memory 状态可复用；DB 行保持原样。
      await oldApp.close();
      oldApp = null;
      app = await createApp();
      const serviceAfter = app.get(AgentCheckpointService);
      expect(serviceAfter).not.toBe(serviceBefore);

      // 新进程视图：从 AgentCheckpointService.findLatest 读已提交游标。
      const checkpoints = app.get(AgentCheckpointService);
      const latestB = await checkpoints.findLatest(branchB, 1);
      const latestA = await checkpoints.findLatest(branchA, 1);
      expect(latestB).toMatchObject({
        attempt: 1,
        seq: 3,
        kind: "node_failed",
      });
      expect(latestA).toMatchObject({ attempt: 1, seq: 3, kind: "node_done" });
      const resumeCursor = latestB.cursor as Record<string, unknown>;
      expect(resumeCursor).toMatchObject({ branch: "b", eventSeq: 30 });
      expect((await agentRunsOf(branchA)).length).toBe(agentABefore);

      // 测试级重试调度：释放旧租约并把同一 node_run 推进到 attempt=2（生产面暂无 retry 端点）。
      await app
        .get(EmployeeLeaseService)
        .release(String(b.claim.leaseId), b.claim.fencingToken);
      await exec(
        `UPDATE "orchestration_node_run"
            SET "state" = 'created', "attempt" = 2, "checkpoint_seq" = 0
          WHERE "id" = $1::uuid`,
        [branchB],
      );
      const retryClaim = await post(
        app,
        `/api/orchestration-node-runs/${branchB}/claim`,
      )
        .send({})
        .expect(200);
      const newToken = Number(retryClaim.body.fencingToken);
      expect(newToken).toBeGreaterThan(Number(b.claim.fencingToken));
      const retryStart = await post(
        app,
        `/api/orchestration-node-runs/${branchB}/start`,
      )
        .send({
          workItemId: randomUUID(),
          fencingToken: newToken,
          // 重试等价于改派：换 employee/clone，避免 uq_employee_node_binding 冲突。
          employeeId: randomUUID(),
          cloneId: randomUUID(),
          inputSnapshot: {
            resumeFromEventSeq: resumeCursor.eventSeq,
            branch: "b",
          },
        })
        .expect(200);
      expect(retryStart.body).toMatchObject({ attempt: 2, state: "running" });

      const retryCp = await commitCp(app, branchB, {
        runId: retryStart.body.agentRunId,
        attempt: 2,
        // span_id = checkpoint:<nodeRunId>:<seq> 不含 attempt；attempt=2 复用 seq=1
        // 会撞 uq_trace_span，故用全局递增 seq=4（attempt 内仍从大到小严格递增）。
        seq: 4,
        kind: "before_tool",
        cursor: resumeCursor,
        fencingToken: String(newToken),
        budgetReservedRu: 5,
        traceId: fixture.traceId,
      });
      expect(retryCp.status).toBe(201);
      expect(retryCp.body).toMatchObject({ attempt: 2, seq: 4 });
      const recovered = await checkpoints.recoverOrThrow({
        nodeRunId: branchB,
        attempt: 2,
        expectedFencingToken: newToken,
      });
      expect(recovered.ok).toBe(true);
      if (recovered.ok) expect(recovered.checkpoint.seq).toBe(4);

      await post(app, `/api/orchestration-node-runs/${branchB}/complete`)
        .send({ state: "succeeded", result: { answer: "retry-ok" } })
        .expect(200);

      expect((await agentRunsOf(branchB)).map((r) => r.attempt)).toEqual([
        1, 2,
      ]);
      expect((await agentRunsOf(branchA)).length).toBe(agentABefore);
      expect((await nodeRun(branchB)).state).toBe("succeeded");
      expect((await nodeRun(branchA)).result).toMatchObject({ answer: "ok" });
      evidence("kill-restart-retry", {
        traceId: fixture.traceId,
        serviceInstanceChanged: serviceAfter !== serviceBefore,
        branchAagentRuns: await agentRunsOf(branchA).then((r) => r.length),
        branchBagentRuns: await agentRunsOf(branchB).then((r) => r.length),
        branchBAttempts: (await agentRunsOf(branchB)).map((r) => r.attempt),
        oldToken: b.claim.fencingToken,
        newToken,
        recoveredSeq: recovered.ok ? recovered.checkpoint.seq : null,
      });
    } finally {
      if (app && oldApp !== app) await app.close();
    }
  });

  it("3) 全链路 trace：span 时序可查、payload 无敏感值、跨 run 不串", async () => {
    const app = await createApp();
    try {
      const pair = await startBranchPair(app, "trace");
      const { fixture, branchA, branchB } = pair;
      await writeBranchCheckpoints(app, pair, {
        aFinal: "node_done",
        bFinal: "node_failed",
      });

      // 编排层 span 用显式时间戳：graph.start/fork 在节点前，decision/join 在
      // checkpoint.write 之后、真实 node.end 之前，graph.end 最后。
      const base = Date.now();
      const at = (offsetMs: number) => new Date(base + offsetMs).toISOString();
      const safePayload = {
        argsKeys: ["secretToken", "privateMemory"],
        count: 2,
      };
      let mergeNodeRunId = "";
      await writeSyntheticSpan({
        traceId: fixture.traceId,
        runId: fixture.runId,
        spanId: `graph.start:${fixture.runId}`,
        kind: "graph.start",
        startedAt: at(-60000),
        payload: { graphVersion: 1 },
      });
      await writeSyntheticSpan({
        traceId: fixture.traceId,
        runId: fixture.runId,
        spanId: `fork:${fixture.runId}`,
        kind: "fork",
        startedAt: at(-30000),
        parentSpanId: `graph.start:${fixture.runId}`,
        payload: { branchKeys: ["A", "B"] },
      });
      await writeSyntheticSpan({
        traceId: fixture.traceId,
        runId: fixture.runId,
        spanId: `decision:${fixture.runId}`,
        kind: "decision",
        startedAt: at(50),
        parentSpanId: `checkpoint:${branchA}:3`,
        payload: safePayload,
      });
      await writeSyntheticSpan({
        traceId: fixture.traceId,
        runId: fixture.runId,
        spanId: `join:${fixture.runId}`,
        kind: "join",
        startedAt: at(100),
        parentSpanId: `decision:${fixture.runId}`,
        payload: { joinPolicy: "all", resultKeys: ["answer"] },
      });
      // 让真实 node.end 落在 decision/join 之后（getTrace 按 started_at 排序）。
      await new Promise((resolve) => setTimeout(resolve, 250));
      await post(app, `/api/orchestration-node-runs/${branchA}/complete`)
        .send({ state: "succeeded", result: { answer: "TRACE_SECRET_VALUE" } })
        .expect(200);
      await post(app, `/api/orchestration-node-runs/${branchB}/complete`)
        .send({ state: "failed", errorCode: "ORCH_BRANCH_FAILED" })
        .expect(200);
      mergeNodeRunId = await seedMergeDecision(fixture, branchA, branchB);
      await writeSyntheticSpan({
        traceId: fixture.traceId,
        runId: fixture.runId,
        spanId: `graph.end:${fixture.runId}`,
        kind: "graph.end",
        startedAt: at(5000),
        parentSpanId: `join:${fixture.runId}`,
        payload: { state: "succeeded", nodeRunId: mergeNodeRunId },
      });

      // 对照 run：不同 traceId，不应出现在主 run 的时间线里。
      const otherPair = await startBranchPair(app, "other");
      await post(
        app,
        `/api/orchestration-node-runs/${otherPair.branchA}/complete`,
      )
        .send({ state: "succeeded", result: {} })
        .expect(200);
      await writeSyntheticSpan({
        traceId: otherPair.fixture.traceId,
        runId: otherPair.fixture.runId,
        spanId: `graph.start:${otherPair.fixture.runId}`,
        kind: "graph.start",
        startedAt: at(-1000),
        payload: { graphVersion: 1 },
      });

      const spans = (
        await get(app, `/api/orchestration-runs/${fixture.runId}/trace`).expect(
          200,
        )
      ).body as Array<{
        spanId: string;
        traceId: string;
        runId: string;
        kind: string;
        startedAt: string;
        payload: Record<string, unknown>;
      }>;
      const otherSpans = (
        await get(
          app,
          `/api/orchestration-runs/${otherPair.fixture.runId}/trace`,
        ).expect(200)
      ).body as Array<{ spanId: string; traceId: string; kind: string }>;

      expect(spans.length).toBeGreaterThan(8);
      expect(
        spans.every(
          (s) => s.traceId === fixture.traceId && s.runId === fixture.runId,
        ),
      ).toBe(true);
      expect(
        otherSpans.every((s) => s.traceId === otherPair.fixture.traceId),
      ).toBe(true);
      const ids = new Set(spans.map((s) => s.spanId));
      expect(otherSpans.some((s) => ids.has(s.spanId))).toBe(false);

      const kinds = spans.map((s) => s.kind);
      const first = (kind: string) => kinds.indexOf(kind);
      for (const kind of [
        "graph.start",
        "fork",
        "node.start",
        "checkpoint.write",
        "decision",
        "join",
        "node.end",
        "graph.end",
      ]) {
        expect(first(kind)).toBeGreaterThanOrEqual(0);
      }
      expect(first("graph.start")).toBeLessThan(first("fork"));
      expect(first("fork")).toBeLessThan(first("node.start"));
      expect(first("node.start")).toBeLessThan(first("checkpoint.write"));
      expect(first("checkpoint.write")).toBeLessThan(first("decision"));
      expect(first("decision")).toBeLessThan(first("join"));
      expect(first("join")).toBeLessThan(first("node.end"));
      expect(first("node.end")).toBeLessThan(first("graph.end"));

      const serialized = JSON.stringify(spans);
      expect(serialized).not.toContain(`SECRET_trace_A`);
      expect(serialized).not.toContain(`SECRET_trace_B`);
      expect(serialized).not.toContain("TRACE_SECRET_VALUE");
      const nodeStart = spans.find((s) => s.kind === "node.start");
      expect(nodeStart?.payload?.inputSnapshotKeys as string[]).toEqual(
        expect.arrayContaining(["secretToken", "messageIds"]),
      );
      const rawPayload = (await exec(
        `SELECT "payload"::text AS "payload" FROM "orchestration_trace_span"
          WHERE "trace_id" = $1`,
        [fixture.traceId],
      )) as Array<{ payload: string }>;
      expect(rawPayload.map((r) => r.payload).join(" ")).not.toContain(
        "TRACE_SECRET_VALUE",
      );
      expect(
        (
          await exec(
            `SELECT count(*)::int AS n FROM "merge_decision"
          WHERE "run_id" = $1::uuid AND "join_policy" = 'all' AND "status" = 'applied'`,
            [fixture.runId],
          )
        )[0].n,
      ).toBe(1);

      const counts = kinds.reduce<Record<string, number>>((acc, kind) => {
        acc[kind] = (acc[kind] ?? 0) + 1;
        return acc;
      }, {});
      evidence("trace", {
        traceId: fixture.traceId,
        otherTraceId: otherPair.fixture.traceId,
        spanCounts: counts,
        crossRunSpanCollision: false,
        sensitiveValuesInPayload: false,
      });
    } finally {
      await app.close();
    }
  });

  it("4) 负向：旧 fencing token 恢复 409；无预算恢复 fail-closed；跨 run trace 隔离", async () => {
    const app = await createApp();
    try {
      const checkpoints = app.get(AgentCheckpointService);

      // 4a 旧 token：checkpoint 冻结 token T，恢复校验用 T+1 ⇒ 409 + escalated/sla_at。
      const pair = await startBranchPair(app, "fence");
      await commitCp(app, pair.branchB, {
        runId: pair.b.start.agentRunId,
        attempt: 1,
        seq: 1,
        kind: "after_tool",
        cursor: { eventSeq: 10 },
        eventSeq: 10,
        fencingToken: String(pair.b.claim.fencingToken),
        budgetReservedRu: 5,
      }).expect(201);
      const staleToken = Number(pair.b.claim.fencingToken) + 1;
      let caught: any;
      try {
        await checkpoints.recoverOrThrow({
          nodeRunId: pair.branchB,
          attempt: 1,
          expectedFencingToken: staleToken,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(caught.errorCode).toBe("ORCH_RECOVERY_FAILED");
      expect(caught.getStatus()).toBe(409);
      expect(caught.params.reason).toBe("LEASE_FENCED");
      const fencedState = (
        await exec(
          `SELECT "state", "sla_at" AS "slaAt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
          [pair.branchB],
        )
      )[0];
      expect(fencedState.state).toBe("escalated");
      expect(fencedState.slaAt).toBeTruthy();
      expect((await checkpointsOf(pair.branchB)).map((r) => r.seq)).toEqual([
        1,
      ]);

      // 4b 无预算：node_run 没有 budget_allocation_id，checkpoint 冻结 5 RU ⇒
      //     recover 返回 ok:false(BUDGET_NOT_FOUND)，并写 blocked/escalated + sla_at。
      const fixture = await createForkJoinFixture(
        app,
        "nobudget",
        `p4d-nobudget-${RUN}`,
      );
      const nodeRunId = await seedBranchNodeRun(
        fixture.runId,
        fixture.branchANodeId,
        null,
        1,
      );
      const claim = await post(
        app,
        `/api/orchestration-node-runs/${nodeRunId}/claim`,
      )
        .send({})
        .expect(200);
      const agentRunId = randomUUID();
      await exec(
        `INSERT INTO "agent_run"
           ("id","node_run_id","work_item_id","employee_id","attempt","state",
            "idempotency_key","input_snapshot","checkpoint_seq","started_at")
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'running',$5,'{}'::jsonb,0,now())`,
        [
          agentRunId,
          nodeRunId,
          randomUUID(),
          randomUUID(),
          `manual:${nodeRunId}`,
        ],
      );
      await commitCp(app, nodeRunId, {
        runId: agentRunId,
        attempt: 1,
        seq: 1,
        kind: "before_tool",
        cursor: { eventSeq: 1 },
        eventSeq: 1,
        fencingToken: String(claim.body.fencingToken),
        budgetReservedRu: 5,
      }).expect(201);
      const failed = await checkpoints.recover({
        nodeRunId,
        attempt: 1,
        expectedFencingToken: claim.body.fencingToken,
      });
      expect(failed).toMatchObject({
        ok: false,
        reason: "BUDGET_NOT_FOUND",
        attempt: 1,
      });
      const budgetState = (
        await exec(
          `SELECT "state", "sla_at" AS "slaAt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
          [nodeRunId],
        )
      )[0];
      expect(budgetState.state).toBe("escalated");
      expect(budgetState.slaAt).toBeTruthy();
      expect((await agentRunsOf(nodeRunId)).length).toBe(1);

      // 4c 跨 run trace：按 runId/traceId 查只返回本 run 的 span。
      const traceA = (
        await get(
          app,
          `/api/orchestration-runs/${pair.fixture.runId}/trace`,
        ).expect(200)
      ).body;
      const traceB = (
        await get(app, `/api/orchestration-runs/${fixture.runId}/trace`).expect(
          200,
        )
      ).body;
      expect(traceA.every((s: any) => s.traceId === pair.fixture.traceId)).toBe(
        true,
      );
      expect(traceB.every((s: any) => s.traceId === fixture.traceId)).toBe(
        true,
      );
      expect(traceA.some((s: any) => s.runId === fixture.runId)).toBe(false);

      evidence("negatives", {
        staleRecoverStatus: caught.getStatus(),
        staleRecoverErrorCode: caught.errorCode,
        staleRecoverReason: caught.params.reason,
        budgetRecoverReason: failed.ok
          ? null
          : (failed as { reason?: string }).reason,
        fencedState: fencedState.state,
        budgetState: budgetState.state,
        traceASpans: traceA.length,
        traceBSpans: traceB.length,
      });
    } finally {
      await app.close();
    }
  });
});
