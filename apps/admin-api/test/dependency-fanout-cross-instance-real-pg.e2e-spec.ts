/**
 * R15 · task-58 —— **跨实例** claim 缺口的真 PG 验证（验收级别：真实进程内集成，第 3 级）。
 *
 * ## R14 的登记为什么不够
 *
 * R14 把「跨实例多跑不可观测」登记为「补它需一次额外查询，与 R7『扇出不涨语句数』
 * 硬冲突，故不做」。R15 逐条核实后**推翻了代价前提**（判据本身是对的）：
 *
 *   · `resolveDependencyFanoutBatch` 的 `DISTINCT ON` 查的是 `task_executions`，
 *     确实不带 `tasks.lastTriggerTime`（R14 这一半对，不能复用）；
 *   · 但 `triggerDependentTasks` **本来就每拍执行**一条
 *     `SELECT id,lastTriggerTime FROM tasks WHERE id IN (...)`（`prevLastTriggerTimeById`，
 *     R7 的 4 条预算已含它）。把它的 id 集从「下游自己」扩成「下游 ∪ 依赖」
 *     仍是**同一条语句** ⇒ 语句数不涨，只多回 D 行。
 *
 * ## 本文件钉住（每条都配控制组 / 反证）
 *
 * ① 跨实例形态：B 被「另一实例」claim（`lastTriggerTime` 刚推进）但本拍无执行行，
 *    D 依赖 U 与 B ⇒ D 仍被派发（R11 已钉的缺陷现状），且**恰好一条** R15 warn；
 * ② 控制组：B 的 `lastTriggerTime` 是一小时前（窗口外）⇒ 零 warn（同样会派发 D）；
 * ③ 控制组：正常扇出、无外部 claim ⇒ 零 warn；
 * ④ **零新增语句**：`trigger` 换成记账替身（排除派发本身的固有语句）后，
 *    W=1 与 W=300 的扇出记账层都仍是 4 条 —— 扩宽 id 集没有引入新语句；
 * ⑤ 反证：把 B 的 `lastTriggerTime` 从「刚推进」改成「一小时前」，同一份夹具
 *    R15 warn 从 1 条变 0 条 ⇒ 证明 ① 的 warn 来自这条事实，不是格式巧合。
 *
 * ## 独立 schema
 *
 * 复用 `dependency-fanout-real-pg.helpers.ts`（`r9dep_<run>`，`LIKE public.x`
 * 复制 DDL + 索引逐字回放），结束 `DROP SCHEMA … CASCADE`，`public` 一行不写。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && DB_HOST=127.0.0.1 \
 *     npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "R15 跨实例" \
 *     dependency-fanout-cross-instance-real-pg
 */
