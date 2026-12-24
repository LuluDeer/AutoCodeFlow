import { FindOperator, type DataSource, type Repository } from "typeorm";

import type { AuthUser } from "../../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../../audit/audit.service";
import { UserRole } from "../../../../users/entities/user.entity";
import { KbSource } from "../../entities/kb-source.entity";
import type { KbIngestService } from "../../kb-ingest.service";
import { KbSourceSchedule } from "../entities/kb-source-schedule.entity";
import { KbSourceScheduleRun } from "../entities/kb-source-schedule-run.entity";
import { KbIngestScheduleService } from "../kb-ingest-schedule.service";

/**
 * W7-2 知识库采集定时同步服务单测（第 2 级：内存替身）。
 *
 * 覆盖：
 *  (a) 创建：来源归属校验、重复计划 409、非法间隔 400、nextRunAt = now + interval；
 *  (b) 更新：间隔 / 启停 / 显式 nextRunAt、重新开启且过期时重算 nextRunAt；
 *  (c) 删除：事务内删除计划与运行记录；
 *  (d) 到期认领：只认领 enabled 且到期的计划，原子推进 nextRunAt，单个失败不影响其他；
 *  (e) 立即运行：成功 / 失败都落运行记录并更新计划摘要，失败不抛错；
 *  (f) 列表与运行记录：归属隔离（非创建者 404）、运行记录时间倒序与分页。
 */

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
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};

const SOURCE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const SCHEDULE_ID = "33333333-3333-4333-8333-333333333333";
const SCHEDULE_B_ID = "44444444-4444-4444-8444-444444444444";
const SCHEDULE_C_ID = "55555555-5555-4555-8555-555555555555";

function matchValue(cond: unknown, rowVal: unknown): boolean {
  if (cond instanceof FindOperator) {
    const value = cond.value as unknown;
    if (cond.type === "in") return (value as unknown[]).includes(rowVal);
    if (cond.type === "isNull") return rowVal == null;
    return false;
  }
  return rowVal === cond;
}

function matchWhere(where: unknown, row: Record<string, unknown>): boolean {
  if (Array.isArray(where)) return where.some((w) => matchWhere(w, row));
  const conds = (where ?? {}) as Record<string, unknown>;
  return Object.entries(conds).every(([key, cond]) =>
    matchValue(cond, row[key]),
  );
}

function makeSource(over: Partial<KbSource> = {}): KbSource {
  return {
    id: SOURCE_ID,
    url: "https://example.com/doc",
    title: "示例页面",
    status: "ready",
    lastFetchedAt: null,
    contentHash: null,
    docId: null,
    errorMessage: null,
    createdByUserId: String(ALICE.id),
    createdAt: new Date("2026-12-24T00:00:00Z"),
    updatedAt: new Date("2026-12-24T00:00:00Z"),
    ...over,
  };
}

function makeSchedule(over: Partial<KbSourceSchedule> = {}): KbSourceSchedule {
  return {
    id: SCHEDULE_ID,
    sourceId: SOURCE_ID,
    intervalMinutes: 60,
    enabled: true,
    nextRunAt: new Date("2026-12-24T11:00:00Z"),
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdByUserId: String(ALICE.id),
    createdAt: new Date("2026-12-24T09:00:00Z"),
    updatedAt: new Date("2026-12-24T09:00:00Z"),
    ...over,
  };
}

