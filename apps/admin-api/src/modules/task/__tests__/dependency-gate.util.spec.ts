import { areDependenciesSatisfied } from "../dependency-gate.util";
import { ExecutionStatus } from "../entities/task-execution.entity";

/**
 * B-6（调度域审计）：依赖满足判定的单一事实源（dependency-gate.util）。
 *
 * 判定体自 TaskService.checkDependencies 原样平移——该判定此前只有依赖
 * 扇出（TaskService.trigger）一个消费方；scheduler 的 misfire 补偿经
 * enqueue 直接入队完全绕过它，FIRE_ONCE 任务在上游失败、缺口超阈时被
 * 补偿路径强行触发。抽取后两处共用（scheduler 侧补闸见
 * scheduler.service.spec 的 B-6 用例），本 spec 固化判定语义本身。
 */

const makeRepo = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
});

describe("areDependenciesSatisfied (B-6 util)", () => {
  it("无依赖（null / {}）恒满足且零查询", async () => {
    const repo = makeRepo();
    await expect(areDependenciesSatisfied(repo, null)).resolves.toBe(true);
    await expect(areDependenciesSatisfied(repo, {})).resolves.toBe(true);
    expect(repo.find).not.toHaveBeenCalled();
  });

  it("全部依赖的最新执行均为 SUCCESS 才满足", async () => {
    const repo = makeRepo();
    repo.find.mockResolvedValue([
      { taskId: "up-1", status: ExecutionStatus.SUCCESS },
      { taskId: "up-2", status: ExecutionStatus.SUCCESS },
    ]);
    await expect(
      areDependenciesSatisfied(repo, { a: "up-1", b: "up-2" }),
    ).resolves.toBe(true);
  });

  it("上游最新执行 FAILED → 不满足（misfire 补偿闸拒收的场景）", async () => {
    const repo = makeRepo();
    repo.find.mockResolvedValue([
      { taskId: "up-1", status: ExecutionStatus.FAILED },
    ]);
    await expect(areDependenciesSatisfied(repo, { a: "up-1" })).resolves.toBe(
      false,
    );
  });

  it("依赖从未运行过（无执行行）→ 不满足", async () => {
    const repo = makeRepo();
    repo.find.mockResolvedValue([]);
    repo.findOne.mockResolvedValue(null);
    await expect(areDependenciesSatisfied(repo, { a: "up-1" })).resolves.toBe(
      false,
    );
  });

  it("value 才是依赖任务 id（FIX-1.1 契约）：key 不参与判定", async () => {
    const repo = makeRepo();
    repo.find.mockResolvedValue([
      { taskId: "up-id", status: ExecutionStatus.SUCCESS },
    ]);
    await expect(
      areDependenciesSatisfied(repo, { 显示名: "up-id" }),
    ).resolves.toBe(true);
    // 查询按 value（up-id）而非 key 过滤（TypeORM In 包裹为 FindOperator）
    const findArg = repo.find.mock.calls[0][0] as {
      where: { taskId: { _value: string[] } };
    };
    expect(findArg.where.taskId._value).toEqual(["up-id"]);
  });

  it("主查询按 MAX 上限截断后，缺席依赖用定向查询兜底（截断不破坏判定）", async () => {
    const repo = makeRepo();
    // 主查询只回了 up-1 的行（up-2 被截断挤出窗口）
    repo.find.mockResolvedValue([
      { taskId: "up-1", status: ExecutionStatus.SUCCESS },
    ]);
    repo.findOne.mockResolvedValue({
      taskId: "up-2",
      status: ExecutionStatus.SUCCESS,
    });
    await expect(
      areDependenciesSatisfied(repo, { a: "up-1", b: "up-2" }),
    ).resolves.toBe(true);
    expect(repo.findOne).toHaveBeenCalledWith(
      // G2-风险 1（迁移 1790000000091）：兜底查询也带 synthetic=false——主扫描与
      // 兜底必须同口径，否则合成行会从这条后门重新成为「最新执行」。
      expect.objectContaining({
        where: { taskId: "up-2", synthetic: false },
      }),
    );
  });
});

/**
 * G6 失败边：`acceptFailure` 只对声明了 `runOnUpstreamFailure` 的任务开启。
 * 语义边界：失败终态算满足，但 PENDING/RUNNING 仍然不算（别把「还没跑完」
 * 当成「已经失败」）。
 */
