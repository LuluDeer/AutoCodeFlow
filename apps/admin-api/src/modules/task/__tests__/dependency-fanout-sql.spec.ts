import { DataSource } from "typeorm";
import { claimDependencyTriggers } from "../dependency-claim.util";
import { areDependenciesSatisfiedBatch } from "../dependency-gate.util";
import { Project } from "../../project/project.entity";
import { Application } from "../../application/entities/application.entity";
import { Task } from "../entities/task.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { ExecutionStatus } from "../entities/task-execution.entity";

/**
 * Round 7 · task-31 ①：两条新 SQL 的**全文形态**断言（离线 TypeORM 元数据，不连库）。
 *
 * 为什么要钉 SQL 文本而不是只数语句数：语句数只证明「合并了」，不证明合并后的
 * 语句**真的带上了那几条判据**。本仓的先例是
 * `scheduler.service.finalization-guard.spec.ts`（`expect(sql).toContain(...)`）
 * 与 `application-list-query-pushdown.spec.ts`（离线 `getQueryAndParameters()`）。
 * 这里照后者：用真实 Select/UpdateQueryBuilder 生成 PG 真正会收到的 SQL。
 */

async function offlineDataSource(): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "offline",
    password: "offline",
    database: "offline",
    // Task 有 @ManyToOne(() => Project) ⇒ 元数据构建要求 Project 同批在场
    // （否则 EntityMetadataBuilder 报 "Entity metadata for Task#project was not found"）。
    entities: [Task, TaskExecution, Project, Application],
    synchronize: false,
    logging: false,
  });
  await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return ds;
}

/**
 * 把真实 QB 的链式方法转发出去，并在终端方法上截获 SQL。
 *
 * `update(...)` 会返回**另一个** builder（UpdateQueryBuilder），所以每次转发后
 * 都把当前 builder 换成返回值——这样 `createQueryBuilder().update(X).set(...)`
 * 与 `createQueryBuilder().select(...)` 两条链都能落到同一个截获点。
 */
function capturingTaskRepo(
  ds: DataSource,
  terminal: "execute" | "getMany",
  entity: typeof Task | typeof TaskExecution = Task,
  alias = "Task",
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
          // QueryBuilder 的方法都返回 this（或新的 builder）——换成它，
          // 否则 update() 之后的 set/where 会打到旧的 Select 上。
          if (next && typeof next === "object") real = next;
          return proxy;
        };
      }
      proxy[terminal] = async () => {
        const [sql, params] = real.getQueryAndParameters();
        captured.push({ sql, params: params as unknown[] });
        return terminal === "execute"
          ? { affected: 1, raw: [{ id: "t-1" }] }
          : [];
      };
      return proxy;
    }),
  };
  return { repo, captured };
}

describe("R7 task-31① · 批量 claim 的 SQL 形态（离线元数据）", () => {
  it("一条 UPDATE：id = ANY(array) + 窗口谓词 + SET lastTriggerTime + RETURNING id", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingTaskRepo(ds, "execute");

    const result = await claimDependencyTriggers(
      repo as never,
      ["t-1", "t-2", "t-3"],
      10_000,
    );

    expect(captured).toHaveLength(1);
    const { sql } = captured[0];
    const flat = sql.replace(/\s+/g, " ");
    // 表名与 SET 列
    expect(flat).toContain('UPDATE "tasks"');
    expect(flat).toContain('SET "lastTriggerTime" = $1');
    // 批量谓词：一条语句覆盖整批 id（不是逐行 id = $n）
    // R9-FIX：单数组参数（不是 N 个占位符）——参数个数与 W 无关。
    expect(flat).toContain('"id" = ANY($2::uuid[])');
    // 去重窗口判据原样保留（谁抢到谁派的核心）
    expect(flat).toContain(
      '("lastTriggerTime" IS NULL OR "lastTriggerTime" < $3)',
    );
    // RETURNING：批量 claim 靠它认出赢家集
    expect(flat).toContain('RETURNING "id"');
    // R9-FIX 的**参数个数**断言（不需要真库就能挡住回退）：
    // SET 值 + ids 数组 + windowStart = 3 个参数，**与批宽 W 无关**。
    // 旧实现 `IN (:...ids)` 在 W=3 时是 5 个（SET + 3 个 id + windowStart）。
    expect(captured[0].params).toHaveLength(3);
    // 且 ids 是**一个**数组参数（不是 3 个标量）——这条挡住「改回展开」。
    expect(captured[0].params[1]).toEqual(["t-1", "t-2", "t-3"]);
    expect(result.claimedIds).toEqual(new Set(["t-1"]));
  });

  it("空 id 集 ⇒ 零语句（W=0 不产生 `IN ()` 空更新）", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingTaskRepo(ds, "execute");
    const result = await claimDependencyTriggers(repo as never, [], 10_000);
    expect(captured).toHaveLength(0);
    expect(result.claimedIds.size).toBe(0);
  });
});