function makeScheduleRepo(seed: KbSourceSchedule[]) {
  const rows = seed.map((row) => ({ ...row }));
  let seq = 0;
  return {
    rows,
    findOne: jest.fn(
      async (
        opts: { where?: unknown } = {},
      ): Promise<KbSourceSchedule | null> =>
        rows.find((row) => matchWhere(opts.where, row as never)) ?? null,
    ),
    findAndCount: jest.fn(
      async (
        opts: { where?: unknown; skip?: number; take?: number } = {},
      ): Promise<[KbSourceSchedule[], number]> => {
        const hit = rows
          .filter((row) => matchWhere(opts.where, row as never))
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          );
        const start = opts.skip ?? 0;
        const end =
          typeof opts.take === "number" ? start + opts.take : undefined;
        return [hit.slice(start, end), hit.length];
      },
    ),
    create: jest.fn(
      (data: Partial<KbSourceSchedule>) => ({ ...data }) as KbSourceSchedule,
    ),
    save: jest.fn(async (row: KbSourceSchedule): Promise<KbSourceSchedule> => {
      const now = new Date();
      if (!row.id) row.id = `sched-${++seq}`;
      if (!row.createdAt) row.createdAt = now;
      if (!row.updatedAt) row.updatedAt = now;
      const index = rows.findIndex((r) => r.id === row.id);
      if (index >= 0) rows[index] = row;
      else rows.push(row);
      return row;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Partial<KbSourceSchedule>,
      ) => {
        const hit = rows.filter((row) => matchWhere(criteria, row as never));
        for (const row of hit) Object.assign(row, patch);
        return { affected: hit.length };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      const keep = rows.filter((row) => !matchWhere(criteria, row as never));
      rows.length = 0;
      rows.push(...keep);
      return { affected: before - keep.length };
    }),
    /** 模拟 `claimDueSchedules` 的条件 UPDATE：认领并推进 nextRunAt。 */
    query: jest.fn(async (_sql: string, params: unknown[] = []) => {
      const now = params[0] instanceof Date ? params[0] : new Date();
      const limit = typeof params[1] === "number" ? params[1] : 50;
      const due = rows
        .filter(
          (row) => row.enabled && row.nextRunAt.getTime() <= now.getTime(),
        )
        .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())
        .slice(0, limit);
      return due.map((row) => {
        row.nextRunAt = new Date(now.getTime() + row.intervalMinutes * 60_000);
        row.updatedAt = now;
        return { ...row };
      });
    }),
  };
}

function makeRunRepo(seed: KbSourceScheduleRun[] = []) {
  const rows = seed.map((row) => ({ ...row }));
  let seq = 0;
  return {
    rows,
    findAndCount: jest.fn(
      async (
        opts: { where?: unknown; skip?: number; take?: number } = {},
      ): Promise<[KbSourceScheduleRun[], number]> => {
        const hit = rows
          .filter((row) => matchWhere(opts.where, row as never))
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          );
        const start = opts.skip ?? 0;
        const end =
          typeof opts.take === "number" ? start + opts.take : undefined;
        return [hit.slice(start, end), hit.length];
      },
    ),
    create: jest.fn(
      (data: Partial<KbSourceScheduleRun>) =>
        ({ ...data }) as KbSourceScheduleRun,
    ),
    save: jest.fn(
      async (row: KbSourceScheduleRun): Promise<KbSourceScheduleRun> => {
        if (!row.id) row.id = `run-${++seq}`;
        if (!row.createdAt) row.createdAt = new Date();
        rows.push(row);
        return row;
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      const keep = rows.filter((row) => !matchWhere(criteria, row as never));
      rows.length = 0;
      rows.push(...keep);
      return { affected: before - keep.length };
    }),
  };
}

function makeSourceRepo(seed: KbSource[]) {
  return {
    findOne: jest.fn(
      async (opts: { where?: unknown } = {}): Promise<KbSource | null> =>
        seed.find((row) => matchWhere(opts.where, row as never)) ?? null,
    ),
    find: jest.fn(async (opts: { where?: unknown } = {}): Promise<KbSource[]> =>
      seed.filter((row) => matchWhere(opts.where, row as never)),
    ),
  };
}

function makeDataSource(
  scheduleRepo: ReturnType<typeof makeScheduleRepo>,
  runRepo: ReturnType<typeof makeRunRepo>,
) {
  return {
    transaction: jest.fn(
      async (
        cb: (manager: {
          getRepository: (entity: unknown) => unknown;
        }) => unknown,
      ) =>
        cb({
          getRepository: (entity: unknown) =>
            entity === KbSourceScheduleRun ? runRepo : scheduleRepo,
        }),
    ),
  };
}

