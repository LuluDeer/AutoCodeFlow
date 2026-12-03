/**
 * Round 9 · task-36 —— 依赖扇出的**整函数**真 PG 验证 + `allDepIds` 规模实测。
 *
 * ## 为什么这条 spec 存在（它补 Round 8 报告 §6 的三个未覆盖项）
 *
 * Round 8 的 `batch-write-real-pg.e2e-spec.ts` 只覆盖了 `triggerDependentTasks`
 * **调用的两个 util**（闸 + claim）与整体语句数；报告 §6 明确登记：
 *   ③ 「`triggerDependentTasks` 整函数未进程内跑通……`trigger` 本身的失败回滚 CAS
 *      未在真库验证」；
 *   ④ 「批内兄弟依赖（菱形）路径未单独覆盖」；
 *   ⑤ 「`dagRunId` 分支未覆盖」。
 * 本文件逐条补齐，并把「`allDepIds` 无上限」从风险条目变成**实测数据 + 分批 + 可见日志**。
 *
 * ## 覆盖（每条都配反证，见各 describe 内的「反证」用例）
 *
 * ① `triggerDependentTasks` 整函数：真 TaskService + 真 `trigger`（真事务、真
 *    INSERT、真入队）+ 真 `rollbackDependencyClaim` 的 CAS。
 * ② 菱形 A → (B, C) → D：D 必须等 B、C **都**完成；并实测「批读闸看不到同批兄弟
 *    刚落的 PENDING 行」这一 Round 7 已知限制的**实际行为**（不是假装不存在）。
 * ③ `dagRunId` 同批次优先：跨批次更新的失败执行不得掩盖同批次成功。
 * ④ `allDepIds` 规模：1 万 / 5 万 / 9 万的真实耗时与内存，以及分批（2 万/条）的
 *    语句数、warn 可见性、与单条语句的结论对拍。
 *
 * ## 独立 schema
 *
 * `CREATE SCHEMA r9dep_<run>` + `CREATE TABLE (LIKE public.x …)` + 索引逐字回放；
 * `search_path=r9dep_<run>,public`；结束 `DROP SCHEMA … CASCADE`。
 * `autoflow_test` 的 `public` 一行都不写。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand dependency-fanout
 */
import {
  TAG,
  capture,
  seedTasks,
  seedExecution,
  setDependencies,
  lastTriggerTime,
  setLastTriggerTime,
  depsFiredAt,
  executionsOf,
  buildService,
  fanout,
  setupFixtureDb,
  teardownFixtureDb,
} from "./dependency-fanout-real-pg.helpers";
import { ExecutionStatus } from "../src/modules/task/entities/task-execution.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { TaskExecution } from "../src/modules/task/entities/task-execution.entity";
import { areDependenciesSatisfiedBatch } from "../src/modules/task/dependency-gate.util";
import {
  resolveDependencyClaimForTask,
  resolveDependencyFanoutBatch,
} from "../src/modules/task/dependency-claim.util";
import { db } from "./dependency-fanout-real-pg.helpers";

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

/** 造「上游 A 已完成」的最小夹具，返回 { a, execA, b, c }。 */
async function seedUpstreamWithTwoDownstreams(label: string) {
  const [a] = await seedTasks(`${TAG}-${label}-A`, 1);
  const [b, c] = await seedTasks(`${TAG}-${label}-BC`, 2);
  await setDependencies(b, { A: a });
  await setDependencies(c, { A: a });
  const execA = await seedExecution({
    taskId: a,
    taskName: `${TAG}-${label}-A`,
    status: ExecutionStatus.SUCCESS,
  });
  return { a, execA, b, c };
}