import {
  TAG,
  buildService,
  capture,
  fanout,
  seedExecution,
  seedTasks,
  setDependencies,
  setLastTriggerTime,
  setupFixtureDb,
  teardownFixtureDb,
  db,
  executionsOf,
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

/** 把 service 的 Nest Logger 换成可断言替身。 */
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
 * 夹具：U 完成；D 依赖 U 与 B；B 有一条**上一轮**的 SUCCESS。
 * `claimB` 决定 B 的 `lastTriggerTime` 是「刚被另一实例推进」还是「一小时前」。
 */
async function seedCrossInstanceFixture(
  label: string,
  claimB: "recent" | "stale",
  extraDownstreams = 0,
) {
  const [u] = await seedTasks(`${TAG}-r15-${label}-U`, 1);
  const [b] = await seedTasks(`${TAG}-r15-${label}-B`, 1);
  const [d] = await seedTasks(`${TAG}-r15-${label}-D`, 1);
  await setDependencies(d, { U: u, B: b });
  await seedExecution({
    taskId: b,
    taskName: `${TAG}-r15-${label}-B`,
    status: ExecutionStatus.SUCCESS,
    ageSeconds: 3600,
  });
  const execU = await seedExecution({
    taskId: u,
    taskName: `${TAG}-r15-${label}-U`,
    status: ExecutionStatus.SUCCESS,
  });
  await setLastTriggerTime(
    b,
    claimB === "recent" ? new Date() : new Date(Date.now() - 3600_000),
  );
  if (extraDownstreams > 0) {
    await addPlainDownstreams(u, `${TAG}-r15-${label}-X`, extraDownstreams);
  }
  return { u, b, d, execU };
}

/** 批量造 N 个只依赖 U 的下游（一次 SQL，避免 W 条夹具语句拖慢用例）。 */
async function addPlainDownstreams(
  upstreamId: string,
  prefix: string,
  count: number,
): Promise<string[]> {
  const rows = (await db.query(
    `INSERT INTO tasks (id, name, status, "triggerType", runtime, dependencies)
     SELECT gen_random_uuid(), $1 || '-' || i, 'active', 'api', 'python',
            jsonb_build_object('U', $2::text)
     FROM generate_series(1, $3::int) i
     RETURNING id`,
    [prefix, upstreamId, count],
  )) as { id: string }[];
  return rows.map((r) => r.id);
}

describe("R15 跨实例 claim 缺口（真 PG）：另一实例 claim 了依赖 ⇒ 下游被派发且一条 warn", () => {
  it("B 的 lastTriggerTime 刚被另一实例推进、本拍无执行行 ⇒ D 仍被派发 + 恰好一条 R15 warn", async () => {
    const { u, b, d, execU } = await seedCrossInstanceFixture("hit", "recent");
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    // ① 现状（R11 已钉）：D 被派发 —— 用的是 B 上一轮的 SUCCESS。
    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(d);
    // ② 真库事实：B 本拍没有新执行行（另一实例的 PENDING 还没 INSERT）。
    expect(await executionsOf(b)).toHaveLength(1);
    // ③ 恰好一条 R15 warn，含 downstream / dependency / claim 时间。
    const warns = crossWarns(spy);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain(d);
    expect(warns[0]).toContain(b);
    expect(warns[0]).toMatch(/@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect(warns[0]).toContain("possible duplicate run");
    // ④ 不干扰 R14 那条 warn 的判据（两者前缀不同、互不冒充）。
    expect(spy.warns.filter((m) => m.startsWith("R14 claim/exec gap"))).toEqual(
      [],
    );
  });

  it("反证：唯一差异是 B 的 lastTriggerTime 改成一小时前 ⇒ 同一份夹具 0 条 R15 warn", async () => {
    const { u, b, d, execU } = await seedCrossInstanceFixture("neg", "stale");
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    // D 依旧被派发（这个缺陷本身与窗口无关），但不再报跨实例缺口。
    expect(harness.triggerCalls.map((x) => x.taskId)).toContain(d);
    expect(crossWarns(spy)).toEqual([]);
    // b 只用来构造夹具；在此断言它在库中仍是「只有上一轮一条执行行」。
    expect(await executionsOf(b)).toHaveLength(1);
  });

  it("控制组：正常扇出（无外部 claim、无兄弟）⇒ 零 R15 warn", async () => {
    const [u] = await seedTasks(`${TAG}-r15-ctl-U`, 1);
    const [d] = await seedTasks(`${TAG}-r15-ctl-D`, 1);
    await setDependencies(d, { U: u });
    const execU = await seedExecution({
      taskId: u,
      taskName: `${TAG}-r15-ctl-U`,
      status: ExecutionStatus.SUCCESS,
    });
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    expect(harness.triggerCalls.map((x) => x.taskId)).toEqual([d]);
    expect(crossWarns(spy)).toEqual([]);
  });

  it("不刷屏：W=6 个下游都依赖同一个被外部 claim 的 B ⇒ 仍只有**一条** R15 warn", async () => {
    const [u] = await seedTasks(`${TAG}-r15-many-U`, 1);
    const [b] = await seedTasks(`${TAG}-r15-many-B`, 1);
    await seedExecution({
      taskId: b,
      taskName: `${TAG}-r15-many-B`,
      status: ExecutionStatus.SUCCESS,
      ageSeconds: 3600,
    });
    const downs = await addPlainDownstreams(u, `${TAG}-r15-many-X`, 6);
    for (const d of downs) {
      await setDependencies(d, { U: u, B: b });
    }
    const execU = await seedExecution({
      taskId: u,
      taskName: `${TAG}-r15-many-U`,
      status: ExecutionStatus.SUCCESS,
    });
    await setLastTriggerTime(b, new Date());
    const harness = buildService();
    const spy = captureWarns(harness.service);

    await fanout(harness.service, u, execU);

    const warns = crossWarns(spy);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("6 downstream(s)");
  });
});

describe("R15 跨实例：扩宽 prev 批读后**语句数不涨**（R7 的 W 无关性）", () => {
  /** `trigger` 换成记账替身：只数扇出记账层（候选扫描 + prev 批读 + 闸 + claim）。 */
  function stubTrigger(service: TaskService): void {
    service.trigger = (async () => undefined) as never;
  }

  it.each([
    { w: 1, expected: 4 },
    { w: 300, expected: 4 },
  ])(
    "W=$w（300 时 id 集扩到 600）⇒ 仍然 $expected 条语句，与 W=1 相同",
    async ({ w, expected }) => {
      const [u] = await seedTasks(`${TAG}-r15-stmt-${w}-U`, 1);
      await addPlainDownstreams(u, `${TAG}-r15-stmt-${w}-X`, w);
      await seedExecution({
        taskId: u,
        taskName: `${TAG}-r15-stmt-${w}-U`,
        status: ExecutionStatus.SUCCESS,
      });
      // 每个下游都依赖同一个「外部任务」，让扩宽后的 id 集 = W + 1。
      const external = await seedTasks(`${TAG}-r15-stmt-${w}-EXT`, 1);
      // 外部依赖必须有一条 SUCCESS，否则闸不通过、claim 语句不会发生（数出来 3 条）。
      await seedExecution({
        taskId: external[0],
        taskName: `${TAG}-r15-stmt-${w}-EXT`,
        status: ExecutionStatus.SUCCESS,
        ageSeconds: 60,
      });
      await db.query(
        `UPDATE tasks SET dependencies = jsonb_build_object('U', $1::text, 'E', $2::text)
         WHERE name LIKE $3`,
        [u, external[0], `${TAG}-r15-stmt-${w}-X-%`],
      );

      const harness = buildService();
      stubTrigger(harness.service);

      // 不传 completedExecutionId：避免 `loadDagRunId` 的 1 条查询混进记账层，
      // 与 `dependency-fanout-batch.spec.ts` 的 4 条口径逐字一致。
      const { statements } = await capture(() => fanout(harness.service, u));

      // 4 = 候选扫描 + prev 批读（已扩宽）+ 批闸 + 批 claim。
      expect(statements.length).toBe(expected);
    },
  );
});
