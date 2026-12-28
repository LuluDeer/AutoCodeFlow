import { EmployeeTriggerVisibilityService } from "../employee-trigger-visibility.service";

/**
 * R351 切片 A：EmployeeTriggerVisibilityService 单测（假仓储 / 假 DataSource）。
 *
 * 覆盖冻结契约 §2.1：
 *  - triggers：员工不存在 404 `EMPLOYEE_NOT_FOUND` 且不发查询；无触发器 `[]`；
 *    只查 `enabled=true`；`next_run_at ASC NULLS LAST, created_at ASC`；字段映射。
 *  - runs：员工不存在 404 且不发查询；只查 `employee_id=:id` +
 *    `agent_sessions.kind='employee_run'`（不串员工 / 不串 employee_chat）；
 *    count + list 两条 SQL、分页默认 20 / 上限 100；空页 `{data:[],total:0}`。
 */

interface FakeState {
  employees: Array<{ id: string }>;
  triggers: Array<Record<string, unknown>>;
  runs: Array<Record<string, unknown>>;
  total: number;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((row) => row.id === where.id) ?? null,
    ),
  };

  const queryCalls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource: any = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queryCalls.push({ sql, params });
      if (sql.includes('FROM "employee_trigger"')) return state.triggers;
      if (sql.includes("count(*)::int")) return [{ total: state.total }];
      if (sql.includes('FROM "agent_thread"')) return state.runs;
      return [];
    }),
  };

  const service = new EmployeeTriggerVisibilityService(
    employeeRepo,
    dataSource,
  );
  return { service, employeeRepo, dataSource, queryCalls };
}

function baseState(): FakeState {
  return {
    employees: [{ id: "emp-1" }],
    triggers: [],
    runs: [],
    total: 0,
  };
}

const iso = (min: number) => new Date(Date.UTC(2026, 11, 10, 7, min, 0));