// ══════════════════════════════════════════════════════════════════════════
describe("Round 9 ① triggerDependentTasks 整函数：trigger 失败 ⇒ claim 回滚 + 可重试 + 不上抛", () => {
  it("trigger 抛错：lastTriggerTime 被 CAS 回滚到**原值**，下游零执行行，depsFiredAt 留 NULL", async () => {
    const { a, execA, b } = await seedUpstreamWithTwoDownstreams("fail");
    // 原值刻意设成「窗口外的旧时间」：claim 能命中（recency 谓词通过），
    // 回滚必须把它**逐字恢复**（不是恢复成 NULL——那会把「上次触发时刻」这条
    // 事实抹掉，misfire 缺口计算随之漂移）。
    const prev = new Date(Date.now() - 10 * 60 * 1000);
    await db.query(`UPDATE tasks SET "lastTriggerTime" = $2 WHERE id = $1`, [
      b,
      prev,
    ]);

    const harness = buildService({ failTriggerFor: new Set([b]) });
    const errorSpy = jest.spyOn(
      (harness.service as unknown as { logger: { error: () => void } })
        .logger as never,
      "error" as never,
    );

    // ④ 不上抛：fanout 必须正常 resolve（扇出是旁路 best-effort，终态已落定）。
    await expect(fanout(harness.service, a, execA)).resolves.toBeUndefined();

    // ① CAS 回滚：精确等于原值。
    expect(await lastTriggerTime(b)).toBe(prev.toISOString());

    // ② 下游没有被推进：一条执行行都没有（trigger 在落行前就抛了）。
    expect(await executionsOf(b)).toEqual([]);

    // ④ 失败被记录：error 日志带 NETOPT-3② 前缀与任务 id。
    const messages = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(
      messages.some((m) => m.includes("NETOPT-3②") && m.includes(`task ${b}`)),
    ).toBe(true);

    // 失败 ⇒ 不落 depsFiredAt（留给重复回调重放）。
    expect(await depsFiredAt(execA)).toBeNull();
  });

  it("回滚没有把行锁死：下一拍（同窗口内）能重新 claim 并真正触发", async () => {
    const { a, execA, b } = await seedUpstreamWithTwoDownstreams("retry");
    // 第一拍：trigger 失败。
    const failing = buildService({ failTriggerFor: new Set([b]) });
    await fanout(failing.service, a, execA);
    expect(await executionsOf(b)).toEqual([]);
    expect(await lastTriggerTime(b)).toBeNull();

    // 第二拍：不再失败 ⇒ 必须能重新 claim（若回滚把 lastTriggerTime 留在
    // 「刚 claim 过」的值上，recency 谓词会挡住 10s 窗口内的重试 ⇒ 这里会红）。
    const healthy = buildService();
    await fanout(healthy.service, a, execA);
    expect(healthy.triggerCalls.map((c) => c.taskId)).toContain(b);
    const rows = await executionsOf(b);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe(ExecutionStatus.PENDING);
    // triggerType 是依赖触发（R-28），不是 manual。
    expect(rows[0].triggerType).toBe("dependency");
    // 成功扇出 ⇒ 落 depsFiredAt。
    expect(await depsFiredAt(execA)).not.toBeNull();
  });

  it("反证：不回滚（把 rollbackClaim 换成 no-op）⇒ 下一拍被 10s 窗口挡住，红", async () => {
    const { a, execA, b } = await seedUpstreamWithTwoDownstreams("negroll");
    const failing = buildService({ failTriggerFor: new Set([b]) });
    // 只改回滚这一个点：模拟「忘记回滚」的历史实现。
    (
      failing.service as unknown as {
        rollbackDependencyClaim: () => Promise<void>;
      }
    ).rollbackDependencyClaim = async () => undefined;
    await fanout(failing.service, a, execA);

    // 没有回滚 ⇒ lastTriggerTime 停在 claim 时刻（非 NULL）。
    expect(await lastTriggerTime(b)).not.toBeNull();
    // 下一拍（仍在 10s 去重窗口内）⇒ claim 谓词不命中 ⇒ 下游**永久**卡到窗口过期。
    const healthy = buildService();
    await fanout(healthy.service, a, execA);
    expect(healthy.triggerCalls.map((c) => c.taskId)).not.toContain(b);
    expect(await executionsOf(b)).toEqual([]);
  });

  it("CAS 保护：claim 后被并发写推进 ⇒ 回滚 no-op，绝不覆盖他人的新状态", async () => {
    const { a, execA, b } = await seedUpstreamWithTwoDownstreams("cas");
    const otherWriter = new Date(Date.now() + 5_000);
    const harness = buildService();
    // 把「trigger 失败」做成「先让另一个写者推进 lastTriggerTime，再抛错」——
    // 这正是 rollbackDependencyClaim 的 CAS 要挡的竞态（窗口内另一路扇出/调度赢了）。
    harness.service.trigger = (async (id: string) => {
      await db.query(`UPDATE tasks SET "lastTriggerTime" = $2 WHERE id = $1`, [
        id,
        otherWriter,
      ]);
      throw new Error("boom after concurrent advance");
    }) as never;
    await fanout(harness.service, a, execA);
    // 回滚的 WHERE 钉住 claimedAt ⇒ 不命中 ⇒ 他人的新值保留。
    expect(await lastTriggerTime(b)).toBe(otherWriter.toISOString());
  });

  it("trigger 内部失败（入队失败）⇒ PENDING 行被补偿为 FAILED，claim 仍回滚", async () => {
    const { a, execA, b } = await seedUpstreamWithTwoDownstreams("enqueue");
    const harness = buildService();
    // 让生产 trigger 的入队失败：这是真实故障路径（Redis/BullMQ 不可用）。
    const queue = (harness.service as unknown as { taskQueue: unknown })
      .taskQueue as { add: jest.Mock };
    queue.add.mockRejectedValueOnce(new Error("Redis connection lost"));

    await expect(fanout(harness.service, a, execA)).resolves.toBeUndefined();

    // 执行行存在但已补偿为终态 FAILED（不会留下永远 PENDING 的假在途行）。
    const rows = await executionsOf(b);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe(ExecutionStatus.FAILED);
    // claim 已回滚 ⇒ 下一拍可重新触发（不是被 FAILED 行或 claim 挡住）。
    expect(await lastTriggerTime(b)).toBeNull();
    const retry = buildService();
    await fanout(retry.service, a, execA);
    expect(retry.triggerCalls.map((c) => c.taskId)).toContain(b);
    expect((await executionsOf(b)).length).toBe(2);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 9 ② 菱形 A → (B, C) → D：同批次 B、C 都完成才触发 D", () => {
  it("A 完成 ⇒ B、C 同批都触发；B 单独完成 ⇒ D 不触发；C 也完成 ⇒ D 触发", async () => {
    const { a, execA, b, c } = await seedUpstreamWithTwoDownstreams("diamond");
    const [d] = await seedTasks(`${TAG}-diamond-D`, 1);
    await setDependencies(d, { B: b, C: c });

    // ── 第一拍：A 完成 ──
    const h1 = buildService();
    await fanout(h1.service, a, execA);
    // B、C 都在**同一批**里被触发（它们互不依赖，都不进 sibling 分支）。
    expect(new Set(h1.triggerCalls.map((x) => x.taskId))).toEqual(
      new Set([b, c]),
    );
    const execB = (await executionsOf(b))[0].id;
    const execC = (await executionsOf(c))[0].id;
    expect((await executionsOf(b))[0].status).toBe(ExecutionStatus.PENDING);
    expect((await executionsOf(c))[0].status).toBe(ExecutionStatus.PENDING);

    // ── 第二拍：只有 B 完成 ──
    await db.query(
      `UPDATE task_executions SET status='success', "endTime"=now() WHERE id=$1`,
      [execB],
    );
    const h2 = buildService();
    await fanout(h2.service, b, execB);
    // **D 不触发**：C 的最新执行仍是 PENDING（未满足）。
    expect(h2.triggerCalls.map((x) => x.taskId)).not.toContain(d);
    expect(await executionsOf(d)).toEqual([]);

    // ── 第三拍：C 也完成 ──
    await db.query(
      `UPDATE task_executions SET status='success', "endTime"=now() WHERE id=$1`,
      [execC],
    );
    const h3 = buildService();
    await fanout(h3.service, c, execC);
    expect(h3.triggerCalls.map((x) => x.taskId)).toContain(d);
    const dRows = await executionsOf(d);
    expect(dRows).toHaveLength(1);
    expect(dRows[0].status).toBe(ExecutionStatus.PENDING);
  });

  it("批读闸快照证据（Round 9 保留）：B 本轮 PENDING 行落地前后，同一份数据判 C 的结论翻转", async () => {
    // 为什么 sibling 不能直接进批读闸：批读只有一个「触发前」快照，看不到本拍
    // 刚落的行为。本用例保留这条证据——Round 10 的修法不是改闸，而是把二次判定
    // 的**时机**钉在「该兄弟已经 trigger 之后」。
    const { a, b, c } = await seedUpstreamWithTwoDownstreams("snapshot");
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    await setDependencies(c, { A: a, B: b });
    const execRepo = db.getRepository(TaskExecution);
    // ①-a：B 没有「这一轮」的行 ⇒ 闸看到 1 小时前那条 SUCCESS ⇒ 判满足。
    const before = await areDependenciesSatisfiedBatch(execRepo, [
      { id: c, dependencies: { A: a, B: b }, acceptFailure: false },
    ]);
    expect(before.get(c)).toBe(true);
    // ①-b：B 这一轮的 PENDING 行落地后 ⇒ 同一份数据，闸判不满足。
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.PENDING,
      ageSeconds: -1,
    });
    const after = await areDependenciesSatisfiedBatch(execRepo, [
      { id: c, dependencies: { A: a, B: b }, acceptFailure: false },
    ]);
    expect(after.get(c)).toBe(false);
  });

  it("R10 两序一致：同一份数据，B 先 / C 先 ⇒ 都只派 B（C 等 B 完成），结论不随行序变化", async () => {
    // Round 9 的确定性对照表在这里升级成「两序都必须正确」：
    // 同一份数据（A 完成、B 有上一轮 SUCCESS、C 依赖 A 与 B），分别把候选行序
    // 排成 [B, C] 与 [C, B]（= 修复前「B 先 / C 先」两种行序），断言：
    //   · `orderedIds` 两序都是 [B, C]（拓扑序与行序无关）；
    //   · 实际派发集合两序都是 {B}（C 必须等 B 完成，不能拿 B 上一轮 SUCCESS）。
    // Round 9 里「C 先」会派 C —— 这正是本轮修掉的「提前一拍」。
    const results: Array<{ inputOrder: string[]; dispatched: string[] }> = [];
    for (const variant of ["bFirst", "cFirst"] as const) {
      const { a, b, c } = await seedUpstreamWithTwoDownstreams(
        `two-${variant}`,
      );
      await seedExecution({
        taskId: b,
        status: ExecutionStatus.SUCCESS,
        ageSeconds: 3600,
      });
      await setDependencies(c, { A: a, B: b });
      const execRepo = db.getRepository(TaskExecution);
      const taskRepo = db.getRepository(Task);
      const baseTasks = [
        { id: b, dependencies: { A: a }, acceptFailure: false },
        { id: c, dependencies: { A: a, B: b }, acceptFailure: false },
      ];
      // `cFirst` 刻意把 C 放在候选数组前面（= 修复前 candidateTasks 行序不利的那一序）。
      const input =
        variant === "bFirst" ? baseTasks : [baseTasks[1], baseTasks[0]];
      const batch = await resolveDependencyFanoutBatch({
        taskRepo,
        execRepo,
        tasks: input,
        windowMs: 10_000,
        logger: { warn: () => undefined },
      });
      // ① 派发序与行序无关（这就是修复本体）。
      expect(batch.orderedIds).toEqual([b, c]);
      // ② 按真实出口逐任务派发；被派发者用**生产 trigger** 落 PENDING 行
      //    （与 triggerDependentTasks 循环体同义）。
      const harness = buildService();
      const byId = new Map(input.map((task) => [task.id, task]));
      const dispatched: string[] = [];
      for (const taskId of batch.orderedIds) {
        const claimedAt = await resolveDependencyClaimForTask({
          task: byId.get(taskId),
          batch,
          taskRepo,
          execRepo,
          windowMs: 10_000,
        });
        if (!claimedAt) continue;
        dispatched.push(taskId === b ? "B" : "C");
        await harness.service.trigger(taskId, {}, undefined, "dependency");
      }
      results.push({
        inputOrder: input.map((t) => (t.id === b ? "B" : "C")),
        dispatched,
      });
    }
    // 两序结论**逐字相同**：都只派 B；C 在两序里都不派。
    expect(results).toEqual([
      { inputOrder: ["B", "C"], dispatched: ["B"] },
      { inputOrder: ["C", "B"], dispatched: ["B"] },
    ]);
  });

  it("两个都完成后才派：A 完成那一拍 C 不派；B 完成后的回调才派 C", async () => {
    const { a, execA, b, c } =
      await seedUpstreamWithTwoDownstreams("diamond10");
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    await setDependencies(c, { A: a, B: b });

    // ── 第一拍：A 完成 ⇒ 只派 B（C 等 B 本轮完成，不拿上一轮 SUCCESS）──
    const h1 = buildService();
    await fanout(h1.service, a, execA);
    expect(h1.triggerCalls.map((x) => x.taskId)).toEqual([b]);
    expect(await executionsOf(c)).toEqual([]);

    // ── 第二拍：B 完成 ⇒ C 由 B 的完成回调派发 ──
    // 注意取**最后一行**：B 在本用例里刻意带着一条 1 小时前的旧 SUCCESS（上一轮），
    // `executionsOf` 按 createdAt 升序返回，[0] 是那条旧行。
    const bRows = await executionsOf(b);
    const execB = bRows[bRows.length - 1].id;
    await db.query(
      `UPDATE task_executions SET status='success', "endTime"=now() WHERE id=$1`,
      [execB],
    );
    const h2 = buildService();
    await fanout(h2.service, b, execB);
    expect(h2.triggerCalls.map((x) => x.taskId)).toEqual([c]);
    const cRows = await executionsOf(c);
    expect(cRows).toHaveLength(1);
    expect(cRows[0].status).toBe(ExecutionStatus.PENDING);
  });

  it("反证：还原修复（按传入行序派发，不用 orderedIds）⇒ 「两序一致」用例红，且稳定红", async () => {
    // 这一条证明上一条不是空断言。它把派发循环换回**修复前的形态**——直接遍历
    // `tasks`（= `candidateTasks` 的行序），完全确定性，不靠 1/6 概率。
    const runPreFix = async (variant: "bFirst" | "cFirst") => {
      const { a, b, c } = await seedUpstreamWithTwoDownstreams(
        `revert-${variant}`,
      );
      await seedExecution({
        taskId: b,
        status: ExecutionStatus.SUCCESS,
        ageSeconds: 3600,
      });
      await setDependencies(c, { A: a, B: b });
      const execRepo = db.getRepository(TaskExecution);
      const taskRepo = db.getRepository(Task);
      const bTask = { id: b, dependencies: { A: a }, acceptFailure: false };
      const cTask = {
        id: c,
        dependencies: { A: a, B: b },
        acceptFailure: false,
      };
      const input = variant === "bFirst" ? [bTask, cTask] : [cTask, bTask];
      const batch = await resolveDependencyFanoutBatch({
        taskRepo,
        execRepo,
        tasks: input,
        windowMs: 10_000,
        logger: { warn: () => undefined },
      });
      const harness = buildService();
      const dispatched: string[] = [];
      // ⚠️ 修复前的循环：`for (const task of dependentTasks)`。
      for (const task of input) {
        const claimedAt = await resolveDependencyClaimForTask({
          task,
          batch,
          taskRepo,
          execRepo,
          windowMs: 10_000,
        });
        if (!claimedAt) continue;
        dispatched.push(task.id === b ? "B" : "C");
        await harness.service.trigger(task.id, {}, undefined, "dependency");
      }
      return dispatched;
    };

    const bFirst = await runPreFix("bFirst");
    const cFirst = await runPreFix("cFirst");
    // 修复前：两序结论**相反**——「B 先」只派 B（正确），「C 先」把 C 提前一拍派发。
    expect(bFirst).toEqual(["B"]);
    expect(cFirst[0]).toBe("C");
    expect(bFirst).not.toEqual(cFirst);
  });

  it("反证：去掉 sibling 排除（把 C 直接丢给批量闸）⇒ 旧 SUCCESS 快照判它可触发", async () => {
    const { a, b, c } = await seedUpstreamWithTwoDownstreams("siblingneg");
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    await setDependencies(c, { A: a, B: b });
    const execRepo = db.getRepository(TaskExecution);
    // 不走 sibling 排除，直接把 C 丢给批读闸（= 去掉排除后的行为）。
    const verdict = await areDependenciesSatisfiedBatch(execRepo, [
      { id: c, dependencies: { A: a, B: b }, acceptFailure: false },
    ]);
    // B 的最新真实执行仍是那条旧 SUCCESS ⇒ 批读闸判「满足」。
    // **这就是必须排除 sibling 的理由**：真实语义是「B 这一轮跑完才算」。
    expect(verdict.get(c)).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 9 ③ dagRunId 同批次优先：跨批次的失败执行不得掩盖同批次成功", () => {
  it("上游带 _dagRunId ⇒ 只认同批次；不带 ⇒ 回落全量最新（同一份数据，结论相反）", async () => {
    // 形态：U 完成 ⇒ D 依赖 {U, B}；B 有两条执行：同批次 run-A SUCCESS（旧）、
    // 其它批次 run-B FAILED（新）。
    const [u] = await seedTasks(`${TAG}-dagrun-U`, 1);
    const [b] = await seedTasks(`${TAG}-dagrun-B`, 1);
    const [d] = await seedTasks(`${TAG}-dagrun-D`, 1);
    await setDependencies(d, { U: u, B: b });
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      params: { _dagRunId: "run-A" },
      ageSeconds: 600,
    });
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.FAILED,
      params: { _dagRunId: "run-B" },
      ageSeconds: 10,
    });

    // ── 反证先跑：完成的 U 执行**没有** _dagRunId ⇒ 回落全量最新 ──
    // B 的最新是 run-B 的 FAILED ⇒ 判不满足 ⇒ D 不触发。
    const execUUntagged = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
    });
    const h0 = buildService();
    await fanout(h0.service, u, execUUntagged);
    expect(h0.triggerCalls.map((x) => x.taskId)).not.toContain(d);
    expect(await executionsOf(d)).toEqual([]);

    // ── 正向：完成的 U 执行带 _dagRunId=run-A ⇒ 同批次 SUCCESS 优先 ⇒ 触发 ──
    const execUTagged = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
      params: { _dagRunId: "run-A" },
    });
    const h1 = buildService();
    await fanout(h1.service, u, execUTagged);
    expect(h1.triggerCalls.map((x) => x.taskId)).toContain(d);

    // 下游执行行 params 带上了同一批次标记（扇出透传 _dagRunId）。
    const dRows = await db.query(
      `SELECT params FROM task_executions WHERE "taskId" = $1`,
      [d],
    );
    expect(dRows).toHaveLength(1);
    expect(dRows[0].params).toMatchObject({ _dagRunId: "run-A" });
  });

  it("同批次那条是 FAILED ⇒ 不被别的批次 SUCCESS 掩盖（优先级不是「挑最好的」）", async () => {
    // B：同批次 run-A FAILED（旧）+ 其它批次 run-other SUCCESS（新）。
    // 带 dagRunId ⇒ 用 run-A 的 FAILED ⇒ 不触发；
    // 不带 dagRunId ⇒ 用最新（run-other SUCCESS）⇒ 触发。**结论相反**才是真优先级。
    const [u] = await seedTasks(`${TAG}-dagrunfail-U`, 1);
    const [b] = await seedTasks(`${TAG}-dagrunfail-B`, 1);
    const [d] = await seedTasks(`${TAG}-dagrunfail-D`, 1);
    await setDependencies(d, { U: u, B: b });
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.FAILED,
      params: { _dagRunId: "run-A" },
      ageSeconds: 900,
    });
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      params: { _dagRunId: "run-other" },
      ageSeconds: 60,
    });

    // ── 带批次：同批次是 FAILED ⇒ 不触发（若实现「挑最好的」，这里会错触发）──
    const execUTagged = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
      params: { _dagRunId: "run-A" },
    });
    const h1 = buildService();
    await fanout(h1.service, u, execUTagged);
    expect(h1.triggerCalls.map((x) => x.taskId)).not.toContain(d);
    expect(await executionsOf(d)).toEqual([]);

    // ── 不带批次（对照）：最新是 run-other 的 SUCCESS ⇒ 触发 ──
    const execUPlain = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
    });
    const h2 = buildService();
    await fanout(h2.service, u, execUPlain);
    expect(h2.triggerCalls.map((x) => x.taskId)).toContain(d);
    expect(await executionsOf(d)).toHaveLength(1);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 9 ④ allDepIds 无上限：规模实测 + 分批（2 万/条）+ 可见日志", () => {
  /** 造 n 个「已完成」的依赖任务（每个 1 条 SUCCESS 执行），返回 id 列表。 */
  async function seedDeps(n: number, label: string): Promise<string[]> {
    const rows = (await db.query(
      `INSERT INTO task_executions (id, "taskId", "taskName", status, synthetic, "createdAt")
       SELECT gen_random_uuid(), gen_random_uuid(), $1 || '-' || i, 'success', false,
              now() - (i || ' milliseconds')::interval
       FROM generate_series(1, $2::int) i
       RETURNING "taskId"`,
      [`${TAG}-${label}`, n],
    )) as { taskId: string }[];
    return rows.map((r) => r.taskId);
  }

  it("1 万 / 5 万 / 9 万依赖 id：真实耗时与内存（数据见 dependency-gate.util 头注）", async () => {
    const ids = await seedDeps(90_000, "scale");
    const execRepo = db.getRepository(TaskExecution);
    const measured: Array<{
      n: number;
      ms: number;
      heapDeltaMB: number;
      rows: number;
    }> = [];

    for (const n of [10_000, 50_000, 90_000]) {
      // 单个下游依赖前 n 个 ⇒ 去重 id 数 = n。
      const downstream = {
        id: `${TAG}-scale-down-${n}`,
        dependencies: Object.fromEntries(
          ids.slice(0, n).map((id, j) => [`d${j}`, id]),
        ),
      };
      global.gc?.();
      const heapBefore = process.memoryUsage().heapUsed;
      const t0 = process.hrtime.bigint();
      const verdict = await areDependenciesSatisfiedBatch(execRepo, [
        downstream,
      ]);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const heapDeltaMB =
        (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
      // 结论必须正确：全部依赖都有 SUCCESS 执行 ⇒ 满足。
      expect(verdict.get(downstream.id)).toBe(true);
      measured.push({ n, ms, heapDeltaMB, rows: n });
      // 记录进测试输出（供报告引用；不参与断言）。
      process.stdout.write(
        `\n[R9 scale] n=${n} ${ms.toFixed(1)}ms heap+${heapDeltaMB.toFixed(1)}MB\n`,
      );
    }

    // 单调性（弱断言，只防「小样本偶然更快」的翻转）：9 万的耗时 > 1 万。
    expect(measured[2].ms).toBeGreaterThan(measured[0].ms);
    // 数量级闸：9 万 id 必须仍在**一次交互可接受**的量级（< 5s，实测 ~130ms）。
    expect(measured[2].ms).toBeLessThan(5_000);
    // 内存闸：单次判定的堆增量 < 256MB（实测 ~32MB）。
    expect(measured[2].heapDeltaMB).toBeLessThan(256);
  });

  it("9 万 ⇒ 5 条语句（2 万/条）、恰好 1 条 warn；与单条语句结论逐任务相同", async () => {
    const ids = await seedDeps(90_000, "chunk");
    const execRepo = db.getRepository(TaskExecution);
    const dependencies = Object.fromEntries(ids.map((id, j) => [`d${j}`, id]));
    const downstream = { id: `${TAG}-chunk-down`, dependencies };

    // ── 默认阈值（2 万/条）──
    const warns: string[] = [];
    const { result, statements } = await capture(() =>
      areDependenciesSatisfiedBatch(execRepo, [downstream], {
        logger: { warn: (m) => warns.push(m) },
      }),
    );
    expect(result.get(downstream.id)).toBe(true);
    // 语句数 = ceil(90000 / 20000) = 5（无 dagRunId ⇒ 只有最新执行那一条链）。
    expect(statements).toHaveLength(5);
    for (const s of statements) {
      expect(s.sql).toMatch(/DISTINCT ON/i);
      expect(s.sql).toMatch(/= ANY\(\$\d+::uuid\[\]\)/);
      // 每条语句的 id 数组 ≤ 2 万（**没有**一次大数组扫描）。
      const arr = s.params.find((p) => Array.isArray(p)) as string[];
      expect(arr.length).toBeLessThanOrEqual(20_000);
    }
    // 分片并集 = 全部 9 万个 id（无截断、无重复）。
    const flat = statements.flatMap(
      (s) => s.params.find((p) => Array.isArray(p)) as string[],
    );
    expect(new Set(flat).size).toBe(90_000);
    // **分批可见**：恰好 1 条 warn，带总数与批数。
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/90000 distinct dependency ids/);
    expect(warns[0]).toMatch(/5 batched DISTINCT ON queries/);

    // ── 对拍：单条语句（阈值抬到 9 万）与分批的结论**逐任务相同** ──
    const single = await areDependenciesSatisfiedBatch(execRepo, [downstream], {
      chunkSize: 90_000,
    });
    expect(single.get(downstream.id)).toBe(result.get(downstream.id));
    // 混合结论的对拍：再混一个「依赖未完成」的下游，两路径都必须判 false。
    const [pendingDep] = await seedDeps(1, "chunk-pending");
    await db.query(
      `UPDATE task_executions SET status='pending' WHERE "taskId" = $1`,
      [pendingDep],
    );
    const mixed = [
      downstream,
      {
        id: `${TAG}-chunk-down-pending`,
        dependencies: { p: pendingDep },
      },
    ];
    // R10 · task-36②：这里显式传 logger——`logger` 缺省时的 console 兜底由
    // `batch-write-param-cap.spec.ts` 的「分批不可静默」describe 单测钉住；
    // e2e 输出保持干净（否则每次 9 万 id 的分批都会打一行 console.warn）。
    const chunked = await areDependenciesSatisfiedBatch(execRepo, mixed, {
      chunkSize: 20_000,
      logger: { warn: () => undefined },
    });
    const unchunked = await areDependenciesSatisfiedBatch(execRepo, mixed, {
      chunkSize: 90_000,
    });
    expect([...chunked.entries()].sort()).toEqual(
      [...unchunked.entries()].sort(),
    );
    expect(chunked.get(mixed[1].id)).toBe(false);
  });

  it("反证：不分批（阈值抬到 9 万）⇒ 只有 1 条语句且**没有** warn（分批是可见的）", async () => {
    const ids = await seedDeps(20_100, "negchunk");
    const execRepo = db.getRepository(TaskExecution);
    const downstream = {
      id: `${TAG}-negchunk-down`,
      dependencies: Object.fromEntries(ids.map((id, j) => [`d${j}`, id])),
    };
    const warns: string[] = [];
    const { result, statements } = await capture(() =>
      areDependenciesSatisfiedBatch(execRepo, [downstream], {
        chunkSize: 90_000,
        logger: { warn: (m) => warns.push(m) },
      }),
    );
    // 抬阈值 = 关掉分批：1 条语句、0 条 warn。
    expect(statements).toHaveLength(1);
    expect(warns).toEqual([]);
    expect(result.get(downstream.id)).toBe(true);
    // 而默认阈值下同样数据是 2 条语句 + 1 条 warn —— 断言有牙。
    const dflt = await capture(() =>
      areDependenciesSatisfiedBatch(execRepo, [downstream], {
        logger: { warn: () => undefined },
      }),
    );
    expect(dflt.statements).toHaveLength(2);
  });
});

