import { getMetadataArgsStorage } from "typeorm";
import { Application } from "../entities/application.entity";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";

/**
 * R1（api-runtime-round2）spec 夹具：一个**只认本服务真实发出的 SQL 形态**的
 * QueryBuilder 替身。
 *
 * 为什么不用「爱怎么答就怎么答」的假 QB：那样「可见性下推」的测试会变成自我
 * 循环——替身返回什么，断言就绿什么。这里的做法是：
 *   ① 生产代码每发一条 where/andWhere，替身就把 SQL 文本**逐条核对**是否属于
 *      本夹具认识的形态（子查询体、两臂、projectId 两种谓词、单臂 NOT EXISTS）；
 *      出现别的形态立即抛错，测试红；
 *   ② 只有认得出来时才按该 SQL 的**语义**在 `app_deployments` 夹具上求值。
 * 于是「下推后的可见集合」与「SQL 真的被发出去了」两件事同时被钉住。
 */

export type AppRow = {
  id: string;
  name: string;
  projectId?: string | null;
  createdAt?: string;
  manifest?: Record<string, unknown> | null;
  env?: Record<string, string> | null;
  [key: string]: unknown;
};

export type DeploymentRow = {
  applicationId: string;
  executorId: string | null;
};

export type ShareRow = {
  applicationId: string;
  userId: number;
  role: "viewer" | "editor";
};

/** 生产代码里 `APP_DEPLOYMENT_SQL` 的逐字副本（改它必须先改这里，测试会红）。 */
export const DEPLOYMENT_OF_APP_SQL =
  'SELECT 1 FROM app_deployments d WHERE d."applicationId" = app.id';

/** 生产代码里 `APPLICATION_SHARE_SQL` 的逐字副本（ADR-013 可见性第三臂）。 */
export const APPLICATION_SHARE_SQL =
  "EXISTS (SELECT 1 FROM application_shares s WHERE s.application_id = app.id AND s.user_id = :__shareUserId)";

export const PROJECT_DEFAULT_SQL =
  "(app.projectId IS NULL OR app.projectId = :defaultProjectId)";
export const PROJECT_EXACT_SQL = "app.projectId = :projectId";
export const APP_ID_SQL = "app.id = :id";

/**
 * 从真实实体装饰器元数据里取列清单（`isSelect` 反映 `select: false`），
 * 供 `ApplicationService.listSelectColumns(this.repo.metadata)` 消费——
 * 替身若手抄列名，投影完整性的断言就失去意义。
 */
export const appEntityMetadata = {
  columns: getMetadataArgsStorage()
    .columns.filter((c) => c.target === Application)
    .map((c) => ({
      propertyName: c.propertyName as string,
      isSelect:
        (c.options as { select?: boolean } | undefined)?.select !== false,
    })),
};

export type RecordedWhere = { sql: string; params?: Record<string, unknown> };

export type RecordedQuery = {
  kind: "rows" | "count";
  wheres: RecordedWhere[];
  selects: string[];
  orderBy: string[];
  take: number[];
  /** 该条查询实际选中的实体列（从 `app.<col>` 里解析）。 */
  projected: string[];
  /** 该条查询返回的行 id（顺序 = 返回顺序）。 */
  rowIds: string[];
};

export type QueryRecorder = {
  /** `createQueryBuilder` 调用次数（= 被测方法发出的查询条数）。 */
  builders: number;
  /** 终端方法（`getRawAndEntities` / `getCount`）调用次数。 */
  terminal: number;
  /** 每条查询的完整记录，按发出顺序。 */
  queries: RecordedQuery[];
};

export type QueryBuilderFake = {
  recorder: QueryRecorder;
  createQueryBuilder: () => Record<string, unknown>;
  lastQuery: () => RecordedQuery;
};

export function newRecorder(): QueryRecorder {
  return { builders: 0, terminal: 0, queries: [] };
}

