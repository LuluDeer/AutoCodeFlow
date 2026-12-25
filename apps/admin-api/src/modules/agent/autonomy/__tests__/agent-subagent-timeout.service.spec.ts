import {
  AgentSubagentTimeoutService,
  SUBAGENT_TIMEOUT_SWEEP_LIMIT,
  buildSubagentTimeoutMessage,
} from "../agent-subagent-timeout.service";

type Row = { id: string; status?: string; subagentTimeoutAt?: Date | null };

function makeService(
  opts: {
    rows?: Row[];
    affected?: Record<string, number>;
    leader?: boolean;
  } = {},
) {
  const find = jest.fn(async () => opts.rows ?? []);
  const update = jest.fn(
    async (criteria: { id?: string }, _patch: Record<string, unknown>) => ({
      affected: opts.affected?.[criteria.id ?? ""] ?? 1,
    }),
  );
  const requestAbort = jest.fn(async (id: string) => ({
    sessionId: id,
    status: "aborted",
    aborted: true,
  }));
  const sessions = { find, update };
  const stream = { requestAbort };
  const leaderGate =
    opts.leader === undefined ? null : { isLeader: opts.leader };
  const svc = new AgentSubagentTimeoutService(
    sessions as never,
    stream as never,
    leaderGate as never,
  );
  return { svc, find, update, requestAbort };
}

describe("AgentSubagentTimeoutService · W18 子代理超时回收", () => {
  const now = new Date("2026-12-25T12:00:00Z");

  it("过期且非终态：条件 UPDATE aborted + errorMessage，并走 requestAbort", async () => {
    const { svc, update, requestAbort } = makeService({
      rows: [
        {
          id: "expired-1",
          status: "running",
          subagentTimeoutAt: new Date(now.getTime() - 1000),
        },
      ],
    });
    await expect(svc.sweepTimedOutSubagents(now)).resolves.toEqual([
      "expired-1",
    ]);
    expect(update).toHaveBeenCalledTimes(1);
    const updateCalls = update.mock.calls as unknown as Array<
      [{ id: string; status: { type: string } }, Record<string, unknown>]
    >;
    const [criteria, patch] = updateCalls[0];
    expect(criteria.id).toBe("expired-1");
    expect(criteria.status.type).toBe("in");
    expect(patch.status).toBe("aborted");
    expect(patch.finishedAt).toBe(now);
    expect(patch.waitingFor).toBeNull();
    expect(String(patch.errorMessage)).toContain("子代理超过时限，已自动终止");
    expect(String(patch.errorMessage)).toContain("15 分钟");
    expect(requestAbort).toHaveBeenCalledWith("expired-1", "subagent-timeout");
  });

  it("查询谓词：subagentTimeoutAt < now + status IN 非终态，take 500", async () => {
    const { svc, find } = makeService({ rows: [] });
    await svc.sweepTimedOutSubagents(now);
    const findCalls = find.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >;
    const arg = findCalls[0][0] as {
      where: {
        subagentTimeoutAt: { type: string; value: Date };
        status: { type: string; value: string[] };
      };
      take: number;
    };
    expect(arg.where.subagentTimeoutAt.type).toBe("lessThan");
    expect(arg.where.subagentTimeoutAt.value).toEqual(now);
    expect(arg.where.status.type).toBe("in");
    expect(arg.where.status.value).toEqual([
      "pending",
      "running",
      "waiting_input",
    ]);
    expect(arg.where.status.value).not.toContain("succeeded");
    expect(arg.take).toBe(SUBAGENT_TIMEOUT_SWEEP_LIMIT);
    expect(arg.take).toBe(500);
  });

  it("未过期不收敛：subagentTimeoutAt >= now 的行被跳过", async () => {
    const { svc, update, requestAbort } = makeService({
      rows: [
        {
          id: "fresh-1",
          status: "running",
          subagentTimeoutAt: new Date(now.getTime() + 60_000),
        },
      ],
    });
    await expect(svc.sweepTimedOutSubagents(now)).resolves.toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(requestAbort).not.toHaveBeenCalled();
  });

  it("终态行不收敛（即使误入 find 结果）", async () => {
    const { svc, update } = makeService({
      rows: [
        {
          id: "already-1",
          status: "succeeded",
          subagentTimeoutAt: new Date(now.getTime() - 1000),
        },
      ],
    });
    await expect(svc.sweepTimedOutSubagents(now)).resolves.toEqual([]);
    expect(update).not.toHaveBeenCalled();
  });

  it("并发安全：条件 UPDATE affected=0 不计入 swept、不 requestAbort", async () => {
    const { svc, requestAbort } = makeService({
      rows: [
        {
          id: "raced-1",
          status: "running",
          subagentTimeoutAt: new Date(now.getTime() - 1000),
        },
      ],
      affected: { "raced-1": 0 },
    });
    await expect(svc.sweepTimedOutSubagents(now)).resolves.toEqual([]);
    expect(requestAbort).not.toHaveBeenCalled();
  });

  it("非 Leader：@Cron 入口整段不执行", async () => {
    const { svc, find } = makeService({ leader: false });
    await svc.handleSubagentTimeoutSweep();
    expect(find).not.toHaveBeenCalled();
  });

  it("guardedCron：扫描抛错不 reject（cron 体永不 unhandledRejection）", async () => {
    const { svc, find } = makeService();
    find.mockRejectedValue(new Error("db down"));
    await expect(svc.handleSubagentTimeoutSweep()).resolves.toBeUndefined();
  });

  it("buildSubagentTimeoutMessage 带分钟数", () => {
    expect(buildSubagentTimeoutMessage(900000)).toContain("15 分钟");
    expect(buildSubagentTimeoutMessage(30000)).toContain("1 分钟");
  });
});
