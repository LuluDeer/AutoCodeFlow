/**
 * R14 · task-54 —— 批次号缓解 ① 的**真 PG** 验证（验收级别：真实进程内集成，第 3 级）。
 *
 * ## 为什么单测不够（本文件补的是哪一格）
 *
 * 缓解 ① 的判据是「本拍刚 claim 了某个兄弟、但该兄弟的执行行还没落」⇒ 一条 warn。
 * 单测（`dependency-fanout-observability.spec.ts`）用内存仓储替身证明**判定逻辑**，
 * 但它证明不了真库上的**因果链**：
 *
 *   ① 兄弟的 claim 真的写进了 `tasks.lastTriggerTime`（真条件 UPDATE）；
 *   ② 兄弟的 trigger 失败后 `rollbackDependencyClaim` 的 CAS **真的回滚**；
 *   ③ 兄弟**本拍确实没有**执行行（真 INSERT 没发生），而**上一轮**的 SUCCESS 行
 *      仍在——所以下游的二次判定读到的正是「旧 SUCCESS + 本轮无行」这个中间态。
 *
 * 三条都是持久化事实，只有真 PG 能断言。
 *
 * ## 覆盖（每条都配控制组 / 反证）
 *
 * · ① 兄弟 trigger 失败 ⇒ 下游被派发时**恰好一条** warn，含 downstream id / 兄弟 id /
 *   claim 时间（ISO）/ 状态 `trigger-failed`；同时断言**真库**里兄弟只有 1 条执行行
 *   （上一轮那条）且其 `lastTriggerTime` 已被回滚到 NULL。
 * · ② 两个控制组：无兄弟依赖的正常扇出 ⇒ 零 warn；兄弟**成功**落地 ⇒ 下游被
 *   R10 的 `orderedIds` 正确压住（不是多跑）、零 warn、零执行行。
 * · ③ 反证：把 warn 出口换成 no-op（`ClaimExecutionWatch.prototype.warn`）⇒ ① 的
 *   「恰好一条」变成 0 条 ⇒ 证明 ① 不是空断言。
 *
 * ## 独立 schema
 *
 * 复用 `dependency-fanout-real-pg.helpers.ts`（schema `r9dep_<run>`，`LIKE public.x`
 * 复制 DDL + 索引逐字回放），与既有 R9/R10/R11 用例同库同 schema 生命周期：
 * `--runInBand` 下串行、结束 `DROP SCHEMA … CASCADE`，`public` 一行都不写。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && DB_HOST=127.0.0.1 \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "R14 缓解①" \
 *     dependency-fanout-claim-gap-real-pg
 */
import {
  TAG,
  buildService,
  executionsOf,
  fanout,
  lastTriggerTime,
  seedExecution,
  seedTasks,
  setDependencies,
  setupFixtureDb,
  teardownFixtureDb,
} from "./dependency-fanout-real-pg.helpers";
import { ExecutionStatus } from "../src/modules/task/entities/task-execution.entity";
import { ClaimExecutionWatch } from "../src/modules/task/dependency-fanout-observability.util";
import type { TaskService } from "../src/modules/task/task.service";

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

/** warn 文案前缀（与 util 里的常量同源，避免抄第二份字面量）。 */
const PREFIX = "R14 claim/exec gap";

interface LoggerSpy {
  log: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
  verbose: (...args: unknown[]) => void;
  warns: string[];
}

/** 把 service 的 Nest Logger 换成可断言替身（`triggerClaimedDependent` 用的是它）。 */
function captureWarns(service: TaskService): LoggerSpy {
  const warns: string[] = [];
  const spy: LoggerSpy = {
    warns,
    log: () => undefined,
    warn: (message: unknown) => {
      warns.push(String(message));
    },
    error: () => undefined,
    debug: () => undefined,
    verbose: () => undefined,
  };
  (service as unknown as { logger: LoggerSpy }).logger = spy;
  return spy;
}

const claimGapWarns = (spy: LoggerSpy): string[] =>
  spy.warns.filter((m) => m.startsWith(PREFIX));

/**
 * 夹具：A → (B, C)，且 C 也依赖 B。
 *
 * B 有一条**上一轮**的 SUCCESS（C 的二次判定靠它通过），U 有本拍完成行。
 */