export function makeQueryBuilderFake(opts: {
  apps: AppRow[];
  deployments?: DeploymentRow[];
  shares?: ShareRow[];
  /** id → `manifest -> 'tasks'` 的返回值（模拟 jsonb 子路径取数）。 */
  manifestTasks?: Record<string, unknown>;
  recorder?: QueryRecorder;
}): QueryBuilderFake {
  const deployments = opts.deployments ?? [];
  const shares = opts.shares ?? [];
  const manifestTasks = opts.manifestTasks ?? {};
  const recorder = opts.recorder ?? newRecorder();

  const matchesOwnDevice = (row: AppRow, executorIds: string[]): boolean => {
    const rows = deployments.filter((d) => d.applicationId === row.id);
    if (rows.length === 0) return true; // NOT EXISTS 臂（无部署 ⇒ 公共可见）
    // executorId=null 的历史行不算任何人的设备（与旧内存实现同判据）。
    return rows.some(
      (d) => d.executorId !== null && executorIds.includes(d.executorId),
    );
  };

  const applyWheres = (rows: AppRow[], wheres: RecordedWhere[]): AppRow[] => {
    let out = rows;
    for (const w of wheres) {
      const params = w.params ?? {};
      if (w.sql.includes("app_deployments")) {
        // 形态核对：只认「NOT EXISTS 单臂」或「(NOT EXISTS ... OR EXISTS ...)」。
        if (!w.sql.includes(`NOT EXISTS (${DEPLOYMENT_OF_APP_SQL})`)) {
          throw new Error(
            `可见性 SQL 缺少 NOT EXISTS 臂（无部署应用必须仍可见）：${w.sql}`,
          );
        }
        if (w.sql.includes("application_shares")) {
          if (!w.sql.includes(APPLICATION_SHARE_SQL)) {
            throw new Error(`可见性 SQL 的分享臂形态不符：${w.sql}`);
          }
          if (!w.sql.startsWith("(") || !w.sql.endsWith(")")) {
            throw new Error(`可见性 SQL 未整体加括号：${w.sql}`);
          }
          const executorIds = (params.executorIds ?? []) as string[];
          const shareUserId = params.__shareUserId as number | undefined;
          out = out.filter(
            (row) =>
              matchesOwnDevice(row, executorIds) ||
              shares.some(
                (s) => s.applicationId === row.id && s.userId === shareUserId,
              ),
          );
          continue;
        }
        if (w.sql.includes("IN (:...executorIds)")) {
          // AND/OR 优先级：两臂必须整体加括号，否则 OR 会绕过其它过滤条件。
          if (!w.sql.startsWith("(") || !w.sql.endsWith(")")) {
            throw new Error(`可见性 SQL 未整体加括号：${w.sql}`);
          }
          if (!w.sql.includes(`EXISTS (${DEPLOYMENT_OF_APP_SQL} AND`)) {
            throw new Error(`自己的设备臂缺 EXISTS 子查询：${w.sql}`);
          }
          const executorIds = (params.executorIds ?? []) as string[];
          out = out.filter((row) => matchesOwnDevice(row, executorIds));
          continue;
        }
        out = out.filter((row) =>
          deployments.every((d) => d.applicationId !== row.id),
        );
        continue;
      }
      if (w.sql === PROJECT_DEFAULT_SQL) {
        const pid = params.defaultProjectId;
        out = out.filter(
          (row) => row.projectId == null || row.projectId === pid,
        );
        continue;
      }
      if (w.sql === APP_ID_SQL) {
        out = out.filter((row) => row.id === params.id);
        continue;
      }
      if (w.sql === PROJECT_EXACT_SQL) {
        out = out.filter((row) => row.projectId === params.projectId);
        continue;
      }
      throw new Error(`未识别的谓词形态（夹具拒绝猜测语义）：${w.sql}`);
    }
    return out;
  };

  const createQueryBuilder = (): Record<string, unknown> => {
    recorder.builders += 1;
    const record: RecordedQuery = {
      kind: "rows",
      wheres: [],
      selects: [],
      orderBy: [],
      take: [],
      projected: [],
      rowIds: [],
    };
    recorder.queries.push(record);

    const project = (rows: AppRow[]): AppRow[] => {
      const cols = record.selects
        .map((s) => /^app\.(\w+)$/.exec(s)?.[1])
        .filter((c): c is string => Boolean(c));
      record.projected = cols;
      return rows.map((row) => {
        const out: Record<string, unknown> = {};
        for (const c of cols) out[c] = row[c];
        return out as AppRow;
      });
    };

    const finish = (kind: "rows" | "count"): AppRow[] => {
      recorder.terminal += 1;
      record.kind = kind;
      let rows = applyWheres(opts.apps, record.wheres);
      if (record.orderBy.includes("app.createdAt:DESC")) {
        rows = [...rows].sort((a, b) =>
          String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
        );
      }
      const limit = record.take[record.take.length - 1];
      if (kind === "rows" && typeof limit === "number") {
        rows = rows.slice(0, limit);
      }
      record.rowIds = rows.map((r) => r.id);
      return project(rows);
    };

    const qb: Record<string, unknown> = {};
    const chain =
      (name: string) =>
      (...args: unknown[]) => {
        if (name === "select") record.selects.push(...(args[0] as string[]));
        if (name === "addSelect") record.selects.push(String(args[0]));
        if (name === "where" || name === "andWhere") {
          record.wheres.push({
            sql: String(args[0]),
            params: args[1] as Record<string, unknown> | undefined,
          });
        }
        if (name === "orderBy") {
          record.orderBy.push(`${String(args[0])}:${String(args[1])}`);
        }
        if (name === "take") record.take.push(args[0] as number);
        return qb;
      };
    for (const m of [
      "select",
      "addSelect",
      "where",
      "andWhere",
      "orderBy",
      "take",
    ]) {
      qb[m] = chain(m);
    }
    qb.getRawAndEntities = async () => {
      const entities = finish("rows");
      return {
        entities,
        raw: entities.map((r) => ({
          manifest_tasks: manifestTasks[r.id] ?? null,
        })),
      };
    };
    qb.getCount = async () => finish("count").length;
    return qb;
  };

  return {
    recorder,
    createQueryBuilder,
    lastQuery: () => recorder.queries[recorder.queries.length - 1],
  };
}

/**
 * 一条查询用的仓储替身外壳：`{metadata, createQueryBuilder}`——用
 * `Object.assign(fakeRepo, makeListRepository(rows))` 接到既有假仓储上即可让
 * `findAll()` 走真实 QB 链（`fake` 由本函数带出）。
 */
export function makeListRepository(rows: AppRow[]) {
  const fake = makeQueryBuilderFake({ apps: rows });
  return {
    metadata: appEntityMetadata,
    createQueryBuilder: jest.fn(() => fake.createQueryBuilder()),
    fake,
  };
}

/** 默认项目 uuid 的契约锚点（迁移回填值，与 project.entity 同源）。 */
export const DEFAULT_PROJECT = DEFAULT_PROJECT_ID;
