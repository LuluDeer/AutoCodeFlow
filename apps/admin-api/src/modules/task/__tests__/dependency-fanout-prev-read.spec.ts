/**
 * R15 · task-58 —— prev lastTriggerTime 批读（扩宽 id 集 + 参数上限兜底）。
 *
 * ## 为什么单独一个文件
 *
 * `loadPrevLastTriggerTimes` 是「跨实例观测不新增语句」这条结论的**唯一落点**：
 * R14 判定「补它需要一条新 SELECT」，R15 复用的就是这条**本来就发**的语句。
 * 只要它的 id 集仍包含「下游 ∪ 依赖」，且默认场景仍只发 1 条语句，R7 的
 * 「扇出不涨语句数」就成立。这两件事必须被独立钉住——否则将来有人「顺手」
 * 改成两次查询，跨实例观测会悄悄退化回 R14 的代价，而 fanout 语句数用例
 * （只数总数）不敏感。
 *
 * ## 覆盖
 *
 * ① 默认（W≤几百）：**1 条**语句，返回下游 ∪ 依赖的全部行；
 * ② 超过 `MAX_PREV_READ_IDS_PER_STATEMENT`：分批 + **一条** warn（可见降级），合并结果等价；
 * ③ 空输入：**0 条**语句（与旧实现的 `dependentTasks.length ? … : []` 逐字一致）；
 * ④ 反证：把 `collectFanoutWatchIds` 换回「只下游自己」⇒ 依赖行缺失 ⇒ ① 红。
 */
import { loadPrevLastTriggerTimes } from "../dependency-fanout-prev-read.util";
import { MAX_PREV_READ_IDS_PER_STATEMENT } from "../dependency-fanout-prev-read.util";

interface Call {
  ids: string[];
}

function makeRepo(rows: Map<string, Date | null>) {
  const calls: Call[] = [];
  return {
    calls,
    find: jest.fn(async (opts: unknown) => {
      const ids: string[] =
        ((opts as { where?: { id?: { _value?: string[] } } }).where?.id
          ?._value as string[] | undefined) ?? [];
      calls.push({ ids });
      return ids.map((id) => ({ id, lastTriggerTime: rows.get(id) ?? null }));
    }),
  };
}

const makeLogger = () => {
  const warns: string[] = [];
  return { warns, warn: (m: string) => warns.push(m) };
};

describe("R15 · task-58 prev 批读：默认 1 条语句，id 集 = 下游 ∪ 依赖", () => {
  it("W=2、各 1 依赖 ⇒ 1 条语句，返回 4 行（2 下游 + 2 依赖）", async () => {
    const rows = new Map<string, Date | null>([
      ["d1", null],
      ["d2", new Date("2026-01-01T00:00:00Z")],
      ["b", new Date("2026-01-02T00:00:00Z")],
      ["c", null],
    ]);
    const repo = makeRepo(rows);
    const logger = makeLogger();

    const map = await loadPrevLastTriggerTimes(
      repo as never,
      [
        { id: "d1", dependencies: { B: "b" } },
        { id: "d2", dependencies: { C: "c" } },
      ] as never,
      logger,
    );

    expect(repo.calls).toHaveLength(1);
    expect(repo.calls[0].ids.sort()).toEqual(["b", "c", "d1", "d2"]);
    // 依赖行必须真的回得来（跨实例判据的数据来源）。
    expect(map.get("b")?.lastTriggerTime).toEqual(
      new Date("2026-01-02T00:00:00Z"),
    );
    expect(map.get("d2")?.lastTriggerTime).toEqual(
      new Date("2026-01-01T00:00:00Z"),
    );
    expect(logger.warns).toEqual([]);
  });

  it("空下游 ⇒ **0 条**语句（与旧实现的空数组短路逐字一致）", async () => {
    const repo = makeRepo(new Map());
    const logger = makeLogger();
    const map = await loadPrevLastTriggerTimes(repo as never, [], logger);
    expect(map.size).toBe(0);
    expect(repo.calls).toHaveLength(0);
    expect(logger.warns).toEqual([]);
  });
});

describe("R15 · task-58 prev 批读：参数上限兜底（PG 绑定参数 65535）", () => {
  it(`超过 ${MAX_PREV_READ_IDS_PER_STATEMENT} 个 id ⇒ 分批 + 一条 warn，结果合并等价`, async () => {
    // 造 20001 个下游（无依赖）⇒ 刚好两片。
    const tasks = Array.from(
      { length: MAX_PREV_READ_IDS_PER_STATEMENT + 1 },
      (_, i) => ({ id: `t-${i}`, dependencies: {} }),
    );
    const rows = new Map<string, Date | null>(tasks.map((t) => [t.id, null]));
    const repo = makeRepo(rows);
    const logger = makeLogger();

    const map = await loadPrevLastTriggerTimes(
      repo as never,
      tasks as never,
      logger,
    );

    expect(repo.calls).toHaveLength(2);
    expect(repo.calls[0].ids).toHaveLength(MAX_PREV_READ_IDS_PER_STATEMENT);
    expect(repo.calls[1].ids).toHaveLength(1);
    expect(map.size).toBe(MAX_PREV_READ_IDS_PER_STATEMENT + 1);
    expect(logger.warns).toHaveLength(1);
    expect(logger.warns[0]).toContain("R15 prev lastTriggerTime read");
    expect(logger.warns[0]).toContain("2 batched reads");
  });

  it("反证：id 集只取下游（旧 R14 形态）⇒ 依赖行读不到 —— 跨实例判据的数据源就断了", async () => {
    const rows = new Map<string, Date | null>([
      ["d", null],
      ["b", new Date("2026-01-02T00:00:00Z")],
    ]);
    const repo = makeRepo(rows);
    const logger = makeLogger();

    const map = await loadPrevLastTriggerTimes(
      repo as never,
      [{ id: "d", dependencies: { B: "b" } }] as never,
      logger,
    );
    // 真正的实现含依赖 ⇒ 读得到。
    expect(map.get("b")).toBeDefined();

    // 等价于删掉扩宽（只查下游）：同一份数据里 b 不在返回集合中。
    const onlyDownstream = await repo.find({
      where: { id: { _value: ["d"] } },
      select: { id: true, lastTriggerTime: true },
    });
    expect((onlyDownstream as { id: string }[]).some((r) => r.id === "b")).toBe(
      false,
    );
  });
});