// ══════════════════════════════════════════════════════════════════════════
/**
 * R11 · task-45：Round 10 登记的三条残余风险，**逐条判定 + 钉住现状**。
 *
 * 判定结论（判据见各用例注释）：
 *  · 风险 1（跨拍并发读到在途旧 SUCCESS）＝ **真缺陷**，但它不是本模块能单独修的：
 *    根治需要「本轮批次号」进入依赖判定（见 spec 末尾的代价评估）。本轮**不改代码**，
 *    改为把它变成**可判定**的用例（本 describe ①②）。
 *  · 风险 2（sibling 本轮闸未通过时下游按其历史 SUCCESS 判定）＝ **可接受的已知边界**：
 *    它是 R6 契约「每个依赖的最新一次执行为 SUCCESS」的**字面语义**，且触发条件是
 *    「B 本轮闸未通过」⇒ B 本轮根本没跑 ⇒ 不存在「这一拍 B 会完成并重新扇出」的
 *    兜底路径。改成「未跑即不满足」会让下游在 B 长期不跑时**永久卡死**（漏跑）。
 *    钉住语义：本 describe ③。
 *  · 风险 3（`orderedIds` 只在本进程内有序）＝ **真缺陷**，与风险 1 同一根因
 *    （缺跨进程的「在途」事实），同一份代价评估覆盖。
 */
