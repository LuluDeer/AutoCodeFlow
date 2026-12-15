/**
 * P4 · 编排预算/租约回收的**多进程并发压测**
 * —— 第 2 部分：cancelRun 与 sweep 并发、部分孤儿节点切片的幂等/并发回收。
 *
 * 与 `orchestration-sweep-concurrency.e2e-spec.ts` 共用同目录 helper / 造数 /
 * 真 OS 子进程池 / 屏障；拆成两个 spec 只为满足 `check-size-caps`（场景与断言
 * 未缩水）。每个 spec 各自建一个独立 schema（`sweepconc_<8位随机>`）。
 *
 * 关键屏障：测试侧持 `SELECT ... FOR UPDATE` 行锁，把 cancel 的补偿释放（先删
 * 租约）与 sweep 的 `budget.release` 同时卡在同一临界区外，用 `pg_locks` 按
 * application_name 确认所有进程都在等待后再统一放开，制造真实的交错窗口。
 */
import {
  USER_ID,
  one,
  postToApp,
  query,
  scalarCount,
} from "./sweep-concurrency.helper";
import {
  HAS_DB,
  Harness,
  setupHarness,
  teardownHarness,
} from "./sweep-concurrency.harness";
import {
  assertDistinctProcesses,
  assertLeasesDeletedExactlyOnce,
  assertProcessEvidence,
  assertSingleRelease,
  collectReleases,
  extractCancelBody,
  extractSweepBody,
  reservedOf,
  ruUnits,
  sumReleasedUnits,
} from "./sweep-concurrency.assertions";
import { seedRun } from "./sweep-concurrency.seed";
import {
  evidence,
  lockRows,
  runAdvisoryBarrier,
  sleep,
  waitForWaitingWorkers,
  waitUntil,
  waitingCounts,
} from "./sweep-concurrency.barrier";
import { NEST_APP_NAME } from "./sweep-concurrency.helper";

jest.setTimeout(240_000);
const describeWithPg = HAS_DB ? describe : describe.skip;

let harness: Harness | null = null;

beforeAll(async () => {
  if (!HAS_DB) return;
  harness = await setupHarness(4);
});

afterAll(async () => {
  if (!HAS_DB) return;
  await teardownHarness(harness);
});

const SLICES = ["0.1100", "0.1300", "0.1700", "0.1900", "0.2300", "2.1700"];
const NODE_STATES = [
  "running",
  "running",
  "queued",
  "queued",
  "created",
  "created",
];

