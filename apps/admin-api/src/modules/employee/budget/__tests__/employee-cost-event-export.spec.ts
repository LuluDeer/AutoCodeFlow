import * as fs from "node:fs";
import * as path from "node:path";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeCostEventController } from "../employee-cost-event.controller";
import {
  EmployeeCostEventExportQueryDto,
  EmployeeCostEventFilterDto,
} from "../dto/employee-cost-event.dto";
import {
  COST_EVENT_EXPORT_CSV_HEADER,
  EmployeeCostEventService,
} from "../employee-cost-event.service";
import type { AuditLogPayload } from "../../../audit/audit.service";

/**
 * 成本事件 CSV 导出：service 走内存 DataSource 替身（真实调用 exportCsv 的
 * SQL/参数路径）、controller 头与审计、静态路由/角色装饰、DTO 继承关系。
 */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    scope: "work_item",
    scopeId: "00000000-0000-4000-8000-0000000000aa",
    workItemId: "00000000-0000-4000-8000-0000000000aa",
    amountRu: "1.2500",
    createdAt: "2026-12-10T02:00:00.000Z",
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

describe("EmployeeCostEventService.exportCsv（内存替身）", () => {
  it("SQL：与 list 同一过滤条件、按 created_at/id 倒序、LIMIT 占位符参数为 limit+1", async () => {
    const { service, query } = makeService((_sql, _params) => [
      row(),
      row({ id: "00000000-0000-4000-8000-000000000002" }),
      row({ id: "00000000-0000-4000-8000-000000000003" }),
    ]);
    const scopeId = "00000000-0000-4000-8000-0000000000bb";
    const workItemId = "00000000-0000-4000-8000-0000000000cc";

    const result = await service.exportCsv({
      ...WINDOW,
      scope: "work_item",
      scopeId,
      workItemId,
      limit: 2,
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    // LIMIT 参数占位符是最后一个过滤参数之后的 $6；参数值为 limit+1。
    expect(sql).toContain("LIMIT $6::int");
    expect(sql).not.toContain("OFFSET");
    expect(sql).not.toContain("count(*) OVER");
    expect(sql).toContain('"created_at" >= $1::timestamptz');
    expect(sql).toContain('"created_at" <= $2::timestamptz');
    expect(sql).toContain('"scope" = $3');
    expect(sql).toContain('"scope_id" = $4::uuid');
    expect(sql).toContain('"work_item_id" = $5::uuid');
    expect(sql).toContain('ORDER BY "created_at" DESC, "id" DESC');
    expect(sql).toContain('"amount_ru"::text AS "amountRu"');

    expect(params).toHaveLength(6);
    expect(params[0]).toBeInstanceOf(Date);
    expect(params[1]).toBeInstanceOf(Date);
    expect((params[0] as Date).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect((params[1] as Date).toISOString()).toBe("2026-12-31T23:59:59.999Z");
    expect(params.slice(2)).toEqual(["work_item", scopeId, workItemId, 3]);

    expect(result.truncated).toBe(true);
    expect(result.rowCount).toBe(2);
    expect(result.limit).toBe(2);
    expect(result.from).toBe("2026-12-01T00:00:00.000Z");
    expect(result.to).toBe("2026-12-31T23:59:59.999Z");

    expect(result.csv.startsWith("\uFEFF")).toBe(true);
    const lines = result.csv
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\n");
    expect(lines).toHaveLength(1 + 2 + 1);
    expect(lines[0]).toBe(COST_EVENT_EXPORT_CSV_HEADER.join(","));
    expect(lines[lines.length - 1]).toBe("# truncated at 2 rows");
  });

  it("无过滤条件时只有 $1/$2 时间窗 + LIMIT $3；恰好 limit 行不算截断", async () => {
    const { service, query } = makeService(() => [row(), row({ id: "b" })]);
    const result = await service.exportCsv({ ...WINDOW, limit: 2 });

    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("LIMIT $3::int");
    expect(sql).not.toContain('"scope" = ');
    expect(params).toHaveLength(3);
    expect(params[2]).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.rowCount).toBe(2);
    expect(result.csv).not.toContain("# truncated");
  });

  it("空集只有表头 + BOM；空 workItemId 落空串", async () => {
    const { service } = makeService(() => []);
    const empty = await service.exportCsv(WINDOW);
    expect(empty.csv).toBe(`\uFEFF${COST_EVENT_EXPORT_CSV_HEADER.join(",")}\n`);
    expect(empty.rowCount).toBe(0);
    expect(empty.truncated).toBe(false);

    const withNull = makeService(() => [row({ workItemId: null })]);
    const res = await withNull.service.exportCsv({ ...WINDOW, limit: 10 });
    const data = res.csv.trimEnd().split("\n")[1];
    expect(data.endsWith(",,1.2500")).toBe(true);
    expect(data.split(",")).toContain("");
  });

  it("CSV 转义：逗号 / 双引号 / 换行 / 公式前缀，金额保留原串精度", async () => {
    const { service } = makeService(() => [
      row({
        id: "id,with,comma",
        scopeId: 'scope"quote',
        workItemId: "line1\nline2",
        amountRu: "=1+1",
        createdAt: "2026-12-10T02:00:00.000Z",
      }),
      row({ amountRu: "9007199254740993.1234", scope: "@SUM(A1)" }),
      row({ amountRu: "-1.0000", scope: "+1" }),
    ]);
    const res = await service.exportCsv({ ...WINDOW, limit: 10 });
    const lines = res.csv
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\n");
    // 换行被引号包裹 → 该数据行跨两物理行（引号内的 \n 是数据，不是行分隔）。
    expect(res.csv).toContain(
      '"id,with,comma",2026-12-10T02:00:00.000Z,work_item,"scope""quote","line1\nline2",\'=1+1',
    );
    expect(lines[2]).toBe("line2\",'=1+1");
    expect(lines[3]).toContain("9007199254740993.1234");
    expect(lines[3]).toContain("'@SUM(A1)");
    expect(lines[4]).toContain("'-1.0000");
    expect(lines[4]).toContain("'+1");
  });

  it("limit clamp：缺省 10000、超过上限按 10000、0/负数/NaN 回落到 1 或默认", async () => {
    const cases: Array<[unknown, number]> = [
      [undefined, 10000],
      [50_000, 10000],
      [0, 1],
      [-3, 1],
      ["abc", 10000],
      [2.9, 2],
    ];
    for (const [raw, expected] of cases) {
      const { service, query } = makeService(() => []);
      const res = await service.exportCsv({
        ...WINDOW,
        limit: raw as number | undefined,
      });
      expect(res.limit).toBe(expected);
      const params = query.mock.calls[0][1] as unknown[];
      expect(params[params.length - 1]).toBe(expected + 1);
    }
  });

  it("非法时间窗 fail-closed（400），不查库", async () => {
    const { service, query } = makeService(() => []);
    await expect(
      service.exportCsv({ from: "2026-12-31", to: "2026-12-01" }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(query).not.toHaveBeenCalled();
  });
});

describe("EmployeeCostEventController.exportCsv", () => {
  function makeController(
    result: any,
    auditImpl?: (entry: AuditLogPayload) => Promise<void>,
  ) {
    const service = { exportCsv: jest.fn(async () => result) };
    const audit = auditImpl ? { log: jest.fn(auditImpl) } : undefined;
    const controller = new EmployeeCostEventController(
      service as never,
      audit as never,
    );
    const headers: Record<string, string> = {};
    const res = {
      setHeader: jest.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      send: jest.fn(),
    };
    return { controller, service, audit, res, headers };
  }
  const baseResult = {
    csv: "\uFEFFx\n",
    rowCount: 1,
    limit: 10000,
    truncated: true,
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-31T23:59:59.999Z",
  };
  const user = { id: 7, username: "admin-7" } as never;

  it("写全部响应头 + send(csv) + audit.log 调用", async () => {
    const { controller, service, audit, res, headers } = makeController(
      baseResult,
      async () => {},
    );
    await controller.exportCsv({ ...WINDOW, limit: 10 }, user, res as never);

    expect(service.exportCsv).toHaveBeenCalledWith({ ...WINDOW, limit: 10 });
    expect(headers["Content-Type"]).toBe("text/csv; charset=utf-8");
    expect(headers["Content-Disposition"]).toBe(
      'attachment; filename="employee-cost-events.csv"',
    );
    expect(headers["X-Result-Truncated"]).toBe("1");
    expect(headers["X-Result-Limit"]).toBe("10000");
    expect(headers["X-Audit-Recorded"]).toBe("1");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(res.send).toHaveBeenCalledWith("\uFEFFx\n");

    expect(audit!.log).toHaveBeenCalledTimes(1);
    expect(audit!.log.mock.calls[0][0]).toMatchObject({
      userId: 7,
      username: "admin-7",
      action: "employee.cost_event.export",
      resource: "employee_cost_event",
      result: "success",
      detail: {
        filters: {
          scope: null,
          scopeId: null,
          workItemId: null,
          from: "2026-12-01",
          to: "2026-12-31",
        },
        rowCount: 1,
        limit: 10000,
        truncated: true,
        exportedBy: "admin-7",
      },
    });
  });

  it("审计失败不回滚：X-Audit-Recorded=0 且仍 send", async () => {
    const { controller, res, headers } = makeController(
      baseResult,
      async () => {
        throw new Error("db down");
      },
    );
    await controller.exportCsv({ ...WINDOW }, user, res as never);
    expect(headers["X-Audit-Recorded"]).toBe("0");
    expect(res.send).toHaveBeenCalledWith("\uFEFFx\n");
  });

  it("审计缺席：X-Audit-Recorded=0，仍然 send", async () => {
    const { controller, res, headers } = makeController(baseResult);
    await controller.exportCsv({ ...WINDOW }, user, res as never);
    expect(headers["X-Audit-Recorded"]).toBe("0");
    expect(res.send).toHaveBeenCalled();
  });

  it("未截断时 X-Result-Truncated=0", async () => {
    const { controller, res, headers } = makeController({
      ...baseResult,
      truncated: false,
    });
    await controller.exportCsv({ ...WINDOW }, user, res as never);
    expect(headers["X-Result-Truncated"]).toBe("0");
  });
});

describe("EmployeeCostEventController 静态契约", () => {
  it("类级 JwtAuthGuard + @Roles(ADMIN) 不变", () => {
    expect(Reflect.getMetadata(ROLES_KEY, EmployeeCostEventController)).toEqual(
      [UserRole.ADMIN],
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EmployeeCostEventController),
    ).toEqual(expect.arrayContaining([JwtAuthGuard]));
  });

  it("GET employee-cost-events/export 路由 + 方法级 @Roles(ADMIN)", () => {
    const handler = EmployeeCostEventController.prototype.exportCsv;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("export");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);
  });

  it("export 路由声明在 summary 之前（静态段，无 :id 路由冲突）", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "employee-cost-event.controller.ts"),
      "utf8",
    );
    const exportAt = src.indexOf('@Get("export")');
    const summaryAt = src.indexOf('@Get("summary")');
    expect(exportAt).toBeGreaterThan(-1);
    expect(summaryAt).toBeGreaterThan(exportAt);
  });
});

describe("EmployeeCostEventExportQueryDto 继承 filter 并只新增 limit", () => {
  it("继承 EmployeeCostEventFilterDto 且限字段声明在 export DTO 上", () => {
    expect(
      Object.getPrototypeOf(EmployeeCostEventExportQueryDto.prototype),
    ).toBe(EmployeeCostEventFilterDto.prototype);
    const dto = new EmployeeCostEventExportQueryDto();
    expect(dto).toBeInstanceOf(EmployeeCostEventFilterDto);
    expect(dto.limit).toBe(10000);
  });
});