interface Harness {
  service: KbIngestScheduleService;
  scheduleRepo: ReturnType<typeof makeScheduleRepo>;
  runRepo: ReturnType<typeof makeRunRepo>;
  sourceRepo: ReturnType<typeof makeSourceRepo>;
  ingest: { resyncById: jest.Mock };
  dataSource: ReturnType<typeof makeDataSource>;
  audit: { log: jest.Mock };
}

function makeHarness(
  opts: {
    schedules?: KbSourceSchedule[];
    runs?: KbSourceScheduleRun[];
    sources?: KbSource[];
  } = {},
): Harness {
  const scheduleRepo = makeScheduleRepo(opts.schedules ?? [makeSchedule()]);
  const runRepo = makeRunRepo(opts.runs ?? []);
  const sourceRepo = makeSourceRepo(opts.sources ?? [makeSource()]);
  const ingest = { resyncById: jest.fn() };
  const dataSource = makeDataSource(scheduleRepo, runRepo);
  const audit = { log: jest.fn(async () => undefined) };
  const service = new KbIngestScheduleService(
    scheduleRepo as unknown as Repository<KbSourceSchedule>,
    runRepo as unknown as Repository<KbSourceScheduleRun>,
    sourceRepo as unknown as Repository<KbSource>,
    ingest as unknown as KbIngestService,
    dataSource as unknown as DataSource,
    audit as unknown as AuditService,
    null,
  );
  return {
    service,
    scheduleRepo,
    runRepo,
    sourceRepo,
    ingest,
    dataSource,
    audit,
  };
}

async function expectScheduleError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  expect((caught as { errorCode?: string }).errorCode).toBe(code);
  expect((caught as { getStatus?: () => number }).getStatus?.()).toBe(status);
}