describeWithPg(
  "P4 编排回收多进程并发压测 · cancelRun 与 sweep（真 PG · 真 Nest HTTP · 真 OS 子进程）",
  () => {
    it("场景2：1 进程 cancelRun（含 1 轮真 HTTP）+ 3 进程 sweep 并发回收整 run（3 轮）", async () => {
      const { workers, testApp } = harness!;
      for (let round = 0; round < 3; round += 1) {
        const seeded = await seedRun({
          runState: "running",
          runFinishedAgoSec: null,
          reserved: "3.0000",
          nodes: SLICES.map((slice, index) => ({
            state: NODE_STATES[index],
            slice,
            leaseToken: 200 + round * 10 + index,
            agentRun: true,
          })),
        });
        const nodeRunIds = seeded.nodes.map((n) => n.nodeRunId);
        const agentRunIds = seeded.nodes.map((n) => n.agentRunId as string);
        const leaseIds = seeded.nodes.map((n) => n.leaseId as string);
        const cancelKey = `cancel-${round}-${seeded.runId}`;
        const mode = round === 0 ? "http" : "service";
        const cancelWorker = workers[0];
        const sweepWorkers = workers.slice(1, 4);
        const cancelAppName =
          mode === "http" ? NEST_APP_NAME : cancelWorker.appName;

        // 行锁屏障：把 cancel 的补偿释放（先删租约）与 sweep 的预算释放
        // （reclaimAllocations 的 budget.release）同时卡在同一个临界区外。
        const held = await lockRows([
          {
            sql: `SELECT "id" FROM "resource_lease"
                   WHERE "holder_run_id" = ANY($1::text[]) FOR UPDATE`,
            params: [nodeRunIds],
          },
          {
            sql: `SELECT "id" FROM "budget_allocation"
                   WHERE "id" = $1::uuid FOR UPDATE`,
            params: [seeded.allocationId],
          },
        ]);
        try {
          const cancelPromise =
            mode === "http"
              ? cancelWorker.send({
                  op: "http",
                  url: `${testApp.baseUrl}/api/orchestration/runs/${seeded.runId}/cancel`,
                  method: "POST",
                  headers: {
                    "x-test-user": String(USER_ID),
                    "x-test-role": "admin",
                  },
                  body: {
                    reason: `并发回收 round ${round}`,
                    idempotencyKey: cancelKey,
                  },
                })
              : cancelWorker.send({
                  op: "cancelRun",
                  runId: seeded.runId,
                  reason: `并发回收 round ${round}`,
                  idempotencyKey: cancelKey,
                  actor: {
                    userId: USER_ID,
                    role: "admin",
                    username: "sweepconc-cancel",
                  },
                });

          // 先等 cancel 主事务提交（run 已 cancelled），再确认它的补偿释放
          // 已经阻塞在测试侧的行锁上。
          await waitUntil(
            async () => {
              const row = await one<{ state: string }>(
                `SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid`,
                [seeded.runId],
              );
              return row?.state === "cancelled";
            },
            `cancel 主事务提交 round ${round}`,
            15_000,
          );
          await waitForWaitingWorkers({ [cancelAppName]: 1 }, 15_000);

          // 3 个 sweep 子进程过 advisory 屏障后并发进入 sweep，全部卡在预算行锁。
          const barrierPromise = runAdvisoryBarrier(sweepWorkers, () => ({
            op: "sweep",
            nowMs: Date.now() + 60_000,
            graceMs: 0,
            limit: 50,
          }));
          const sweepExpectations: Record<string, number> = {
            [cancelAppName]: 1,
          };
          for (const worker of sweepWorkers) {
            sweepExpectations[worker.appName] = 1;
          }
          const waitingBeforeRelease = await waitForWaitingWorkers(
            sweepExpectations,
            20_000,
          );

          await held.release();
          const [{ results: sweepResults }, cancelResult] = await Promise.all([
            barrierPromise,
            cancelPromise,
          ]);

          const pids = assertDistinctProcesses(
            [cancelResult, ...sweepResults],
            workers.length,
          );
          const sweepProcEvidence = assertProcessEvidence(
            sweepResults,
            sweepWorkers.length,
          );
          const procEvidence = { pids, spreadMs: sweepProcEvidence.spreadMs };
          const cancelBody = extractCancelBody(
            cancelResult,
            `scene2-cancel-r${round}`,
          );
          const sweepBodies = sweepResults.map((res, i) =>
            extractSweepBody(res, `scene2-sweep-r${round}-w${i}`),
          );

          expect(cancelBody).toMatchObject({
            action: "cancel",
            nodeRunId: null,
            beforeState: "running",
            afterState: "cancelled",
            idempotent: false,
          });
          expect(
            [...(cancelBody.cancelledNodeRunIds as string[])].sort(),
          ).toEqual([...nodeRunIds].sort());
          expect(
            [...(cancelBody.cancelledAgentRuns as string[])].sort(),
          ).toEqual([...agentRunIds].sort());

          // 实际副作用：run/节点/agent_run 全部 cancelled，租约全删且只删一次，
          // reserved 归零且不为负。
          const runRow = await one<{ state: string; finished_at: Date | null }>(
            `SELECT "state","finished_at" FROM "orchestration_run" WHERE "id" = $1::uuid`,
            [seeded.runId],
          );
          expect(runRow.state).toBe("cancelled");
          expect(runRow.finished_at).not.toBeNull();
          const nodeRows = await query<{ id: string; state: string }>(
            `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
            [nodeRunIds],
          );
          expect(nodeRows).toHaveLength(nodeRunIds.length);
          for (const row of nodeRows) expect(row.state).toBe("cancelled");
          const agentRows = await query<{ id: string; state: string }>(
            `SELECT "id","state" FROM "agent_run" WHERE "id" = ANY($1::uuid[])`,
            [agentRunIds],
          );
          expect(agentRows).toHaveLength(agentRunIds.length);
          for (const row of agentRows) expect(row.state).toBe("cancelled");
          await assertLeasesDeletedExactlyOnce(leaseIds);
          expect(await reservedOf(seeded.allocationId)).toBe("0.0000");

          // 所有进程成功释放的 RU 总和 == 原 reserved（条件更新保证不会超退/负值）。
          const allReleased = [
            ...((cancelBody.releasedRu as string[] | undefined) ?? []),
            ...sweepBodies.flatMap(
              (body) => (body.releasedRu as string[]) ?? [],
            ),
          ];
          expect(sumReleasedUnits([{ releasedRu: allReleased }])).toBe(
            ruUnits("3.0000"),
          );

          // 干预行 + span 一致：一条 cancel 审计（run 维度），节点列表完整。
          const interventionRows = await query<{
            action: string;
            node_run_id: string | null;
            idempotency_key: string;
            before_state: string;
            after_state: string;
            actor_user_id: number;
          }>(
            `SELECT "action","node_run_id","idempotency_key","before_state","after_state","actor_user_id"
               FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
            [seeded.runId],
          );
          expect(interventionRows).toEqual([
            {
              action: "cancel",
              node_run_id: null,
              idempotency_key: cancelKey,
              before_state: "running",
              after_state: "cancelled",
              actor_user_id: USER_ID,
            },
          ]);
          const spans = await query<{ payload: any }>(
            `SELECT "payload" FROM "orchestration_trace_span"
              WHERE "run_id" = $1::uuid AND "kind" = 'intervention'`,
            [seeded.runId],
          );
          expect(spans).toHaveLength(1);
          expect(spans[0].payload).toMatchObject({
            action: "cancel",
            scope: "run",
            beforeState: "running",
            afterState: "cancelled",
          });
          expect(
            [...(spans[0].payload.cancelledNodeRunIds as string[])].sort(),
          ).toEqual([...nodeRunIds].sort());

          // 重复 cancel（新幂等键）幂等：不二次释放、不改节点、仅补一条审计行。
          const repeat = await postToApp(
            testApp.app,
            `/api/orchestration/runs/${seeded.runId}/cancel`,
            { reason: "重复取消", idempotencyKey: `${cancelKey}-again` },
          ).expect(200);
          expect(repeat.body).toMatchObject({
            action: "cancel",
            beforeState: "cancelled",
            afterState: "cancelled",
            idempotent: true,
            idempotentRunCancel: true,
            cancelledNodeRunIds: [],
            cancelledAgentRuns: [],
            releasedRu: [],
            releasedLeaseIds: [],
          });
          expect(await reservedOf(seeded.allocationId)).toBe("0.0000");
          await assertLeasesDeletedExactlyOnce(leaseIds);
          expect(
            await scalarCount(
              `SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
              [seeded.runId],
            ),
          ).toBe(2);

          // 同幂等键重放：既有语义 409 原行，不新增行、不产生副作用。
          const sameKey = await postToApp(
            testApp.app,
            `/api/orchestration/runs/${seeded.runId}/cancel`,
            { reason: "同键重复", idempotencyKey: cancelKey },
          );
          expect(sameKey.status).toBe(409);
          expect(sameKey.body.errorCode).toBe(
            "ORCH_INTERVENTION_ALREADY_RESOLVED",
          );
          expect(
            await scalarCount(
              `SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid`,
              [seeded.runId],
            ),
          ).toBe(2);
          expect(await reservedOf(seeded.allocationId)).toBe("0.0000");

          evidence(`scene2-round${round}-${mode}`, {
            ...procEvidence,
            mode,
            waitingBeforeRelease,
            releasedAmounts: allReleased,
            totalReleasedUnits: sumReleasedUnits([{ releasedRu: allReleased }]),
            sweepFailedCounts: sweepBodies.map((b) => b.failed),
            cancelReleasedRu: cancelBody.releasedRu,
            cancelReleasedLeaseIds: cancelBody.releasedLeaseIds,
            sweepReclaimedLeases: sweepBodies.map((b) => b.reclaimedLeases),
          });
        } finally {
          await held.release();
        }
      }
    });

    it("场景4a：部分孤儿节点切片重复 sweep 必须幂等（不得二次吞掉在途兄弟节点预留）", async () => {
      const { workers } = harness!;
      const seeded = await seedRun({
        runState: "running",
        runFinishedAgoSec: null,
        reserved: "2.0000",
        nodes: [
          {
            state: "cancelled",
            slice: "1.0000",
            finishedAgoSec: 3600,
            leaseToken: 601,
          },
          { state: "running", slice: "1.0000" },
        ],
      });
      const first = await workers[0].send({
        op: "sweep",
        nowMs: Date.now(),
        graceMs: 60_000,
        limit: 50,
      });
      const firstBody = extractSweepBody(first, "scene4a-first");
      expect(firstBody.releasedRu).toEqual(["1.0000"]);
      expect(await reservedOf(seeded.allocationId)).toBe("1.0000");

      const second = await workers[0].send({
        op: "sweep",
        nowMs: Date.now(),
        graceMs: 60_000,
        limit: 50,
      });
      const secondBody = extractSweepBody(second, "scene4a-second");
      expect(secondBody.releasedRu).toEqual([]);
      expect(secondBody.reclaimedAllocations).toEqual([]);
      expect(await reservedOf(seeded.allocationId)).toBe("1.0000");
      evidence("scene4a-idempotent", {
        firstReleasedRu: firstBody.releasedRu,
        secondReleasedRu: secondBody.releasedRu,
        reservedAfter: await reservedOf(seeded.allocationId),
      });
    });

    it("场景4b：2 个真 OS 子进程并发回收同一 cancelled 节点切片，只释放一次且保留在途兄弟预留", async () => {
      const { workers } = harness!;
      const seeded = await seedRun({
        runState: "running",
        runFinishedAgoSec: null,
        reserved: "2.0000",
        nodes: [
          {
            state: "cancelled",
            slice: "1.0000",
            finishedAgoSec: 3600,
            leaseToken: 611,
          },
          { state: "running", slice: "1.0000" },
        ],
      });
      const sweepWorkers = workers.slice(0, 2);
      const appNames = sweepWorkers.map((w) => w.appName);
      const held = await lockRows([
        {
          sql: `SELECT "id" FROM "budget_allocation" WHERE "id" = $1::uuid FOR UPDATE`,
          params: [seeded.allocationId],
        },
      ]);
      try {
        const barrierPromise = runAdvisoryBarrier(sweepWorkers, () => ({
          op: "sweep",
          nowMs: Date.now(),
          graceMs: 60_000,
          limit: 50,
        }));
        await waitUntil(
          async () => {
            const counts = await waitingCounts(appNames);
            return Object.values(counts).some((n) => n >= 1) ? counts : false;
          },
          "至少一个 sweep 子进程抵达预算行锁",
          15_000,
        );
        // 修复前两路都会阻塞在 budget.release 的行锁上；修复后只有抢到切片的
        // 赢家会阻塞，另一路已直接结束 —— 这里给足 300ms 观察两种形态。
        await sleep(300);
        const waitersBeforeRelease = await waitingCounts(appNames);
        await held.release();
        const { results } = await barrierPromise;
        assertProcessEvidence(results, 2);
        const bodies = results.map((res, i) =>
          extractSweepBody(res, `scene4b-w${i}`),
        );
        const claims = bodies
          .flatMap((body) => body.reclaimedAllocations as string[])
          .filter((id) => id === seeded.allocationId);
        const totalReleasedUnits = sumReleasedUnits(bodies);
        evidence("scene4b-concurrent-slice", {
          waitersBeforeRelease,
          claims,
          totalReleasedUnits,
          reservedAfter: await reservedOf(seeded.allocationId),
          results: bodies.map((b) => ({
            reclaimedAllocations: b.reclaimedAllocations,
            releasedRu: b.releasedRu,
            failed: b.failed,
          })),
        });
        expect(claims).toHaveLength(1);
        expect(totalReleasedUnits).toBe(ruUnits("1.0000"));
        expect(await reservedOf(seeded.allocationId)).toBe("1.0000");
        assertSingleRelease(
          collectReleases(bodies),
          seeded.allocationId,
          "1.0000",
        );
      } finally {
        await held.release();
      }
    });
  },
);
