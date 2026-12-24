import { createHash } from "node:crypto";
import { OncallService } from "../oncall.service";

/** 极简内存仓储：where 只匹配等值字段（忽略 In/IsNull 操作符）。 */
function memoryRepo<T extends Record<string, any>>(rows: T[] = []) {
  const state: T[] = [...rows];
  const matches = (row: T, where?: Record<string, unknown>) => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => {
      const op = v as { type?: string; value?: unknown };
      if (op && typeof op === "object" && "type" in op) {
        if (op.type === "in") return (op.value as unknown[]).includes(row[k]);
        if (op.type === "isNull") return row[k] == null;
        return true;
      }
      return row[k] === v;
    });
  };
  return {
    state,
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) =>
      state.filter((r) => matches(r, opts?.where)),
    ),
    findOne: jest.fn(
      async (opts?: { where?: Record<string, unknown> }) =>
        state.find((r) => matches(r, opts?.where)) ?? null,
    ),
    save: jest.fn(async (row: T | T[]) => {
      const rows = Array.isArray(row) ? row : [row];
      const saved = rows.map((r) => ({
        id: r.id ?? `id-${state.length}`,
        ...r,
      }));
      state.push(...saved);
      return Array.isArray(row) ? saved : saved[0];
    }),
    update: jest.fn(
      async (criteria: Record<string, unknown>, partial: Partial<T>) => {
        const row = state.find((r) => matches(r, criteria));
        if (row) Object.assign(row, partial);
        return { affected: row ? 1 : 0 };
      },
    ),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
}

function makeDataSource(logRepo: ReturnType<typeof memoryRepo>) {
  const manager = {
    findOne: logRepo.findOne,
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    save: logRepo.save,
    update: async (
      _entity: unknown,
      criteria: Record<string, unknown>,
      partial: Record<string, unknown>,
    ) => logRepo.update(criteria, partial),
  };
  return {
    transaction: async (cb: (m: typeof manager) => unknown) => cb(manager),
  };
}

const user = {
  id: 101,
  username: "alice",
  email: "alice@x.local",
  role: "admin",
  isActive: true,
};

describe("OncallService 值班表 CRUD", () => {
  it("createSchedule：校验内部用户存在，落表并替换成员", async () => {
    const scheduleRepo = memoryRepo([]);
    const memberRepo = memoryRepo([]);
    const usersService = { findByIdOrNull: jest.fn(async () => user) };
    const service = new OncallService(
      scheduleRepo as any,
      memberRepo as any,
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      makeDataSource(memoryRepo([]) as any) as any,
      usersService as any,
    );

    const created = await service.createSchedule({
      name: "一线值班",
      rotationPeriod: "daily",
      anchorAt: "2026-01-05T00:00:00.000Z",
      members: [101],
    });
    expect(usersService.findByIdOrNull).toHaveBeenCalledWith(101);
    expect(created.name).toBe("一线值班");
    expect(memberRepo.state[0].userId).toBe(101);
  });

  it("createSchedule：用户不存在 → INVALID_MEMBERS", async () => {
    const usersService = { findByIdOrNull: jest.fn(async () => null) };
    const service = new OncallService(
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      memoryRepo([]) as any,
      makeDataSource(memoryRepo([]) as any) as any,
      usersService as any,
    );
    await expect(
      service.createSchedule({
        name: "x",
        rotationPeriod: "daily",
        anchorAt: "2026-01-05T00:00:00.000Z",
        members: [999],
      }),
    ).rejects.toMatchObject({ errorCode: "ONCALL_SCHEDULE_INVALID_MEMBERS" });
  });
});

