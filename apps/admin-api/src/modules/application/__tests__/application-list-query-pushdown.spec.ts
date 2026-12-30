import { DataSource } from "typeorm";
import { Application } from "../entities/application.entity";
import { AppDeployment } from "../entities/app-deployment.entity";
import { Task } from "../../task/entities/task.entity";
import { Project } from "../../project/project.entity";
import { ApplicationService } from "../application.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  AppRow,
  DeploymentRow,
  QueryRecorder,
  appEntityMetadata,
  makeQueryBuilderFake,
  newRecorder,
} from "./list-query-fixture";

/**
 * R1（api-runtime-round2）验收：`GET /applications` 的列投影 + 可见性下推。
 *
 * 覆盖级别（对外汇报时必须标明）：
 *   · 「一条查询 / 零部署全表读」「投影列」「可见集合对拍」= 内存替身
 *     （QueryBuilder 替身按生产代码真实发出的 SQL 形态求值，未识别形态直接抛错）；
 *   · 「TypeORM 真正会发的 SQL 全文」= 离线元数据生成（`buildMetadatas`，
 *     **不连 PG**）。SQL 在真 PG 上的执行计划/语义**未在本环境验证**——本机无库，
 *     与审计报告同一披露口径（见 docs/archive/audits/2026-12-01-optimization/api-runtime-round2.md）。
 */

const ADMIN = { id: 1, role: UserRole.ADMIN } as any;
const USER = { id: 7, role: UserRole.USER } as any;
const USER_2DEVS = { id: 8, role: UserRole.USER } as any;

const APPS: AppRow[] = [
  { id: "own", name: "own-app", projectId: "P1", createdAt: "2026-01-05" },
  {
    id: "foreign",
    name: "foreign-app",
    projectId: "P1",
    createdAt: "2026-01-04",
  },
  {
    id: "public",
    name: "public-app",
    projectId: "P2",
    createdAt: "2026-01-03",
  },
  {
    id: "default-app",
    name: "default-app",
    projectId: null,
    createdAt: "2026-01-02",
  },
  {
    id: "two-dev",
    name: "two-dev-app",
    projectId: "P2",
    createdAt: "2026-01-01",
  },
  {
    id: "orphan",
    name: "orphan-app",
    projectId: null,
    createdAt: "2025-12-31",
  },
];

const DEPLOYMENTS: DeploymentRow[] = [
  { applicationId: "own", executorId: "dev-me" },
  { applicationId: "foreign", executorId: "dev-other" },
  // executorId=null 的历史行：不算任何人的设备，但让所属应用成为「有部署」。
  { applicationId: "orphan", executorId: null },
  { applicationId: "two-dev", executorId: "dev-me" },
  { applicationId: "two-dev", executorId: "dev-other" },
];

/**
 * 旧实现（round6 `filterByBoundDevice` + 全表读）的**逐字复刻**，只作为对拍
 * oracle 留在测试里：它已经从生产代码删除，正是为了证明「下推成 SQL 之后可见
 * 集合一字不变」。改动它 = 改动被验证的规格，务必先改生产代码再改这里。
 */
function legacyVisibleIds(
  apps: AppRow[],
  deployments: DeploymentRow[],
  executorIds: string[],
): string[] {
  const onOwnDevice = new Set<string>();
  const hasAnyDeployment = new Set<string>();
  for (const d of deployments) {
    if (!d.applicationId) continue;
    hasAnyDeployment.add(d.applicationId);
    if (d.executorId && executorIds.includes(d.executorId)) {
      onOwnDevice.add(d.applicationId);
    }
  }
  return apps
    .filter((row) => onOwnDevice.has(row.id) || !hasAnyDeployment.has(row.id))
    .map((row) => row.id);
}

function build(opts?: {
  apps?: AppRow[];
  deployments?: DeploymentRow[];
  bound?: Record<number, string[]>;
  recorder?: QueryRecorder;
  manifestTasks?: Record<string, unknown>;
}) {
  const apps = opts?.apps ?? APPS;
  const deployments = opts?.deployments ?? DEPLOYMENTS;
  const fake = makeQueryBuilderFake({
    apps,
    deployments,
    recorder: opts?.recorder ?? newRecorder(),
    manifestTasks: opts?.manifestTasks,
  });
  const deploymentFind = jest.fn(async () =>
    deployments.map((d) => ({ ...d })),
  );
  const appRepo = {
    metadata: appEntityMetadata,
    createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
    // 旧实现走 find；新实现不该再碰它。留着 jest.fn 专门钉「没被调用」。
    find: jest.fn(async () => apps.map((a) => ({ ...a }))),
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        apps.find((a) => a.id === where.id) ?? null,
    ),
  };
  const bound = opts?.bound ?? { 7: ["dev-me"], 8: ["dev-me", "dev-other"] };
  const bindings = {
    listBoundExecutorIds: jest.fn(
      async (userId: number) => bound[userId] ?? [],
    ),
  };
  const svc = new ApplicationService(
    appRepo as any,
    { get: jest.fn() } as any,
    { analyzeAppHealth: jest.fn() } as any,
    {
      deploymentRepo: { find: deploymentFind } as any,
      bindings: bindings as any,
    },
  );
  return { svc, appRepo, deploymentFind, fake, bindings };
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