describe("R11 ① 跨拍并发：两拍同时判同一下游 ⇒ 用「在途」兄弟的旧 SUCCESS 判可派（真缺陷，钉住现状）", () => {
  /**
   * 确定性复现（不靠概率）：两拍**串行**构造出并发窗口的关键中间态——
   * 第二拍的扇出开始时，兄弟 B 已被另一实例 claim（`lastTriggerTime` 已推进）、
   * 但 B 这一拍的执行行**还没落地**。这正是两个 fanout 交错时必然出现的一瞬，
   * 也是「无批次号」下判定唯一可能读错的状态。
   */
  it("B 已 claim 但执行行未落 ⇒ 下游 D 仍按 B 的旧 SUCCESS 判满足（现状，真缺陷）", async () => {
    const [u] = await seedTasks(`${TAG}-r11-u`, 1);
    const [b] = await seedTasks(`${TAG}-r11-b`, 1);
    const [d] = await seedTasks(`${TAG}-r11-d`, 1);
    await setDependencies(d, { U: u, B: b });
    // B 上一拍的 SUCCESS（旧行），以及 U 这一拍的完成行。
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    const execU = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
    });
    // 「另一实例」刚 claim 了 B：lastTriggerTime 已推进（DB 共享、跨进程可见），
    // 但 B 的 PENDING 行还没 INSERT。
    await setLastTriggerTime(b, new Date());

    const harness = buildService();
    await fanout(harness.service, u, execU);

    // ⚠️ 现状：D 被派发——用的是 B **上一拍**的 SUCCESS，而 B 本拍正在派发中。
    // 正确语义应是「D 等 B 本拍完成」（B 完成时会再次扇出到 D）。
    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(d);
    // 而 B 本拍此刻确实还没有任何执行行落地（上面的 claim 是唯一的「在途」证据）。
    expect(await executionsOf(b)).toHaveLength(1);
  });

  it("反证：若 B 本拍的 PENDING 行**已落地** ⇒ 同一份数据 D 不被派（证明上一条不是空断言）", async () => {
    const [u] = await seedTasks(`${TAG}-r11neg-u`, 1);
    const [b] = await seedTasks(`${TAG}-r11neg-b`, 1);
    const [d] = await seedTasks(`${TAG}-r11neg-d`, 1);
    await setDependencies(d, { U: u, B: b });
    await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    const execU = await seedExecution({
      taskId: u,
      status: ExecutionStatus.SUCCESS,
    });
    await setLastTriggerTime(b, new Date());
    // 唯一差异：B 这一拍的 PENDING 行已落地。
    await seedExecution({ taskId: b, status: ExecutionStatus.PENDING });

    const harness = buildService();
    await fanout(harness.service, u, execU);

    // D 不派：B 的最新执行是 PENDING ⇒ 不满足。⇒ 上一条的「派了」确实来自
    // 「行未落地 + 无批次号」，不是用例构造失误。
    expect(harness.triggerCalls.map((x) => x.taskId)).not.toContain(d);
    expect(await executionsOf(d)).toEqual([]);
  });
});

