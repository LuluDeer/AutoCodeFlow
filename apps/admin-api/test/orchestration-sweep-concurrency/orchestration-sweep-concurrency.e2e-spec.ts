/**
 * P4 · 编排预算/租约回收的**多进程并发压测**（真 PG · 真 Nest HTTP · 真 OS 子进程）
 * —— 第 1 部分：并发 sweep 的原子性 / 幂等性，以及 grace 与 limit 的并发边界。
 *
 * 跑法：
 *   cd apps/admin-api && set -a; . ../../.env; set +a; \
 *   DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
 *   npx --node-options="--experimental-vm-modules" jest --config ./test/jest-e2e.json \
 *   --runInBand orchestration-sweep-concurrency
 *
 * 结构（同目录）：4 个常驻真实 node 子进程（`worker.cjs`，各自 TypeORM 连接池 +
 * ts-node 加载真实 TS 服务）；advisory 屏障保证同一时刻进入临界区；每个场景重复
 * 3 轮。cancelRun 并发见 `orchestration-sweep-cancel-concurrency.e2e-spec.ts`，
 * 第 2 处文件拆分只为满足 check-size-caps（场景与断言未缩水）。
 *
 * 独立 schema `sweepconc_<8位随机>`，beforeAll 建、afterAll DROP CASCADE；
 * 无 DB_HOST 时整组 skip，绝不碰 public/生产库。
 */
import { USER_ID, one } from "./sweep-concurrency.helper";
import {
  Harness,
  setupHarness,
  teardownHarness,
} from "./sweep-concurrency.harness";
import {
  assertLeasesDeletedExactlyOnce,
  assertProcessEvidence,
  assertSingleRelease,
  assertSweepNoop,
  collectReleases,
  extractSweepBody,
  leaseDeleteCounts,
  reservedOf,
  sumReleasedUnits,
  sumRu,
} from "./sweep-concurrency.assertions";
import { seedTerminalOrphans } from "./sweep-concurrency.seed";
import { evidence, runAdvisoryBarrier } from "./sweep-concurrency.barrier";
import { HAS_DB } from "./sweep-concurrency.harness";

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

