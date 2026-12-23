import type {
  EmployeeCostEventListQueryDto,
  EmployeeCostEventSummaryQueryDto,
} from "../dto/employee-cost-event.dto";
import { EmployeeCostEventService } from "../employee-cost-event.service";

/**
 * 成本事件读面（列表 / 汇总）单测：SQL 形状、分页 clamp、空页补 COUNT、金额与时间投影。
 * 真 PG 语义由 employee-cost-event.real-pg.spec.ts 兜底；这里用内存 DataSource 替身
 * 覆盖默认环境（无库）也能跑的分支。
 */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    scope: "work_item",
    scopeId: "00000000-0000-4000-8000-0000000000aa",
    workItemId: "00000000-0000-4000-8000-0000000000aa",
    amountRu: "1.2500",
    createdAt: "2026-12-10T02:00:00.000Z",
    totalCount: "41",
    ...over,
  };
}

function makeService(queryImpl: (sql: string, _params: unknown[]) => unknown) {
  const query = jest.fn(async (sql: string, params: unknown[]) =>
    queryImpl(sql, params),
  );
  const service = new EmployeeCostEventService({ query } as never);
  return { service, query };
}

const WINDOW = { from: "2026-12-01", to: "2026-12-31" };

describe("EmployeeCostEventService.list（内存替身）", () => {
  it("过滤 + 分页 clamp：page 取整、pageSize 封顶 100，total 取 count(*) OVER，行投影如实", async () => {
    const scopeId = "00000000-0000-4000-8000-0000000000bb";
    const workItemId = "00000000-0000-4000-8000-0000000000cc";
    const { service, query } = makeService(() => [row()]);

    const res = await service.list({
      ...WINDOW,
      scope: "run",
      scopeId,
      workItemId,
      page: 2.9,
      pageSize: 999,
    } as unknown as EmployeeCostEventListQueryDto);

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("count(*) OVER ()");
    expect(sql).toContain("LIMIT $6::int OFFSET $7::int");
    expect(params).toHaveLength(7);
    expect((params[0] as Date).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect((params[1] as Date).toISOString()).toBe("2026-12-31T23:59:59.999Z");
    expect(params.slice(2)).toEqual(["run", scopeId, workItemId, 100, 100]);
    expect(res).toEqual({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          scope: "work_item",
          scopeId: "00000000-0000-4000-8000-0000000000aa",
          workItemId: "00000000-0000-4000-8000-0000000000aa",
          amountRu: 1.25,
          createdAt: "2026-12-10T02:00:00.000Z",
        },
      ],
      total: 41,
      page: 2,
      pageSize: 100,
    });
  });

  it("第一页空集：total=0 且不补 COUNT；totalCount 缺省时回落 rows.length；非法分页值回落默认", async () => {
    const empty = makeService(() => []);
    const first = await empty.service.list({
      ...WINDOW,
      page: 1,
    } as unknown as EmployeeCostEventListQueryDto);
    expect(empty.query).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ data: [], total: 0, page: 1, pageSize: 20 });

    const noTotalCount = makeService(() => [
      row({ totalCount: undefined, workItemId: null }),
    ]);
    const fallback = await noTotalCount.service.list({
      ...WINDOW,
      page: "abc",
      pageSize: "abc",
    } as unknown as EmployeeCostEventListQueryDto);
    expect(fallback.total).toBe(1);
    expect(fallback.page).toBe(1);
    expect(fallback.pageSize).toBe(20);
    expect(fallback.data[0].workItemId).toBeNull();
  });

  it("翻到空页（page>1）：补一条 COUNT 让 total 如实；COUNT 结果缺省回落 0", async () => {
    const calls: string[] = [];
    const { service, query } = makeService((sql) => {
      calls.push(sql);
      return sql.includes('count(*) AS "total"') ? [{ total: "7" }] : [];
    });
    const res = await service.list({
      ...WINDOW,
      page: 3,
      pageSize: 10,
    } as unknown as EmployeeCostEventListQueryDto);
    expect(query).toHaveBeenCalledTimes(2);
    expect(calls[1]).toContain(
      'SELECT count(*) AS "total" FROM "employee_cost_event"',
    );
    expect(res).toMatchObject({ data: [], total: 7, page: 3, pageSize: 10 });

    const noCountRow = makeService((sql) =>
      sql.includes('AS "total"') ? [] : [],
    );
    const zero = await noCountRow.service.list({
      ...WINDOW,
      page: 2,
    } as unknown as EmployeeCostEventListQueryDto);
    expect(zero.total).toBe(0);
  });
});

describe("EmployeeCostEventService.summary（内存替身）", () => {
  it("聚合结果投影：bigint 金额走展示口径（含 >4 位小数舍入）、byScope/byDay 顺序保持、窗口回显", async () => {
    const { service, query } = makeService(() => [
      {
        totalRu: "0.00005",
        count: "2",
        byScope: [
          { scope: "run", totalRu: "-1.5000", count: "1" },
          { scope: "work_item", totalRu: "2.5000", count: "2" },
        ],
        byDay: [
          { date: "2026-12-10", totalRu: "2.5000", count: "2" },
          { date: null, totalRu: "bad", count: null },
        ],
      },
    ]);

    const res = await service.summary({
      ...WINDOW,
      scope: "run",
    } as unknown as EmployeeCostEventSummaryQueryDto);

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('WITH "filtered" AS');
    expect(sql).toContain('"scope" = $3');
    expect(params).toHaveLength(3);
    expect(res.totalRu).toBe(0.0001);
    expect(res.count).toBe(2);
    expect(res.byScope).toEqual([
      { scope: "run", totalRu: -1.5, count: 1 },
      { scope: "work_item", totalRu: 2.5, count: 2 },
    ]);
    expect(res.byDay).toEqual([
      { date: "2026-12-10", totalRu: 2.5, count: 2 },
      { date: "", totalRu: 0, count: 0 },
    ]);
    expect(res.from).toBe("2026-12-01T00:00:00.000Z");
    expect(res.to).toBe("2026-12-31T23:59:59.999Z");
  });

  it("空结果 / undefined：全零默认值而非抛错", async () => {
    const undef = makeService(() => undefined);
    const res = await undef.service.summary(
      WINDOW as unknown as EmployeeCostEventSummaryQueryDto,
    );
    expect(res).toMatchObject({
      totalRu: 0,
      count: 0,
      byScope: [],
      byDay: [],
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-31T23:59:59.999Z",
    });

    const emptyRows = makeService(() => []);
    const res2 = await emptyRows.service.summary(
      WINDOW as unknown as EmployeeCostEventSummaryQueryDto,
    );
    expect(res2).toMatchObject({
      totalRu: 0,
      count: 0,
      byScope: [],
      byDay: [],
    });
  });
});