async function seedSiblingFixture(label: string) {
  const [u] = await seedTasks(`${TAG}-r14-${label}-U`, 1);
  const [b] = await seedTasks(`${TAG}-r14-${label}-B`, 1);
  const [c] = await seedTasks(`${TAG}-r14-${label}-C`, 1);
  await setDependencies(b, { U: u });
  await setDependencies(c, { U: u, B: b });
  await seedExecution({
    taskId: b,
    taskName: `${TAG}-r14-${label}-B`,
    status: ExecutionStatus.SUCCESS,
    ageSeconds: 3600,
  });
  const execU = await seedExecution({
    taskId: u,
    taskName: `${TAG}-r14-${label}-U`,
    status: ExecutionStatus.SUCCESS,
  });
  return { u, b, c, execU };
}

describe("R14 缓解① 真 PG：兄弟刚 claim、执行行未落 ⇒ 恰好一条 warn（含关键字段）", () => {
  it("B 的 trigger 失败（claim 回滚、本拍无执行行）⇒ C 被派发时一条 warn，且库里 B 只有上一轮那一行", async () => {
    const { u, b, c, execU } = await seedSiblingFixture("hit");
    const harness = buildService({ failTriggerFor: new Set([b]) });
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    // ① 下游确实被派发了（这正是「多跑」的形态：用的是 B 上一轮的 SUCCESS）。
    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(c);

    // ② 恰好一条 warn（不是每兄弟一条，也不是 0 条）。
    const warns = claimGapWarns(spy);
    expect(warns).toHaveLength(1);
    const message = warns[0];
    // 排障三要素：downstream id / 被 claim 的兄弟 id / claim 时间。
    expect(message).toContain(c);
    expect(message).toContain(b);
    expect(message).toContain("trigger-failed");
    expect(message).toMatch(/@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect(message).toMatch(/dispatched 1 downstream\(s\)/);

    // ③ 真库事实：B 本拍没有新执行行（只有上一轮那条）。
    expect(await executionsOf(b)).toHaveLength(1);
    // ④ 真库事实：claim 的 CAS 回滚把 lastTriggerTime 写回了原值（NULL）。
    expect(await lastTriggerTime(b)).toBeNull();
    // ⑤ C 本拍没有执行行（trigger 是替身记账 + 生产实现；C 的 trigger 成功 ⇒ 有行）。
    expect(await executionsOf(c)).toHaveLength(1);
  });

  it("控制组 A（正常扇出）：无兄弟依赖 ⇒ 下游照常派发、**零** warn", async () => {
    const [u] = await seedTasks(`${TAG}-r14-ctlA-U`, 1);
    const [c] = await seedTasks(`${TAG}-r14-ctlA-C`, 1);
    await setDependencies(c, { U: u });
    const execU = await seedExecution({
      taskId: u,
      taskName: `${TAG}-r14-ctlA-U`,
      status: ExecutionStatus.SUCCESS,
    });
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    expect(harness.triggerCalls.map((x) => x.taskId)).toEqual([c]);
    expect(claimGapWarns(spy)).toEqual([]);
  });

  it("控制组 B（R10 修复生效）：兄弟**成功**落地 ⇒ 下游被正确压住、零 warn、零执行行", async () => {
    const { u, b, c, execU } = await seedSiblingFixture("ctlB");
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    // R10 的 orderedIds 让 C 的二次判定发生在 B 的 trigger **之后** ⇒ 读到本拍的
    // PENDING 行 ⇒ C 被压住（不是多跑）。
    expect(harness.triggerCalls.map((x) => x.taskId)).not.toContain(c);
    expect(claimGapWarns(spy)).toEqual([]);
    // 真库事实：B 多了一条（上一轮 + 本拍 PENDING），C 一条都没有。
    expect(await executionsOf(b)).toHaveLength(2);
    expect(await executionsOf(c)).toEqual([]);
    expect(await lastTriggerTime(b)).not.toBeNull();
  });

  it("反证：把 warn 出口换成 no-op（等价于删掉 warn）⇒ 同一份夹具 0 条 warn", async () => {
    const { u, b, execU } = await seedSiblingFixture("neg");
    const harness = buildService({ failTriggerFor: new Set([b]) });
    const spy = captureWarns(harness.service);
    const spyOnWarn = jest
      .spyOn(ClaimExecutionWatch.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      await fanout(harness.service, u, execU);
      expect(claimGapWarns(spy)).toEqual([]);
    } finally {
      spyOnWarn.mockRestore();
    }
  });
});