describeWithPg(
  "P4 编排回收多进程并发压测 · 并发 sweep（真 PG · 真 Nest HTTP · 真 OS 子进程）",
  () => {
    it("场景1：4 个真 OS 子进程并发 sweep 孤儿终态预留/租约（3 轮，含 1 轮真 HTTP 端点）", async () => {
      const { workers, testApp } = harness!;
      for (let round = 0; round < 3; round += 1) {
        const originals = ["1.2500", "2.5000", "0.7500", "3.0000"];
        // 偶数位 failed、奇数位 cancelled：两种终态 run 都要被同一轮 sweep 命中。
        const seeded = await seedTerminalOrphans(originals, {
          stateFor: (index) => (index % 2 === 0 ? "failed" : "cancelled"),
          tokenBase: 100 + round * 10,
        });
        const leaseIds = seeded.map((s) => s.seed.nodes[0].leaseId as string);
        const mode = round === 0 ? "http" : "service";
        const { results } = await runAdvisoryBarrier(workers, () =>
          mode === "http"
            ? {
                op: "http",
                url: `${testApp.baseUrl}/api/orchestration-sweeps/budget-reclaim`,
                method: "POST",
                headers: {
                  "x-test-user": String(USER_ID),
                  "x-test-role": "admin",
                },
                body: {},
              }
            : {
                op: "sweep",
                nowMs: Date.now(),
                graceMs: 60_000,
                limit: 50,
              },
        );
        const procEvidence = assertProcessEvidence(results, workers.length);
        const bodies = results.map((res, i) =>
          extractSweepBody(res, `scene1-${mode}-r${round}-w${i}`),
        );

        // 每个 allocation 只被一个进程成功释放一次，金额精确等于原 reserved；
        // 总和 == 原 reserved 总和；reserved 归零且 DB CHECK 兜底不为负。
        const releasedById = collectReleases(bodies);
        for (const item of seeded) {
          assertSingleRelease(
            releasedById,
            item.seed.allocationId,
            item.reserved,
          );
          expect(await reservedOf(item.seed.allocationId)).toBe("0.0000");
        }
        expect(sumReleasedUnits(bodies)).toBe(sumRu(originals));

        // 租约：DB 行全部删除，且 DELETE 审计证明每行只被真正删除一次；
        // 并发进程的结果里可能因 release 幂等返回而重复列出同一 lease id。
        await assertLeasesDeletedExactlyOnce(leaseIds);
        const reportedLeases = new Set(
          bodies.flatMap((body) => body.reclaimedLeases as string[]),
        );
        for (const leaseId of leaseIds) {
          expect(reportedLeases.has(leaseId)).toBe(true);
        }

        // 再扫一轮零释放（幂等）。
        const again = await workers[0].send({
          op: "sweep",
          nowMs: Date.now(),
          graceMs: 60_000,
          limit: 50,
        });
        assertSweepNoop(extractSweepBody(again, `scene1-idem-r${round}`));
        for (const item of seeded) {
          expect(await reservedOf(item.seed.allocationId)).toBe("0.0000");
        }

        evidence(`scene1-round${round}-${mode}`, {
          ...procEvidence,
          mode,
          workers: results.length,
          totalReleasedUnits: sumReleasedUnits(bodies),
          originalUnits: sumRu(originals),
          workerFailedCounts: bodies.map((b) => b.failed),
          leaseReportCounts: Object.fromEntries(
            leaseIds.map((id) => [
              id,
              bodies
                .flatMap((b) => b.reclaimedLeases as string[])
                .filter((x) => x === id).length,
            ]),
          ),
        });
      }
    });

    it("场景3a：grace 宽限内的孤儿并发 sweep 不得回收（3 轮 · 3 进程）", async () => {
      const { workers } = harness!;
      for (let round = 0; round < 3; round += 1) {
        const expired = await seedTerminalOrphans(["1.1000", "2.2000"], {
          stateFor: (index) => (index === 0 ? "failed" : "cancelled"),
          tokenBase: 400 + round * 10,
        });
        const withinGrace = await seedTerminalOrphans(["4.4000", "5.5000"], {
          stateFor: (index) => (index === 0 ? "failed" : "cancelled"),
          tokenBase: 402 + round * 10,
          finishedAgoSec: 30,
        });
        const sweepWorkers = workers.slice(0, 3);
        const { results } = await runAdvisoryBarrier(sweepWorkers, () => ({
          op: "sweep",
          nowMs: Date.now(),
          graceMs: 120_000,
          limit: 50,
        }));
        const procEvidence = assertProcessEvidence(results, 3);
        const bodies = results.map((res, i) =>
          extractSweepBody(res, `scene3a-r${round}-w${i}`),
        );
        const reclaimedIds = new Set(
          bodies.flatMap((b) => b.reclaimedAllocations as string[]),
        );

        // 到期：reserved 归零、租约真正删除一次、只被一个进程认领。
        for (const seeded of expired) {
          expect(reclaimedIds.has(seeded.seed.allocationId)).toBe(true);
          expect(await reservedOf(seeded.seed.allocationId)).toBe("0.0000");
          await assertLeasesDeletedExactlyOnce([
            seeded.seed.nodes[0].leaseId as string,
          ]);
          expect(
            bodies
              .flatMap((b) => b.reclaimedAllocations as string[])
              .filter((id) => id === seeded.seed.allocationId),
          ).toHaveLength(1);
        }
        // 宽限内：reserved 与租约原样保留（grace 是 SQL 硬条件）。
        for (const item of withinGrace) {
          expect(reclaimedIds.has(item.seed.allocationId)).toBe(false);
          expect(await reservedOf(item.seed.allocationId)).toBe(item.reserved);
          const leaseId = item.seed.nodes[0].leaseId as string;
          const counts = await leaseDeleteCounts([leaseId]);
          expect(counts[leaseId]).toBe(0);
          expect(
            await one<{ n: number }>(
              `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = $1::uuid`,
              [leaseId],
            ).then((row) => Number(row.n)),
          ).toBe(1);
        }
        expect(sumReleasedUnits(bodies)).toBe(sumRu(["1.1000", "2.2000"]));
        evidence(`scene3a-round${round}`, {
          ...procEvidence,
          totalReleasedUnits: sumReleasedUnits(bodies),
          withinGraceReserved: await Promise.all(
            withinGrace.map((item) => reservedOf(item.seed.allocationId)),
          ),
        });
      }
    });

    it("场景3b：limit=2 并发 2 进程回收 4 候选，单次不超 limit、每行只释放一次（3 轮）", async () => {
      const { workers } = harness!;
      for (let round = 0; round < 3; round += 1) {
        const originals = ["1.0000", "1.5000", "2.0000", "2.5000"];
        const seeded = await seedTerminalOrphans(originals, {
          tokenBase: 500 + round * 10,
        });
        const leaseIds = seeded.map(
          (item) => item.seed.nodes[0].leaseId as string,
        );
        const sweepWorkers = workers.slice(0, 2);
        const releasedById = new Map<string, number[]>();
        const allBodies: any[] = [];
        let waves = 0;
        for (let wave = 0; wave < 3; wave += 1) {
          const remainingBefore: string[] = [];
          for (const item of seeded) {
            if ((await reservedOf(item.seed.allocationId)) !== "0.0000") {
              remainingBefore.push(item.seed.allocationId);
            }
          }
          if (remainingBefore.length === 0) break;
          waves += 1;
          const { results } = await runAdvisoryBarrier(sweepWorkers, () => ({
            op: "sweep",
            nowMs: Date.now(),
            graceMs: 60_000,
            limit: 2,
          }));
          assertProcessEvidence(results, 2);
          const bodies = results.map((res, i) =>
            extractSweepBody(res, `scene3b-r${round}-wave${wave}-w${i}`),
          );
          for (const body of bodies) {
            expect(body.reclaimedAllocations.length).toBeLessThanOrEqual(2);
            expect(body.reclaimedLeases.length).toBeLessThanOrEqual(2);
            expect(body.reclaimedAllocations.length).toBe(
              body.releasedRu.length,
            );
            for (const [id, list] of collectReleases([body])) {
              releasedById.set(id, [...(releasedById.get(id) ?? []), ...list]);
            }
            allBodies.push(body);
          }
        }
        // 逐轮收敛：最终 4 条全部回收，且每行只有一次成功释放、金额精确。
        for (const item of seeded) {
          expect(await reservedOf(item.seed.allocationId)).toBe("0.0000");
          assertSingleRelease(
            releasedById,
            item.seed.allocationId,
            item.reserved,
          );
        }
        expect(sumReleasedUnits(allBodies)).toBe(sumRu(originals));
        await assertLeasesDeletedExactlyOnce(leaseIds);

        // 全部回收后再扫一轮：零释放（幂等）。
        const again = await workers[0].send({
          op: "sweep",
          nowMs: Date.now(),
          graceMs: 60_000,
          limit: 2,
        });
        assertSweepNoop(
          extractSweepBody(again, `scene3b-idem-r${round}`),
          false,
        );
        evidence(`scene3b-round${round}`, {
          waves,
          totalReleasedUnits: sumReleasedUnits(allBodies),
          originalUnits: sumRu(originals),
          perCallReclaimed: allBodies.map((b) => b.reclaimedAllocations.length),
        });
      }
    });

    it("场景3c：limit 是单次 sweep 的总回收上限（run/node 两段分配查询共享额度）", async () => {
      const { workers } = harness!;
      const originals = ["1.0000", "1.2000", "1.4000", "1.6000"];
      const seeded = await seedTerminalOrphans(originals, { tokenBase: 550 });
      const first = await workers[0].send({
        op: "sweep",
        nowMs: Date.now(),
        graceMs: 60_000,
        limit: 2,
      });
      const firstBody = extractSweepBody(first, "scene3c-first");
      expect(firstBody.reclaimedAllocations).toHaveLength(2);
      expect(firstBody.releasedRu).toHaveLength(2);
      const afterFirst = await Promise.all(
        seeded.map((item) => reservedOf(item.seed.allocationId)),
      );
      expect(afterFirst.filter((value) => value === "0.0000")).toHaveLength(2);
      expect(afterFirst.filter((value) => value !== "0.0000")).toHaveLength(2);

      const second = await workers[0].send({
        op: "sweep",
        nowMs: Date.now(),
        graceMs: 60_000,
        limit: 2,
      });
      const secondBody = extractSweepBody(second, "scene3c-second");
      expect(secondBody.reclaimedAllocations).toHaveLength(2);
      expect(secondBody.releasedRu).toHaveLength(2);

      const releasedById = collectReleases([firstBody, secondBody]);
      for (const item of seeded) {
        expect(await reservedOf(item.seed.allocationId)).toBe("0.0000");
        assertSingleRelease(
          releasedById,
          item.seed.allocationId,
          item.reserved,
        );
      }
      expect(sumReleasedUnits([firstBody, secondBody])).toBe(sumRu(originals));
      await assertLeasesDeletedExactlyOnce(
        seeded.map((item) => item.seed.nodes[0].leaseId as string),
      );
      const third = await workers[0].send({
        op: "sweep",
        nowMs: Date.now(),
        graceMs: 60_000,
        limit: 2,
      });
      assertSweepNoop(extractSweepBody(third, "scene3c-third"), false);
      evidence("scene3c-limit-total-cap", {
        firstReclaimed: firstBody.reclaimedAllocations.length,
        secondReclaimed: secondBody.reclaimedAllocations.length,
        totalReleasedUnits: sumReleasedUnits([firstBody, secondBody]),
        originalUnits: sumRu(originals),
      });
    });
  },
);
