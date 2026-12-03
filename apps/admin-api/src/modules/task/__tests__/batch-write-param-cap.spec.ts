import { DataSource } from "typeorm";
import { Application } from "../../application/entities/application.entity";
import { Project } from "../../project/project.entity";
import { Task } from "../entities/task.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { claimDependencyTriggers } from "../dependency-claim.util";
import { areDependenciesSatisfiedBatch } from "../dependency-gate.util";

/**
 * R9-FIX · PG 绑定参数上限（65535）回归锁——**不需要真库**就能挡住回退。
 *
 * ## 缺陷（真 PG 集成里暴露的 P1/P2）
 *
 * 上一轮的三条批量写都用 `IN (:...ids)`，TypeORM 会把它展开成 **N 个** 绑定参数
 * （`$1, $2, … $N`）。PG 扩展协议（extended query protocol）的绑定参数个数是
 * **Int16 计数**，上限 65535（实测 65530 OK / 65534 FAIL）。越界时服务端直接拒绝
 * 整条语句——**一行都不写**，不是「变慢」：
 *   · `areDependenciesSatisfiedBatch`（P1）：参数总量 = 所有下游 × 所有依赖去重数。
 *     300 下游 × 300 依赖 = 9 万 ⇒ 大 DAG 汇合点的依赖闸整批判定失败。
 *   · `claimDependencyTriggers`（P2）：宽度 = 下游数。≥65534 个下游则扇出**永久**
 *     卡死——重放仍然越界，因为宽度由数据决定。
 *   · `expireStalePending`（P2）：宽度 = 陈旧 pending 单数 ⇒ 陈旧单永不过期，
 *     会话永久 `waiting_input`。
 *
 * ## 修法与本节断言
 *
 * `IN (:...ids)` → `= ANY(:ids::uuid[])`：整个 id 集是**一个**数组参数，参数个数
 * 与 W **无关**（claim 恒 3、gate 恒 1 / dagRunId 时恒 2）。PG 的 ScalarArrayOp 仍
 * 走同一条索引。本节用离线 TypeORM 元数据（真 QueryBuilder、不连库）断言两件事：
 *   ① 生成的 SQL 里**没有** N 个占位符（只有 1 个数组占位符）；
 *   ② 参数数组长度与 W 无关（W=300 与 W=3 一样）。
 * 反证：把任一处改回 `IN (:...ids)` ⇒ 下面每条断言立刻红（占位符变成 300 个、
 * 参数长度变成 300+）。
 */

async function offlineDataSource(): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "offline",
    password: "offline",
    database: "offline",
    // Task 有 @ManyToOne(() => Project / "Application") ⇒ 元数据构建要求同批在场。
    entities: [Task, TaskExecution, Project, Application],
    synchronize: false,
    logging: false,
  });
  await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return ds;
}

/** 截获链式 QueryBuilder 真正会发给 PG 的 SQL 与参数。 */
function capturingRepo(
  ds: DataSource,
  entity: typeof Task | typeof TaskExecution,
  alias: string,
  terminal: "execute" | "getMany",
) {
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  const chain = [
    "update",
    "select",
    "distinctOn",
    "where",
    "andWhere",
    "orderBy",
    "addOrderBy",
    "set",
    "returning",
  ];
  const repo = {
    createQueryBuilder: jest.fn(() => {
      let real: any = ds.createQueryBuilder(entity as never, alias);
      const proxy: Record<string, unknown> = {};
      for (const m of chain) {
        proxy[m] = (...args: unknown[]) => {
          const next = real[m](...args);
          if (next && typeof next === "object") real = next;
          return proxy;
        };
      }
      proxy[terminal] = async () => {
        const [sql, params] = real.getQueryAndParameters();
        captured.push({ sql, params: params as unknown[] });
        return terminal === "execute" ? { affected: 0, raw: [] } : [];
      };
      return proxy;
    }),
  };
  return { repo, captured };
}

/** SQL 里 `$n` 占位符的最大序号（= 绑定参数个数）。 */
function maxPlaceholder(sql: string): number {
  const matches = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  return matches.length === 0 ? 0 : Math.max(...matches);
}

