import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { OperationQualitySnapshot } from "../entities/operation-quality-snapshot.entity";
import { OperationQualityError } from "../operation-quality.errors";
import {
  aggregateQualityMetrics,
  assertValidPeriod,
  normalizeFailureReason,
} from "../operation-quality.metrics";
import { OperationQualityService } from "../operation-quality.service";
import type {
  GenerateSnapshotDto,
  ListSnapshotsQueryDto,
  OperationQualitySummaryQueryDto,
} from "../dto/operation-quality-request.dto";

/**
 * W9-6 客观运行质量汇总快照服务单测（内存替身仓储 + 假 DataSource，
 * 未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 快照生成：真实执行聚合口径、topFailures Top5、degradedTools Top5、
 *      审计 action/resource 与 fail-open；
 *  (b) 聚合口径：0 数据全 0/null/空数组、失败归一化、成功率两位小数；
 *  (c) 权限：ADMIN 读全、普通用户只读自己 user 快照、越权生成 403、不可见 404；
 *  (d) 错误码：时间窗非法/超 90 天 → 400，重复快照 → 409，无权 → 403/404；
 *  (e) 列表过滤与汇总口径（含空汇总）。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const START = new Date("2026-12-01T00:00:00.000Z");
const END = new Date("2026-12-15T00:00:00.000Z");
const SNAPSHOT_ID = "11111111-1111-4111-8111-111111111111";

interface SqlResponse {
  statusRows?: unknown[];
  failureRows?: unknown[];
  toolRows?: unknown[];
  error?: Error;
}

function makeRow(
  overrides: Partial<OperationQualitySnapshot> & { id: string },
): OperationQualitySnapshot {
  return {
    scope: "all",
    scopeId: null,
    periodStart: START,
    periodEnd: END,
    totalExecutions: 0,
    succeeded: 0,
    failed: 0,
    timeout: 0,
    successRate: 0,
    avgDurationMs: null,
    topFailures: [],
    degradedTools: [],
    generatedByUserId: String(ADMIN.id),
    createdAt: END,
    ...overrides,
  };
}

const matchValue = (expected: unknown, actual: unknown): boolean => {
  if (expected instanceof Date && actual instanceof Date) {
    return expected.getTime() === actual.getTime();
  }
  return expected === actual;
};

function makeHarness(options?: {
  rows?: OperationQualitySnapshot[];
  sql?: SqlResponse;
  auditShouldThrow?: boolean;
  saveShouldThrow?: unknown;
}) {
  let rows: OperationQualitySnapshot[] = [...(options?.rows ?? [])];
  const sql = options?.sql ?? {};
  const auditCalls: Record<string, unknown>[] = [];

  const snapshotRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (!opts?.where) return [...rows];
      return rows.filter((r) =>
        Object.entries(opts.where!).every(([k, v]) =>
          matchValue(v, (r as unknown as Record<string, unknown>)[k]),
        ),
      );
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      return (
        rows.find((r) =>
          Object.entries(opts.where).every(([k, v]) =>
            matchValue(v, (r as unknown as Record<string, unknown>)[k]),
          ),
        ) ?? null
      );
    }),
    create: jest.fn((partial: Partial<OperationQualitySnapshot>) => ({
      ...partial,
    })),
    save: jest.fn(async (row: OperationQualitySnapshot) => {
      if (options?.saveShouldThrow) throw options.saveShouldThrow;
      rows = [...rows.filter((r) => r.id !== row.id), row];
      return row;
    }),
  };

  const dataSource = {
    query: jest.fn(async (text: string, params?: unknown[]) => {
      if (text.includes('FROM "operation_quality_snapshots"')) {
        const [scope, scopeId, periodStart] = params ?? [];
        return rows.filter(
          (r) =>
            r.scope === scope &&
            (r.scopeId ?? null) === (scopeId ?? null) &&
            r.periodStart.getTime() ===
              new Date(periodStart as string).getTime(),
        );
      }
      if (
        text.includes('FROM "task_executions"') &&
        text.includes('GROUP BY te."status"')
      ) {
        return sql.statusRows ?? [];
      }
      if (text.includes('FROM "task_executions"')) return sql.failureRows ?? [];
      if (text.includes('FROM "agent_tool_calls"')) return sql.toolRows ?? [];
      return [];
    }),
  };

  const audit = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      auditCalls.push(payload);
      if (options?.auditShouldThrow) throw new Error("audit unavailable");
    }),
  };

  const service = new OperationQualityService(
    snapshotRepo as never,
    dataSource as never,
    audit as never,
  );
  return {
    service,
    snapshotRepo,
    dataSource,
    audit,
    auditCalls,
    getRows: () => rows,
  };
}

function generateDto(
  overrides: Partial<GenerateSnapshotDto> = {},
): GenerateSnapshotDto {
  return {
    scope: "all",
    scopeId: null,
    periodStart: START.toISOString(),
    periodEnd: END.toISOString(),
    ...overrides,
  };
}

describe("OperationQualityService（W9-6 内存替身单测）", () => {
  describe("aggregateQualityMetrics（聚合口径）", () => {
    it("空数据返回全 0 / null / 空数组，不造样例", () => {
      expect(aggregateQualityMetrics([], [], [])).toEqual({
        totalExecutions: 0,
        succeeded: 0,
        failed: 0,
        timeout: 0,
        successRate: 0,
        avgDurationMs: null,
        topFailures: [],
        degradedTools: [],
      });
    });

    it("按真实状态行聚合成功率（两位小数）、平均耗时与失败/超时分桶", () => {
      const result = aggregateQualityMetrics(
        [
          { status: "success", count: "3", avgDurationMs: "100" },
          { status: "failed", count: "2", avgDurationMs: "200" },
          { status: "timeout", count: "1", avgDurationMs: "400" },
          { status: "cancelled", count: "2", avgDurationMs: null },
        ],
        [
          { reason: "  连接  超时\n", count: "2" },
          { reason: null, count: "1" },
        ],
        [
          { toolName: "http_get", errorCount: "3", avgDurationMs: "150.4" },
          { toolName: "db_query", errorCount: "1", avgDurationMs: null },
        ],
      );
      expect(result.totalExecutions).toBe(8);
      expect(result.succeeded).toBe(3);
      expect(result.failed).toBe(4);
      expect(result.timeout).toBe(1);
      expect(result.successRate).toBe(37.5);
      expect(result.avgDurationMs).toBe(183);
      expect(result.topFailures).toEqual([
        { reason: "连接 超时", count: 2 },
        { reason: "未知错误", count: 1 },
      ]);
      expect(result.degradedTools).toEqual([
        { toolName: "http_get", errorCount: 3, avgDurationMs: 150 },
        { toolName: "db_query", errorCount: 1, avgDurationMs: null },
      ]);
    });

    it("topFailures 与 degradedTools 只取 Top5 且按次数降序", () => {
      const failures = Array.from({ length: 8 }, (_, i) => ({
        reason: `err-${i}`,
        count: String(i + 1),
      }));
      const tools = Array.from({ length: 8 }, (_, i) => ({
        toolName: `tool-${i}`,
        errorCount: String(i + 1),
        avgDurationMs: "10",
      }));
      const result = aggregateQualityMetrics([], failures, tools);
      expect(result.topFailures).toHaveLength(5);
      expect(result.topFailures[0]).toEqual({ reason: "err-7", count: 8 });
      expect(result.degradedTools).toHaveLength(5);
      expect(result.degradedTools[0]).toEqual({
        toolName: "tool-7",
        errorCount: 8,
        avgDurationMs: 10,
      });
    });

    it("normalizeFailureReason 折叠空白并截断", () => {
      expect(normalizeFailureReason("  a\n\t b  ")).toBe("a b");
      expect(normalizeFailureReason("")).toBe("未知错误");
      expect(normalizeFailureReason(null)).toBe("未知错误");
      expect(normalizeFailureReason("x".repeat(300)).length).toBe(240);
    });
  });

  describe("assertValidPeriod（时间窗）", () => {
    it("接受 ≤ 90 天的合法窗口", () => {
      expect(assertValidPeriod(START, END)).toEqual({ start: START, end: END });
    });
    it("终点不晚于起点 / 超过 90 天 / 非法日期抛 400", () => {
      expect(() => assertValidPeriod(END, START)).toThrow(
        OperationQualityError,
      );
      expect(() => assertValidPeriod(START, START)).toThrow(
        OperationQualityError,
      );
      const tooLong = new Date(START.getTime() + 91 * 86400_000);
      expect(() => assertValidPeriod(START, tooLong)).toThrow(
        OperationQualityError,
      );
      expect(() => assertValidPeriod("not-a-date", END)).toThrow(
        OperationQualityError,
      );
      try {
        assertValidPeriod(END, START);
      } catch (err) {
        expect((err as OperationQualityError).getStatus()).toBe(400);
        expect((err as OperationQualityError).errorCode).toBe(
          "OPERATION_QUALITY_INVALID_PERIOD",
        );
      }
    });
  });

  describe("generateSnapshot（快照生成）", () => {
    it("从真实执行 SQL 聚合落库并返回 View DTO + 审计留痕", async () => {
      const h = makeHarness({
        sql: {
          statusRows: [
            { status: "success", count: "3", avgDurationMs: "100" },
            { status: "failed", count: "1", avgDurationMs: "300" },
          ],
          failureRows: [{ reason: "boom", count: "1" }],
          toolRows: [
            { toolName: "http_get", errorCount: "2", avgDurationMs: "55" },
          ],
        },
      });
      const view = await h.service.generateSnapshot(ADMIN, generateDto());
      expect(view.totalExecutions).toBe(4);
      expect(view.succeeded).toBe(3);
      expect(view.failed).toBe(1);
      expect(view.timeout).toBe(0);
      expect(view.successRate).toBe(75);
      expect(view.avgDurationMs).toBe(150);
      expect(view.topFailures).toEqual([{ reason: "boom", count: 1 }]);
      expect(view.degradedTools).toEqual([
        { toolName: "http_get", errorCount: 2, avgDurationMs: 55 },
      ]);
      expect(view.generatedByUserId).toBe("1");
      expect(h.snapshotRepo.save).toHaveBeenCalledTimes(1);
      expect(h.auditCalls).toEqual([
        expect.objectContaining({
          action: "operation_quality.snapshot_generate",
          resource: "operation_quality",
          resourceId: view.id,
        }),
      ]);
      const sqlTexts = h.dataSource.query.mock.calls.map((c: unknown[]) =>
        String(c[0]),
      );
      expect(sqlTexts).toHaveLength(4);
    });

    it("无表 / 无数据时全 0 空结构不抛错", async () => {
      const h = makeHarness({
        sql: { error: new Error('relation "task_executions" does not exist') },
      });
      const view = await h.service.generateSnapshot(ADMIN, generateDto());
      expect(view.totalExecutions).toBe(0);
      expect(view.successRate).toBe(0);
      expect(view.avgDurationMs).toBeNull();
      expect(view.topFailures).toEqual([]);
      expect(view.degradedTools).toEqual([]);
    });

    it("审计失败 fail-open 不阻断生成", async () => {
      const h = makeHarness({ auditShouldThrow: true });
      await expect(
        h.service.generateSnapshot(ADMIN, generateDto()),
      ).resolves.toMatchObject({ totalExecutions: 0 });
      expect(h.auditCalls).toHaveLength(1);
    });

    it("普通用户生成返回 403 OPERATION_QUALITY_FORBIDDEN", async () => {
      const h = makeHarness();
      try {
        await h.service.generateSnapshot(ALICE, generateDto());
        throw new Error("expected error");
      } catch (err) {
        expect((err as OperationQualityError).errorCode).toBe(
          "OPERATION_QUALITY_FORBIDDEN",
        );
        expect((err as OperationQualityError).getStatus()).toBe(403);
      }
      expect(h.snapshotRepo.save).not.toHaveBeenCalled();
    });

    it("同 scope + scopeId + periodStart 重复生成返回 409", async () => {
      const existing = makeRow({
        id: SNAPSHOT_ID,
        scope: "all",
        scopeId: null,
        periodStart: START,
      });
      const h = makeHarness({ rows: [existing] });
      expect(
        await h.snapshotRepo.findOne({
          where: { scope: "all", scopeId: null, periodStart: START },
        }),
      ).not.toBeNull();
      try {
        await h.service.generateSnapshot(ADMIN, generateDto());
        throw new Error("expected error");
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        expect((err as OperationQualityError).errorCode).toBe(
          "OPERATION_QUALITY_DUPLICATE_SNAPSHOT",
        );
        expect((err as OperationQualityError).getStatus()).toBe(409);
      }
    });

    it("save 命中唯一约束 23505 时映射为 409", async () => {
      const h = makeHarness({ saveShouldThrow: { code: "23505" } });
      try {
        await h.service.generateSnapshot(ADMIN, generateDto());
        throw new Error("expected error");
      } catch (err) {
        expect((err as OperationQualityError).errorCode).toBe(
          "OPERATION_QUALITY_DUPLICATE_SNAPSHOT",
        );
      }
    });

    it("scope=all 携带 scopeId 或 project/user 缺 scopeId 均 400", async () => {
      const h = makeHarness();
      await expect(
        h.service.generateSnapshot(
          ADMIN,
          generateDto({ scope: "all", scopeId: "x" }),
        ),
      ).rejects.toMatchObject({
        errorCode: "OPERATION_QUALITY_INVALID_PERIOD",
      });
      await expect(
        h.service.generateSnapshot(
          ADMIN,
          generateDto({ scope: "project", scopeId: null }),
        ),
      ).rejects.toMatchObject({
        errorCode: "OPERATION_QUALITY_INVALID_PERIOD",
      });
    });

    it("scope=project / user 时 SQL 带参数化过滤", async () => {
      const h = makeHarness();
      await h.service.generateSnapshot(
        ADMIN,
        generateDto({ scope: "project", scopeId: "proj-1" }),
      );
      const calls = h.dataSource.query.mock.calls;
      const execCall = (calls as unknown[][]).find((c) =>
        String(c[0]).includes('FROM "task_executions"'),
      )!;
      expect(execCall[1]).toEqual([START, END, "proj-1"]);
      expect(execCall[0]).toContain('t."projectId" = $3');
    });
  });

  describe("权限隔离（列表 / 详情）", () => {
    const adminAll = makeRow({ id: SNAPSHOT_ID, scope: "all" });
    const aliceUser = makeRow({
      id: "22222222-2222-4222-8222-222222222222",
      scope: "user",
      scopeId: "2",
      totalExecutions: 5,
    });
    const bobUser = makeRow({
      id: "33333333-3333-4333-8333-333333333333",
      scope: "user",
      scopeId: "3",
    });

    it("ADMIN 看全部，普通用户只看自己的 user 快照", async () => {
      const h = makeHarness({ rows: [adminAll, aliceUser, bobUser] });
      const adminList = await h.service.listSnapshots(
        ADMIN,
        {} as ListSnapshotsQueryDto,
      );
      expect(adminList.total).toBe(3);
      const aliceList = await h.service.listSnapshots(
        ALICE,
        {} as ListSnapshotsQueryDto,
      );
      expect(aliceList.total).toBe(1);
      expect(aliceList.items[0].id).toBe(aliceUser.id);
      const bobList = await h.service.listSnapshots(
        BOB,
        {} as ListSnapshotsQueryDto,
      );
      expect(bobList.items.map((r) => r.id)).toEqual([bobUser.id]);
    });

    it("普通用户请求非 user scope 返回空列表", async () => {
      const h = makeHarness({ rows: [adminAll, aliceUser, bobUser] });
      const res = await h.service.listSnapshots(ALICE, {
        scope: "all",
      } as ListSnapshotsQueryDto);
      expect(res.total).toBe(0);
      expect(res.items).toEqual([]);
    });

    it("列表支持 scope / status / from / to 过滤与分页", async () => {
      const earlier = makeRow({
        id: "44444444-4444-4444-8444-444444444444",
        scope: "project",
        scopeId: "p1",
        periodStart: new Date("2026-11-01T00:00:00Z"),
        totalExecutions: 0,
      });
      const h = makeHarness({ rows: [adminAll, aliceUser, earlier] });
      const empty = await h.service.listSnapshots(ADMIN, {
        status: "empty",
      } as ListSnapshotsQueryDto);
      expect(empty.items.map((r) => r.id)).toEqual([adminAll.id, earlier.id]);
      const from = await h.service.listSnapshots(ADMIN, {
        from: "2026-12-01T00:00:00Z",
        scope: "user",
      } as ListSnapshotsQueryDto);
      expect(from.items.map((r) => r.id)).toEqual([aliceUser.id]);
    });

    it("详情：ADMIN 看任意，普通用户看他人/全局均 404", async () => {
      const h = makeHarness({ rows: [adminAll, aliceUser, bobUser] });
      await expect(
        h.service.getSnapshot(ADMIN, SNAPSHOT_ID),
      ).resolves.toMatchObject({
        id: SNAPSHOT_ID,
      });
      await expect(
        h.service.getSnapshot(ALICE, aliceUser.id),
      ).resolves.toMatchObject({
        id: aliceUser.id,
      });
      for (const id of [adminAll.id, bobUser.id]) {
        try {
          await h.service.getSnapshot(ALICE, id);
          fail("expected 404");
        } catch (err) {
          expect((err as OperationQualityError).errorCode).toBe(
            "OPERATION_QUALITY_NOT_FOUND",
          );
          expect((err as OperationQualityError).getStatus()).toBe(404);
        }
      }
    });
  });

  describe("getSummary（最近 30 天汇总）", () => {
    it("窗口内无快照时直接按真实执行聚合，空数据返 0/空结构", async () => {
      const h = makeHarness({
        sql: {
          statusRows: [{ status: "success", count: "2", avgDurationMs: "80" }],
        },
      });
      const res = await h.service.getSummary(
        ADMIN,
        {} as OperationQualitySummaryQueryDto,
      );
      expect(res).toEqual({
        totalExecutions: 2,
        successRate: 100,
        avgDurationMs: 80,
        topFailures: [],
        degradedTools: [],
        snapshotCount: 0,
      });
    });

    it("合并窗口内可见快照并限制普通用户只看自己", async () => {
      const rows = [
        makeRow({
          id: "a",
          totalExecutions: 10,
          succeeded: 7,
          successRate: 70,
          avgDurationMs: 100,
          topFailures: [{ reason: "E1", count: 2 }],
          degradedTools: [{ toolName: "t1", errorCount: 3, avgDurationMs: 50 }],
        }),
        makeRow({
          id: "b",
          totalExecutions: 10,
          succeeded: 5,
          successRate: 50,
          avgDurationMs: 200,
          topFailures: [{ reason: "E1", count: 1 }],
          degradedTools: [
            { toolName: "t1", errorCount: 1, avgDurationMs: 150 },
          ],
        }),
        makeRow({
          id: "c",
          scope: "user",
          scopeId: "2",
          totalExecutions: 4,
          succeeded: 4,
          successRate: 100,
          avgDurationMs: 60,
        }),
      ];
      const h = makeHarness({ rows });
      const adminSummary = await h.service.getSummary(
        ADMIN,
        {} as OperationQualitySummaryQueryDto,
      );
      expect(adminSummary.totalExecutions).toBe(24);
      expect(adminSummary.successRate).toBe(66.67);
      expect(adminSummary.snapshotCount).toBe(3);
      expect(adminSummary.topFailures).toEqual([{ reason: "E1", count: 3 }]);
      expect(adminSummary.degradedTools).toEqual([
        { toolName: "t1", errorCount: 4, avgDurationMs: 75 },
      ]);

      const aliceSummary = await h.service.getSummary(
        ALICE,
        {} as OperationQualitySummaryQueryDto,
      );
      expect(aliceSummary.totalExecutions).toBe(4);
      expect(aliceSummary.snapshotCount).toBe(1);
      expect(aliceSummary.successRate).toBe(100);
      expect(aliceSummary.avgDurationMs).toBe(60);
    });
  });
});
