import { ExecutionStatus } from "../entities/task-execution.entity";
import type { ExecutionCsvRow } from "../execution-csv";
import {
  ExecutionRead,
  type ExecutionReadDeps,
} from "../execution-read.collaborator";

const HEADER =
  "id,taskId,taskName,status,triggerType,executorId,executorAddress,createdAt,startTime,endTime,durationMs,retryCount,exitCode,failureReason,errorMessage\n";
const TIE_SIZE = 1_250;
// 单次读的内存预算（见 ExecutionRead）；不要求每页取满，也不钉请求次数。
const MAX_PAGE_SIZE = 1_000;
const FILTER_LIMIT = 2_250;
const CURSOR_SQL =
  /^\(e\.createdAt,\s*e\.id\)\s*<\s*\(\s*SELECT c\."createdAt",\s*c\.id FROM task_executions c WHERE c\.id\s*=\s*:cursorId\s*\)$/;

type Filters = Partial<Pick<ExecutionCsvRow, "status" | "triggerType">>;
type Event = { kind: "read"; ids: string[] } | { kind: "write"; chunk: string };

function uuid(n: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
}

function idAtRank(rank: number): string {
  const tie = Math.floor(rank / TIE_SIZE);
  // 同一时刻内 ID 递减，下一时刻的 ID 却向上跳：只按任一列排序都不够。
  return uuid((tie + 1) * TIE_SIZE - (rank % TIE_SIZE));
}

function makeRows(count: number): ExecutionCsvRow[] {
  return Array.from({ length: count }, (_, rank) => {
    const lane = rank % 8;
    return {
      id: idAtRank(rank),
      taskId: uuid(20_000),
      taskName: "scale fixture",
      // 每 8 条：0–4 两条件均中，5 仅中状态，6 仅中触发类型，7 均不中。
      status: lane <= 5 ? ExecutionStatus.FAILED : ExecutionStatus.SUCCESS,
      triggerType: lane <= 4 || lane === 6 ? "cron" : "manual",
      executorId: null,
      executorAddress: null,
      createdAt: new Date(
        Date.UTC(2026, 0, 1) - 1000 * Math.floor(rank / TIE_SIZE),
      ),
      startTime: null,
      endTime: null,
      duration: null,
      retryCount: 0,
      exitCode: null,
      failureReason: null,
      errorMessage: null,
    };
  }).reverse();
}

function snapshotRepo(
  rows: ExecutionCsvRow[],
  events: Event[],
  expectedFilters: Filters,
  limit: number,
) {
  const ordered = [...rows].sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  let index:
    { matching: ExecutionCsvRow[]; positions: Map<string, number> } | undefined;
  let previousLast: string | undefined;
  let exhausted = false;
  let readsRemaining = rows.length + 1; // 严格推进；保护未来的错误实现不挂起 suite。
  let remaining = limit;

  return {
    metadata: {
      columns: Object.keys(rows[0]).map((propertyName) => ({ propertyName })),
    },
    createQueryBuilder(alias: string) {
      expect(alias).toBe("e");
      let order: Array<[string, string]> = [];
      let take = 0;
      let cursor: string | undefined;
      const filters: Filters = {};
      const qb = {
        select: () => qb,
        orderBy(column: string, direction: string) {
          order = [[column, direction]];
          return qb;
        },
        addOrderBy(column: string, direction: string) {
          order.push([column, direction]);
          return qb;
        },
        take(n: number) {
          take = n;
          return qb;
        },
        andWhere(sql: string, params: Record<string, string>) {
          if (CURSOR_SQL.test(sql)) cursor = params.cursorId;
          else if (sql === "e.status = :status")
            filters.status = params.status as ExecutionStatus;
          else if (sql === "e.triggerType = :triggerType")
            filters.triggerType = params.triggerType;
          else throw new Error(`语料仓储不支持谓词：${sql}`);
          return qb;
        },
        async getMany() {
          // 先核对真实查询用的是这个索引的双键顺序，再使用索引取片。
          expect(order).toEqual([
            ["e.createdAt", "DESC"],
            ["e.id", "DESC"],
          ]);
          expect(filters).toEqual(expectedFilters);
          expect(
            Number.isInteger(take) &&
              take > 0 &&
              take <= Math.min(MAX_PAGE_SIZE, remaining),
          ).toBe(true);
          expect(readsRemaining--).toBeGreaterThan(0);
          expect(exhausted).toBe(false);
          expect(cursor).toBe(previousLast);
          if (!index) {
            const matching = ordered.filter((row) =>
              Object.entries(filters).every(
                ([key, value]) => row[key as keyof Filters] === value,
              ),
            );
            index = {
              matching,
              positions: new Map(matching.map((row, i) => [row.id, i])),
            };
          }
          // 固定快照里游标是前页末行；严格 `<` 从它在当前索引中的下一项开始。
          const position =
            cursor === undefined ? -1 : index.positions.get(cursor);
          if (position === undefined) throw new Error(`未知游标：${cursor}`);
          const page = index.matching.slice(position + 1, position + 1 + take);
          const ids = page.map(({ id }) => id);
          previousLast = ids[ids.length - 1];
          exhausted = page.length === 0;
          remaining -= page.length;
          events.push({ kind: "read", ids });
          return page;
        },
      };
      return qb;
    },
  };
}