describe("KbIngestScheduleService 创建", () => {
  it("为本人来源创建计划：nextRunAt = now + intervalMinutes，写审计", async () => {
    const h = makeHarness({ schedules: [], sources: [makeSource()] });
    const before = Date.now();
    const view = await h.service.create(ALICE, {
      sourceId: SOURCE_ID,
      intervalMinutes: 30,
    });
    const after = Date.now();

    expect(view.sourceId).toBe(SOURCE_ID);
    expect(view.sourceUrl).toBe("https://example.com/doc");
    expect(view.sourceTitle).toBe("示例页面");
    expect(view.intervalMinutes).toBe(30);
    expect(view.enabled).toBe(true);
    expect(view.lastStatus).toBeNull();
    expect(view.nextRunAt.getTime()).toBeGreaterThanOrEqual(
      before + 30 * 60_000,
    );
    expect(view.nextRunAt.getTime()).toBeLessThanOrEqual(after + 30 * 60_000);
    expect(h.scheduleRepo.rows).toHaveLength(1);
    expect(h.scheduleRepo.rows[0].createdByUserId).toBe(String(ALICE.id));
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest_schedule.create",
        resource: "kb_ingest_schedule",
        resourceId: view.id,
        userId: ALICE.id,
      }),
    );
  });

  it("同一来源已有计划 → 409 KB_INGEST_SCHEDULE_DUPLICATE", async () => {
    const h = makeHarness();
    await expectScheduleError(
      h.service.create(ALICE, { sourceId: SOURCE_ID, intervalMinutes: 30 }),
      "KB_INGEST_SCHEDULE_DUPLICATE",
      409,
    );
    expect(h.scheduleRepo.save).not.toHaveBeenCalled();
  });

  it("并发唯一索引冲突（23505）→ 409 DUPLICATE", async () => {
    const h = makeHarness({
      schedules: [],
      sources: [makeSource()],
    });
    // 先让预查不到，再让 save 撞唯一索引。
    h.scheduleRepo.findOne.mockResolvedValueOnce(null);
    h.scheduleRepo.save.mockRejectedValueOnce({ code: "23505" });
    await expectScheduleError(
      h.service.create(ALICE, { sourceId: SOURCE_ID, intervalMinutes: 30 }),
      "KB_INGEST_SCHEDULE_DUPLICATE",
      409,
    );
  });

  it("来源不存在 → 404 SOURCE_NOT_FOUND", async () => {
    const h = makeHarness({ schedules: [], sources: [] });
    await expectScheduleError(
      h.service.create(ALICE, { sourceId: SOURCE_ID, intervalMinutes: 30 }),
      "KB_INGEST_SCHEDULE_SOURCE_NOT_FOUND",
      404,
    );
  });

  it("来源归属他人且非 ADMIN → 403 FORBIDDEN", async () => {
    const h = makeHarness({
      schedules: [],
      sources: [makeSource({ createdByUserId: String(BOB.id) })],
    });
    await expectScheduleError(
      h.service.create(ALICE, { sourceId: SOURCE_ID, intervalMinutes: 30 }),
      "KB_INGEST_SCHEDULE_FORBIDDEN",
      403,
    );
  });

  it("ADMIN 可为他人来源创建计划", async () => {
    const h = makeHarness({
      schedules: [],
      sources: [makeSource({ createdByUserId: String(BOB.id) })],
    });
    const view = await h.service.create(ADMIN, {
      sourceId: SOURCE_ID,
      intervalMinutes: 30,
    });
    expect(view.sourceId).toBe(SOURCE_ID);
    expect(view.createdByUserId).toBe(String(ADMIN.id));
  });

  it("间隔非法（<5 / >10080 / 非整数）→ 400 INVALID_INTERVAL", async () => {
    const h = makeHarness({ schedules: [], sources: [makeSource()] });
    for (const intervalMinutes of [4, 10081, 10.5]) {
      await expectScheduleError(
        h.service.create(ALICE, { sourceId: SOURCE_ID, intervalMinutes }),
        "KB_INGEST_SCHEDULE_INVALID_INTERVAL",
        400,
      );
    }
  });
});

describe("KbIngestScheduleService 更新", () => {
  it("创建者可改间隔与启停", async () => {
    const h = makeHarness();
    const view = await h.service.update(ALICE, SCHEDULE_ID, {
      intervalMinutes: 120,
      enabled: false,
    });
    expect(view.intervalMinutes).toBe(120);
    expect(view.enabled).toBe(false);
    expect(h.scheduleRepo.rows[0].enabled).toBe(false);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest_schedule.update",
        resourceId: SCHEDULE_ID,
      }),
    );
  });

  it("重新开启且 nextRunAt 已过期 → 重算为 now + interval", async () => {
    const expired = new Date(Date.now() - 60_000);
    const h = makeHarness({
      schedules: [makeSchedule({ enabled: false, nextRunAt: expired })],
    });
    const before = Date.now();
    const view = await h.service.update(ALICE, SCHEDULE_ID, {
      enabled: true,
      intervalMinutes: 45,
    });
    expect(view.enabled).toBe(true);
    expect(view.nextRunAt.getTime()).toBeGreaterThanOrEqual(
      before + 45 * 60_000,
    );
  });

  it("重新开启但 nextRunAt 未过期 → 保留原 nextRunAt", async () => {
    const future = new Date(Date.now() + 3600_000);
    const h = makeHarness({
      schedules: [makeSchedule({ enabled: false, nextRunAt: future })],
    });
    const view = await h.service.update(ALICE, SCHEDULE_ID, { enabled: true });
    expect(view.nextRunAt.getTime()).toBe(future.getTime());
  });

  it("显式 nextRunAt 优先", async () => {
    const h = makeHarness();
    const target = "2027-01-01T00:00:00.000Z";
    const view = await h.service.update(ALICE, SCHEDULE_ID, {
      nextRunAt: target,
    });
    expect(view.nextRunAt.toISOString()).toBe(target);
  });

  it("非创建者且非 ADMIN → 404 NOT_FOUND", async () => {
    const h = makeHarness();
    await expectScheduleError(
      h.service.update(BOB, SCHEDULE_ID, { intervalMinutes: 10 }),
      "KB_INGEST_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(h.scheduleRepo.update).not.toHaveBeenCalled();
  });

  it("间隔非法 → 400 INVALID_INTERVAL", async () => {
    const h = makeHarness();
    await expectScheduleError(
      h.service.update(ALICE, SCHEDULE_ID, { intervalMinutes: 1 }),
      "KB_INGEST_SCHEDULE_INVALID_INTERVAL",
      400,
    );
  });
});

