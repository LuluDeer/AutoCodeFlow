/**
 * `tasks-keyset-pagination.spec.ts` 的**假仓库与行模型**（测试夹具，不是测试文件）。
 *
 * 为什么单独成文件：spec 本体在加入「C2 count 与页查询 clone 分体」的观测点后
 * 触发了 `scripts/check-size-caps.mjs` 的两条 error 级上限（非注释行 > 900、
 * 单函数 > 300）。夹具是纯数据建模（内存表 + 真元组比较 + 真分页），与用例断言
 * 无关，抽出来既不降低覆盖，也让 spec 回到「一条用例一件事」的可读规模。
 *
 * 命名刻意不用 `*.spec.ts`：admin-api 的 jest `testRegex` 是 `.*\.spec\.ts$`，
 * 本文件因此不会被当成空测试套件。
 *
 * 语义约束（与生产同源，改动前先读 spec 头注）：
 * - 行模型把 `createdAt` 建模到**微秒**（真实列 `timestamp(6)`），否则「同毫秒
 *   不同微秒」的漏行缺陷测不出来；
 * - 假仓库真的按 `(createdAt DESC, id DESC)` 排序、真的执行行值比较的字典序
 *   过滤，于是「翻完所有页 = 全量且无重复」是可判定事实；
 * - `clone()` 观测点（builderSeq / cloneCalls / countExecutedOn …）用于证明
 *   count 跑在克隆体上、且与页查询同拍。
 */
import { TaskRuntime, TaskStatus } from "../entities/task.entity";

/** 表里的行：只保留列表端点会读到的列（其余列对分页语义无影响）。 */
export interface Row {
  id: string;
  name: string;
  status: TaskStatus;
  runtime: TaskRuntime;
  applicationId: string | null;
  projectId: string | null;
  description: string | null;
  secrets: Record<string, unknown> | null;
  createdAt: Date;
  /**
   * 微秒分量（0–999）。真实列是 `timestamp(6)`，实体读出来才截成毫秒；本 spec
   * 显式建模微秒，才能复现"同毫秒但微秒不同"的漏行条件（见 compareDesc 注释）。
   */
  micro?: number;
}

export const SAME_INSTANT = new Date("2026-03-04T05:06:07.123Z");

/**
 * 造一批行：5 条**完全相同**的 createdAt（专打决胜键）+ 4 条不同时刻的。
 *
 * id 的字典序与插入序**刻意相反**（真实 uuid 随机，若按插入序递增，决胜键写反
 * 了也看不出来）。
 */
export function makeRows(): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < 5; i++) {
    rows.push({
      id: `ffffffff-ffff-4fff-8fff-${String(i).padStart(12, "0")}`,
      name: `same-instant-${i}`,
      status: TaskStatus.ACTIVE,
      runtime: TaskRuntime.PYTHON,
      applicationId: null,
      projectId: null,
      description: null,
      secrets: { token: `plain-${i}` },
      createdAt: SAME_INSTANT,
    });
  }
  for (let i = 0; i < 4; i++) {
    rows.push({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      name: `older-${i}`,
      status: TaskStatus.PAUSED,
      runtime: TaskRuntime.SHELL,
      applicationId: null,
      projectId: null,
      description: null,
      secrets: null,
      createdAt: new Date(SAME_INSTANT.getTime() - (i + 1) * 1000),
    });
  }
  return rows;
}

/**
 * 字典序比较 `(createdAt, id)`：DESC 用正数表示 a 排在 b 前面。
 *
 * 时间比较用**微秒**（`preciseMicros`），因为真实列就是微秒精度——这是本 spec
 * 能识别"毫秒半开区间"缺陷的前提（毫秒级比较会把同毫秒不同微秒的行视为相等）。
 */