describe("R1 GET /applications — 查询条数与可见性下推（(a)）", () => {
  it("a① 非管理员：应用查询 1 条 + 部署表零查询（旧实现为 2 条）", async () => {
    const { svc, deploymentFind, fake } = build();
    await svc.findAll(undefined, USER);
    // 1 条查询：一次 createQueryBuilder + 一次终端求值。
    expect(fake.recorder.builders).toBe(1);
    expect(fake.recorder.terminal).toBe(1);
    // 0 条部署全表读：旧实现这里会 repo.find({select:{applicationId,executorId}})。
    expect(deploymentFind).not.toHaveBeenCalled();
    // 这条查询确实是「应用表 + EXISTS 子查询」，不是应用表 + 部署表两次读。
    const [query] = fake.recorder.queries;
    expect(query.wheres.map((w) => w.sql).join(" ")).toContain(
      "app_deployments",
    );
    expect(query.wheres[0].params).toEqual({
      executorIds: ["dev-me"],
      __shareUserId: USER.id,
    });
  });

  it("a② 计数口径自校准：旧实现（复刻 oracle）同样是 1 应用 + 1 部署全表 = 2 条", async () => {
    const { appRepo, deploymentFind, fake } = build();
    // 旧实现：find 一次全量应用 + find 一次全表部署。用同一套替身复跑，证明
    // 上面「1 条」的计数不是把查询数漏算成 0。
    await appRepo.find();
    await deploymentFind();
    expect(appRepo.find).toHaveBeenCalledTimes(1);
    expect(deploymentFind).toHaveBeenCalledTimes(1);
    expect(fake.recorder.builders).toBe(0);
  });

  it("a③ 可见集合与旧内存实现逐字相同（同一夹具对拍，含 0 台/2 台绑定）", async () => {
    const cases: Array<[string, unknown, Record<number, string[]>, string[]]> =
      [
        // ADMIN/无 user 的旧路径是「零过滤」（executorIds === null），oracle 用全量。
        ["ADMIN（不过滤）", ADMIN, {}, APPS.map((a) => a.id)],
        [
          "USER(1 台)",
          USER,
          { 7: ["dev-me"] },
          legacyVisibleIds(APPS, DEPLOYMENTS, ["dev-me"]),
        ],
        [
          "USER(2 台)",
          USER_2DEVS,
          { 8: ["dev-me", "dev-other"] },
          legacyVisibleIds(APPS, DEPLOYMENTS, ["dev-me", "dev-other"]),
        ],
        [
          "USER(0 台)",
          USER,
          { 7: [] },
          legacyVisibleIds(APPS, DEPLOYMENTS, []),
        ],
        [
          "USER(未知设备)",
          USER,
          { 7: ["dev-nobody"] },
          legacyVisibleIds(APPS, DEPLOYMENTS, ["dev-nobody"]),
        ],
      ];
    for (const [label, user, boundMap, expected] of cases) {
      const { svc } = build({ bound: boundMap });
      const actual = ids(await svc.findAll(undefined, user as never));
      expect(`${label}: ${actual.join(",")}`).toBe(
        `${label}: ${[...expected].sort().join(",")}`,
      );
    }
  });

  it("a④ 非管理员 projectId 过滤 = 旧实现的交集语义（不是并集）", async () => {
    const { svc } = build();
    const visible = legacyVisibleIds(APPS, DEPLOYMENTS, ["dev-me"]);
    const expectedP1 = APPS.filter(
      (a) => visible.includes(a.id) && a.projectId === "P1",
    ).map((a) => a.id);
    expect(ids(await svc.findAll("P1", USER))).toEqual([...expectedP1].sort());
    const expectedDefault = APPS.filter(
      (a) =>
        visible.includes(a.id) &&
        (a.projectId == null ||
          a.projectId === "00000000-0000-0000-0000-000000000001"),
    ).map((a) => a.id);
    expect(ids(await svc.findAll("default", USER))).toEqual(
      [...expectedDefault].sort(),
    );
  });

  it("a⑤ 管理员/无 user 走同一条查询形状，但**不带**可见性谓词", async () => {
    const { svc, fake } = build();
    await svc.findAll(undefined, ADMIN);
    expect(fake.recorder.builders).toBe(1);
    expect(fake.lastQuery().wheres).toEqual([]);
    const idsAll = ids(await svc.findAll(undefined));
    expect(idsAll).toEqual(APPS.map((a) => a.id).sort());
  });
});