describe("KbIngestScheduleService 删除", () => {
  it("事务内删除计划与运行记录", async () => {
    const run = {
      id: "run-1",
      scheduleId: SCHEDULE_ID,
      sourceId: SOURCE_ID,
      status: "ok" as const,
      startedAt: new Date(),
      finishedAt: new Date(),
      documentsUpserted: 1,
      errorMessage: null,
      createdAt: new Date(),
    };
    const h = makeHarness({ runs: [run] });
    await h.service.remove(ALICE, SCHEDULE_ID);
    expect(h.dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(h.scheduleRepo.rows).toHaveLength(0);
    expect(h.runRepo.rows).toHaveLength(0);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest_schedule.delete",
        resourceId: SCHEDULE_ID,
      }),
    );
  });

  it("非创建者删除 → 404，不删任何记录", async () => {
    const h = makeHarness();
    await expectScheduleError(
      h.service.remove(BOB, SCHEDULE_ID),
      "KB_INGEST_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(h.scheduleRepo.rows).toHaveLength(1);
    expect(h.dataSource.transaction).not.toHaveBeenCalled();
  });
});

describe("KbIngestScheduleService 到期认领与运行", () => {
  it("只认领 enabled 且到期的计划，原子推进 nextRunAt 并记录成功", async () => {
    const now = new Date("2026-12-24T12:00:00.000Z");
    const due = makeSchedule({
      id: SCHEDULE_ID,
      sourceId: SOURCE_ID,
      intervalMinutes: 30,
      nextRunAt: new Date(now.getTime() - 60_000),
    });
    const future = makeSchedule({
      id: SCHEDULE_B_ID,
      sourceId: OTHER_SOURCE_ID,
      nextRunAt: new Date(now.getTime() + 3600_000),
    });
    const disabled = makeSchedule({
      id: SCHEDULE_C_ID,
      sourceId: "66666666-6666-4666-8666-666666666666",
      enabled: false,
      nextRunAt: new Date(now.getTime() - 60_000),
    });
    const h = makeHarness({
      schedules: [due, future, disabled],
      sources: [
        makeSource(),
        makeSource({ id: OTHER_SOURCE_ID, url: "https://example.com/other" }),
      ],
    });
    h.ingest.resyncById.mockResolvedValue({ documentsUpserted: 1 });

    const executed = await h.service.runDueSchedules(now);

    expect(executed).toBe(1);
    expect(h.ingest.resyncById).toHaveBeenCalledTimes(1);
    expect(h.ingest.resyncById).toHaveBeenCalledWith(SOURCE_ID);
    expect(h.runRepo.rows).toHaveLength(1);
    expect(h.runRepo.rows[0]).toMatchObject({
      scheduleId: SCHEDULE_ID,
      sourceId: SOURCE_ID,
      status: "ok",
      documentsUpserted: 1,
      errorMessage: null,
    });
    const updatedDue = h.scheduleRepo.rows.find((r) => r.id === SCHEDULE_ID);
    expect(updatedDue?.nextRunAt.getTime()).toBe(now.getTime() + 30 * 60_000);
    expect(updatedDue?.lastStatus).toBe("ok");
    expect(updatedDue?.lastError).toBeNull();
    expect(updatedDue?.lastRunAt).toBeInstanceOf(Date);
    expect(
      h.scheduleRepo.rows
        .find((r) => r.id === SCHEDULE_B_ID)
        ?.nextRunAt.getTime(),
    ).toBe(future.nextRunAt.getTime());
    expect(
      h.scheduleRepo.rows
        .find((r) => r.id === SCHEDULE_C_ID)
        ?.nextRunAt.getTime(),
    ).toBe(disabled.nextRunAt.getTime());
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest_schedule.run",
        resource: "kb_ingest_schedule",
        resourceId: SCHEDULE_ID,
        username: "system",
        detail: expect.objectContaining({ trigger: "cron", status: "ok" }),
      }),
    );
  });

  it("单个计划失败不影响其他计划：失败落 failed 记录与 lastError", async () => {
    const now = new Date("2026-12-24T12:00:00.000Z");
    const first = makeSchedule({
      id: SCHEDULE_ID,
      sourceId: SOURCE_ID,
      nextRunAt: new Date(now.getTime() - 120_000),
    });
    const second = makeSchedule({
      id: SCHEDULE_B_ID,
      sourceId: OTHER_SOURCE_ID,
      nextRunAt: new Date(now.getTime() - 60_000),
    });
    const h = makeHarness({
      schedules: [first, second],
      sources: [
        makeSource(),
        makeSource({ id: OTHER_SOURCE_ID, url: "https://example.com/other" }),
      ],
    });
    h.ingest.resyncById.mockImplementation(async (sourceId: string) => {
      if (sourceId === SOURCE_ID) throw new Error("fetch failed");
      return { documentsUpserted: 0 };
    });

    const executed = await h.service.runDueSchedules(now);

    expect(executed).toBe(2);
    expect(h.runRepo.rows).toHaveLength(2);
    const failedRun = h.runRepo.rows.find((r) => r.scheduleId === SCHEDULE_ID);
    const okRun = h.runRepo.rows.find((r) => r.scheduleId === SCHEDULE_B_ID);
    expect(failedRun).toMatchObject({
      status: "failed",
      documentsUpserted: 0,
      errorMessage: "fetch failed",
    });
    expect(okRun).toMatchObject({
      status: "ok",
      documentsUpserted: 0,
      errorMessage: null,
    });
    const failedSchedule = h.scheduleRepo.rows.find(
      (r) => r.id === SCHEDULE_ID,
    );
    expect(failedSchedule?.lastStatus).toBe("failed");
    expect(failedSchedule?.lastError).toBe("fetch failed");
    const okSchedule = h.scheduleRepo.rows.find((r) => r.id === SCHEDULE_B_ID);
    expect(okSchedule?.lastStatus).toBe("ok");
    expect(okSchedule?.lastError).toBeNull();
  });
});