export const compareDesc = (a: Row, b: Row): number => {
  const t = preciseMicros(b) - preciseMicros(a);
  if (t !== 0) return t;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

/** 行的精确时间（毫秒 * 1000 + 微秒），用于有序比较。 */
export const preciseMicros = (r: Row): number =>
  r.createdAt.getTime() * 1000 + (r.micro ?? 0);

/**
 * 行值比较 `(createdAt, id) < (cursor.createdAt, cursor.id)`——生产谓词的语义。
 */
export const tupleLess = (a: Row, cursor: Row): boolean => {
  const ta = preciseMicros(a);
  const tc = preciseMicros(cursor);
  if (ta !== tc) return ta < tc;
  return a.id < cursor.id;
};

/**
 * 假仓库：真的排序 + 真的执行游标过滤 + 真的分页。
 *
 * 同时记录最后一次 `findAndCount` / keyset 的入参，供"旧路径逐字节等价"与
 * "时间参数必须绑 Date"的断言使用。
 */
/** 从 where 对象/数组里取出与分页相关的过滤条件（模拟 PG 的 AND/OR 语义）。 */
const matchesWhere = (
  row: Row,
  where: Record<string, unknown> | Record<string, unknown>[],
): boolean => {
  const one = (w: Record<string, unknown>): boolean => {
    for (const [key, raw] of Object.entries(w)) {
      const op = raw as { type?: string; value?: unknown } | undefined;
      const type = op && typeof op === "object" ? op.type : undefined;
      const value = op && typeof op === "object" ? op.value : raw;
      switch (key) {
        case "status":
          if (type === "not") {
            if (row.status === value) return false;
          } else if (row.status !== value) return false;
          break;
        case "runtime":
          if (row.runtime !== value) return false;
          break;
        case "applicationId":
          if (row.applicationId !== value) return false;
          break;
        case "name":
          // ILIKE '%x%'：只做大小写不敏感的子串包含
          if (
            !row.name
              .toLowerCase()
              .includes(String(value).replace(/%/g, "").toLowerCase())
          ) {
            return false;
          }
          break;
        case "description": {
          if (!row.description) return false;
          const needle = String(value).replace(/%/g, "").toLowerCase();
          if (!row.description.toLowerCase().includes(needle)) return false;
          break;
        }
        case "projectId": {
          if (type === "or") {
            // Or(IsNull(), In([DEFAULT_PROJECT_ID]))："未分配"或"默认项目"
            const items =
              (value as Array<{ type?: string; value?: unknown }>) ?? [];
            const ok = items.some((it) =>
              it.type === "isNull"
                ? row.projectId === null
                : it.value === row.projectId,
            );
            if (!ok) return false;
          } else if (row.projectId !== value) return false;
          break;
        }
        default:
          break;
      }
    }
    return true;
  };
  // TypeORM 数组语义：元素间 OR、元素内 AND（qb.where(array) 同样如此）。
  return Array.isArray(where) ? where.some(one) : one(where);
};

// db-8：OFFSET 路径的 `order` 必须**被忠实执行**，而且并列行的顺序要像 PG 那样
// 是"未定义的"。
//
// 旧桩直接 `rows.sort(compareDesc)`——那是 (createdAt DESC, id DESC) 的**全序**，
// 比生产"更正确"：生产若只按单键排序（`{createdAt:'DESC'}`），翻页重复/遗漏的
// 缺陷在这个桩里永远看不见（ADR-008 记过的老坑）。故这里按 `opts.order` 里
// **列出的键**排序；键全等时按调用序号轮转，模拟"同刻行顺序随计划/并行度漂移"。
let findAndCountSeq = 0;
const sortByOrder = (
  rows: Row[],
  order: Record<string, "ASC" | "DESC"> | undefined,
  callIndex: number,
): Row[] => {
  const keys = Object.entries(order ?? {});
  if (keys.length === 0) return [...rows].sort(compareDesc);
  const cmp = (a: Row, b: Row): number => {
    for (const [field, dir] of keys) {
      const av = (a as any)[field];
      const bv = (b as any)[field];
      if (av === bv) continue;
      const base = av < bv ? -1 : 1;
      return dir === "DESC" ? -base : base;
    }
    return 0;
  };
  const sorted = [...rows].sort(cmp);
  // 并列组轮转：只影响"排序键无法区分"的行——正是生产里顺序未定义的那部分。
  const out: Row[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && cmp(sorted[i], sorted[j]) === 0) j++;
    const group = sorted.slice(i, j);
    const shift = group.length > 1 ? callIndex % group.length : 0;
    out.push(...group.slice(shift), ...group.slice(0, shift));
    i = j;
  }
  return out;
};