describe("执行 CSV 的大样本键集导出（内存仓储）", () => {
  it.each([1_000, 5_000, 10_000])(
    "对 %i 条执行记录逐项核对导出",
    async (count) => {
      const filters: Filters =
        count === 5_000
          ? { status: ExecutionStatus.FAILED, triggerType: "cron" }
          : {};
      const limit = count === 5_000 ? FILTER_LIMIT : undefined;
      // 不借用仓储的排序/过滤逻辑：真值按设计名次直接构造，5k 夹具共 3125 条匹配。
      const expected = Array.from({ length: limit ?? count }, (_, i) =>
        idAtRank(limit === undefined ? i : 8 * Math.floor(i / 5) + (i % 5)),
      );
      const events: Event[] = [];
      const read = new ExecutionRead({
        execRepo: snapshotRepo(
          makeRows(count),
          events,
          filters,
          limit ?? Infinity,
        ) as unknown as ExecutionReadDeps["execRepo"],
        taskRepo: {} as ExecutionReadDeps["taskRepo"],
        reportRepo: null,
      });
      const result = await read.streamExecutionsCsv(
        filters,
        async (chunk) => {
          // 记录异步写完而非开始；漏掉 await 会令读取事件提前。
          await new Promise<void>((resolve) => setImmediate(resolve));
          events.push({ kind: "write", chunk });
        },
        { limit },
      );

      expect(result).toEqual({
        rows: expected.length,
        truncated: limit !== undefined,
      });
      expect(events[0]).toEqual({ kind: "write", chunk: HEADER });
      const marker =
        limit === undefined ? undefined : `# truncated at ${limit} rows\n`;
      if (marker) {
        expect(events[events.length - 1]).toEqual({
          kind: "write",
          chunk: marker,
        });
      }

      const ids: string[] = [];
      let pages = 0;
      const bodyEnd = marker ? events.length - 1 : events.length;
      for (let i = 1; i < bodyEnd; i += 1) {
        const page = events[i];
        if (page.kind !== "read") throw new Error("数据块没有对应的读取");
        if (page.ids.length === 0) {
          expect(marker).toBeUndefined(); // 已达额度不得再探空页。
          expect(i).toBe(bodyEnd - 1); // 未达额度时允许末尾探空页，但不得有空写。
          continue;
        }
        pages += 1;
        const write = events[++i];
        if (write?.kind !== "write")
          throw new Error("下一次读取先于当前页写完");
        expect(write.chunk.endsWith("\n")).toBe(true);
        const block = write.chunk
          .slice(0, -1)
          .split("\n")
          .map((line) => {
            // 这组夹具没有含逗号或带引号的值；转义规则由常规模块用例覆盖。
            const [id, , , status, triggerType] = line.split(",");
            if (
              limit !== undefined &&
              (status !== ExecutionStatus.FAILED || triggerType !== "cron")
            ) {
              throw new Error(`导出了不满足两项筛选条件的行：${id}`);
            }
            return id;
          });
        expect(block).toEqual(page.ids);
        ids.push(...block);
      }
      if (count > MAX_PAGE_SIZE) expect(pages).toBeGreaterThan(1);
      expect(ids).toEqual(expected);
      expect(new Set(ids).size).toBe(expected.length);
    },
  );
});