describe("R11 ② 时钟口径实测：claim 与执行行**不是同一时钟**（任何跨列比较都不可靠）", () => {
  /**
   * 这条用例钉的是一个**比残余风险更基础的事实**，它决定了风险 1/3 能不能用
   * 「比较 lastTriggerTime 与执行行 createdAt」这类廉价方案修掉。
   *
   * 实测：`tasks.lastTriggerTime` 与 `task_executions."createdAt"` 都是 naive
   * `timestamp without time zone`，但写入口径不同——
   *  · claim 走 TypeORM 参数绑定，JS `Date` 被 pg 序列化成**本地墙钟**；
   *  · 执行行走 `DEFAULT now()`，写入的是**会话时区（UTC）**。
   * 在非 UTC 主机上（本机 Asia/Shanghai）两者相差整个时区偏移 ⇒ 拿它们比大小
   * 会把「刚 claim」误判成「8 小时后」或「8 小时前」，方向随机器时区翻转。
   */
  it("同一瞬间写入两列 ⇒ 读回的时间戳相差整时区偏移（非 UTC 主机）", async () => {
    const [t] = await seedTasks(`${TAG}-clock`, 1);
    const jsNow = new Date();
    await setLastTriggerTime(t, jsNow);
    await seedExecution({ taskId: t, status: ExecutionStatus.SUCCESS });
    const rows = (await db.query(
      `SELECT (SELECT EXTRACT(EPOCH FROM "lastTriggerTime") FROM tasks WHERE id=$1) AS claim_epoch,
              (SELECT EXTRACT(EPOCH FROM "createdAt") FROM task_executions
                WHERE "taskId"=$1 ORDER BY "createdAt" DESC LIMIT 1) AS exec_epoch`,
      [t],
    )) as { claim_epoch: string; exec_epoch: string }[];
    const skewMs =
      (Number(rows[0].claim_epoch) - Number(rows[0].exec_epoch)) * 1000;
    const offsetMs = -new Date().getTimezoneOffset() * 60_000;
    // 同一瞬间、同一张库，两列读回却相差一个时区偏移（UTC 主机上为 0）。
    expect(Math.abs(skewMs - offsetMs)).toBeLessThan(2_000);
    // ⇒ 「比较两列时间戳」不构成可移植的在途判据；要修风险 1/3 必须引入
    //   与时钟无关的标记（批次号）或统一写入口径（独立立项）。
  });
});