describe("R7 task-31① · 批量依赖闸的 SQL 形态（离线元数据）", () => {
  it("一条 SELECT：DISTINCT ON (taskId) + synthetic=false + (createdAt,id) 倒序", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingTaskRepo(
      ds,
      "getMany",
      TaskExecution,
      "dep",
    );

    await areDependenciesSatisfiedBatch(repo as never, [
      { id: "t-down", dependencies: { up: "up-1", other: "up-2" } },
    ]);

    expect(captured).toHaveLength(1);
    const flat = captured[0].sql.replace(/\s+/g, " ");
    expect(flat).toContain('DISTINCT ON ("dep"."taskId")');
    expect(flat).toContain('"dep"."synthetic" = false');
    // R9-FIX：单数组参数
    expect(flat).toContain('"dep"."taskId" = ANY($1::uuid[])');
    // 决胜键：createdAt DESC 之后必须有 id DESC（并列时行为确定）。
    // ORDER BY 里用的是投影别名（TypeORM 对显式 select 列加 `<alias>_<col>` 别名）。
    expect(flat).toContain('"dep_createdAt" DESC');
    expect(flat).toContain('"dep_id" DESC');
    // 旧实现的 500 行窗口不再存在（批读没有 LIMIT）
    expect(flat).not.toContain("LIMIT");
    // 行集口径与旧 checkDependencies 一致：task_executions 无软删列，故 SQL 里
    // 不该出现任何 deletedAt 谓词（旧 Repository.find 同样没有）。
    expect(flat).not.toContain("deletedAt");
  });

  it("dagRunId 选项：追加同批次谓词（params->>'_dagRunId' = $n），仍是一条语句", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingTaskRepo(
      ds,
      "getMany",
      TaskExecution,
      "dep",
    );

    await areDependenciesSatisfiedBatch(
      repo as never,
      [{ id: "t-down", dependencies: { up: "up-1" } }],
      { dagRunId: "run-A" },
    );

    // 固定两条：①「每个依赖的最新真实执行」②「每个依赖的最新同批次执行」。
    // 二者都是整批一条，与 W 无关；dagRunId 缺省时第②条不发（见上一条用例）。
    expect(captured).toHaveLength(2);
    const flat = captured[1].sql.replace(/\s+/g, " ");
    expect(flat).toContain("->> '_dagRunId'");
    expect(flat).toContain("= $2");
    // R9-FIX：ids 仍是**一个**数组参数，dagRunId 一个 ⇒ 参数恒为 2 个。
    expect(captured[1].params).toEqual([["up-1"], "run-A"]);
  });
});

/**
 * 批量依赖闸与单任务闸的**判定等价**：同一批「每个依赖的最新执行」行集，
 * 两条路径必须给出逐任务相同的结论（这是批读可以替换逐读的唯一依据）。
 */
describe("R7 task-31① · 批读闸与逐任务闸判定等价（同一行集）", () => {
  const scenarios: Array<{
    name: string;
    deps: Record<string, string>;
    latest: Array<{ taskId: string; status: string }>;
    acceptFailure?: boolean;
    expected: boolean;
  }> = [
    {
      name: "单依赖 SUCCESS",
      deps: { up: "up-1" },
      latest: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      expected: true,
    },
    {
      name: "单依赖 FAILED（默认不满足）",
      deps: { up: "up-1" },
      latest: [{ taskId: "up-1", status: ExecutionStatus.FAILED }],
      expected: false,
    },
    {
      name: "单依赖 FAILED + acceptFailure",
      deps: { up: "up-1" },
      latest: [{ taskId: "up-1", status: ExecutionStatus.FAILED }],
      acceptFailure: true,
      expected: true,
    },
    {
      name: "依赖从未执行",
      deps: { up: "up-1" },
      latest: [],
      expected: false,
    },
    {
      name: "多依赖其一 RUNNING",
      deps: { a: "up-1", b: "up-2" },
      latest: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "up-2", status: ExecutionStatus.RUNNING },
      ],
      expected: false,
    },
  ];

  for (const scenario of scenarios) {
    it(scenario.name, async () => {
      const { areDependenciesSatisfied } =
        await import("../dependency-gate.util");
      // 逐任务路径的仓储替身（find + findOne）
      const perTaskRepo = {
        find: jest.fn(async () => scenario.latest),
        findOne: jest.fn(async () => null),
      };
      const perTask = await areDependenciesSatisfied(
        perTaskRepo as never,
        scenario.deps,
        scenario.acceptFailure ? { acceptFailure: true } : {},
      );

      // 批读路径：同一行集塞进 DISTINCT ON 的返回
      const batchRepo = {
        find: jest.fn(async () => scenario.latest),
        findOne: jest.fn(async () => null),
        createQueryBuilder: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          distinctOn: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          addOrderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn(async () => scenario.latest),
        })),
      };
      const batch = await areDependenciesSatisfiedBatch(batchRepo as never, [
        {
          id: "t-down",
          dependencies: scenario.deps,
          acceptFailure: scenario.acceptFailure === true,
        },
      ]);

      expect(batch.get("t-down")).toBe(perTask);
      expect(batch.get("t-down")).toBe(scenario.expected);
    });
  }
});

/**
 * R7 · task-31①：闸门 SQL 形态（从 task.service.spec 迁出，避免把那个已签在
 * source-size-baseline 上的大文件继续撑大）。
 */
describe("R7 task-31① · 闸门是一条 DISTINCT ON 批读（不再有 500 行窗口 / 逐依赖兜底）", () => {
  it("一条 SELECT：DISTINCT ON + synthetic=false + 无 LIMIT", async () => {
    const ds = await offlineDataSource();
    const { repo, captured } = capturingTaskRepo(
      ds,
      "getMany",
      TaskExecution,
      "dep",
    );
    await areDependenciesSatisfiedBatch(repo as never, [
      { id: "t-downstream", dependencies: { up: "t-upstream" } },
    ]);
    expect(captured).toHaveLength(1);
    const flat = captured[0].sql.replace(/\s+/g, " ");
    expect(flat).toContain('DISTINCT ON ("dep"."taskId")');
    expect(flat).toContain('"dep"."taskId" = ANY($1::uuid[])');
    expect(flat).not.toContain("LIMIT");
  });
});