describe("OncallService 告警路由", () => {
  function buildService(opts: {
    rules?: any[];
    logs?: any[];
    schedules?: any[];
    fanOut?: jest.Mock;
    inbox?: jest.Mock;
  }) {
    const ruleRepo = memoryRepo(opts.rules ?? []);
    const logRepo = memoryRepo(opts.logs ?? []);
    const scheduleRepo = memoryRepo(opts.schedules ?? []);
    const memberRepo = memoryRepo(
      (opts.schedules ?? []).flatMap((s) =>
        (s.members ?? []).map((userId: number, position: number) => ({
          scheduleId: s.id,
          userId,
          position,
        })),
      ),
    );
    const notificationService = {
      sendToChannels: opts.fanOut ?? jest.fn(async () => ({})),
    };
    const userNotification = {
      create: opts.inbox ?? jest.fn(async () => ({})),
    };
    const service = new OncallService(
      scheduleRepo as any,
      memberRepo as any,
      memoryRepo([]) as any,
      ruleRepo as any,
      logRepo as any,
      makeDataSource(logRepo) as any,
      { findByIdOrNull: jest.fn(async () => user) } as any,
      notificationService as any,
      userNotification as any,
    );
    return {
      service,
      logRepo,
      ruleRepo,
      notificationService,
      userNotification,
    };
  }

  const schedule = {
    id: "sched-1",
    name: "一线",
    enabled: true,
    rotationPeriod: "daily",
    anchorAt: "2026-01-05T00:00:00.000Z",
    members: [101],
  };
  const rule = {
    id: "rule-1",
    name: "critical 告警",
    minSeverity: "warning",
    keywords: [],
    sourcePrefixes: [],
    channels: ["dingtalk", "inbox"],
    escalateAfterMinutes: 30,
    cooldownMinutes: 15,
    priority: 0,
    escalateToUserId: null,
    scheduleId: null,
    enabled: true,
  };

  it("命中规则：落 routed 日志，值班人解析成功，渠道扇出 + 站内信各一次", async () => {
    const fanOut = jest.fn(async () => ({ dingtalk: "sent" }));
    const inbox = jest.fn(async () => ({}));
    const { service, logRepo, notificationService, userNotification } =
      buildService({
        rules: [rule],
        schedules: [schedule],
        fanOut,
        inbox,
      });

    const result = await service.routeAlert({
      severity: "critical",
      source: "task-1",
      title: "磁盘已满",
    });

    expect(result.routed).toBe(true);
    expect(result.deduped).toBe(false);
    expect(logRepo.state[0].status).toBe("routed");
    expect(logRepo.state[0].oncallUserId).toBe(101);
    expect(notificationService.sendToChannels).toHaveBeenCalledTimes(1);
    expect(userNotification.create).toHaveBeenCalledTimes(1);
  });

  it("冷却窗口内同指纹重复告警：去重累加 dedupCount，不重复扇出", async () => {
    const fanOut = jest.fn(async () => ({ dingtalk: "sent" }));
    const existing = {
      id: "log-1",
      fingerprint: "fp-same",
      ruleId: "rule-1",
      status: "routed",
      dedupCount: 0,
      createdAt: new Date().toISOString(),
      severity: "critical",
      title: "磁盘已满",
      delivery: {},
    };
    const { service, logRepo, notificationService } = buildService({
      rules: [rule],
      logs: [existing],
      schedules: [schedule],
      fanOut,
    });

    const fp = createHash("sha256")
      .update("task-1|磁盘已满")
      .digest("hex")
      .slice(0, 64);
    existing.fingerprint = fp;

    const result = await service.routeAlert({
      severity: "critical",
      source: "task-1",
      title: "磁盘已满",
    });

    expect(result.deduped).toBe(true);
    expect(logRepo.state[0].dedupCount).toBe(1);
    expect(logRepo.state[0].status).toBe("deduped");
    expect(notificationService.sendToChannels).not.toHaveBeenCalled();
  });

  it("无命中规则：落 unmatched 日志，不投递", async () => {
    const fanOut = jest.fn(async () => ({}));
    const { service, logRepo } = buildService({
      rules: [],
      schedules: [schedule],
      fanOut,
    });
    const result = await service.routeAlert({
      severity: "info",
      title: "例行事件",
    });
    expect(result.routed).toBe(false);
    expect(logRepo.state[0].status).toBe("unmatched");
  });

  it("ackAlert：条件 UPDATE 置 acknowledged；重复 ack 抛 409", async () => {
    const log = {
      id: "log-9",
      status: "routed",
      ackedAt: null,
      createdAt: new Date().toISOString(),
    };
    const { service, logRepo } = buildService({ logs: [log] });
    const acked = await service.ackAlert("log-9");
    expect(acked.status).toBe("acknowledged");
    expect(logRepo.state[0].ackedAt).not.toBeNull();
    await expect(service.ackAlert("log-9")).rejects.toMatchObject({
      errorCode: "ALERT_LOG_ALREADY_CLOSED",
    });
  });

  it("runEscalation：超期未 ack 升级一次；已 ack / 未超期不升级", async () => {
    const overdue = {
      id: "log-overdue",
      status: "routed",
      ackedAt: null,
      escalatedAt: null,
      ruleId: "rule-1",
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      title: "超期告警",
      severity: "critical",
      delivery: {},
    };
    const acked = {
      id: "log-acked",
      status: "acknowledged",
      ackedAt: new Date().toISOString(),
      escalatedAt: null,
      ruleId: "rule-1",
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      title: "已确认",
      severity: "critical",
      delivery: {},
    };
    const fresh = {
      id: "log-fresh",
      status: "routed",
      ackedAt: null,
      escalatedAt: null,
      ruleId: "rule-1",
      createdAt: new Date().toISOString(),
      title: "刚产生",
      severity: "critical",
      delivery: {},
    };
    const { service, logRepo } = buildService({
      rules: [rule],
      logs: [overdue, acked, fresh],
    });
    const escalated = await service.runEscalation(new Date());
    expect(escalated).toBe(1);
    const row = logRepo.state.find((r) => r.id === "log-overdue");
    expect(row?.status).toBe("escalated");
    expect(row?.escalatedAt).not.toBeNull();
    expect(logRepo.state.find((r) => r.id === "log-acked")?.status).toBe(
      "acknowledged",
    );
    expect(logRepo.state.find((r) => r.id === "log-fresh")?.status).toBe(
      "routed",
    );
  });

  it("resolveOncall：覆盖窗口优先于轮换", () => {
    const { service } = buildService({ schedules: [schedule] });
    const withOverride = {
      ...schedule,
      members: [{ userId: 101, position: 0 }],
      overrides: [
        {
          userId: 303,
          startsAt: "2026-01-05T00:00:00.000Z",
          endsAt: "2026-01-06T00:00:00.000Z",
        },
      ],
    };
    const r = service.resolveOncall(
      withOverride as unknown as Parameters<typeof service.resolveOncall>[0],
      new Date("2026-01-05T12:00:00.000Z"),
    );
    expect(r.userId).toBe(303);
    expect(r.via).toBe("override");
  });
});