export function makeTaskRepo(rowset: Row[]) {
  const state = {
    lastFindAndCount: null as unknown,
    lastKeysetParams: null as Record<string, unknown> | null,
    lastKeysetPredicate: null as string | null,
    lastKeysetSelect: null as unknown,
    lastKeysetOrder: [] as Array<[string, string]>,
    // ── C2（count 与页查询 clone 分体）的观测点 ─────────────────────────
    /** QueryBuilder 实例自增 id（区分"count 跑在哪一份 builder 上"）。 */
    builderSeq: 0,
    cloneCalls: 0,
    cloneSnapshot: null as null | {
      wheres: string[];
      order: Array<[string, string]>;
      takeApplied: boolean;
    },
    clonedBuilderId: 0,
    countCalls: 0,
    countExecutedOn: 0,
    countWheres: [] as string[],
    /** getCount 是否已落地（用于判定页查询是否与 count 同拍）。 */
    countSettled: false,
    pageExecutedOn: 0,
    /** 页查询发出时 count 是否仍在飞（true = 两条查询真正并行）。 */
    pageIssuedWhileCountInFlight: false,
  };


  const repo: any = {
    findAndCount: jest.fn(async (opts: any) => {
      state.lastFindAndCount = opts;
      const rows = rowset.filter((r) => matchesWhere(r, opts.where ?? {}));
      // 与生产同源：按调用方传入的 order 排序（含并列顺序未定义）。
      const ordered = sortByOrder(rows, opts.order, findAndCountSeq++);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? ordered.length;
      return [ordered.slice(skip, skip + take), ordered.length];
    }),
    count: jest.fn(async (opts: any) => {
      return rowset.filter((r) => matchesWhere(r, opts?.where ?? {})).length;
    }),
    createQueryBuilder: jest.fn(() => makeBuilder()),
  };

  /**
   * 单个 QueryBuilder 实例的工厂。
   *
   * `snapshot` 只由 `clone()` 传入：把**克隆那一刻**的 expressionMap 状态
   * （wheres / 游标谓词 / orderBys / take / 投影）拷进新实例。真实 typeorm 的
   * `QueryBuilder.clone()` 就是这么做的（`new this.constructor(this)` →
   * `QueryExpressionMap.clone()` 逐项拷贝 wheres/parameters/orderBys/take，
   * 见 `node_modules/typeorm/query-builder/QueryExpressionMap.js:263`）——克隆体
   * 与原件的可变状态**互不影响**，这正是"count 不被后续游标谓词污染"的实现基础。
   */
  const makeBuilder = (snapshot?: {
    where?: Record<string, unknown> | Record<string, unknown>[];
    cursorParams?: Record<string, unknown> | null;
    predicate?: string | null;
    order?: Array<[string, string]>;
    take?: number;
    selected?: unknown;
    takeApplied?: boolean;
  }) => {
    let where: Record<string, unknown> | Record<string, unknown>[] =
      snapshot?.where ?? {};
    let cursorParams = snapshot?.cursorParams ?? null;
    let predicate = snapshot?.predicate ?? null;
    let order = snapshot?.order ?? [];
    let take = snapshot?.take ?? 20;
    let selected = snapshot?.selected ?? null;
    let takeApplied = snapshot?.takeApplied ?? false;

    const qb: any = {
      select: jest.fn((sel: unknown) => {
        selected = sel;
        return qb;
      }),
      orderBy: jest.fn((col: string, dir: string) => {
        order = [[col, dir]];
        return qb;
      }),
      addOrderBy: jest.fn((col: string, dir: string) => {
        order = [...order, [col, dir]];
        return qb;
      }),
      where: jest.fn(
        (w: Record<string, unknown> | Record<string, unknown>[]) => {
          where = w;
          return qb;
        },
      ),
      andWhere: jest.fn((sql: string, params: Record<string, unknown>) => {
        // 游标谓词识别：行值比较只带 cursorId；毫秒区间会带 at/atNext。
        // 两者都记录下来，让断言能**区分形态**（这是反证的前提）。
        if (params && "cursorId" in params) {
          predicate = sql;
          cursorParams = params;
        }
        return qb;
      }),
      take: jest.fn((n: number) => {
        take = n;
        takeApplied = true;
        return qb;
      }),
      skip: jest.fn(() => qb),
      /**
       * 把**当前这一刻 qb 上已装配的全部 WHERE** 落到内存表上：过滤项（对象
       * `where`）+ 游标谓词（若它已经被 `andWhere` 挂上）。
       *
       * 这是 `getMany` 与 `getCount` 的**共用**执行体，因为真实 typeorm 里两者
       * 的差别只有"剥不剥排序/分页"：`executeCountQuery` 只清
       * orderBy/groupBy/offset/limit/skip/take，**WHERE 原样保留**
       * （typeorm 1.1.3 `SelectQueryBuilder.js:1863-1876` 实读）。
       *
       * ⚠️ 本轮修的 mock 保真（第二处，比下面 `getManyAndCount` 那条更隐蔽）：
       * 旧 `countRows` 只按对象 `where` 计数、**恒不看游标谓词**，注释还写着
       * 「生产实现是在加游标谓词之前调 getCount」——那是拿**当前实现**当语义。
       * 后果：生产若改回「先 `andWhere(游标)` 再 `getCount`」（total 退化为
       * 剩余条数、逐页递减），`total` 断言照样全绿——mock 比生产"更正确"
       * （ADR-008 老坑）。现在两条查询共用同一份"按当前谓词求行集"的执行体，
       * 计数器看到的谓词集合 = 调用那一刻 qb 上真实挂着的那一组，谁错谁红。
       */
      applyAttachedWheres: (): Row[] => {
        let rows = rowset.filter((r) => matchesWhere(r, where));
        if (cursorParams) {
          // ⚠️ 关键：按**生产实际发出的 SQL 形态**执行对应语义，而不是永远用
          // 正确的那一种。否则"把生产改回毫秒半开区间"时数据断言照样绿——
          // mock 又会比生产"更正确"（ADR-008 的老坑）。
          const sql = predicate ?? "";
          if (sql.includes(":atNext")) {
            // 毫秒半开区间形态（旧实现）：按毫秒桶比较，微秒被忽略
            const at = new Date(cursorParams.at as string | Date).getTime();
            const atNext = new Date(
              cursorParams.atNext as string | Date,
            ).getTime();
            const cursorId = String(cursorParams.cursorId);
            rows = rows.filter((r) => {
              const t = r.createdAt.getTime();
              if (t < at) return true;
              if (t < atNext) return r.id < cursorId;
              return false;
            });
          } else {
            // 行值比较形态（现实现）：游标行按 id 从内存表取**精确**值
            // （等价于生产按主键的子查询）。**不替生产做任何转换**。
            const cursorRow = rowset.find(
              (r) => r.id === String(cursorParams!.cursorId),
            );
            // 游标行已被删除 → 行值比较得 NULL → WHERE 为假 → 空页
            rows = cursorRow ? rows.filter((r) => tupleLess(r, cursorRow)) : [];
          }
        }
        return rows;
      },
      /**
       * 当前 builder 自己挂着的 WHERE 形态快照（过滤项 + 游标谓词）。
       * 用来证明「count 那份 builder 上没有游标谓词」——而不是拿当前实现当语义。
       */
      attachedWhereSnapshot: (): string[] => {
        const out = [
          `filters:${Object.keys(where ?? {})
            .sort()
            .join(",")}`,
        ];
        if (cursorParams) out.push(`cursor:${predicate ?? ""}`);
        return out;
      },
      countRows: () => qb.applyAttachedWheres().length,
      materializeRows: () => {
        state.lastKeysetParams = cursorParams;
        state.lastKeysetPredicate = predicate;
        state.lastKeysetSelect = selected;
        state.lastKeysetOrder = order;
        const rows = qb.applyAttachedWheres();
        // 排序只影响行序（真实 SQL 的 ORDER BY 在 COUNT 里被剥掉，行序对
        // total 无关），故只有取数这一支需要它。
        rows.sort(compareDesc);
        return rows;
      },
      getCount: jest.fn(async () => {
        state.countCalls += 1;
        state.countExecutedOn = qb.__builderId;
        // 调用时刻本 builder 的 WHERE 快照（真实 typeorm 的 executeCountQuery
        // 保留 WHERE，只剥 order/limit）。
        state.countWheres = qb.attachedWhereSnapshot();
        // 模拟"SQL 已定格、查询在连接池上飞"的 await 窗口：串行实现里页查询
        // 必须等这个 await 落地后才发出；并行实现会在窗口内就发出页查询。
        state.countSettled = false;
        await new Promise((resolve) => setImmediate(resolve));
        state.countSettled = true;
        return qb.countRows();
      }),
      getMany: jest.fn(async () => {
        state.pageExecutedOn = qb.__builderId;
        state.pageIssuedWhileCountInFlight = !state.countSettled;
        return qb.materializeRows().slice(0, take);
      }),
      /**
       * `getManyAndCount` **不是**「行套游标、计数不套」——它两次都用当前 WHERE
       * （typeorm 的 COUNT 保留 WHERE）。这里如实建模：两者都套游标。
       * 只有这样，「用 getManyAndCount 算 keyset 的 total」才会红。
       */
      getManyAndCount: jest.fn(async () => {
        const rows = qb.materializeRows();
        return [rows.slice(0, take), rows.length];
      }),
    };
    qb.__builderId = ++state.builderSeq;
    /**
     * clone：真实 typeorm 的 clone 复制当前 expressionMap（wheres/参数/排序/
     * take 逐项拷贝），克隆体与原件此后互不影响。这里如实建模：把当前已装配
     * 的状态快照给新实例——克隆之后再对原件 `andWhere(游标)` / `take(n+1)`
     * 都不会改到克隆体，所以 count 看到的仍是"过滤后、未加游标"的行集。
     */
    qb.clone = jest.fn(() => {
      state.cloneCalls += 1;
      state.cloneSnapshot = {
        wheres: qb.attachedWhereSnapshot(),
        order: [...order],
        takeApplied,
      };
      const cloned = makeBuilder({
        where,
        cursorParams,
        predicate,
        order: [...order],
        take,
        selected,
        takeApplied,
      });
      state.clonedBuilderId = cloned.__builderId;
      return cloned;
    });
    return qb;
  };

  return { repo, state };
}