describe("KbIngestScheduleService 立即运行", () => {
  it("成功：写 ok 运行记录并更新计划摘要，返回 { run }", async () => {
    const h = makeHarness();
    h.ingest.resyncById.mockResolvedValue({ documentsUpserted: 1 });

    const result = await h.service.runNow(ALICE, SCHEDULE_ID);

    expect(h.ingest.resyncById).toHaveBeenCalledWith(SOURCE_ID);
    expect(result.run).toMatchObject({
      scheduleId: SCHEDULE_ID,
      sourceId: SOURCE_ID,
      status: "ok",
      documentsUpserted: 1,
      errorMessage: null,
    });
    expect(h.runRepo.rows).toHaveLength(1);
    const row = h.scheduleRepo.rows[0];
    expect(row.lastStatus).toBe("ok");
    expect(row.lastError).toBeNull();
    expect(row.lastRunAt).toBeInstanceOf(Date);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "kb_ingest_schedule.run",
        resourceId: SCHEDULE_ID,
        userId: ALICE.id,
        detail: expect.objectContaining({ trigger: "manual" }),
      }),
    );
  });

  it("失败：不抛 500，返回 failed 运行记录并更新 lastError", async () => {
    const h = makeHarness();
    h.ingest.resyncById.mockRejectedValue(new Error("fetch failed"));

    const result = await h.service.runNow(ALICE, SCHEDULE_ID);

    expect(result.run.status).toBe("failed");
    expect(result.run.documentsUpserted).toBe(0);
    expect(result.run.errorMessage).toContain("fetch failed");
    expect(h.runRepo.rows[0].status).toBe("failed");
    expect(h.scheduleRepo.rows[0].lastStatus).toBe("failed");
    expect(h.scheduleRepo.rows[0].lastError).toContain("fetch failed");
  });

  it("非创建者立即运行 → 404，不触发抓取", async () => {
    const h = makeHarness();
    await expectScheduleError(
      h.service.runNow(BOB, SCHEDULE_ID),
      "KB_INGEST_SCHEDULE_NOT_FOUND",
      404,
    );
    expect(h.ingest.resyncById).not.toHaveBeenCalled();
  });
});