const UUID = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("R9-FIX · claimDependencyTriggers：参数个数与扇出宽度无关", () => {
  it("W=3 ⇒ 3 个参数（SET + ids 数组 + windowStart），ids 是单个数组", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(ds, Task, "Task", "execute");
    await claimDependencyTriggers(
      repo as never,
      [UUID(1), UUID(2), UUID(3)],
      10_000,
    );
    expect(captured).toHaveLength(1);
    expect(captured[0].params).toHaveLength(3);
    expect(captured[0].params[1]).toEqual([UUID(1), UUID(2), UUID(3)]);
    expect(maxPlaceholder(captured[0].sql)).toBe(3);
    expect(captured[0].sql).toContain('"id" = ANY($2::uuid[])');
    // 旧实现 `IN (:...ids)` 的指纹：绝不能出现 `"id" IN (`
    expect(captured[0].sql).not.toMatch(/"id"\s+IN\s*\(/);
  });

  it("W=300 ⇒ **仍然** 3 个参数（旧实现是 302 个）", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(ds, Task, "Task", "execute");
    const ids = Array.from({ length: 300 }, (_, i) => UUID(i + 1));
    await claimDependencyTriggers(repo as never, ids, 10_000);
    expect(captured[0].params).toHaveLength(3);
    expect(captured[0].params[1]).toHaveLength(300);
    expect(maxPlaceholder(captured[0].sql)).toBe(3);
  });

  it("W=70000（远超 PG 上限）⇒ 仍是 3 个参数：单数组不会触发 65535 上限", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(ds, Task, "Task", "execute");
    const ids = Array.from({ length: 70_000 }, (_, i) => UUID(i + 1));
    await claimDependencyTriggers(repo as never, ids, 10_000);
    // 反证：旧实现这里会是 70002 个占位符 ⇒ PG 直接拒绝整批（一行都不写）。
    expect(maxPlaceholder(captured[0].sql)).toBe(3);
    expect(captured[0].params).toHaveLength(3);
  });
});

describe("R9-FIX · areDependenciesSatisfiedBatch：参数个数 = 1（不是 下游×依赖）", () => {
  it("W=300 × 300 依赖 = 9 万个 id ⇒ 每条语句仍只有 1 个数组参数（R9 起按 2 万分批）", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(
      ds,
      TaskExecution,
      "dep",
      "getMany",
    );
    // 每个下游依赖 300 个不同上游 ⇒ 去重后 9 万个 id（真实 DAG 汇合点形态）。
    const tasks = Array.from({ length: 300 }, (_, i) => ({
      id: UUID(900_000 + i),
      dependencies: Object.fromEntries(
        Array.from({ length: 300 }, (_, j) => [`d${j}`, UUID(i * 300 + j + 1)]),
      ),
    }));
    const warns: string[] = [];
    await areDependenciesSatisfiedBatch(repo as never, tasks, {
      logger: { warn: (m) => warns.push(m) },
    });

    // R9 · task-36：9 万 > MAX_DEP_IDS_PER_STATEMENT(2 万) ⇒ 5 条语句（不再是一条）。
    // 关键不变量**逐条不变**：每条语句的参数个数仍是 1（单数组），与 id 数无关。
    expect(captured).toHaveLength(5);
    for (const c of captured) {
      // 旧实现：每个 id 一个占位符 ⇒ 单条语句 2 万个占位符 / 整批 9 万个 ⇒ PG 拒绝。
      expect(maxPlaceholder(c.sql)).toBe(1);
      expect(c.params).toHaveLength(1);
      expect(c.sql).toContain("= ANY($1::uuid[])");
      expect(c.sql).not.toMatch(/"taskId"\s+IN\s*\(/);
      expect((c.params[0] as string[]).length).toBeLessThanOrEqual(20_000);
    }
    // 分片互不相交且并集 = 全部 9 万个 id（没有截断、没有重复）。
    const flat = captured.flatMap((c) => c.params[0] as string[]);
    expect(flat).toHaveLength(90_000);
    expect(new Set(flat).size).toBe(90_000);
    // **分批必须可见**：恰好一条 warn，且带总数 / 批数（静默分批 = 静默截断）。
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/90000 distinct dependency ids/);
    expect(warns[0]).toMatch(/5 batched DISTINCT ON queries/);
  });

  it("R9 · 未超阈值时**零** warn、单条语句（分批不改变小 DAG 的行为）", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(
      ds,
      TaskExecution,
      "dep",
      "getMany",
    );
    const tasks = Array.from({ length: 30 }, (_, i) => ({
      id: UUID(700_000 + i),
      dependencies: { up: UUID(i + 1) },
    }));
    const warns: string[] = [];
    await areDependenciesSatisfiedBatch(repo as never, tasks, {
      logger: { warn: (m) => warns.push(m) },
    });
    expect(captured).toHaveLength(1);
    expect(warns).toEqual([]);
  });

  it("dagRunId 分支 ⇒ 每条语句 2 个参数（ids 数组 + dagRunId），与 W 无关", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingRepo(
      ds,
      TaskExecution,
      "dep",
      "getMany",
    );
    const tasks = Array.from({ length: 300 }, (_, i) => ({
      id: UUID(800_000 + i),
      dependencies: { up: UUID(i + 1) },
    }));
    await areDependenciesSatisfiedBatch(repo as never, tasks, {
      dagRunId: "run-A",
    });
    // 两条语句：① 最新真实执行 ② 最新同批次执行；各自参数个数恒定。
    expect(captured).toHaveLength(2);
    expect(maxPlaceholder(captured[0].sql)).toBe(1);
    expect(maxPlaceholder(captured[1].sql)).toBe(2);
    expect(captured[1].params).toEqual([expect.any(Array), "run-A"]);
  });
});
