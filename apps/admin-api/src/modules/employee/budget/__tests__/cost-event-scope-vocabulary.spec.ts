import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ExtendEmployeeCostEventScope1790000000371 } from "../../../../migrations/1790000000371-ExtendEmployeeCostEventScope";
import {
  COST_EVENT_SCOPES,
  EmployeeCostEventFilterDto,
} from "../dto/employee-cost-event.dto";
import type { EmployeeCostEventSummaryQueryDto } from "../dto/employee-cost-event.dto";
import { EmployeeCostEventService } from "../employee-cost-event.service";

/**
 * W40-9：成本读面 scope 词表必须跟住表上 CHECK。
 *
 * 缺陷形态（单边漂移）：迁移 1790000000371 把 employee_cost_event."scope" 的
 * CHECK 扩到四值，而读面 COST_EVENT_SCOPES 停在两值 ⇒ 节点级事件
 * （node_run / assigned_employee）**写得进去、读不出来**：?scope= 直接被 IsIn
 * 判 400，byScope 分布也筛不出来。这类漂移 tsc 不报（两边都是字面量联合），
 * 只有跑本 spec 才红。
 *
 * 钉法刻意**不读迁移源码文本**：把迁移 up() 跑在假 QueryRunner 上，从它真正
 * 发出的 ADD CONSTRAINT ... CHECK SQL 里取值域，再与 COST_EVENT_SCOPES 逐值
 * 比对。约束一旦改词表（例如新增第五值）本 spec 即红，且无需把这里登记进
 * scripts/source-text-contracts.json——它断言的是运行时 SQL，不是文件字节。
 *
 * 验收级别：单测 / 内存替身（假 QueryRunner + 假 DataSource）。真 PG 上的
 * 23514 / 22001 语义与真库聚合由迁移全量与 real-pg spec 兜底。
 */

/** 跑迁移 up()，从 ADD CONSTRAINT 的 CHECK SQL 里抠出 IN 值域。 */
async function checkScopeValuesFromMigration(): Promise<string[]> {
  const queries: string[] = [];
  const runner = {
    query: jest.fn(async (sql: string) => {
      queries.push(sql);
      return [];
    }),
  };
  await new ExtendEmployeeCostEventScope1790000000371().up(runner as never);

  const addCheck = queries.find(
    (sql) => sql.includes("ADD CONSTRAINT") && sql.includes("CHECK"),
  );
  expect(addCheck).toBeDefined();
  const at = addCheck!.indexOf("IN (");
  // 结构断言：抠不到 IN 列表说明迁移 SQL 形态变了，这里必须红而不是静默空值。
  expect(at).toBeGreaterThan(-1);
  const values = [...addCheck!.slice(at + 4).matchAll(/'([^']+)'/g)].map(
    (m) => m[1],
  );
  expect(values.length).toBeGreaterThan(0);
  return values;
}

/** 读面 query DTO 的校验错误条数（0 = 该 scope 被接受）。 */
async function scopeErrorCount(
  payload: Record<string, unknown>,
): Promise<number> {
  const dto = plainToInstance(EmployeeCostEventFilterDto, payload);
  return (await validate(dto)).length;
}

function makeService(): {
  service: EmployeeCostEventService;
  calls: Array<[string, unknown[]]>;
} {
  const calls: Array<[string, unknown[]]> = [];
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    calls.push([sql, params]);
    return [] as unknown[];
  });
  return { service: new EmployeeCostEventService({ query } as never), calls };
}

describe("成本读面 scope 词表 · W40-9", () => {
  it("四值词表与迁移 371 的 CHECK 逐值一致（集合相等，单边加值即红）", async () => {
    expect([...COST_EVENT_SCOPES]).toEqual([
      "work_item",
      "run",
      "node_run",
      "assigned_employee",
    ]);

    const fromMigration = await checkScopeValuesFromMigration();
    expect(fromMigration).toHaveLength(4);
    expect([...fromMigration].sort()).toEqual([...COST_EVENT_SCOPES].sort());
  });

  it("读面接受迁移 CHECK 的全部四值（?scope= 不再 400）", async () => {
    // 取值域来源是**迁移实际发出的 CHECK**，不是 COST_EVENT_SCOPES 本身：
    // 这样常量若回退成两值，本用例同样红，而不是跟着常量一起「通过」。
    const fromMigration = await checkScopeValuesFromMigration();
    expect(fromMigration).toHaveLength(4);
    for (const scope of fromMigration) {
      await expect({ scope, errors: await scopeErrorCount({ scope }) }).toEqual(
        {
          scope,
          errors: 0,
        },
      );
    }
  });

  it("缺省不过滤：不带 scope 仍然通过", async () => {
    await expect(scopeErrorCount({})).resolves.toBe(0);
  });

  it("非法值仍被拒（不是放开成任意字符串）", async () => {
    for (const bad of [
      "budget_allocation",
      "node-run",
      "WORK_ITEM",
      "work_item,run",
      "",
    ]) {
      await expect(scopeErrorCount({ scope: bad })).resolves.toBeGreaterThan(0);
    }
  });

  it("聚合面不另设白名单：新值原样进 SQL 参数，byScope 按 scope 分组", async () => {
    const { service, calls } = makeService();
    await service.summary({
      scope: "node_run",
      from: "2026-12-01",
      to: "2026-12-31",
    } as unknown as EmployeeCostEventSummaryQueryDto);

    const [sql, params] = calls[0];
    expect(params).toContain("node_run");
    expect(sql).toContain('GROUP BY "scope"');
    // 值域闸门只有两处（DTO 的 IsIn + 表上 CHECK），SQL 不做二次过滤。
    expect(sql).not.toContain("scope IN (");
  });
});
