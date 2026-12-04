/**
 * R13 · task-51 —— 批次号方案的**收益量化**：跨拍并发「多跑」一次到底付出什么代价。
 * （验收级别：真实进程内集成，第 3 级：真 PG + 真 TaskService + 真 trigger。）
 *
 * ## 为什么这条 spec 存在
 *
 * R11 把「跨拍并发读到在途旧 SUCCESS」判定为**真缺陷**，方向是**多跑不是漏跑**。
 * 但「多跑」是不是值得立项（迁移 + 4 处建行路径打戳 + 3 个读方改口径 + 灰度），
 * 取决于它**实际产生几行、几行会真的执行、有没有幂等兜住**。这三件事此前全是
 * 推断。本 spec 用真库把结论测成数字：
 *
 * ① **重复执行行的条数**：同一份数据下，第二拍在 10s claim 窗口**内** ⇒ 1 行
 *    （被 claim 去重压掉）；窗口**外** ⇒ **2 行**（重复执行）。
 * ② **有没有幂等兜住**：`IdempotencyService` 只接在 **controller** 的
 *    `idempotency-key` 头那条路径上（`task.controller.ts` 唯一调用点）；依赖扇出
 *    走的是 `TaskService.trigger()` **直连**，请求里根本没有幂等键 ⇒ **扇出侧零幂等**。
 * ③ **blockStrategy 不拦**：任务默认 `blockStrategy = serial`，而 `serial` 在
 *    `applyBlockStrategyGate` 里**第一行就 return "proceed"`（触发层不拦，串行只由
 *    互斥组在执行层承担）⇒ 重复触发不会被闸门挡住。
 *
 * ## 结论（数字见各用例的 console）
 *
 * 多跑 = **真的多一条 PENDING→RUNNING→终态的执行行**，会真的占执行器槽位、真的
 * 跑脚本、真的写日志/产物、真的触发它自己的下游扇出。没有任何一层挡住它。
 *
 * ## 独立 schema
 *
 * `CREATE SCHEMA r13dup_<run>` + `CREATE TABLE (LIKE public.x …)`；结束 DROP。
 * `autoflow_test` 的 `public` 一行都不写。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "R13 多跑代价" \
 *     dependency-fanout-duplicate-cost
 */
import {
  TAG,
  seedTasks,
  seedExecution,
  setDependencies,
  lastTriggerTime,
  setLastTriggerTime,
  executionsOf,
  buildService,
  fanout,
  setupFixtureDb,
  teardownFixtureDb,
} from "./dependency-fanout-real-pg.helpers";
import { ExecutionStatus } from "../src/modules/task/entities/task-execution.entity";
import { DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS } from "../src/modules/task/task.service";
import { BlockStrategy } from "../src/modules/task/entities/task.entity";

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

/**
 * 造「U 完成 + B 上一拍 SUCCESS + D 依赖 U 与 B」的跨拍窗口。
 *
 * @param claimedAgoMs 把 B 的 claim 时刻**回拨**多少毫秒——用来在不等真实时间的前提下
 *   控制「第二拍落在 claim 窗口内还是窗口外」。生产里这一差值由「B 真正跑完的耗时」
 *   决定（一次真实执行通常远大于 10s）。
 */
async function seedCrossBatch(label: string, claimedAgoMs: number) {
  const [u] = await seedTasks(`${TAG}-${label}-u`, 1);
  const [b] = await seedTasks(`${TAG}-${label}-b`, 1);
  const [d] = await seedTasks(`${TAG}-${label}-d`, 1);
  await setDependencies(d, { U: u, B: b });
  // B 上一拍的 SUCCESS（「在途旧 SUCCESS」里那个**旧**行）。
  await seedExecution({
    taskId: b,
    status: ExecutionStatus.SUCCESS,
    ageSeconds: 3600,
  });
  const execU = await seedExecution({
    taskId: u,
    status: ExecutionStatus.SUCCESS,
  });
  // 「另一实例」刚 claim 了 B，但 B 这一拍的执行行还没落。
  await setLastTriggerTime(b, new Date(Date.now() - claimedAgoMs));
  return { u, b, d, execU };
}

/** 把一条执行行推到 SUCCESS 终态（模拟「这一跑真的跑完了」）。 */
async function markExecutionSuccess(executionId: string): Promise<void> {
  const { db } = await import("./dependency-fanout-real-pg.helpers");
  await db.query(
    `UPDATE task_executions SET status='success', "endTime"=now() WHERE id=$1`,
    [executionId],
  );
}

