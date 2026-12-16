/**
 * 编排并发硬化（真 PG · 多 OS 子进程交错）· 两条判据。
 *
 * ## A · intervention 锁序（resume vs pause）
 *
 * 既有 pause / cancel / 节点级 resume 都是 **先节点后 run** 的加锁顺序
 * （`UPDATE_PAUSE_SQL` → `UPDATE_RUN_PAUSE_SQL`；`CANCEL_NODE_SQL` →
 * `CANCEL_RUN_SQL`），而 run 级批量 resume 曾把 `RESUME_RUN_SQL` 放在事务最前面
 * 变成 **先 run 后节点** —— 这是 AB/BA 锁序反转，理论死锁面。
 *
 * 判据不是"读代码看起来会死锁"，而是：多进程在同一 run 上让 resumeRun 与 pause
 * 反复交错，**真的**去抓 PG 的 `40P01 deadlock detected`。每轮一条新 run，
 * 子进程经 advisory 屏障同一时刻起跑。
 *
 * ## B · employee_node 绑定 upsert
 *
 * `start` 曾用 SELECT→UPDATE/INSERT 维护 `(node_id, employee_id, coalesce(clone_id,''))`
 * 唯一绑定，跨 run 并发 start 同一绑定时存在 23505 窗口。判据：多进程同时 start
 * 不同 node_run（同一 node + 同一 employee + clone_id=NULL），要求全部成功、
 * 恰好 1 行 `employee_node`、零 23505 逃逸。
 *
 * 隔离：独立 schema（见 `lock-order.helper.ts`），afterAll DROP SCHEMA CASCADE；
 * 无 `DB_HOST` 时整组 skip。
 */
import {
  HAS_DB,
  SCHEMA,
  getDataSource,
  lockWaitersOf,
  query,
  scalarCount,
  setupSchema,
  teardownSchema,
  waitUntil,
} from "./lock-order.helper";
import { runAdvisoryBarrier, startSkewMs, tally } from "./lock-order.barrier";
import { seedResumedRun, seedSharedBindingStarts } from "./lock-order.seed";
import {
  closeWorkerPool,
  spawnWorkerPool,
  type LockOrderWorker,
} from "./lock-order.worker-pool";

jest.setTimeout(600_000);

const describeWithPg = HAS_DB ? describe : describe.skip;

/** A 组：交错轮数（每轮一条新 run）。 */
const LOCK_ORDER_ROUNDS = 24;
/** A 组：每轮被 resume 的 blocked 节点数（节点越多，"已持 run、未拿到节点"的窗口越宽）。 */
const LOCK_ORDER_BLOCKED_NODES = 8;
/** A 组：每轮并发进程数（2 个 resumeRun + 2 个 pause）。 */
const LOCK_ORDER_WORKERS = 4;
/** B 组：并发 start 的 node_run 数（全部指向同一绑定键）。 */
const START_CONCURRENCY = 6;
const POOL_SIZE = Math.max(LOCK_ORDER_WORKERS, START_CONCURRENCY);

const OBSERVED: string[] = [];

function record(label: string, line: string): void {
  const entry = `${SCHEMA} ${label}: ${line}`;
  OBSERVED.push(entry);
  console.log(`[lock-order ${label}] ${line}`);
}

