/**
 * R16 · task-62 —— R15 跨实例 warn 的**已知误报**：依赖执行极快（<1s）且正常完成，
 * 它的 `lastTriggerTime` 仍在 10s claim 窗口内，但下游 D 的派发读到的是它**本轮**
 * 的 SUCCESS（不是上一轮），因此不该报「possible duplicate run」。
 *
 * ## 本文件钉住
 *
 * ① **误报率**：正常高频扇出（每拍 1 个下游、共享同一个极快依赖 B），修改前
 *    每拍产生 1 条 R15 warn（实测 20/20）；修改后 0/20。测试里 `console.log` 打
 *    出实际数字，作为真 PG 的量化证据。
 * ② **不误杀真阳性**：B 的最新执行 `endTime` 早于本次 claim（上一轮跑完，本轮
 *    claim 后新执行行还没落）⇒ 仍然 1 条 warn。
 * ③ **零新增语句**：依赖闸仍然只有 1 条 `DISTINCT ON`（见既有
 *    `dependency-fanout-cross-instance-real-pg.e2e-spec.ts` 的 W=1/300 用例）。
 *
 * ## 夹具的时钟口径（关键）
 *
 * `endTime` 由生产终态写入方用 **JS `Date`** 参数落库，与 `tasks."lastTriggerTime"`
 * 同属进程墙钟口径；本文件插入的「极快执行」也按同一口径显式写 `startTime/endTime`，
 * 不依赖 `DEFAULT now()`（后者在未钉会话时区的测试连接上是 UTC 墙钟，会差整时区）。
 *
 * 独立 schema 复用 `dependency-fanout-real-pg.helpers.ts`，结束 DROP，不写 public。
 */
import {
  TAG,
  buildService,
  fanout,
  seedExecution,
  seedTasks,
  setDependencies,
  setLastTriggerTime,
  setupFixtureDb,
  teardownFixtureDb,
  db,
} from "./dependency-fanout-real-pg.helpers";
import { ExecutionStatus } from "../src/modules/task/entities/task-execution.entity";
import { CROSS_INSTANCE_CLAIM_PREFIX } from "../src/modules/task/dependency-fanout-observability.util";
import type { TaskService } from "../src/modules/task/task.service";

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

interface LoggerSpy {
  log: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
  verbose: (...args: unknown[]) => void;
  warns: string[];
}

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

const crossWarns = (spy: LoggerSpy): string[] =>
  spy.warns.filter((m) => m.startsWith(CROSS_INSTANCE_CLAIM_PREFIX));

/**
 * 插入一条「极快任务已完成」的执行行：claimAt 是 B 被另一实例 claim 的时刻，
 * 它在 <1s 内跑完（start/end 都是 JS Date 参数，与 lastTriggerTime 同口径）。
 */
async function seedFastCompletedExecution(
  taskId: string,
  claimAt: Date,
  status: ExecutionStatus = ExecutionStatus.SUCCESS,
): Promise<void> {
  await db.query(
    `INSERT INTO task_executions
       (id, "taskId", "taskName", status, synthetic, "createdAt", "startTime", "endTime")
     VALUES (gen_random_uuid(), $1, $2, $3::execution_status_enum, false, $4, $5, $6)`,
    [
      taskId,
      `${TAG}-fast-B`,
      status,
      claimAt,
      new Date(claimAt.getTime() + 100),
      new Date(claimAt.getTime() + 300),
    ],
  );
}

const ROUNDS = 20;

describe("R16 · task-62 极快依赖已完成：R15 跨实例 warn 误报率（真 PG）", () => {
  it(`正常高频扇出 ${ROUNDS} 次（依赖 <1s 跑完）⇒ 0 条 R15 误报（修改前实测 ${ROUNDS}/${ROUNDS}）`, async () => {
    const [b] = await seedTasks(`${TAG}-fast-B`, 1);
    const upstreams = await seedTasks(`${TAG}-fast-U`, ROUNDS);
    const downstreams = await seedTasks(`${TAG}-fast-D`, ROUNDS);
    for (let i = 0; i < ROUNDS; i += 1) {
      await setDependencies(downstreams[i], { U: upstreams[i], B: b });
    }
    const execU: string[] = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      execU[i] = await seedExecution({
        taskId: upstreams[i],
        taskName: `${TAG}-fast-U-${i}`,
        status: ExecutionStatus.SUCCESS,
      });
    }

    const harness = buildService();
    const spy = captureWarns(harness.service);
    let warnCount = 0;
    for (let i = 0; i < ROUNDS; i += 1) {
      // 每拍 B 都被另一个 fan-out claim，并在 <1s 内正常完成（endTime 在 claim 之后）。
      const claimAt = new Date(Date.now() - 500);
      await setLastTriggerTime(b, claimAt);
      await seedFastCompletedExecution(b, claimAt);
      await fanout(harness.service, upstreams[i], execU[i]);
      warnCount += crossWarns(spy).length - warnCount;
    }
    console.log(
      `[R16 task-62] fast-dep fanouts=${ROUNDS} cross_warns=${warnCount}`,
    );
    expect(warnCount).toBe(0);
    // 每拍 D 都被正常派发（误报不影响派发判定；这里同时证明夹具走到了真实路径）。
    expect(harness.triggerCalls).toHaveLength(ROUNDS);
  });

  it("控制组：B 的最新执行 endTime 早于本次 claim（本轮在途）⇒ 仍 1 条 R15 warn", async () => {
    const [u] = await seedTasks(`${TAG}-slow-U`, 1);
    const [b] = await seedTasks(`${TAG}-slow-B`, 1);
    const [d] = await seedTasks(`${TAG}-slow-D`, 1);
    await setDependencies(d, { U: u, B: b });
    const execU = await seedExecution({
      taskId: u,
      taskName: `${TAG}-slow-U`,
      status: ExecutionStatus.SUCCESS,
    });
    // 上一轮 B 的执行 1 小时前结束；本次 claim 刚发生，且没有新的执行行。
    const claimAt = new Date(Date.now() - 500);
    await setLastTriggerTime(b, claimAt);
    await seedFastCompletedExecution(
      b,
      new Date(claimAt.getTime() - 3_600_000),
    );

    const harness = buildService();
    const spy = captureWarns(harness.service);
    await fanout(harness.service, u, execU);

    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(d);
    expect(crossWarns(spy)).toHaveLength(1);
  });
});