describe("KbIngestScheduleService 列表与运行记录", () => {
  it("非 ADMIN 只看自己创建的计划；ADMIN 看全部；返回来源摘要", async () => {
    const aliceSchedule = makeSchedule({ id: SCHEDULE_ID });
    const bobSchedule = makeSchedule({
      id: SCHEDULE_B_ID,
      sourceId: OTHER_SOURCE_ID,
      createdByUserId: String(BOB.id),
      createdAt: new Date("2026-12-24T10:00:00Z"),
    });
    const h = makeHarness({
      schedules: [aliceSchedule, bobSchedule],
      sources: [
        makeSource(),
        makeSource({
          id: OTHER_SOURCE_ID,
          url: "https://example.com/bob",
          title: "Bob 页面",
          createdByUserId: String(BOB.id),
        }),
      ],
    });

    const aliceList = await h.service.list(ALICE, { page: 1, pageSize: 20 });
    expect(aliceList.total).toBe(1);
    expect(aliceList.items[0].id).toBe(SCHEDULE_ID);
    expect(aliceList.items[0].sourceUrl).toBe("https://example.com/doc");

    const adminList = await h.service.list(ADMIN, { page: 1, pageSize: 20 });
    expect(adminList.total).toBe(2);
    expect(adminList.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([SCHEDULE_ID, SCHEDULE_B_ID]),
    );
  });

  it("运行记录按 createdAt 倒序分页，非创建者 404", async () => {
    const runs: KbSourceScheduleRun[] = [
      {
        id: "run-old",
        scheduleId: SCHEDULE_ID,
        sourceId: SOURCE_ID,
        status: "ok",
        startedAt: new Date("2026-12-24T08:00:00Z"),
        finishedAt: new Date("2026-12-24T08:00:05Z"),
        documentsUpserted: 1,
        errorMessage: null,
        createdAt: new Date("2026-12-24T08:00:05Z"),
      },
      {
        id: "run-new",
        scheduleId: SCHEDULE_ID,
        sourceId: SOURCE_ID,
        status: "failed",
        startedAt: new Date("2026-12-24T09:00:00Z"),
        finishedAt: new Date("2026-12-24T09:00:05Z"),
        documentsUpserted: 0,
        errorMessage: "boom",
        createdAt: new Date("2026-12-24T09:00:05Z"),
      },
    ];
    const h = makeHarness({ runs });
    const page = await h.service.listRuns(ALICE, SCHEDULE_ID, {
      page: 1,
      pageSize: 1,
    });
    expect(page.total).toBe(2);
    expect(page.totalPages).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].id).toBe("run-new");

    await expectScheduleError(
      h.service.listRuns(BOB, SCHEDULE_ID),
      "KB_INGEST_SCHEDULE_NOT_FOUND",
      404,
    );
  });
});