describe("R1 GET /applications — 投影与响应形状（(b)）", () => {
  const HEAVY = ["manifest", "env", "webhookSecret"];

  it("b① 投影 = 实体全列减去 manifest/env/webhookSecret（新增列默认在列）", async () => {
    const { svc, fake } = build();
    await svc.findAll(undefined, ADMIN);
    const expected = appEntityMetadata.columns
      .filter((c) => c.isSelect && !HEAVY.includes(c.propertyName))
      .map((c) => c.propertyName);
    expect(fake.lastQuery().projected).toEqual(expected);
    // 前端链路真正消费的字段必须在列（任务表单的 runtime 是必填项来源）。
    for (const col of [
      "id",
      "name",
      "runtime",
      "version",
      "description",
      "status",
      "projectId",
      "mutexGroupId",
      "approvalRequired",
      "gitRepo",
      "createdAt",
    ]) {
      expect(expected).toContain(col);
    }
    for (const heavy of HEAVY) expect(expected).not.toContain(heavy);
  });

  it("b② 响应仍为数组；行内不带 env，manifest 只回 {tasks}", async () => {
    const tasks = [{ id: "t1" }, { id: "t2" }];
    const { svc } = build({ manifestTasks: { own: tasks } });
    const rows = await svc.findAll(undefined, ADMIN);
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBe(APPS.length);
    const own = rows.find((r) => r.id === "own") as unknown as Record<
      string,
      unknown
    >;
    expect(own.env).toBeUndefined();
    expect(own.manifest).toEqual({ tasks });
    // 无 manifest.tasks 的应用：manifest 为 null（旧响应里该字段本就可为 null；
    // 前端唯一消费点 app?.manifest?.tasks 两种形态都取不到值）。
    const publicRow = rows.find((r) => r.id === "public") as unknown as Record<
      string,
      unknown
    >;
    expect(publicRow.manifest).toBeNull();
  });

  it("b③ orderBy=createdAt DESC + take(501)（500 行上限 + 1 行截断探测）", async () => {
    // R1-2：对外上限仍是 500 行；查询取 501 是为了**判定**触顶（501 行 ⇒ 截到
    // 500 + truncated；恰 500 行 ⇒ 全量、不算截断）。见 findAllWithTruncation。
    const { svc, fake } = build();
    await svc.findAll(undefined, ADMIN);
    expect(fake.lastQuery().orderBy).toEqual(["app.createdAt:DESC"]);
    expect(fake.lastQuery().take).toEqual([501]);
    expect(fake.lastQuery().rowIds).toEqual(
      [...APPS]
        .sort((a, b) =>
          String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
        )
        .map((a) => a.id),
    );
  });

  it("b④ 上限真的生效：600 行夹具只回 500 行", async () => {
    const many: AppRow[] = Array.from({ length: 600 }, (_, i) => ({
      id: `app-${String(i).padStart(3, "0")}`,
      name: `app-${i}`,
      createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}`,
    }));
    const { svc, fake } = build({ apps: many, deployments: [] });
    const rows = await svc.findAll(undefined, USER);
    expect(rows.length).toBe(500);
    // 探测行只用于判定，不进返回集（截断元数据见 application-list-truncated.spec.ts）。
    expect(fake.lastQuery().take).toEqual([501]);
  });
});

/**
 * 离线 TypeORM 元数据（**不连库**）：只为拿到「生产代码这条查询真正会发给 PG 的
 * SQL」。链式方法全部转发给真实 SelectQueryBuilder，终端方法返回夹具行而不执行。
 */
async function offlineDataSource(): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "offline",
    password: "offline",
    database: "offline",
    entities: [Application, AppDeployment, Task, Project],
    synchronize: false,
    logging: false,
  });
  await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return ds;
}

const CHAIN = ["select", "addSelect", "where", "andWhere", "orderBy", "take"];

function sqlCapturingRepo(ds: DataSource, rows: AppRow[]) {
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  let projected: string[] = [];
  const repo = {
    metadata: ds.getMetadata(Application),
    createQueryBuilder: jest.fn((alias: string) => {
      const real = ds.createQueryBuilder(Application, alias);
      projected = [];
      const proxy: Record<string, unknown> = {};
      for (const m of CHAIN) {
        proxy[m] = (...args: unknown[]) => {
          if (m === "select") projected.push(...(args[0] as string[]));
          (real as any)[m](...args);
          return proxy;
        };
      }
      proxy.getRawAndEntities = async () => {
        const [sql, params] = real.getQueryAndParameters();
        captured.push({ sql, params: params as unknown[] });
        return {
          entities: rows.map((r) => {
            const out: Record<string, unknown> = {};
            for (const sel of projected)
              out[sel.replace(/^app\./, "")] = r[sel];
            return out;
          }),
          raw: rows.map((r) => ({ manifest_tasks: r.__tasks ?? null })),
        };
      };
      return proxy;
    }),
    find: jest.fn(async () => rows),
    findOne: jest.fn(
      async ({ where }: { where: { id: string } }) =>
        rows.find((r) => r.id === where.id) ?? null,
    ),
  };
  return {
    repo,
    captured,
    get projected() {
      return projected;
    },
  };
}

describe("R1 GET /applications — 生产代码真实发出的 SQL（离线元数据）", () => {
  it("c① 非管理员：单条 SELECT，投影不含 manifest/env，含 LIMIT 与两臂 EXISTS", async () => {
    const ds = await offlineDataSource();
    const probe = sqlCapturingRepo(ds, APPS);
    const svc = new ApplicationService(
      probe.repo as any,
      { get: jest.fn() } as any,
      { analyzeAppHealth: jest.fn() } as any,
      {
        deploymentRepo: { find: jest.fn(async () => []) } as any,
        bindings: {
          listBoundExecutorIds: jest.fn(async () => ["dev-me"]),
        } as any,
      },
    );
    await svc.findAll(undefined, USER);
    expect(probe.captured.length).toBe(1);
    const { sql, params } = probe.captured[0];
    // 投影：重列一个都不许出现（含 jsonb manifest 整列）。
    expect(sql).not.toContain('"app"."manifest" AS');
    expect(sql).not.toContain('"app"."env"');
    expect(sql).not.toContain("webhookSecret");
    // 但 manifest.tasks 子路径要在（前端 defaultRunModeFor 读它）。
    expect(sql).toContain(`"app"."manifest" -> 'tasks' AS "manifest_tasks"`);
    // 可见性下推 + 上限 + 排序。
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = "app"."id")',
    );
    expect(sql).toContain(
      'EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = "app"."id" AND d."executorId" IN ($1))',
    );
    // ADR-013：分享可见性臂与既有两臂同在一条查询里（不再是两轮查询）。
    expect(sql).toContain(
      'EXISTS (SELECT 1 FROM application_shares s WHERE s.application_id = "app"."id" AND s.user_id = $2)',
    );
    // ORDER BY 走的是选择别名（TypeORM 对实体列一律 AS "app_<prop>"）。
    expect(sql).toContain('ORDER BY "app_createdAt" DESC');
    // R1-2：返回上限 500 行，但 SQL 取 501 = 500 + 1 行**截断探测**（取回 501
    // ⇒ 截到 500 并回 X-Result-Truncated；恰 500 ⇒ 全量、不假报）。
    expect(sql).toContain("LIMIT 501");
    expect(params).toEqual(["dev-me", USER.id]);
  });

  it("c② 空绑定：单臂 NOT EXISTS，绝不出现 `IN ()`（PG 语法错误回归守卫）", async () => {
    const ds = await offlineDataSource();
    const probe = sqlCapturingRepo(ds, APPS);
    const svc = new ApplicationService(
      probe.repo as any,
      { get: jest.fn() } as any,
      { analyzeAppHealth: jest.fn() } as any,
      {
        deploymentRepo: { find: jest.fn(async () => []) } as any,
        bindings: { listBoundExecutorIds: jest.fn(async () => []) } as any,
      },
    );
    await svc.findAll(undefined, USER);
    const { sql, params } = probe.captured[0];
    expect(sql).not.toContain("IN ()");
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM app_deployments d WHERE d."applicationId" = "app"."id")',
    );
    expect(sql).not.toContain("IN ($1)");
    expect(sql).toContain("application_shares");
    expect(params).toEqual([USER.id]);
  });

  it("c③ default 项目过滤是自成一体的 OR 组（不与可见性谓词串成 A OR B AND C）", async () => {
    const ds = await offlineDataSource();
    const probe = sqlCapturingRepo(ds, APPS);
    const svc = new ApplicationService(
      probe.repo as any,
      { get: jest.fn() } as any,
      { analyzeAppHealth: jest.fn() } as any,
      {
        deploymentRepo: { find: jest.fn(async () => []) } as any,
        bindings: {
          listBoundExecutorIds: jest.fn(async () => ["dev-me"]),
        } as any,
      },
    );
    await svc.findAll("default", USER);
    const { sql } = probe.captured[0];
    expect(sql).toContain(
      '("app"."projectId" IS NULL OR "app"."projectId" = $1)',
    );
    // 两个 OR 组各自加括号：整条 WHERE 必须是 (project...) AND (visibility...)。
    expect(sql).toMatch(/WHERE \(.*\) AND \(NOT EXISTS/);
  });
});