describe("EmployeeTriggerVisibilityService（R351 · 定时运行可见性）", () => {
  describe("listTriggers", () => {
    it("① 员工不存在 → 404 EMPLOYEE_NOT_FOUND，不发任何查询 SQL", async () => {
      const state = baseState();
      const { service, queryCalls } = makeService(state);

      await expect(service.listTriggers("missing")).rejects.toMatchObject({
        errorCode: "EMPLOYEE_NOT_FOUND",
      });
      expect(queryCalls).toHaveLength(0);
    });

    it("② 无触发器 → []", async () => {
      const state = baseState();
      const { service } = makeService(state);

      await expect(service.listTriggers("emp-1")).resolves.toEqual([]);
    });

    it("③ 只查 enabled=true，按 nextRunAt ASC NULLS LAST, createdAt ASC，并映射契约字段", async () => {
      const state = baseState();
      state.triggers = [
        {
          id: "trg-1",
          kind: "cron",
          cronExpression: "*/5 * * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: iso(5),
          lastRunAt: null,
        },
        {
          id: "trg-2",
          kind: "cron",
          cronExpression: "0 9 * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: null,
          lastRunAt: iso(1),
        },
      ];
      const { service, queryCalls } = makeService(state);

      const result = await service.listTriggers("emp-1");

      expect(result).toEqual([
        {
          id: "trg-1",
          kind: "cron",
          cronExpression: "*/5 * * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: iso(5),
          lastRunAt: null,
          consecutiveFailures: 0,
          lastFailureAt: null,
          autoPausedReason: null,
        },
        {
          id: "trg-2",
          kind: "cron",
          cronExpression: "0 9 * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: null,
          lastRunAt: iso(1),
          consecutiveFailures: 0,
          lastFailureAt: null,
          autoPausedReason: null,
        },
      ]);

      expect(queryCalls).toHaveLength(1);
      const sql = queryCalls[0].sql;
      expect(sql).toContain('FROM "employee_trigger" t');
      expect(sql).toContain('t."employee_id" = $1');
      expect(sql).toContain('t."enabled" = true');
      expect(sql).toContain(
        'ORDER BY t."next_run_at" ASC NULLS LAST, t."created_at" ASC',
      );
      expect(queryCalls[0].params).toEqual(["emp-1"]);
    });

    it("③b includeDisabled=true → 返回全部行（含已停用），enabled DESC，不再按 enabled 过滤", async () => {
      const state = baseState();
      state.triggers = [
        {
          id: "trg-1",
          kind: "cron",
          cronExpression: "*/5 * * * *",
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: iso(5),
          lastRunAt: null,
        },
        {
          id: "trg-2",
          kind: "cron",
          cronExpression: "0 9 * * *",
          timezone: "Asia/Shanghai",
          enabled: false,
          nextRunAt: iso(1),
          lastRunAt: iso(1),
        },
      ];
      const { service, queryCalls } = makeService(state);

      const result = await service.listTriggers("emp-1", {
        includeDisabled: true,
      });

      expect(result).toHaveLength(2);
      expect(result[0].enabled).toBe(true);
      expect(result[1].enabled).toBe(false);
      expect(result[1].nextRunAt).toEqual(iso(1));
      expect(result[1].lastRunAt).toEqual(iso(1));

      expect(queryCalls).toHaveLength(1);
      const sql = queryCalls[0].sql;
      expect(sql).toContain('FROM "employee_trigger" t');
      expect(sql).not.toContain('t."enabled" = true');
      expect(sql).toContain(
        'ORDER BY t."enabled" DESC, t."next_run_at" ASC NULLS LAST, t."created_at" ASC',
      );
      expect(queryCalls[0].params).toEqual(["emp-1"]);
    });
  });

  describe("listRuns", () => {
    it("④ 员工不存在 → 404 EMPLOYEE_NOT_FOUND，不发任何查询 SQL", async () => {
      const state = baseState();
      const { service, queryCalls } = makeService(state);

      await expect(service.listRuns("missing")).rejects.toMatchObject({
        errorCode: "EMPLOYEE_NOT_FOUND",
      });
      expect(queryCalls).toHaveLength(0);
    });

    it("⑤ 空员工 → 空页（默认 page=1 / pageSize=20）", async () => {
      const state = baseState();
      const { service } = makeService(state);

      await expect(service.listRuns("emp-1")).resolves.toEqual({
        data: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("⑥ 只查同员工 + kind=employee_run，字段映射含 null 标题与最近活跃时间", async () => {
      const state = baseState();
      state.total = 2;
      state.runs = [
        {
          sessionId: "ses-1",
          threadId: "thr-1",
          status: "succeeded",
          title: "财务小美 · 定时执行",
          triggerSource: "cron:employee_trigger",
          createdAt: iso(10),
          lastActiveAt: iso(20),
        },
        {
          sessionId: "ses-2",
          threadId: "thr-2",
          status: "failed",
          title: null,
          triggerSource: "cron:employee_trigger",
          createdAt: iso(0),
          lastActiveAt: null,
        },
      ];
      const { service, queryCalls } = makeService(state);

      const result = await service.listRuns("emp-1");

      expect(result).toEqual({
        data: [
          {
            sessionId: "ses-1",
            threadId: "thr-1",
            status: "succeeded",
            title: "财务小美 · 定时执行",
            triggerSource: "cron:employee_trigger",
            createdAt: iso(10),
            lastActiveAt: iso(20),
          },
          {
            sessionId: "ses-2",
            threadId: "thr-2",
            status: "failed",
            title: null,
            triggerSource: "cron:employee_trigger",
            createdAt: iso(0),
            lastActiveAt: null,
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });

      // count + list 两条 SQL（常数条，无 N+1），两条都带同员工谓词。
      expect(queryCalls).toHaveLength(2);
      for (const call of queryCalls) {
        expect(call.sql).toContain('JOIN "agent_sessions" s');
        expect(call.sql).toContain('t."employee_id" = $1');
        expect(call.sql).toContain("s.\"kind\" = 'employee_run'");
        expect(call.params[0]).toBe("emp-1");
      }
      const listSql = queryCalls[1].sql;
      expect(listSql).toContain('ORDER BY s."createdAt" DESC');
      expect(listSql).toContain("LIMIT $2 OFFSET $3");
      expect(queryCalls[1].params).toEqual(["emp-1", 20, 0]);
    });

    it("⑦ 分页：page=3&pageSize=10 → LIMIT 10 OFFSET 20 并回显", async () => {
      const state = baseState();
      state.total = 21;
      const { service, queryCalls } = makeService(state);

      const result = await service.listRuns("emp-1", { page: 3, pageSize: 10 });

      expect(result.page).toBe(3);
      expect(result.pageSize).toBe(10);
      const listCall = queryCalls.find((c) => c.sql.includes("LIMIT $2"));
      expect(listCall?.params).toEqual(["emp-1", 10, 20]);
    });

    it("⑧ 分页钳制：pageSize 上限 100、非法回落 20、page 最小 1", async () => {
      const state = baseState();
      const { service, queryCalls } = makeService(state);

      const over = await service.listRuns("emp-1", { pageSize: 9999 });
      expect(over.pageSize).toBe(100);

      const bad = await service.listRuns("emp-1", {
        page: 0,
        pageSize: Number.NaN,
      });
      expect(bad.page).toBe(1);
      expect(bad.pageSize).toBe(20);

      const calls = queryCalls.filter((c) => c.sql.includes("LIMIT $2"));
      expect(calls[0].params).toEqual(["emp-1", 100, 0]);
      expect(calls[1].params).toEqual(["emp-1", 20, 0]);
    });
  });
});