describe("areDependenciesSatisfied · G6 失败边", () => {
  const execRepoOf = (rows: Array<{ taskId: string; status: string }>) =>
    ({
      find: jest.fn(async () => rows),
      findOne: jest.fn(async () => null),
    }) as never;

  it("默认（acceptFailure=false）：上游失败 → 不满足（既有语义不变）", async () => {
    const repo = execRepoOf([
      { taskId: "up-1", status: ExecutionStatus.FAILED },
    ]);
    await expect(areDependenciesSatisfied(repo, { a: "up-1" })).resolves.toBe(
      false,
    );
  });

  it("acceptFailure=true：FAILED/TIMEOUT/killed/cancelled 都算满足", async () => {
    for (const status of [
      ExecutionStatus.FAILED,
      ExecutionStatus.TIMEOUT,
      "killed",
      "cancelled",
    ]) {
      const repo = execRepoOf([{ taskId: "up-1", status }]);
      await expect(
        areDependenciesSatisfied(repo, { a: "up-1" }, { acceptFailure: true }),
      ).resolves.toBe(true);
    }
  });

  it("acceptFailure=true：RUNNING/PENDING 仍不算满足（未跑完 ≠ 失败）", async () => {
    for (const status of [ExecutionStatus.RUNNING, ExecutionStatus.PENDING]) {
      const repo = execRepoOf([{ taskId: "up-1", status }]);
      await expect(
        areDependenciesSatisfied(repo, { a: "up-1" }, { acceptFailure: true }),
      ).resolves.toBe(false);
    }
  });

  it("acceptFailure=true：多依赖里任一失败但另一个未终态 → 不满足", async () => {
    const repo = execRepoOf([
      { taskId: "up-1", status: ExecutionStatus.FAILED },
      { taskId: "up-2", status: ExecutionStatus.RUNNING },
    ]);
    await expect(
      areDependenciesSatisfied(
        repo,
        { a: "up-1", b: "up-2" },
        { acceptFailure: true },
      ),
    ).resolves.toBe(false);
  });
});

/**
 * R11 · task-45：**「本轮闸未通过」的兄弟仍按历史 SUCCESS 判定**——这是边界，不是缺陷。
 *
 * ## 为什么它是边界而不是缺陷
 *
 * R6 契约的字面语义是「**每个依赖的最新一次执行**为 SUCCESS 即满足」（见
 * dependency-gate.util 头注与迁移 1790000000048 的 FIX-1.1）。「本轮没跑」在这条
 * 契约里不是一个可观测状态：`task_executions` 里根本没有代表「这一拍」的行。
 *
 * 触发条件：A → (B, C)，C 也依赖 B；A 这一拍完成时，**B 自己的依赖闸没通过**
 * （例如 B 依赖的某个上游尚未完成）⇒ B 本拍不派、不落行 ⇒ C 的二次判定读到 B
 * 上一拍的 SUCCESS ⇒ C 被派发。
 *
 * 影响面与「为什么不能按缺陷修」：
 *  · 方向是**多跑一次**（C 提前跑了），不是漏跑；且 B 迟早会跑完并再次扇出到 C
 *    （重复派发由 10s claim 窗口 + 下游自身的 blockStrategy 收口）。
 *  · 若把语义改成「依赖本轮没跑 ⇒ 不满足」，那么 B **长期**不跑（依赖链上游挂了、
 *    被禁用、或依赖了永不满足的条件）时，C 会**永久卡死**——那是把「多跑一次」
 *    换成「永远不跑」，严格更差。
 *  · 真要做到「B 本轮没跑就不算满足」，必须能区分「B 这一轮」与「B 上一轮」，
 *    也就是批次号（见 Round 11 报告的代价评估），不属于本判定的局部改动。
 *
 * 所以本用例**钉住现状**：将来若有人改了这条语义，这里会红，改动者必须显式
 * 面对上面这份取舍，而不是静默改变 DAG 触发语义。
 */
describe("R11 · 已知边界：依赖本轮未通过闸时，仍按其历史 SUCCESS 判定", () => {
  it("依赖的最新执行是历史 SUCCESS ⇒ 判满足（即便它「这一轮」根本没被派发）", async () => {
    const repo = makeRepo();
    // 只有 B 上一拍的那条 SUCCESS；没有任何「B 本轮」的行。
    repo.find.mockResolvedValue([
      { taskId: "task-b", status: ExecutionStatus.SUCCESS },
    ]);
    await expect(areDependenciesSatisfied(repo, { B: "task-b" })).resolves.toBe(
      true,
    );
    // 单条查询即得结论：没有「本轮」这个概念可查（这就是边界的根）。
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it("反证：把那条历史 SUCCESS 换成非 SUCCESS ⇒ 判不满足（证明上一条的绿来自 SUCCESS 本身）", async () => {
    const repo = makeRepo();
    repo.find.mockResolvedValue([
      { taskId: "task-b", status: ExecutionStatus.FAILED },
    ]);
    await expect(areDependenciesSatisfied(repo, { B: "task-b" })).resolves.toBe(
      false,
    );
  });
});