describeWithPg(`编排并发基线（schema=${SCHEMA}）`, () => {
  let workers: LockOrderWorker[] = [];

  beforeAll(async () => {
    await setupSchema();
    workers = await spawnWorkerPool(POOL_SIZE);
  });

  afterAll(async () => {
    if (OBSERVED.length > 0) console.log(OBSERVED.join("\n"));
    try {
      await closeWorkerPool(workers);
    } finally {
      await teardownSchema();
    }
  });

  it("A · resumeRun 与 pause 在同一 run 上交错 24 轮 × 4 进程：不出现 40P01 死锁", async () => {
    let okCount = 0;
    let appErrorCount = 0;
    const deadlocks: string[] = [];
    const uniqueViolations: string[] = [];
    const unexpected: string[] = [];
    let maxSkew = 0;

    for (let round = 0; round < LOCK_ORDER_ROUNDS; round += 1) {
      const seeded = await seedResumedRun(LOCK_ORDER_BLOCKED_NODES);
      const subset = workers.slice(0, LOCK_ORDER_WORKERS);
      const { results } = await runAdvisoryBarrier(subset, (_worker, index) => {
        if (index < 2) {
          // 先 run 后节点：run 级批量 resume 的锁序。
          return {
            op: "resumeRun",
            runId: seeded.runId,
            reason: `lock-order round ${round} resume`,
            idempotencyKey: `lo-rsm-${round}-${index}-${SCHEMA}`,
          };
        }
        // 先节点后 run：pause 的既有锁序。
        return {
          op: "pause",
          runId: seeded.runId,
          nodeRunId: seeded.nodeRunIds[index - 2],
          reason: `lock-order round ${round} pause`,
          idempotencyKey: `lo-ps-${round}-${index}-${SCHEMA}`,
        };
      });

      const observed = tally(results);
      okCount += observed.ok;
      appErrorCount += observed.appErrors.length;
      for (const item of observed.deadlocks) {
        deadlocks.push(`round=${round} ${item}`);
      }
      for (const item of observed.uniqueViolations) {
        uniqueViolations.push(`round=${round} ${item}`);
      }
      for (const item of observed.unexpected) {
        unexpected.push(`round=${round} ${item}`);
      }
      maxSkew = Math.max(maxSkew, startSkewMs(results));

      // 每轮就判：一旦抓到 40P01 立刻报出轮次与原始 driver 文案。
      expect({
        round,
        deadlocks: observed.deadlocks,
        uniqueViolations: observed.uniqueViolations,
        unexpected: observed.unexpected,
      }).toEqual({
        round,
        deadlocks: [],
        uniqueViolations: [],
        unexpected: [],
      });
    }

    record(
      "A",
      [
        `rounds=${LOCK_ORDER_ROUNDS}`,
        `osProcesses=${LOCK_ORDER_WORKERS}`,
        `blockedNodesPerRun=${LOCK_ORDER_BLOCKED_NODES}`,
        `ok=${okCount}`,
        `appErrors(ORCH_*)=${appErrorCount}`,
        `deadlocks40P01=${deadlocks.length}`,
        `unique23505=${uniqueViolations.length}`,
        `unexpected=${unexpected.length}`,
        `maxStartSkewMs=${maxSkew}`,
      ].join(" "),
    );

    expect(deadlocks).toEqual([]);
    expect(uniqueViolations).toEqual([]);
    expect(unexpected).toEqual([]);
    // 起跑必须真的并发（屏障生效）：允许 50ms 抖动，但绝不是顺序执行。
    expect(maxSkew).toBeLessThan(50);
    // 交错没有退化成"全部 409"：至少有一个进程真的赢了。
    expect(okCount).toBeGreaterThan(0);
  });

  it("A2 · 行锁门控强制 AB/BA 交错：resumeRun 与 pause 必须收敛为同一锁序", async () => {
    // 交错构造（全部用真实服务 + 真实行锁，不 sleep 猜时间）：
    //   ① 测试侧持最后一个节点行的 FOR UPDATE 当门控；
    //   ② pause 先到，卡在门控行 ⇒ 它将是"持节点行、要 run 行"的一侧；
    //   ③ resume 后到，先拿 run 行、再逐个拿节点行，最终也卡在同一条门控行；
    //   ④ 放门控：先入队的 pause 拿到节点行后去要 run 行 —— 若 resume 已持
    //      run 行且尚未拿到该节点行，PG 必须报 40P01。
    // 锁序统一（先节点后 run）之后，这条构造里 resume 不再"持 run 等节点"，
    // 同一段交错必然收敛，不产生 40P01 —— 这就是回归判据。
    const GATE_ROUNDS = 6;
    const GATE_NODES = 8;
    const gateDeadlocks: string[] = [];
    const gateUnexpected: string[] = [];
    let gateOk = 0;
    let gateReleased = 0;

    for (let round = 0; round < GATE_ROUNDS; round += 1) {
      const seeded = await seedResumedRun(GATE_NODES);
      const gateNodeRunId = seeded.nodeRunIds[seeded.nodeRunIds.length - 1];
      const pauseWorker = workers[0];
      const resumeWorker = workers[1];

      const gate = getDataSource().createQueryRunner();
      await gate.connect();
      await gate.query("BEGIN");
      try {
        await gate.query(
          `SELECT 1 FROM "orchestration_node_run" WHERE "id" = $1::uuid FOR UPDATE`,
          [gateNodeRunId],
        );

        const pausePromise = pauseWorker.send(
          {
            op: "pause",
            runId: seeded.runId,
            nodeRunId: gateNodeRunId,
            reason: `lock-order gate round ${round} pause`,
            idempotencyKey: `lo-gps-${round}-${SCHEMA}`,
          },
          120_000,
        );
        await waitUntil(
          async () => (await lockWaitersOf(pauseWorker.appName)) >= 1,
          `round=${round} pause 未卡在门控行`,
          20_000,
        );

        const resumePromise = resumeWorker.send(
          {
            op: "resumeRun",
            runId: seeded.runId,
            reason: `lock-order gate round ${round} resume`,
            idempotencyKey: `lo-grs-${round}-${SCHEMA}`,
          },
          120_000,
        );
        await waitUntil(
          async () => (await lockWaitersOf(resumeWorker.appName)) >= 1,
          `round=${round} resume 未卡在门控行`,
          20_000,
        );

        await gate.query("COMMIT");
        gateReleased += 1;
        const [pauseResult, resumeResult] = await Promise.all([
          pausePromise,
          resumePromise,
        ]);
        const observed = tally([pauseResult, resumeResult]);
        gateOk += observed.ok;
        for (const item of observed.deadlocks) {
          gateDeadlocks.push(`round=${round} ${item}`);
        }
        for (const item of observed.unexpected) {
          gateUnexpected.push(`round=${round} ${item}`);
        }
        expect({
          round,
          deadlocks: observed.deadlocks,
          uniqueViolations: observed.uniqueViolations,
          unexpected: observed.unexpected,
        }).toEqual({
          round,
          deadlocks: [],
          uniqueViolations: [],
          unexpected: [],
        });
      } finally {
        await gate.query("ROLLBACK").catch(() => undefined);
        await gate.release();
      }
    }

    record(
      "A2",
      [
        `gatedRounds=${GATE_ROUNDS}`,
        `osProcesses=2`,
        `nodesPerRun=${GATE_NODES}`,
        `released=${gateReleased}`,
        `ok=${gateOk}`,
        `deadlocks40P01=${gateDeadlocks.length}`,
        `unexpected=${gateUnexpected.length}`,
      ].join(" "),
    );

    expect(gateReleased).toBe(GATE_ROUNDS);
    expect(gateDeadlocks).toEqual([]);
    expect(gateUnexpected).toEqual([]);
    expect(gateOk).toBeGreaterThan(0);
  });

  it("B · 并发 start 同一 (node, employee, clone=NULL) 绑定：全部成功且仅 1 行 employee_node", async () => {
    const seeded = await seedSharedBindingStarts(START_CONCURRENCY);
    const subset = workers.slice(0, START_CONCURRENCY);

    const { results } = await runAdvisoryBarrier(subset, (_worker, index) => ({
      op: "start",
      nodeRunId: seeded.nodeRunIds[index],
      workItemId: seeded.workItemId,
      employeeId: seeded.employeeId,
      policyVersion: "lo-upsert",
    }));

    const observed = tally(results);
    const skew = startSkewMs(results);
    const bindingRows = await scalarCount(
      `SELECT count(*)::int AS "n" FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [seeded.nodeId],
    );
    const agentRunRows = await scalarCount(
      `SELECT count(*)::int AS "n" FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[])`,
      [seeded.nodeRunIds],
    );
    const states = await query<{ id: string; state: string }>(
      `SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
      [seeded.nodeRunIds],
    );

    record(
      "B",
      [
        `concurrentStarts=${START_CONCURRENCY}`,
        `ok=${observed.ok}`,
        `appErrors=${observed.appErrors.length}`,
        `unique23505=${observed.uniqueViolations.length}`,
        `deadlocks40P01=${observed.deadlocks.length}`,
        `employeeNodeRows=${bindingRows}`,
        `agentRunRows=${agentRunRows}`,
        `startSkewMs=${skew}`,
      ].join(" "),
    );

    // 全部 start 成功：没有任何一个因为唯一冲突/死锁退出。
    expect(observed.uniqueViolations).toEqual([]);
    expect(observed.deadlocks).toEqual([]);
    expect(observed.unexpected).toEqual([]);
    expect(observed.ok).toBe(START_CONCURRENCY);
    // 绑定行只有 1 条，agent_run 每个 node_run 各 1 条。
    expect(bindingRows).toBe(1);
    expect(agentRunRows).toBe(START_CONCURRENCY);
    // 每个 node_run 都真实 queued→running。
    expect(states.map((row) => row.state)).toEqual(
      Array.from({ length: START_CONCURRENCY }, () => "running"),
    );
    // upsert 不换 id，快照被最近一次写覆盖。
    const binding = await query<{ id: string; policy_version: string }>(
      `SELECT "id","policy_version" FROM "employee_node" WHERE "node_id" = $1::uuid`,
      [seeded.nodeId],
    );
    expect(binding).toHaveLength(1);
    expect(binding[0].policy_version).toBe("lo-upsert");
  });
});