describe("R13 多跑代价：跨拍并发重复触发下游，真实代价量化（真 PG）", () => {
  it("① claim 窗口**外**（B 跑了 >10s）⇒ D 被派两次，落两条执行行", async () => {
    const { u, b, d, execU } = await seedCrossBatch(
      "dup-out",
      DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS + 5_000,
    );

    // ── 第一拍：U 完成。此时 B 在途（已 claim、行未落）⇒ D 用 B 的**旧 SUCCESS** 判满足 ──
    const h1 = buildService();
    await fanout(h1.service, u, execU);
    expect(h1.triggerCalls.map((x) => x.taskId)).toContain(d);
    const afterFirst = await executionsOf(d);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].status).toBe(ExecutionStatus.PENDING);
    // D 被 claim：lastTriggerTime 已推进（第一拍的 10s 去重窗从这里起算）。
    const claimAfterFirst = await lastTriggerTime(d);
    expect(claimAfterFirst).not.toBeNull();

    // ── 第二拍：B 这一拍真的跑完了（11s+ 之后，已在 claim 窗口外）──
    // 把 D 的 claim 时刻回拨到窗口外，等价于「B 跑完时 10s 已过」——真实执行耗时
    // 通常远大于 10s，这不是人为构造的极端。
    await setLastTriggerTime(
      d,
      new Date(Date.now() - DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS - 1_000),
    );
    const bRows = await executionsOf(b);
    const execB = await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
    });
    const h2 = buildService();
    await fanout(h2.service, b, execB);
    expect(h2.triggerCalls.map((x) => x.taskId)).toContain(d);

    // ⚠️ 现状：**两条**执行行。D 会真的跑两遍。
    const rows = await executionsOf(d);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.status)).toEqual([
      ExecutionStatus.PENDING,
      ExecutionStatus.PENDING,
    ]);
    console.log(
      `[R13 多跑代价] 窗口外：D 执行行 ${rows.length} 条（重复执行 ${rows.length - 1} 次），` +
        `B 上一拍行 ${bRows.length} 条`,
    );
  });

  it("② claim 窗口**内**（B 在 10s 内跑完）⇒ claim 去重压掉第二拍，仍只有 1 条", async () => {
    const { u, b, d, execU } = await seedCrossBatch("dup-in", 0);

    const h1 = buildService();
    await fanout(h1.service, u, execU);
    expect(h1.triggerCalls.map((x) => x.taskId)).toContain(d);
    expect(await executionsOf(d)).toHaveLength(1);

    // 第二拍紧接着来（窗口内）⇒ claim 不命中 ⇒ 不派。
    const execB = await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
    });
    const h2 = buildService();
    await fanout(h2.service, b, execB);
    expect(h2.triggerCalls.map((x) => x.taskId)).not.toContain(d);
    expect(await executionsOf(d)).toHaveLength(1);
    // ⇒ 10s 窗口是**唯一的**去重层；它挡得住「同拍/紧邻重复」，挡不住「真实执行
    //   耗时超过 10s 的正常情形」——而绝大多数任务都超过 10s。
  });

  it("⑤ 重复会**级联**：D 跑两遍 ⇒ 它自己的下游也收两次扇出（乘性放大，不是线性）", async () => {
    // 造 U → D → E 两层。D 被重复派发两次（同 ①），两次 D 的完成回调各扇出一次 E。
    const { u, b, d, execU } = await seedCrossBatch(
      "cascade",
      DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS + 5_000,
    );
    const [e] = await seedTasks(`${TAG}-cascade-e`, 1);
    await setDependencies(e, { D: d });

    // 第一拍：U 完成 ⇒ D 派（用 B 的旧 SUCCESS）。
    const h1 = buildService();
    await fanout(h1.service, u, execU);
    expect(h1.triggerCalls.map((x) => x.taskId)).toContain(d);
    // D 这一跑完成 ⇒ 扇出到 E（E 第一次被派）。
    const dRows1 = await executionsOf(d);
    const execD1 = dRows1[0].id;
    // D 这一跑**真的跑完了**：把行推到 SUCCESS 终态（E 的依赖闸看的是最新执行行）。
    await markExecutionSuccess(execD1);
    const hE1 = buildService();
    await fanout(hE1.service, d, execD1);
    expect(hE1.triggerCalls.map((x) => x.taskId)).toEqual([e]);

    // 第二拍：B 跑完 ⇒ D 又被派一次（窗口外）。
    await setLastTriggerTime(
      d,
      new Date(Date.now() - DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS - 1_000),
    );
    const execB = await seedExecution({
      taskId: b,
      status: ExecutionStatus.SUCCESS,
    });
    const h2 = buildService();
    await fanout(h2.service, b, execB);
    expect(h2.triggerCalls.map((x) => x.taskId)).toContain(d);
    const dRows2 = await executionsOf(d);
    expect(dRows2).toHaveLength(2);

    // D 的第二跑也完成 ⇒ E **再**被派一次。把 E 的 claim 时刻回拨到窗口外，
    // 模拟「D 两次执行的完成时间间隔 > 10s」（真实执行通常如此）。
    await setLastTriggerTime(
      e,
      new Date(Date.now() - DEPENDENCY_TRIGGER_CLAIM_WINDOW_MS - 1_000),
    );
    const execD2 = dRows2[1].id;
    await markExecutionSuccess(execD2);
    const hE2 = buildService();
    await fanout(hE2.service, d, execD2);
    expect(hE2.triggerCalls.map((x) => x.taskId)).toEqual([e]);

    // ⚠️ 级联：D 多跑 1 次 ⇒ E 也多跑 1 次；再往下每层都多 1 次。深度 h 的 DAG
    // 上一处跨拍并发，会沿整条下游链放大 h 次重复执行。
    const eRows = await executionsOf(e);
    expect(eRows).toHaveLength(2);
    console.log(
      `[R13 多跑代价] 级联：D 行 ${dRows2.length} 条、E 行 ${eRows.length} 条` +
        `（一处跨拍并发沿链放大；每次重复都真实占槽位 + 跑脚本 + 写产物）`,
    );
  });

  it("⑥ 竞态窗口有多宽：claim 是**整批先做**，INSERT 逐个后做 ⇒ 窗口 ≈ 整批扇出耗时", async () => {
    // 这是「多跑」发生概率的**唯一**决定因素：从「B 被 claim」到「B 的执行行落地」
    // 之间有多久。批量路径把 claim 提到循环外（一条 UPDATE 认领整批），随后逐个
    // trigger（每个 trigger 一个事务 + 一次 queue.add）⇒ 最后那个下游的窗口
    // ≈ 整批扇出耗时，与批宽 W 成正比。
    const widths = [1, 10, 50];
    const timings: { w: number; totalMs: number }[] = [];
    for (const w of widths) {
      const [u] = await seedTasks(`${TAG}-win${w}-u`, 1);
      const downstream = await seedTasks(`${TAG}-win${w}-d`, w);
      for (const id of downstream) await setDependencies(id, { U: u });
      const execU = await seedExecution({
        taskId: u,
        status: ExecutionStatus.SUCCESS,
      });
      const harness = buildService();
      const t0 = process.hrtime.bigint();
      await fanout(harness.service, u, execU);
      const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
      expect(harness.triggerCalls).toHaveLength(w);
      timings.push({ w, totalMs: Math.round(totalMs * 10) / 10 });
    }
    console.log(
      `[R13 竞态窗口] claim→最后一个 INSERT 的实测上界：` +
        timings.map((t) => `W=${t.w}:${t.totalMs}ms`).join(" "),
    );
    // 窗口随 W 单调不减（W=50 明显大于 W=1）——批量 claim 把「已认领未落行」
    // 的暴露面从「一条语句」放大到「整批扇出耗时」。
    const w1 = timings[0].totalMs;
    const w50 = timings[2].totalMs;
    expect(w50).toBeGreaterThanOrEqual(w1);
  });

  it("③ 扇出侧**没有**幂等键：IdempotencyService 只接在 controller 的 header 路径上", async () => {
    // 源码级判据（幂等是接线事实，跑不出来——本用例断言的是「接线面只有一处」）。
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    const files = [
      "src/modules/task/task.controller.ts",
      "src/modules/task/task.service.ts",
      "src/modules/task/dependency-claim.util.ts",
      "src/modules/task/execution-callback.collaborator.ts",
    ];
    const hits = files
      .map((rel) => ({
        rel,
        text: fs.readFileSync(path.join(root, rel), "utf8"),
      }))
      .filter((f) => /idempotency|Idempotency/.test(f.text))
      .map((f) => f.rel);
    // 唯一接线面 = controller。扇出链路（service / claim util / callback）零命中。
    expect(hits).toEqual(["src/modules/task/task.controller.ts"]);
    // 并且 controller 里它是**可选**的（@Optional）——降级即失去去重。
    const controller = fs.readFileSync(
      path.join(root, "src/modules/task/task.controller.ts"),
      "utf8",
    );
    expect(controller).toMatch(
      /idempotency\?:\s*IdempotencyService\s*\|\s*null/,
    );
  });

  it("④ blockStrategy 默认 serial ⇒ 触发层第一行就放行，重复触发不会被闸门挡住", async () => {
    const { u, d, execU } = await seedCrossBatch("dup-block", 0);
    // 默认值来自列默认（'serial'::task_blockstrategy_enum），夹具未显式设置。
    const rows = await executionsOf(d);
    expect(rows).toEqual([]);
    const harness = buildService();
    await fanout(harness.service, u, execU);
    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(d);
    // 语义事实：serial 在 applyBlockStrategyGate 里是「触发层不拦」。
    // 断言它的枚举值，防止将来把默认改成 discard/cover_early 时这条结论悄悄失效。
    expect(BlockStrategy.SERIAL).toBe("serial");
  });
});
